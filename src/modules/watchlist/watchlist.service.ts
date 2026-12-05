import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { WatchlistItem, WatchlistItemDocument } from './schemas/watchlist-item.schema';
import { AddWatchlistDto, GetWatchlistQueryDto, SearchUniverseQueryDto } from './dto/watchlist.dto';
import { MarketDataService } from '../market-data/market-data.service';
import { StockScannerService } from '../stock-scanner/stock-scanner.service';
import {
  createMeta,
  createPaginationInfo,
} from '../../common/utils/pagination.util';

/** Maximum tickers per user (each one costs a live-quote credit on every refresh). */
export const MAX_WATCHLIST_TICKERS = 100;
/** A stock counts as a "mover" when it is up or down at least this much today. */
const MOVER_THRESHOLD_PCT = 2;

const pctString = (n: number | null) => (n === null ? null : `${n >= 0 ? '+' : ''}${n.toFixed(2)}%`);
const volString = (v: number | null) =>
  v === null ? null : v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : `${(v / 1e3).toFixed(0)} K`;

@Injectable()
export class WatchlistService {
  private readonly logger = new Logger(WatchlistService.name);

  constructor(
    @InjectModel(WatchlistItem.name)
    private readonly watchlistModel: Model<WatchlistItemDocument>,
    private readonly marketDataService: MarketDataService,
    private readonly scanner: StockScannerService,
  ) {}

  private uid(userId: string | Types.ObjectId | undefined) {
    if (!userId || !Types.ObjectId.isValid(userId.toString())) {
      throw new BadRequestException('Sign in to use your watchlist');
    }
    return new Types.ObjectId(userId.toString());
  }

  // ─── Enriched rows: live quote + 30-day history + scanner classification ──
  private async buildItems(userId: Types.ObjectId) {
    const dbItems = await this.watchlistModel.find({ userId }).sort({ createdAt: -1 }).lean();
    const symbols = dbItems.map((i) => i.symbol);
    const { rows, dataAsOf } = await this.scanner.analyzeSymbols(symbols);

    const items = dbItems.map((db) => {
      const r: any = rows.get(db.symbol);
      const pct: number | null = r && Number.isFinite(r.percentChange) ? r.percentChange : null;
      return {
        ticker: db.symbol,
        companyName: r?.companyName ?? db.companyName ?? db.symbol,
        price: r?.price != null ? `$${r.price.toFixed(2)}` : null,
        numericPrice: r?.price ?? null,
        dailyChange: pctString(pct),
        percentChange: pct,
        isPositive: pct === null ? null : pct >= 0,
        sparkline: r?.sparkline ?? null,
        volume: volString(r?.volume ?? null),
        momentum: r?.momentum ?? null, // Strong / Improving / Weak
        marketCondition: r?.marketCondition ?? null, // market-wide Risk-On / Neutral / Risk-Off
        signalSetup: r?.signalSetup ?? null, // New Signal / Open Signal / Candidate / Watch
        activeSignalId: r?.activeSignalId ?? null,
        addedAt: (db as any).createdAt ?? db.addedAt,
      };
    });
    return { items, dataAsOf };
  }

  private summarise(items: any[]) {
    const withPct = items.filter((i) => i.percentChange !== null);
    const avg = withPct.length ? withPct.reduce((s, i) => s + i.percentChange, 0) / withPct.length : null;
    return {
      tickersTracked: items.length,
      withOpenSignals: items.filter((i) => i.activeSignalId).length,
      upToday: withPct.filter((i) => i.percentChange > 0).length,
      downToday: withPct.filter((i) => i.percentChange < 0).length,
      averageMove: pctString(avg),
    };
  }

  private limitInfo(count: number, dataAsOf: Date | null) {
    const when = dataAsOf
      ? ` · prices as of ${dataAsOf.toLocaleString('en-US', {
          timeZone: 'America/New_York',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })} ET`
      : '';
    return `${count} of ${MAX_WATCHLIST_TICKERS} tickers${when}`;
  }

  // ─── Header statistics cards ─────────────────────────────────
  async getStats(userId?: string | Types.ObjectId) {
    const { items, dataAsOf } = await this.buildItems(this.uid(userId));
    return {
      message: 'Watchlist statistics fetched successfully',
      data: {
        ...this.summarise(items),
        limitInfo: this.limitInfo(items.length, dataAsOf),
        dataAsOf: dataAsOf?.toISOString() ?? null,
      },
    };
  }

  // ─── Watchlist table ─────────────────────────────────────────
  async getWatchlist(userId?: string | Types.ObjectId, query?: GetWatchlistQueryDto) {
    const page = Math.max(1, Number(query?.page || 1));
    const limit = Math.min(1000, Math.max(1, Number(query?.limit || 10)));
    const tab = query?.tab || 'all';
    const search = query?.search?.trim().toUpperCase() || '';

    const { items: all, dataAsOf } = await this.buildItems(this.uid(userId));
    let items = all;

    if (tab === 'with_signal') {
      // Stocks that have a published PureBullion signal (new or open).
      items = items.filter((i) => i.activeSignalId);
    } else if (tab === 'movers') {
      // Stocks up or down 2%+ today, biggest move first.
      items = items
        .filter((i) => i.percentChange !== null && Math.abs(i.percentChange) >= MOVER_THRESHOLD_PCT)
        .sort((a, b) => Math.abs(b.percentChange!) - Math.abs(a.percentChange!));
    }

    if (search) {
      items = items.filter((i) => i.ticker.includes(search) || i.companyName.toUpperCase().includes(search));
    }

    const total = items.length;
    const paginated = items.slice((page - 1) * limit, page * limit);

    return {
      message: 'Watchlist fetched successfully',
      meta: createMeta(page, limit, total),
      data: {
        watchlist: paginated,
        paginationInfo: createPaginationInfo(page, limit, total),
        // Summary always describes the whole watchlist, not the current tab.
        stats: { ...this.summarise(all), limitInfo: this.limitInfo(all.length, dataAsOf) },
        dataAsOf: dataAsOf?.toISOString() ?? null,
      },
    };
  }

  // ─── Add ─────────────────────────────────────────────────────
  async addTicker(userId: string | Types.ObjectId | undefined, dto: AddWatchlistDto) {
    const uid = this.uid(userId);
    const symbol = dto.symbol.replace(/[{}\s]/g, '').toUpperCase();
    if (!/^[A-Z][A-Z.-]{0,9}$/.test(symbol)) throw new BadRequestException('A valid stock ticker is required');

    if (await this.watchlistModel.findOne({ userId: uid, symbol })) {
      throw new ConflictException(`${symbol} is already in your watchlist`);
    }
    if ((await this.watchlistModel.countDocuments({ userId: uid })) >= MAX_WATCHLIST_TICKERS) {
      throw new BadRequestException(`Your watchlist is full (${MAX_WATCHLIST_TICKERS} tickers). Remove one first.`);
    }

    // Only real, quotable US securities can be added.
    const quotes = await this.marketDataService.getBatchQuotes([symbol]);
    const quote = quotes.get(symbol);
    if (!quote) throw new NotFoundException(`${symbol} was not found as a US-listed stock or ETF`);

    const item = await this.watchlistModel.create({
      userId: uid,
      symbol,
      companyName: quote.name || dto.companyName || symbol,
      notes: dto.notes,
      addedAt: new Date(),
    });

    return { message: `${symbol} added to your watchlist`, data: item };
  }

  // ─── Remove ──────────────────────────────────────────────────
  async removeTicker(userId: string | Types.ObjectId | undefined, symbolOrId: string) {
    const uid = this.uid(userId);
    const isId = Types.ObjectId.isValid(symbolOrId) && symbolOrId.length === 24;
    const query = isId
      ? { _id: new Types.ObjectId(symbolOrId), userId: uid }
      : { symbol: symbolOrId.toUpperCase(), userId: uid };

    const deleted = await this.watchlistModel.findOneAndDelete(query);
    if (!deleted) throw new NotFoundException(`Ticker ${symbolOrId} not found in your watchlist`);

    return {
      message: `${symbolOrId.toUpperCase()} removed from your watchlist`,
      data: { symbol: symbolOrId.toUpperCase() },
    };
  }

  // ─── Add-ticker modal: suggestions ───────────────────────────
  // Published signals first, then the strongest live scanner candidates you aren't watching yet.
  async getSuggestions(userId?: string | Types.ObjectId) {
    const uid = this.uid(userId);
    const watched = new Set((await this.watchlistModel.find({ userId: uid }).select('symbol').lean()).map((i) => i.symbol));
    const rows = await this.scanner.getSuggestionRows(watched, 8);

    return {
      message: 'Scanner match suggestions fetched successfully',
      data: rows.map((r) => ({
        symbol: r.ticker,
        name: r.companyName,
        change: pctString(r.percentChange),
        isPositive: r.percentChange === null ? null : r.percentChange >= 0,
        reason: r.signalId ? (r.signalSetup === 'New Signal' ? 'New signal' : 'Open signal') : 'Scanner candidate',
        isAdded: false,
      })),
    };
  }

  // ─── Add-ticker modal: search any US stock ───────────────────
  async searchUniverse(dto: SearchUniverseQueryDto, userId?: string | Types.ObjectId) {
    const q = dto.q?.trim() ?? '';
    if (!q) return { message: 'Covered universe results', data: [] };

    const uid = this.uid(userId);
    const watched = new Set((await this.watchlistModel.find({ userId: uid }).select('symbol').lean()).map((i) => i.symbol));

    // 1) the live scanner universe (instant, already quoted)  2) any US stock via symbol search
    const upper = q.toUpperCase();
    const local = (await this.marketDataService.getUniverseQuotes())
      .filter((u) => String(u.symbol).startsWith(upper) || String(u.name ?? '').toUpperCase().includes(upper))
      .slice(0, 8)
      .map((u) => ({ symbol: u.symbol as string, name: (u.name ?? u.symbol) as string }));
    const remote = (await this.marketDataService.searchSymbols(q)).map((x) => ({ symbol: x.symbol, name: x.name }));

    const merged: { symbol: string; name: string }[] = [];
    for (const r of [...local, ...remote]) {
      if (!merged.some((m) => m.symbol === r.symbol)) merged.push(r);
    }
    // Exact ticker match first.
    merged.sort((a, b) => Number(b.symbol === upper) - Number(a.symbol === upper));
    const top = merged.slice(0, 10);

    const quotes = await this.marketDataService.getBatchQuotes(top.map((t) => t.symbol));
    const data = top
      .filter((t) => quotes.has(t.symbol)) // only securities that actually trade/quote
      .map((t) => {
        const quote = quotes.get(t.symbol);
        return {
          symbol: t.symbol,
          name: quote.name ?? t.name,
          price: quote.price,
          change: pctString(Number.isFinite(quote.percentChange) ? quote.percentChange : null),
          pct: Number.isFinite(quote.percentChange) ? quote.percentChange : null,
          isAdded: watched.has(t.symbol),
        };
      });

    return { message: 'Search results fetched successfully', data };
  }

  // ─── Export (CSV; the app builds the PDF report on the client) ──
  async exportWatchlist(userId?: string | Types.ObjectId, format = 'json') {
    const { items } = await this.buildItems(this.uid(userId));

    if (format === 'csv') {
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const headers = ['Ticker', 'Company', 'Price', 'Daily change', 'Volume', 'Momentum', 'Signal setup'];
      const rows = items.map((i) =>
        [i.ticker, i.companyName, i.price, i.dailyChange, i.volume, i.momentum, i.signalSetup].map(esc).join(','),
      );
      return { message: 'Watchlist exported as CSV', contentType: 'text/csv', data: [headers.join(','), ...rows].join('\n') };
    }
    return { message: 'Watchlist exported as JSON', data: items };
  }
}
