// Stock scanner engine: turns real daily price history + a live quote into the classifications
// the scanner filters on. Every value is calculated from Twelve Data prices — nothing is hardcoded.
//
// Rules (all "long-side"):
//  Momentum   Strong: close > 20-DMA > 50-DMA and 20-day return >= +3%
//             Improving: close above 20-DMA (not Strong), or +2% over the last 5 days
//             Weak: everything else
//  Liquidity  average daily dollar volume: High >= $1B, Medium >= $200M, otherwise Low
//  Risk       ATR(14) as % of price: Low < 2%, Medium 2-4%, High > 4%
//  Price behavior
//             Breakout: close at/above the prior 20-day high
//             Pullback: above 50-DMA but back under the 20-DMA
//             Reversal: under the 50-DMA but back over the 20-DMA with a rising week
//             Range: anything else
//  Entry condition
//             Retest hold: broke above a 30-day resistance in the last 10 days, now retesting it and holding
//             Level reclaim: closed back above the 20- or 50-DMA today
//             Gap hold: gapped up >= 1% at the open and held the gains
//  Levels     stop = tighter of 10-day low and 3 ATR below price; target = 60-day high, or 2x risk if at highs

export interface Candle {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Momentum = 'Strong' | 'Improving' | 'Weak';
export type Liquidity = 'High' | 'Medium' | 'Low';
export type Risk = 'Low' | 'Medium' | 'High';
export type PriceBehavior = 'Breakout' | 'Pullback' | 'Reversal' | 'Range';
export type EntryCondition = 'Retest hold' | 'Gap hold' | 'Level reclaim';
export type MarketRegime = 'Risk-On' | 'Neutral' | 'Risk-Off';

export interface Analysis {
  symbol: string;
  price: number;
  momentum: Momentum;
  liquidity: Liquidity;
  risk: Risk;
  priceBehavior: PriceBehavior;
  entryCondition: EntryCondition | null;
  setup: string;
  isNewToday: boolean;
  sma20: number;
  sma50: number;
  ret5: number;
  ret20: number;
  atrPct: number;
  dollarVolume: number;
  entry: number;
  stopLoss: number;
  target: number;
  stopDistancePct: number;
  riskReward: number;
  scores: {
    trend: number;
    momentum: number;
    relativeStrength: number;
    volatility: number;
    liquidity: number;
  };
}

const sma = (a: number[], n: number, end = a.length) => {
  const s = a.slice(end - n, end);
  return s.reduce((x, y) => x + y, 0) / s.length;
};
const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
const round = (v: number, d = 2) => parseFloat(v.toFixed(d));

export function analyze(
  symbol: string,
  candles: Candle[],
  quote: { price: number; avgVolume?: number } | null,
  spyRet20: number,
): Analysis | null {
  if (candles.length < 52) return null;
  const c = candles.map((x) => x.close);
  const h = candles.map((x) => x.high);
  const l = candles.map((x) => x.low);
  const n = c.length;
  const price = quote?.price ?? c[n - 1];
  const last = c[n - 1];

  const sma20 = sma(c, 20);
  const sma50 = sma(c, 50);
  const sma20Prev = sma(c, 20, n - 1);
  const sma50Prev = sma(c, 50, n - 1);
  const ret5 = last / c[n - 6] - 1;
  const ret20 = last / c[n - 21] - 1;

  // ATR(14)
  let atrSum = 0;
  for (let i = n - 14; i < n; i++) {
    atrSum += Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  }
  const atr = atrSum / 14;
  const atrPct = (atr / last) * 100;

  const avgVol = quote?.avgVolume && quote.avgVolume > 0 ? quote.avgVolume : sma(candles.map((x) => x.volume), 20);
  const dollarVolume = avgVol * price;

  const momentum: Momentum =
    last > sma20 && sma20 > sma50 && ret20 >= 0.03
      ? 'Strong'
      : last > sma20 || ret5 >= 0.02
        ? 'Improving'
        : 'Weak';
  const liquidity: Liquidity = dollarVolume >= 1e9 ? 'High' : dollarVolume >= 2e8 ? 'Medium' : 'Low';
  const risk: Risk = atrPct < 2 ? 'Low' : atrPct <= 4 ? 'Medium' : 'High';

  const high20Prior = Math.max(...h.slice(n - 21, n - 1));
  const high20PriorYesterday = Math.max(...h.slice(n - 22, n - 2));
  const isBreakout = last >= high20Prior;
  const priceBehavior: PriceBehavior = isBreakout
    ? 'Breakout'
    : last > sma50 && last < sma20
      ? 'Pullback'
      : last < sma50 && last > sma20 && ret5 > 0
        ? 'Reversal'
        : 'Range';

  // Entry condition
  const level = Math.max(...h.slice(n - 31, n - 11));
  const brokeRecently = Math.max(...c.slice(n - 10)) > level * 1.01;
  const retestHold =
    brokeRecently && last >= level * 0.99 && last <= level * 1.04 && Math.min(...l.slice(n - 5)) >= level * 0.98;
  const reclaim = (last > sma20 && c[n - 2] <= sma20Prev) || (last > sma50 && c[n - 2] <= sma50Prev);
  const gapHold = candles[n - 1].open / c[n - 2] - 1 >= 0.01 && last >= candles[n - 1].open;
  const entryCondition: EntryCondition | null = retestHold
    ? 'Retest hold'
    : reclaim
      ? 'Level reclaim'
      : gapHold
        ? 'Gap hold'
        : null;

  const setup =
    entryCondition ??
    (priceBehavior === 'Breakout'
      ? 'Breakout continuation'
      : priceBehavior === 'Pullback'
        ? 'Pull back to 20-DMA'
        : priceBehavior === 'Reversal'
          ? 'Reversal attempt'
          : 'Range compression');

  // Triggered today: a breakout, reclaim or gap that was not true yesterday.
  const isNewToday = (isBreakout && c[n - 2] < high20PriorYesterday) || reclaim || gapHold;

  // Trade levels
  const entry = price;
  let stop = Math.max(Math.min(...l.slice(n - 10)), entry - 3 * atr);
  if (stop >= entry * 0.995) stop = entry - 1.5 * atr;
  const resistance = Math.max(...h.slice(n - 60 > 0 ? n - 60 : 0));
  const target = resistance > entry * 1.02 ? resistance : entry + 2 * (entry - stop);
  const stopDistancePct = ((entry - stop) / entry) * 100;
  const riskReward = (target - entry) / (entry - stop);

  // 0-100 condition scores (used by the stock detail page)
  const trend =
    (last > sma20 ? 30 : 0) +
    (last > sma50 ? 30 : 0) +
    (sma20 > sma50 ? 25 : 0) +
    (sma50 > sma(c, 50, n - 10) ? 15 : 0);
  const scores = {
    trend: clamp(trend),
    momentum: clamp(((ret20 * 100 + 10) / 25) * 100),
    relativeStrength: clamp((((ret20 - spyRet20) * 100 + 10) / 20) * 100),
    volatility: clamp(100 - atrPct * 15),
    liquidity: clamp(((Math.log10(Math.max(dollarVolume, 1)) - 7) / 3) * 100),
  };

  return {
    symbol,
    price,
    momentum,
    liquidity,
    risk,
    priceBehavior,
    entryCondition,
    setup,
    isNewToday,
    sma20: round(sma20),
    sma50: round(sma50),
    ret5: round(ret5 * 100),
    ret20: round(ret20 * 100),
    atrPct: round(atrPct),
    dollarVolume,
    entry: round(entry),
    stopLoss: round(stop),
    target: round(target),
    stopDistancePct: round(stopDistancePct),
    riskReward: round(riskReward),
    scores: {
      trend: Math.round(scores.trend),
      momentum: Math.round(scores.momentum),
      relativeStrength: Math.round(scores.relativeStrength),
      volatility: Math.round(scores.volatility),
      liquidity: Math.round(scores.liquidity),
    },
  };
}

/** Market-wide regime from the S&P 500 ETF trend and the share of advancing stocks. */
export function marketRegime(spy: Candle[] | undefined, advancingPct: number): { regime: MarketRegime; score: number } {
  if (!spy || spy.length < 52) return { regime: 'Neutral', score: 50 };
  const c = spy.map((x) => x.close);
  const last = c[c.length - 1];
  const above20 = last > sma(c, 20);
  const above50 = last > sma(c, 50);
  const score = Math.round(clamp((above20 ? 25 : 0) + (above50 ? 25 : 0) + advancingPct * 0.5));
  const regime: MarketRegime = score >= 60 ? 'Risk-On' : score <= 40 ? 'Risk-Off' : 'Neutral';
  return { regime, score };
}

export const spyReturn20 = (spy: Candle[] | undefined) =>
  spy && spy.length > 21 ? spy[spy.length - 1].close / spy[spy.length - 21].close - 1 : 0;

/** Composite 0-100 score of the six condition families (trend, momentum, relative strength, volatility, liquidity, market). */
export const compositeScore = (scores: Analysis['scores'], regimeScore: number) =>
  Math.round(
    scores.trend * 0.2 + scores.momentum * 0.2 + scores.relativeStrength * 0.2 +
      scores.volatility * 0.1 + scores.liquidity * 0.15 + regimeScore * 0.15,
  );
