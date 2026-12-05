import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MarketDataService } from '../market-data/market-data.service';
import { SignalsService, positionReturnPct } from '../signals/signals.service';
import { Signal, SignalDocument } from '../signals/schemas/signal.schema';
import { StockScannerService } from './stock-scanner.service';
import type { Analysis } from './scanner-engine';

// ─────────────────────────────────────────────────────────────────────────────
// SIGNAL ENGINE
//
// The stock scanner *discovers*: it scores ~400 stocks on demand and shows every candidate.
// The signal engine *publishes and tracks*: only a stock that clears ALL of the rules below
// becomes a signal, with a fixed entry / stop / target and a permanent outcome record.
//
// Publishing rules (long-side, every number comes from live Twelve Data prices):
//   1. Market regime is not Risk-Off
//   2. Momentum is Strong, liquidity is High (>= $1B daily dollar volume), risk is not High
//   3. A fresh trigger today: breakout, level reclaim, retest hold or gap hold
//   4. Composite score of the six condition families >= MIN_COMPOSITE
//   5. Risk/reward >= MIN_RR and the stop is no more than MAX_STOP_PCT below entry
//   6. Not already in an active signal, and not closed in the last COOLDOWN_DAYS days
//   Limits: MAX_PER_RUN per run, MAX_PER_DAY per rolling 24h, MAX_ACTIVE open at once.
//
// Tracking rules: a signal closes when price reaches the stop (checked first if both are touched
// on one day) or the target, or after MAX_SESSIONS trading sessions. Return is measured from the
// published entry to the exit price. A signal stays "New" for its first 24 hours, then "Open".
// ─────────────────────────────────────────────────────────────────────────────
const MIN_COMPOSITE = 70;
const MIN_RR = 1.5;
const MAX_STOP_PCT = 8;
const MAX_PER_RUN = 3;
const MAX_PER_DAY = 5;
const MAX_ACTIVE = 12;
const COOLDOWN_DAYS = 10;
const MAX_SESSIONS = 20;
const NEW_FOR_MS = 24 * 3600 * 1000;

const ACTIVE = ['NEW', 'OPEN', 'Active'];
const etDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const money = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : `$${(n / 1e6).toFixed(0)}M`);
const signed = (n: number) => `${n >= 0 ? '+' : ''}${n}`;

@Injectable()
export class SignalEngineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SignalEngineService.name);
  private timers: NodeJS.Timeout[] = [];
  private busy = false;

  constructor(
    @InjectModel(Signal.name) private readonly signalModel: Model<SignalDocument>,
    private readonly marketData: MarketDataService,
    private readonly scanner: StockScannerService,
    private readonly signals: SignalsService,
  ) {}

  onModuleInit() {
    if (process.env.SIGNAL_ENGINE_ENABLED === 'false') {
      this.logger.log('Signal engine disabled (SIGNAL_ENGINE_ENABLED=false)');
      return;
    }
    // First cycle shortly after start-up, then track every 10 min and publish every 30 min.
    this.timers.push(setTimeout(() => void this.cycle(true), 45_000));
    let ticks = 0;
    this.timers.push(setInterval(() => void this.cycle(++ticks % 3 === 0), 10 * 60_000));
  }

  onModuleDestroy() {
    this.timers.forEach((t) => clearTimeout(t));
  }

  private async cycle(publish: boolean) {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.track();
      if (publish) await this.publish();
    } catch (e) {
      this.logger.warn(`Signal engine cycle failed: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Manual run (admin endpoint). `dryRun` reports what would be published without writing anything. */
  async run(dryRun = false) {
    if (this.busy) return { busy: true };
    this.busy = true;
    try {
      const tracked = dryRun ? null : await this.track();
      const published = await this.publish(dryRun);
      return { dryRun, tracked, published };
    } finally {
      this.busy = false;
    }
  }

  // ─── Publish ─────────────────────────────────────────────────
  async publish(dryRun = false) {
    const snap = await this.scanner.getEngineSnapshot();
    const funnel: Record<string, number> = { scanned: snap.scanned };

    if (snap.regime === 'Risk-Off') return { regime: snap.regime, funnel, signals: [] as any[] };

    const now = Date.now();
    const [active, recent, last24h] = await Promise.all([
      this.signalModel.find({ status: { $in: ACTIVE } }).select('symbol source').lean(),
      this.signalModel
        .find({ status: 'CLOSED', closedAt: { $gte: new Date(now - COOLDOWN_DAYS * 86400000) } })
        .select('symbol')
        .lean(),
      this.signalModel.countDocuments({ source: 'Signal engine', openedAt: { $gte: new Date(now - NEW_FOR_MS) } }),
    ]);
    const blocked = new Set([...active, ...recent].map((s: any) => String(s.symbol).toUpperCase()));
    const activeEngine = active.filter((s: any) => s.source === 'Signal engine').length;
    const room = Math.min(MAX_PER_RUN, MAX_PER_DAY - last24h, MAX_ACTIVE - activeEngine);
    if (room <= 0) return { regime: snap.regime, funnel: { ...funnel, roomLeft: 0 }, signals: [] as any[] };

    const fresh = (lastBar: string) => now - new Date(`${lastBar}T21:00:00Z`).getTime() < 6 * 86400000;
    const stage = (name: string, list: typeof snap.items) => ((funnel[name] = list.length), list);

    let list = snap.items;
    list = stage('strongLiquidLowRisk', list.filter((x) => x.a.momentum === 'Strong' && x.a.liquidity === 'High' && x.a.risk !== 'High'));
    list = stage('freshTrigger', list.filter((x) => (x.a.entryCondition !== null || x.a.priceBehavior === 'Breakout') && x.a.isNewToday));
    list = stage('composite>=' + MIN_COMPOSITE, list.filter((x) => x.composite >= MIN_COMPOSITE));
    list = stage(
      'riskReward',
      list.filter((x) => x.a.riskReward >= MIN_RR && x.a.stopDistancePct <= MAX_STOP_PCT && x.a.stopLoss < x.a.entry && x.a.target > x.a.entry),
    );
    list = stage('notBlocked', list.filter((x) => !blocked.has(x.a.symbol) && fresh(x.lastBar)));
    list.sort((a, b) => b.composite - a.composite);

    const picked = list.slice(0, room);
    const out: any[] = [];
    for (const x of picked) {
      const doc = this.buildSignal(x, snap);
      if (dryRun) {
        out.push({ symbol: doc.symbol, entry: doc.entry, target: doc.target, stopLoss: doc.stopLoss, riskReward: doc.riskReward, composite: doc.compositeScore, setup: doc.setup });
        continue;
      }
      const signalId = await this.signals.nextSignalId();
      const created = await this.signalModel.create({ ...doc, signalId });
      this.logger.log(`Published ${signalId} ${doc.symbol} entry ${doc.entry} target ${doc.target} stop ${doc.stopLoss}`);
      out.push({ signalId, symbol: created.symbol, entry: created.entry, target: created.target, stopLoss: created.stopLoss });
    }
    return { regime: snap.regime, funnel, signals: out };
  }

  private buildSignal(
    x: { a: Analysis; name: string; relVolume: number | null; composite: number },
    snap: { regime: string; regimeScore: number; spy20: number },
  ) {
    const { a } = x;
    const now = new Date();
    const diff = parseFloat((a.ret20 - snap.spy20).toFixed(2));
    const vol = x.relVolume ? ` on ${x.relVolume}x average volume` : '';
    const trigger =
      a.entryCondition === 'Retest hold'
        ? 'Broke above a 30-day resistance and the retest is holding'
        : a.entryCondition === 'Level reclaim'
          ? 'Closed back above its 20- or 50-day average'
          : a.entryCondition === 'Gap hold'
            ? `Gapped up at the open and held the gains${vol}`
            : `Close at or above the prior 20-day high${vol}`;
    const tech = a.entryCondition === 'Retest hold' || a.entryCondition === 'Level reclaim' ? `${trigger}${vol}` : trigger;
    const rr = `1 : ${a.riskReward.toFixed(2)}`;

    return {
      type: 'BUY',
      direction: 'Long',
      source: 'Signal engine',
      assetType: 'Stock',
      symbol: a.symbol,
      companyName: x.name,
      entry: a.entry,
      target: a.target,
      stopLoss: a.stopLoss,
      riskReward: rr,
      status: 'NEW',
      confidence: x.composite >= 80 ? 'High' : 'Moderate',
      compositeScore: x.composite,
      typicalHold: `Up to ${MAX_SESSIONS} sessions`,
      setup: a.setup,
      marketCondition: snap.regime,
      priceBehavior: a.priceBehavior,
      momentum: a.momentum,
      liquidity: a.liquidity,
      risk: a.risk,
      rationaleTitle: `${a.setup} with ${a.momentum.toLowerCase()} momentum and a fresh trigger today.`,
      signalRationale:
        `${a.symbol} ${a.entryCondition ? `shows a ${a.entryCondition.toLowerCase()}` : 'is breaking out'} with the close above its 20-day ($${a.sma20}) and 50-day ($${a.sma50}) averages. ` +
        `It is up ${a.ret20}% over 20 days against ${snap.spy20}% for the S&P 500, ATR is ${a.atrPct}% of price and average daily dollar volume is ${money(a.dollarVolume)}. ` +
        `Stop is ${a.stopDistancePct}% below entry; risk to reward ${rr}.`,
      conditionDetails: {
        marketConditionAtPublication: `${snap.regime} · score ${snap.regimeScore}`,
        momentum: `${signed(a.ret5)}% over 5 days, ${signed(a.ret20)}% over 20 days`,
        technicalConfirmation: tech,
        relativeStrength: `20-day return ${a.ret20}% vs S&P 500 ${snap.spy20}% (${signed(diff)} pts)`,
        volatilityRegime: `${a.risk} · ATR ${a.atrPct}% of price`,
        liquidity: `Average daily dollar volume ${money(a.dollarVolume)}`,
      },
      timeline: [
        { stage: 'Signal generated', description: `All condition families cleared threshold. Composite score ${x.composite}.`, date: now },
        { stage: 'Entry reference set', description: `Reference price $${a.entry} (last traded price at publication). Not a guaranteed fill.`, date: now },
        {
          stage: 'Position tracking active',
          description: `Stop $${a.stopLoss} · Target $${a.target}. Closes automatically at either level or after ${MAX_SESSIONS} sessions.`,
          date: now,
        },
      ],
      openedAt: now,
    };
  }

  // ─── Track ───────────────────────────────────────────────────
  async track() {
    // New -> Open after 24 hours
    await this.signalModel.updateMany(
      { status: 'NEW', openedAt: { $lt: new Date(Date.now() - NEW_FOR_MS) } },
      { $set: { status: 'OPEN' } },
    );

    const active: any[] = await this.signalModel.find({ status: { $in: ACTIVE }, adminStatus: 'active' }).lean();
    if (!active.length) return { checked: 0, closed: [] as any[] };

    const symbols = [...new Set(active.map((s) => String(s.symbol).toUpperCase()))];
    const [quotes, series] = await Promise.all([this.marketData.getBatchQuotes(symbols), this.marketData.getDailySeries(symbols)]);

    const closed: any[] = [];
    for (const sg of active) {
      const sym = String(sg.symbol).toUpperCase();
      const res = this.evaluate(sg, series.get(sym) ?? [], quotes.get(sym)?.price ?? null);
      if (!res) continue;
      const ret = positionReturnPct(sg.type, sg.entry, res.exit);
      const text =
        res.reason === 'target'
          ? `Target reached at $${res.exit.toFixed(2)}`
          : res.reason === 'stop'
            ? `Stop loss triggered at $${res.exit.toFixed(2)}`
            : `Time limit reached (${MAX_SESSIONS} sessions) at $${res.exit.toFixed(2)}`;
      const upd = await this.signalModel.updateOne(
        { _id: sg._id, status: { $in: ACTIVE } },
        {
          $set: { status: 'CLOSED', closedAt: res.at, lastExit: parseFloat(res.exit.toFixed(2)), returnPct: ret, closeReason: res.reason },
          $push: { timeline: { stage: 'Signal closed', description: `${text} · return ${signed(ret)}%`, date: res.at } },
        },
      );
      if (upd.modifiedCount) {
        this.logger.log(`Closed ${sg.signalId} ${sym}: ${res.reason} at ${res.exit.toFixed(2)} (${signed(ret)}%)`);
        closed.push({ signalId: sg.signalId, symbol: sym, reason: res.reason, exit: res.exit, returnPct: ret });
      }
    }
    return { checked: active.length, closed };
  }

  /**
   * Did this signal reach its stop, target or time limit? Uses every daily candle after the entry
   * day (so the entry day's pre-entry moves never count) plus the live price.
   */
  private evaluate(sg: any, candles: any[], live: number | null): { reason: 'target' | 'stop' | 'expired'; exit: number; at: Date } | null {
    const long = sg.type !== 'SELL';
    const openedET = etDate(new Date(sg.openedAt));
    const today = etDate(new Date());
    const when = (day: string) => {
      if (day >= today) return new Date();
      const t = new Date(`${day}T21:00:00Z`);
      return t > new Date(sg.openedAt) ? t : new Date();
    };
    const hitStop = (lo: number, hi: number) => (long ? lo <= sg.stopLoss : hi >= sg.stopLoss);
    const hitTarget = (lo: number, hi: number) => (long ? hi >= sg.target : lo <= sg.target);

    let sessions = 0;
    for (const c of candles) {
      const day = String(c.datetime).slice(0, 10);
      if (day <= openedET) continue;
      sessions++;
      if (hitStop(c.low, c.high)) {
        const gapped = long ? c.open <= sg.stopLoss : c.open >= sg.stopLoss;
        return { reason: 'stop', exit: gapped ? c.open : sg.stopLoss, at: when(day) };
      }
      if (hitTarget(c.low, c.high)) {
        const gapped = long ? c.open >= sg.target : c.open <= sg.target;
        return { reason: 'target', exit: gapped ? c.open : sg.target, at: when(day) };
      }
      if (sessions >= MAX_SESSIONS) return { reason: 'expired', exit: c.close, at: when(day) };
    }
    if (live !== null) {
      if (hitStop(live, live)) return { reason: 'stop', exit: live, at: new Date() };
      if (hitTarget(live, live)) return { reason: 'target', exit: live, at: new Date() };
    }
    return null;
  }
}
