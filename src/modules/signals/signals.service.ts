import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Signal, SignalDocument } from './schemas/signal.schema';
import {
  CreateSignalDto,
  UpdateSignalDto,
  GetSignalsQueryDto,
  GetAdminSignalsQueryDto,
} from './dto/signal.dto';
import { createMeta, createPaginationInfo } from '../../common/utils/pagination.util';
import { MarketDataService } from '../market-data/market-data.service';

const ACTIVE = ['NEW', 'OPEN', 'Active'];
const DAY = 86400000;
const PERIOD_DAYS: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };

/** Return of a position in percent, positive when the trade made money (works for BUY and SELL). */
export function positionReturnPct(type: string, entry: number, price: number): number {
  if (!entry) return 0;
  const raw = ((price - entry) / entry) * 100;
  return parseFloat((type === 'SELL' ? -raw : raw).toFixed(2));
}

/** How far price has travelled from entry toward the target, in percent (negative = against the trade). */
export function progressToTargetPct(entry: number, target: number, price: number): number {
  const dist = target - entry;
  if (!dist) return 0;
  return parseFloat((((price - entry) / dist) * 100).toFixed(2));
}

@Injectable()
export class SignalsService {
  private readonly logger = new Logger(SignalsService.name);

  constructor(
    @InjectModel(Signal.name)
    private readonly signalModel: Model<SignalDocument>,
    private readonly marketDataService: MarketDataService,
  ) {}

  private periodFilter(period?: string): Record<string, any> {
    const days = period ? PERIOD_DAYS[period] : undefined;
    return days ? { openedAt: { $gte: new Date(Date.now() - days * DAY) } } : {};
  }

  /** Only signals members may see (admins can suspend or archive a signal to hide it). */
  private visible(): Record<string, any> {
    return { adminStatus: { $nin: ['suspended', 'archived'] } };
  }

  // ─── Stats (tab counters + track record) ─────────────────────
  // New    = published in the last 24 hours and still active
  // Open   = active for longer than 24 hours
  // Closed = finished (target hit, stop hit, time limit or closed by an admin)
  async getStats(period?: string) {
    const base = { ...this.visible(), ...this.periodFilter(period) };
    const [newCount, openCount, closedCount, closedSignals] = await Promise.all([
      this.signalModel.countDocuments({ ...base, status: 'NEW' }),
      this.signalModel.countDocuments({ ...base, status: { $in: ['OPEN', 'Active'] } }),
      this.signalModel.countDocuments({ ...base, status: 'CLOSED' }),
      this.signalModel.find({ ...base, status: 'CLOSED' }).select('returnPct').lean(),
    ]);

    const returns = closedSignals.map((s: any) => s.returnPct).filter((v: any) => typeof v === 'number');
    const avgReturn = returns.length ? returns.reduce((a: number, b: number) => a + b, 0) / returns.length : null;
    const winRate = returns.length ? (returns.filter((v: number) => v > 0).length / returns.length) * 100 : null;

    return {
      message: 'Signal statistics fetched successfully',
      data: {
        total: newCount + openCount + closedCount,
        counts: { new: newCount, open: openCount, closed: closedCount },
        // null until there is at least one closed signal — never a placeholder number
        performance: {
          avgReturn: avgReturn === null ? null : parseFloat(avgReturn.toFixed(2)),
          winRate: winRate === null ? null : parseFloat(winRate.toFixed(1)),
          totalClosed: returns.length,
        },
      },
    };
  }

  // ─── List Signals (cards & table) ────────────────────────────
  async getSignals(query: GetSignalsQueryDto) {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 10)));
    const filter: Record<string, any> = { ...this.visible(), ...this.periodFilter(query.period) };

    if (query.status && query.status.toLowerCase() !== 'all') {
      const s = query.status.toUpperCase();
      filter.status = s === 'OPEN' || s === 'ACTIVE' ? { $in: ['OPEN', 'Active'] } : s;
    }
    if (query.type && query.type.toLowerCase() !== 'all') filter.type = query.type.toUpperCase();
    if (query.assetType && query.assetType.toLowerCase() !== 'all') filter.assetType = query.assetType;
    if (query.symbol && query.symbol.trim()) filter.symbol = query.symbol.trim().toUpperCase();

    const sortDir = query.sort === 'oldest' ? 1 : -1;

    const [total, signals] = await Promise.all([
      this.signalModel.countDocuments(filter),
      this.signalModel
        .find(filter)
        .sort({ openedAt: sortDir, createdAt: sortDir })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    // One batched live-quote request for every active signal on the page.
    const activeSymbols = signals.filter((s: any) => s.status !== 'CLOSED').map((s: any) => s.symbol);
    const quotes = activeSymbols.length ? await this.marketDataService.getBatchQuotes(activeSymbols) : new Map<string, any>();

    const enriched = signals.map((signal: any) => {
      if (signal.status === 'CLOSED') {
        return {
          ...signal,
          currentPrice: signal.lastExit ?? null,
          progressToTarget: progressToTargetPct(signal.entry, signal.target, signal.lastExit ?? signal.entry),
        };
      }
      const live = quotes.get(String(signal.symbol).toUpperCase())?.price;
      // No live quote -> report no live numbers rather than inventing any.
      const price: number | null = typeof live === 'number' ? live : null;
      return {
        ...signal,
        currentPrice: price,
        lastExit: price,
        progressToTarget: price === null ? null : progressToTargetPct(signal.entry, signal.target, price),
        returnPct: price === null ? null : positionReturnPct(signal.type, signal.entry, price),
      };
    });

    return {
      message: 'Signals fetched successfully',
      meta: createMeta(page, limit, total),
      data: {
        signals: enriched,
        paginationInfo: createPaginationInfo(page, limit, total),
      },
    };
  }

  // ─── Single signal detail ────────────────────────────────────
  async getSignalById(id: string) {
    const query = Types.ObjectId.isValid(id) ? { _id: id } : { signalId: id.toUpperCase() };
    const signal: any = await this.signalModel.findOne({ ...query, ...this.visible() }).lean();
    if (!signal) throw new NotFoundException('Signal not found');

    const [quoteRes, chartRes, newsRes, statsRes, profileRes, relatedRes] = await Promise.allSettled([
      this.marketDataService.getQuote(signal.symbol),
      this.marketDataService.getChart(signal.symbol, '1day', '300'),
      this.marketDataService.getNews(signal.symbol, 4),
      this.marketDataService.getStatistics(signal.symbol),
      this.marketDataService.getProfile(signal.symbol),
      this.marketDataService.getRelatedStocks(signal.symbol, 4),
    ]);
    const ok = <T,>(r: PromiseSettledResult<T>): any => (r.status === 'fulfilled' ? (r.value as any) : null);

    const liveQuote = ok(quoteRes)?.data ?? null;
    const chart = ok(chartRes)?.data ?? null;
    const news = ok(newsRes)?.data ?? [];
    const stats = ok(statsRes)?.data ?? null;
    const profile = ok(profileRes)?.data ?? null;
    const relatedStocks = ok(relatedRes) ?? [];

    const closed = signal.status === 'CLOSED';
    const livePrice: number | null = typeof liveQuote?.price === 'number' && liveQuote.price > 0 ? liveQuote.price : null;
    const currentPrice = closed ? (signal.lastExit ?? null) : livePrice;

    // Year-to-date change: last close of the previous year -> current price.
    let ytdChangePct: number | null = null;
    const candles: any[] = chart?.candles ?? [];
    if (candles.length && livePrice) {
      const yearStart = `${new Date().getFullYear()}-01-01`;
      const prior = [...candles].filter((c) => String(c.datetime) < yearStart).sort((a, b) => a.datetime.localeCompare(b.datetime)).pop();
      if (prior?.close) ytdChangePct = parseFloat((((livePrice - prior.close) / prior.close) * 100).toFixed(2));
    }

    return {
      message: 'Signal detail fetched successfully',
      data: {
        ...signal,
        currentPrice,
        lastExit: closed ? signal.lastExit : currentPrice,
        progressToTarget: currentPrice === null ? null : progressToTargetPct(signal.entry, signal.target, currentPrice),
        returnPct: closed ? signal.returnPct : currentPrice === null ? null : positionReturnPct(signal.type, signal.entry, currentPrice),
        quote: liveQuote,
        ytdChangePct,
        chart,
        news,
        keyInformation: stats,
        profile,
        relatedStocks,
      },
    };
  }

  // ─── Signal ids ──────────────────────────────────────────────
  /** Next PB-xxxx id: one above the highest id ever used (never reused after a delete). */
  async nextSignalId(): Promise<string> {
    const rows = await this.signalModel.find({}, { signalId: 1 }).lean();
    const max = rows.reduce((m, r: any) => {
      const n = parseInt(String(r.signalId ?? '').replace(/\D/g, ''), 10);
      return Number.isFinite(n) && n > m ? n : m;
    }, 2499);
    return `PB-${max + 1}`;
  }

  // ─── Admin: create signal (published by hand) ────────────────
  async createSignal(dto: CreateSignalDto, adminId?: string | Types.ObjectId) {
    const { entry, target, stopLoss } = dto;
    if (dto.type === 'BUY' ? !(stopLoss < entry && target > entry) : !(stopLoss > entry && target < entry)) {
      throw new BadRequestException(
        dto.type === 'BUY' ? 'For a BUY, stop loss must be below entry and target above it' : 'For a SELL, stop loss must be above entry and target below it',
      );
    }
    const now = new Date();
    const signalId = await this.nextSignalId();

    const signal = await this.signalModel.create({
      ...dto,
      signalId,
      symbol: dto.symbol.toUpperCase(),
      riskReward: dto.riskReward ?? this.calcRR(entry, target, stopLoss),
      direction: dto.type === 'BUY' ? 'Long' : 'Short',
      status: 'NEW',
      source: 'Admin',
      assetType: dto.assetType || 'Stock',
      // Only what the admin wrote — no invented rationale or condition text.
      timeline:
        dto.timeline && dto.timeline.length > 0
          ? dto.timeline
          : [
              { stage: 'Signal published', description: 'Published by the research team.', date: now },
              { stage: 'Entry reference set', description: `Reference price $${entry}. Not a guaranteed fill.`, date: now },
              { stage: 'Position tracking active', description: `Stop $${stopLoss} · Target $${target}. Closes automatically when either is reached.`, date: now },
            ],
      openedAt: now,
      createdBy: adminId ? new Types.ObjectId(adminId.toString()) : undefined,
    });

    return { message: 'Signal created successfully', data: signal };
  }

  // ─── Admin: update signal ────────────────────────────────────
  async updateSignal(id: string, dto: UpdateSignalDto) {
    const query = Types.ObjectId.isValid(id) ? { _id: id } : { signalId: id.toUpperCase() };
    const updates: Record<string, any> = { ...dto };

    if (dto.status === 'CLOSED') {
      const existing: any = await this.signalModel.findOne(query);
      if (existing && existing.status !== 'CLOSED') {
        const exit = dto.lastExit ?? (await this.marketDataService.getBatchQuotes([existing.symbol])).get(existing.symbol)?.price ?? existing.lastExit;
        updates.closedAt = new Date();
        updates.closeReason = 'manual';
        if (typeof exit === 'number') {
          updates.lastExit = exit;
          updates.returnPct = positionReturnPct(existing.type, existing.entry, exit);
        }
        updates.$push = {
          timeline: {
            stage: 'Signal closed',
            description: typeof exit === 'number' ? `Closed by the research team at $${exit.toFixed(2)} · return ${updates.returnPct >= 0 ? '+' : ''}${updates.returnPct}%` : 'Closed by the research team.',
            date: new Date(),
          },
        };
      }
    }

    const signal = await this.signalModel.findOneAndUpdate(query, updates, { new: true });
    if (!signal) throw new NotFoundException('Signal not found');
    return { message: 'Signal updated successfully', data: signal };
  }

  // ─── Admin: delete signal ────────────────────────────────────
  async deleteSignal(id: string) {
    const query = Types.ObjectId.isValid(id) ? { _id: id } : { signalId: id.toUpperCase() };
    const deleted = await this.signalModel.findOneAndDelete(query);
    if (!deleted) throw new NotFoundException('Signal not found');
    return { message: 'Signal deleted successfully', data: { id } };
  }

  // ─── ADMIN SIGNALS DASHBOARD ─────────────────────────────────

  async getAdminStats(): Promise<any> {
    const [activeCount, closed] = await Promise.all([
      this.signalModel.countDocuments({ adminStatus: 'active', status: { $in: ACTIVE } }),
      this.signalModel.find({ status: 'CLOSED' }).select('returnPct closeReason entry target stopLoss type').lean(),
    ]);
    const targetHits = closed.filter((s: any) => s.closeReason === 'target').length;
    const targetReached = closed.length ? (targetHits / closed.length) * 100 : null;
    const rrs = closed
      .map((s: any) => (s.entry && s.stopLoss ? Math.abs(s.target - s.entry) / Math.abs(s.entry - s.stopLoss) : NaN))
      .filter((v) => Number.isFinite(v));
    const avgRR = rrs.length ? rrs.reduce((a, b) => a + b, 0) / rrs.length : null;

    return {
      message: 'Admin signals statistics fetched successfully',
      data: {
        activeSignals: activeCount,
        activeSignalsFormatted: `${activeCount}`,
        targetReached: targetReached === null ? '—' : `${targetReached.toFixed(1)}%`,
        reward: avgRR === null ? '—' : `1 : ${avgRR.toFixed(1)}`,
      },
    };
  }

  async getAdminSignals(query: GetAdminSignalsQueryDto): Promise<any> {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.max(1, Number(query.limit || 9));
    const tab = (query.tab || 'all').toLowerCase();
    const status = query.status?.toLowerCase();
    const search = query.search?.trim();

    const filter: any = {};
    if (tab === 'archived') filter.adminStatus = 'archived';
    else if (tab === 'performance') filter.status = 'CLOSED';
    else if (status) filter.adminStatus = status;

    if (search) {
      const term = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { symbol: { $regex: term, $options: 'i' } },
        { companyName: { $regex: term, $options: 'i' } },
        { signalId: { $regex: term, $options: 'i' } },
      ];
    }

    const [total, rawSignals, stats] = await Promise.all([
      this.signalModel.countDocuments(filter),
      this.signalModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.getAdminStats(),
    ]);
    const skip = (page - 1) * limit;

    const signals = rawSignals.map((s: any) => ({
      _id: s._id,
      signalId: s.signalId,
      ticker: s.symbol,
      company: s.companyName || s.symbol,
      direction: s.direction || (s.type === 'BUY' ? 'Long' : 'Short'),
      entry: typeof s.entry === 'number' ? `$${s.entry.toFixed(2)}` : '—',
      target: typeof s.target === 'number' ? `$${s.target.toFixed(2)}` : '—',
      status: s.adminStatus === 'suspended' ? 'Suspended' : 'Active',
      statusBadge: s.adminStatus === 'suspended' ? 'Suspended' : 'Active',
      performance: typeof s.returnPct === 'number' ? `${s.returnPct >= 0 ? '+' : ''}${s.returnPct.toFixed(1)}%` : '—',
      source: s.source || 'Signal engine',
      createdAt: s.createdAt,
    }));

    const from = total > 0 ? skip + 1 : 0;
    const to = Math.min(skip + limit, total);

    return {
      message: 'Admin signals fetched successfully',
      meta: createMeta(page, limit, total),
      data: {
        signals,
        paginationInfo: { from, to, total, label: `Showing ${from} to ${to} of ${total} results` },
        stats: {
          activeSignals: stats.data.activeSignalsFormatted,
          targetReached: stats.data.targetReached,
          reward: stats.data.reward,
        },
      },
    };
  }

  async updateAdminSignalStatus(id: string, status: string): Promise<any> {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Valid signal ID is required');
    const updated = await this.signalModel.findByIdAndUpdate(
      new Types.ObjectId(id),
      { $set: { adminStatus: status.toLowerCase() } },
      { new: true },
    );
    if (!updated) throw new NotFoundException(`Signal ${id} not found`);
    return { message: `Signal status updated to ${status}`, data: updated };
  }

  // ─── Helpers ─────────────────────────────────────────────────

  private calcRR(entry: number, target: number, stop: number): string {
    const risk = Math.abs(entry - stop);
    const reward = Math.abs(target - entry);
    if (risk === 0) return '—';
    return `1 : ${(reward / risk).toFixed(2)}`;
  }
}
