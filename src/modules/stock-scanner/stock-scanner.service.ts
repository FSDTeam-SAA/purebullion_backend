import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { MarketDataService } from '../market-data/market-data.service';
import { SignalsService } from '../signals/signals.service';
import { RunScanDto, SavePresetDto } from './dto/scanner.dto';
import { analyze, compositeScore, marketRegime, spyReturn20, type Analysis, type MarketRegime } from './scanner-engine';
import { Signal, SignalDocument } from '../signals/schemas/signal.schema';
import { ScannerPreset, ScannerPresetDocument } from './schemas/scanner-preset.schema';
import {
  createMeta,
  createPaginationInfo,
} from '../../common/utils/pagination.util';

export interface ScanRow {
  signalId: string | null;
  ticker: string;
  companyName: string;
  price: number | null;
  change: number | null;
  percentChange: number | null;
  volume: number | null;
  relativeVolume: number | null;
  momentum: string;
  liquidity: string;
  risk: string;
  setup: string;
  priceBehavior: string;
  entryCondition: string | null;
  marketCondition: string;
  signalSetup: 'New Signal' | 'Open Signal' | 'Candidate' | 'Watch';
  activeSignalId: string | null;
  entry: number;
  target: number;
  stopLoss: number;
  stopDistancePct: number;
  riskReward: number;
  ret20: number;
  dollarVolume: number;
  isNewToday: boolean;
}

const fmtMoney = (n: number) =>
  n >= 1e12 ? `$${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : `$${(n / 1e6).toFixed(0)}M`;

const toList = (v?: string): string[] | null => {
  if (!v) return null;
  const items = String(v).split(',').map((x) => x.trim()).filter(Boolean);
  return items.length === 0 || items.some((x) => x.toLowerCase() === 'any') ? null : items;
};

/** Most recent US market open (9:30 ET on a weekday) as a UTC Date. */
function lastMarketOpen(now = new Date()): Date {
  const et = (d: Date) => new Date(d.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  for (let back = 0; back < 8; back++) {
    const day = new Date(now.getTime() - back * 86400000);
    const local = et(day);
    if (local.getDay() === 0 || local.getDay() === 6) continue;
    // ET -> UTC for that calendar day at 09:30
    const ymd = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
    for (const offset of ['-05:00', '-04:00']) {
      const open = new Date(`${ymd}T09:30:00${offset}`);
      const roundTrip = et(open);
      if (roundTrip.getHours() === 9 && roundTrip.getMinutes() === 30 && open <= now) return open;
    }
  }
  return new Date(now.getTime() - 86400000);
}

@Injectable()
export class StockScannerService {
  private readonly logger = new Logger(StockScannerService.name);

  constructor(
    @InjectModel(ScannerPreset.name)
    private readonly presetModel: Model<ScannerPresetDocument>,
    @InjectModel(Signal.name)
    private readonly signalModel: Model<SignalDocument>,
    private readonly marketDataService: MarketDataService,
    private readonly signalsService: SignalsService,
  ) {}

  // ─── Core: scan the whole universe ───────────────────────────
  // 1. live quotes for ~400 liquid US stocks   2. 70 days of daily history for each
  // 3. classify every stock (scanner-engine.ts)  4. attach any published database signal.
  /** Latest NEW/OPEN published signal per symbol (a NEW signal wins over an open one). */
  private async publishedSignalMap(): Promise<Map<string, any>> {
    const dbSignals: any[] = await this.signalModel
      .find({ status: { $in: ['NEW', 'OPEN', 'Active'] }, adminStatus: { $nin: ['suspended', 'archived'] } })
      .sort({ createdAt: -1 })
      .lean();
    const signalBySymbol = new Map<string, any>();
    for (const sg of dbSignals) {
      const sym = String(sg.symbol).toUpperCase();
      const prev = signalBySymbol.get(sym);
      if (!prev || (sg.status === 'NEW' && prev.status !== 'NEW')) signalBySymbol.set(sym, sg);
    }
    return signalBySymbol;
  }

  /** One scanner row from a normalised quote + daily history. Shared by the scanner and watchlist. */
  private buildRow(
    q: { symbol: string; name?: string; price: number; change: number; percentChange: number; volume: number; avgVolume: number },
    candles: any[],
    spy20: number,
    regime: MarketRegime,
    sg: any,
  ): ScanRow | null {
    const a: Analysis | null = analyze(q.symbol, candles, { price: q.price, avgVolume: q.avgVolume }, spy20);
    if (!a) return null;
    const candidate =
      a.momentum !== 'Weak' && a.liquidity !== 'Low' && (a.entryCondition !== null || a.priceBehavior === 'Breakout');
    return {
      signalId: sg?.signalId ?? null,
      ticker: q.symbol,
      companyName: q.name ?? q.symbol,
      price: q.price,
      change: q.change,
      percentChange: q.percentChange,
      volume: q.volume,
      relativeVolume: q.avgVolume > 0 ? parseFloat((q.volume / q.avgVolume).toFixed(2)) : null,
      momentum: a.momentum,
      liquidity: a.liquidity,
      risk: a.risk,
      setup: a.setup,
      priceBehavior: a.priceBehavior,
      entryCondition: a.entryCondition,
      marketCondition: regime,
      signalSetup: sg ? (sg.status === 'NEW' ? 'New Signal' : 'Open Signal') : candidate ? 'Candidate' : 'Watch',
      activeSignalId: sg?.signalId ?? null,
      entry: sg?.entry ?? a.entry,
      target: sg?.target ?? a.target,
      stopLoss: sg?.stopLoss ?? a.stopLoss,
      stopDistancePct: sg ? parseFloat((((sg.entry - sg.stopLoss) / sg.entry) * 100).toFixed(2)) : a.stopDistancePct,
      riskReward: sg
        ? parseFloat((Math.abs(sg.target - sg.entry) / Math.abs(sg.entry - sg.stopLoss)).toFixed(2))
        : a.riskReward,
      ret20: a.ret20,
      dollarVolume: a.dollarVolume,
      isNewToday: a.isNewToday || sg?.status === 'NEW',
    };
  }

  private async buildUniverse(force = false) {
    const quotes = await this.marketDataService.getUniverseQuotes(force);
    const series = await this.marketDataService.getDailySeries(['SPY', ...quotes.map((q) => q.symbol)]);

    const advancing = quotes.filter((q) => parseFloat(q.percent_change) > 0).length;
    const { regime } = marketRegime(series.get('SPY'), quotes.length ? (advancing / quotes.length) * 100 : 50);
    const spy20 = spyReturn20(series.get('SPY'));
    const signalBySymbol = await this.publishedSignalMap();

    const rows: ScanRow[] = [];
    let newest = 0;
    for (const q of quotes) {
      const candles = series.get(q.symbol);
      if (!candles) continue;
      const row = this.buildRow(
        {
          symbol: q.symbol,
          name: q.name,
          price: parseFloat(q.close ?? q.price),
          change: parseFloat(q.change),
          percentChange: parseFloat(q.percent_change),
          volume: parseInt(q.volume ?? '0', 10),
          avgVolume: parseInt(q.average_volume ?? '0', 10),
        },
        candles,
        spy20,
        regime,
        signalBySymbol.get(q.symbol),
      );
      if (!row) continue;
      newest = Math.max(newest, Number(q.last_quote_at) || 0);
      rows.push(row);
    }
    return { rows, regime: regime as MarketRegime, dataAsOf: newest ? new Date(newest * 1000) : null };
  }

  // ─── Used by the signal engine ───────────────────────────────
  /** Full analysis of every stock in the universe plus the market context behind it. */
  async getEngineSnapshot() {
    const quotes = await this.marketDataService.getUniverseQuotes();
    const series = await this.marketDataService.getDailySeries(['SPY', ...quotes.map((q) => q.symbol)]);
    const advancing = quotes.filter((q) => parseFloat(q.percent_change) > 0).length;
    const { regime, score: regimeScore } = marketRegime(series.get('SPY'), quotes.length ? (advancing / quotes.length) * 100 : 50);
    const spy20 = parseFloat((spyReturn20(series.get('SPY')) * 100).toFixed(2));

    const items: { a: Analysis; name: string; relVolume: number | null; composite: number; lastBar: string }[] = [];
    for (const q of quotes) {
      const candles = series.get(q.symbol);
      if (!candles) continue;
      const price = parseFloat(q.close ?? q.price);
      const avgVolume = parseInt(q.average_volume ?? '0', 10);
      const volume = parseInt(q.volume ?? '0', 10);
      const a = analyze(q.symbol, candles, { price, avgVolume }, spyReturn20(series.get('SPY')));
      if (!a) continue;
      items.push({
        a,
        name: q.name ?? q.symbol,
        relVolume: avgVolume > 0 ? parseFloat((volume / avgVolume).toFixed(2)) : null,
        composite: compositeScore(a.scores, regimeScore),
        lastBar: candles[candles.length - 1].datetime,
      });
    }
    return { items, regime, regimeScore, spy20, scanned: items.length };
  }

  // ─── Used by the watchlist ───────────────────────────────────
  /** Same classification as the scanner, for any set of symbols (not only the scan universe). */
  async analyzeSymbols(rawSymbols: string[]) {
    const symbols = [...new Set(rawSymbols.map((x) => x.toUpperCase()))];
    const out = new Map<string, ScanRow & { sparkline: number[] | null }>();
    if (symbols.length === 0) return { rows: out, dataAsOf: null as Date | null };

    const [quotes, series, universe, signalBySymbol] = await Promise.all([
      this.marketDataService.getBatchQuotes(symbols),
      this.marketDataService.getDailySeries(['SPY', ...symbols]),
      this.marketDataService.getUniverseQuotes(),
      this.publishedSignalMap(),
    ]);
    const advancing = universe.filter((q) => parseFloat(q.percent_change) > 0).length;
    const { regime } = marketRegime(series.get('SPY'), universe.length ? (advancing / universe.length) * 100 : 50);
    const spy20 = spyReturn20(series.get('SPY'));

    let newest = 0;
    for (const sym of symbols) {
      const q = quotes.get(sym);
      if (!q) continue;
      const candles = series.get(sym);
      const row = candles
        ? this.buildRow(
            { symbol: sym, name: q.name, price: q.price, change: q.change, percentChange: q.percentChange, volume: q.volume, avgVolume: q.avgVolume },
            candles,
            spy20,
            regime,
            signalBySymbol.get(sym),
          )
        : null;
      newest = Math.max(newest, q.timestamp ?? 0);
      out.set(sym, {
        ...(row ?? ({
          signalId: signalBySymbol.get(sym)?.signalId ?? null,
          ticker: sym,
          companyName: q.name ?? sym,
          price: q.price,
          change: q.change,
          percentChange: q.percentChange,
          volume: q.volume,
          relativeVolume: null,
          momentum: null,
          liquidity: null,
          risk: null,
          setup: null,
          priceBehavior: null,
          entryCondition: null,
          marketCondition: regime,
          signalSetup: signalBySymbol.get(sym) ? (signalBySymbol.get(sym).status === 'NEW' ? 'New Signal' : 'Open Signal') : null,
          activeSignalId: signalBySymbol.get(sym)?.signalId ?? null,
        } as any)),
        sparkline: candles ? candles.slice(-30).map((c: any) => c.close) : null,
      });
    }
    return { rows: out, dataAsOf: newest ? new Date(newest * 1000) : null };
  }

  /** Stocks worth watching: published signals first, then the strongest scanner candidates. */
  async getSuggestionRows(exclude: Set<string>, limit = 8) {
    const { rows } = await this.buildUniverse();
    const free = rows.filter((r) => !exclude.has(r.ticker));
    const signals = free.filter((r) => r.signalId);
    const candidates = free
      .filter((r) => !r.signalId && r.signalSetup === 'Candidate')
      .sort((a, b) => (a.momentum === b.momentum ? b.ret20 - a.ret20 : a.momentum === 'Strong' ? -1 : 1));
    return [...signals, ...candidates].slice(0, limit);
  }

  private applyFilters(rows: ScanRow[], dto: RunScanDto): ScanRow[] {
    const marketCondition = toList(dto.marketCondition);
    const priceBehavior = toList(dto.priceBehavior);
    const liquidity = toList(dto.liquidity);
    const momentum = toList(dto.momentum);
    const entryCondition = toList(dto.entryCondition);
    let out = rows;
    if (marketCondition) out = out.filter((r) => marketCondition.includes(r.marketCondition));
    if (priceBehavior) out = out.filter((r) => priceBehavior.includes(r.priceBehavior));
    if (liquidity) out = out.filter((r) => liquidity.includes(r.liquidity));
    if (momentum) out = out.filter((r) => momentum.includes(r.momentum));
    if (entryCondition) out = out.filter((r) => r.entryCondition && entryCondition.includes(r.entryCondition));

    if (dto.maxStopDistance !== undefined && dto.maxStopDistance !== null) {
      const max = Number(dto.maxStopDistance);
      out = out.filter((r) => r.stopDistancePct <= max);
    }
    if (dto.minRiskReward) {
      const [a, b] = dto.minRiskReward.split(':').map((x) => parseFloat(x.trim()));
      const minRatio = a && b ? b / a : NaN;
      if (!isNaN(minRatio)) out = out.filter((r) => r.riskReward >= minRatio);
    }
    return out;
  }

  // ─── Scanner Header Stats ────────────────────────────────────
  async getStats(dto: RunScanDto = {}) {
    const [{ rows, dataAsOf }, totalSignalsFound] = await Promise.all([
      this.buildUniverse(dto.refresh === '1'),
      this.signalModel.countDocuments({
        status: { $in: ['NEW', 'OPEN', 'Active'] },
        adminStatus: { $nin: ['suspended', 'archived'] },
      }),
    ]);
    const matches = this.applyFilters(rows, dto);
    return {
      message: 'Scanner statistics fetched successfully',
      data: {
        securitiesScanned: rows.length,
        totalUniverseLabel: `${rows.length} US large & mid-cap securities scanned against live market data`,
        matches: matches.length,
        newSinceOpen: matches.filter((r) => r.isNewToday).length,
        lastRun: new Date().toISOString(), // when this scan ran
        dataAsOf: dataAsOf?.toISOString() ?? null, // last trade time behind the prices
        totalSignalsFound,
      },
    };
  }

  // ─── Run Scan ────────────────────────────────────────────────
  async runScan(dto: RunScanDto) {
    const page = Math.max(1, Number(dto.page || 1));
    const limit = Math.min(100, Math.max(1, Number(dto.limit || 10)));

    const { rows, dataAsOf } = await this.buildUniverse(dto.refresh === '1');
    const filtered = this.applyFilters(rows, dto);

    const rank = (order: string[]) => (v: string) => {
      const i = order.indexOf(v);
      return i === -1 ? order.length : i;
    };
    const momRank = rank(['Strong', 'Improving', 'Weak']);
    const num = (v: number | null) => v ?? -Infinity;

    if (dto.sort === 'Price') filtered.sort((a, b) => num(b.price) - num(a.price));
    else if (dto.sort === 'Change') filtered.sort((a, b) => num(b.percentChange) - num(a.percentChange));
    else if (dto.sort === 'Liquidity') filtered.sort((a, b) => b.dollarVolume - a.dollarVolume);
    else filtered.sort((a, b) => momRank(a.momentum) - momRank(b.momentum) || b.ret20 - a.ret20); // Momentum

    const total = filtered.length;
    const paginated = filtered.slice((page - 1) * limit, page * limit);

    return {
      message: 'Stock scan completed successfully',
      meta: createMeta(page, limit, total),
      data: {
        stocks: paginated,
        paginationInfo: createPaginationInfo(page, limit, total),
        filtersApplied: dto,
        lastRun: new Date().toISOString(),
        dataAsOf: dataAsOf?.toISOString() ?? null,
      },
    };
  }

  // ─── Single Stock Detail ─────────────────────────────────────
  async getStockDetail(symbolRaw: string) {
    const symbol = symbolRaw.replace(/[{}\s]/g, '').toUpperCase() || 'NVDA';

    const [quoteRes, chartRes, statsRes, profileRes, newsRes, seriesRes, universeRes, dbRes] = await Promise.allSettled([
      this.marketDataService.getQuote(symbol),
      this.marketDataService.getChart(symbol, '1day', '252'),
      this.marketDataService.getStatistics(symbol),
      this.marketDataService.getProfile(symbol),
      this.marketDataService.getNews(symbol, 5),
      this.marketDataService.getDailySeries([symbol, 'SPY']),
      this.marketDataService.getUniverseQuotes(),
      this.signalModel.find({ symbol }).sort({ createdAt: -1 }).lean(),
    ]);
    const val = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
    const quote: any = (val(quoteRes) as any)?.data ?? null;
    const chart = (val(chartRes) as any)?.data ?? null;
    const stats: any = (val(statsRes) as any)?.data ?? null;
    const profile: any = (val(profileRes) as any)?.data ?? null;
    const news = (val(newsRes) as any)?.data ?? [];
    const series = val(seriesRes) as Map<string, any[]> | null;
    const universe = (val(universeRes) as any[]) ?? [];
    const dbSignals: any[] = (val(dbRes) as any[]) ?? [];

    const candles = series?.get(symbol);
    const spy = series?.get('SPY');
    const advancing = universe.filter((q) => parseFloat(q.percent_change) > 0).length;
    const { regime, score: regimeScore } = marketRegime(spy, universe.length ? (advancing / universe.length) * 100 : 50);
    const a: Analysis | null = candles
      ? analyze(symbol, candles, { price: quote?.price ?? candles[candles.length - 1].close, avgVolume: quote?.avgVolume }, spyReturn20(spy))
      : null;

    const activeSignal =
      dbSignals.find((x) => x.status === 'NEW') ?? dbSignals.find((x) => ['OPEN', 'Active'].includes(x.status)) ?? null;

    const spy20 = parseFloat((spyReturn20(spy) * 100).toFixed(2));
    const money = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : `$${(n / 1e6).toFixed(0)}M`);
    const conditionScores = a
      ? (() => {
          const composite = compositeScore(a.scores, regimeScore);
          const diff = parseFloat((a.ret20 - spy20).toFixed(2));
          return {
            composite,
            compositeLabel: `Composite ${composite} / 100`,
            trend: {
              score: a.scores.trend,
              description: `Close ${a.price > a.sma20 ? 'above' : 'below'} the 20-DMA ($${a.sma20}) and ${a.price > a.sma50 ? 'above' : 'below'} the 50-DMA ($${a.sma50})`,
            },
            momentum: { score: a.scores.momentum, description: `${a.ret5}% over 5 days, ${a.ret20}% over 20 days` },
            relativeStrength: {
              score: a.scores.relativeStrength,
              description: `20-day return ${a.ret20}% vs S&P 500 ${spy20}% (${diff >= 0 ? '+' : ''}${diff} pts)`,
            },
            volatility: { score: a.scores.volatility, description: `ATR is ${a.atrPct}% of price` },
            liquidity: { score: a.scores.liquidity, description: `Average daily dollar volume ${money(a.dollarVolume)}` },
            marketCondition: { score: regimeScore, description: `${regime} regime from the S&P 500 trend and market breadth` },
          };
        })()
      : null;

    const rawMarketCap = quote?.marketCap ?? stats?.marketCap;
    const num = (v: any) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const usd = (v: number | null) => (v === null ? null : `${v < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`);
    const range = (lo: number | null, hi: number | null) => (lo !== null && hi !== null ? `${usd(lo)} – ${usd(hi)}` : null);
    const vol = (v: number | null) => (v === null ? null : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${(v / 1e3).toFixed(0)}K`);
    const avgVol = num(quote?.avgVolume) ?? num(stats?.avgVolume3m);
    const relVol = avgVol && quote?.volume ? (quote.volume / avgVol).toFixed(2) : null;
    const pe = num(stats?.trailingPE ?? quote?.pe);
    const eps = num(stats?.epsDilutedTTM ?? stats?.epsBasicTTM ?? quote?.eps);
    const divYield = num(stats?.dividendYield ?? quote?.dividendYield);
    const keyData = {
      marketCap: rawMarketCap ? fmtMoney(Number(rawMarketCap)) : null,
      volume: vol(num(quote?.volume)) ? `${vol(num(quote?.volume))}${relVol ? ` (${relVol}x avg)` : ''}` : null,
      avgVolume: vol(avgVol),
      dayRange: range(num(quote?.low), num(quote?.high)),
      fiftyTwoWeekRange: range(num(quote?.fiftyTwoWeekLow ?? stats?.fiftyTwoWeekLow), num(quote?.fiftyTwoWeekHigh ?? stats?.fiftyTwoWeekHigh)),
      peRatio: pe !== null && pe > 0 ? pe.toFixed(1) : null,
      eps: eps !== null ? usd(eps) : null,
      dividendYield: divYield !== null && divYield > 0 ? `${(divYield > 1 ? divYield : divYield * 100).toFixed(2)}%` : null,
      beta: num(stats?.beta) !== null ? num(stats?.beta)!.toFixed(2) : null,
      momentum: a?.momentum ?? null,
      liquidity: a?.liquidity ?? null,
      risk: a?.risk ?? null,
      setup: a?.setup ?? null,
      sector: profile?.sector ?? null,
    };

    // Calculated by the scanner from price history — not a published signal.
    const scannerSetup = a
      ? {
          entry: a.entry,
          target: a.target,
          stopLoss: a.stopLoss,
          riskReward: a.riskReward,
          stopDistancePct: a.stopDistancePct,
          setup: a.setup,
        }
      : null;

    const signalHistory = dbSignals.map((x) => ({
      id: x.signalId,
      signal: x.type,
      entry: x.entry ?? null,
      lastExit: x.status === 'CLOSED' ? (x.lastExit ?? null) : (quote?.price ?? x.lastExit ?? null),
      returnPct:
        x.status === 'CLOSED'
          ? (x.returnPct ?? null)
          : quote?.price && x.entry
            ? parseFloat((((quote.price - x.entry) / x.entry) * 100).toFixed(2))
            : null,
      outcome:
        x.status !== 'CLOSED'
          ? 'Open'
          : x.lastExit >= x.target
            ? 'Target reached'
            : x.lastExit <= x.stopLoss
              ? 'Stop loss triggered'
              : 'Closed',
      closedDate: x.closedAt ? new Date(x.closedAt).toISOString() : null,
    }));

    const badge = activeSignal
      ? activeSignal.status === 'NEW' ? 'New Signal' : 'Open Signal'
      : a && a.momentum !== 'Weak' && a.liquidity !== 'Low' && (a.entryCondition || a.priceBehavior === 'Breakout')
        ? 'Candidate'
        : 'Watch';

    const continueFromHere = [
      { label: `Ask AI About ${symbol}`, action: 'ask_ai', target: symbol },
      ...(activeSignal ? [{ label: 'Open Signal Details', action: 'signal_detail', target: activeSignal.signalId }] : []),
      { label: `${symbol} News`, action: 'news', target: symbol },
      { label: 'Back to Scanner', action: 'scanner', target: '/stock-scanner' },
    ];

    return {
      message: 'Stock scanner detail fetched successfully',
      data: {
        symbol,
        companyName: quote?.name ?? profile?.name ?? symbol,
        badge,
        sector: profile?.sector ?? null,
        price: quote?.price ?? null,
        change: quote?.change ?? null,
        percentChange: quote?.percentChange ?? null,
        quoteAvailable: !!quote,
        timestamp: quote?.timestamp ? new Date(quote.timestamp * 1000).toISOString() : null,
        chartLevels: {
          entry: activeSignal?.entry ?? a?.entry ?? null,
          target: activeSignal?.target ?? a?.target ?? null,
          stopLoss: activeSignal?.stopLoss ?? a?.stopLoss ?? null,
        },
        chart,
        conditionScores,
        keyData,
        scannerSetup,
        activeSignal,
        signalHistory,
        relatedNews: news,
        continueFromHere,
      },
    };
  }

  // ─── Presets (Save & Retrieve Custom Scanner Presets) ─────────
  async savePreset(dto: SavePresetDto, userId?: string | Types.ObjectId) {
    if (!userId) throw new ForbiddenException('Sign in to save presets');
    const owner = new Types.ObjectId(userId.toString());
    const name = dto.name.trim().slice(0, 60);
    if (!name) throw new BadRequestException('Preset name is required');

    // Same name for the same user updates the existing preset instead of duplicating it.
    const existing = await this.presetModel.findOne({ userId: owner, name });
    if (!existing && (await this.presetModel.countDocuments({ userId: owner })) >= 25) {
      throw new BadRequestException('You can save up to 25 presets. Delete one first.');
    }
    const preset = await this.presetModel.findOneAndUpdate(
      { userId: owner, name },
      { $set: { filters: dto.filters || {} } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );

    return {
      message: 'Scanner preset saved successfully',
      data: preset,
    };
  }

  async getPresets(userId?: string | Types.ObjectId) {
    if (!userId) return { message: 'Scanner presets fetched successfully', data: [] };
    const filter: Record<string, any> = { userId: new Types.ObjectId(userId.toString()) };

    const presets = await this.presetModel.find(filter).sort({ createdAt: -1 });

    return {
      message: 'Scanner presets fetched successfully',
      data: presets,
    };
  }

  async deletePreset(id: string, userId?: string | Types.ObjectId) {
    if (!userId || !Types.ObjectId.isValid(id)) throw new NotFoundException('Preset not found');
    // Only the owner can delete a preset.
    const deleted = await this.presetModel.findOneAndDelete({
      _id: id,
      userId: new Types.ObjectId(userId.toString()),
    });
    if (!deleted) throw new NotFoundException('Preset not found');

    return {
      message: 'Preset deleted successfully',
      data: { id },
    };
  }
}
