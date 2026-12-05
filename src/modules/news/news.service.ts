import { Injectable } from '@nestjs/common';
import { MarketDataService } from '../market-data/market-data.service';
import { GetNewsQueryDto } from './dto/news.dto';
import { createMeta } from '../../common/utils/pagination.util';

// Large, liquid US companies whose press releases make up the general news feed.
const NEWS_BASKET = [
  'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AVGO', 'JPM', 'LLY',
  'V', 'XOM', 'WMT', 'COST', 'NFLX', 'AMD', 'ORCL', 'BAC', 'DIS', 'PLTR',
  'INTC', 'KO', 'PEP', 'CAT',
];

/**
 * News & Research: live company news and press releases from Twelve Data.
 * Nothing is stored or seeded: every article comes from the provider (spam and non-English removed).
 */
@Injectable()
export class NewsService {
  constructor(private readonly marketData: MarketDataService) {}

  async getNews(query: GetNewsQueryDto): Promise<any> {
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 9)));
    const search = query.search?.trim() || '';
    const symbol = query.symbol?.trim().toUpperCase() || '';

    // A specific ticker -> only that company. Otherwise the whole basket, plus the searched ticker
    // if the search text looks like one (so searching "KHC" works even though it is not in the basket).
    let symbols = symbol ? [symbol] : [...NEWS_BASKET];
    if (!symbol && /^[A-Za-z]{1,5}(\.[A-Za-z])?$/.test(search)) symbols.push(search.toUpperCase());

    let articles = await this.marketData.getNewsFeed(symbols);

    if (search) {
      const q = search.toLowerCase();
      articles = articles.filter(
        (a) =>
          a.title.toLowerCase().includes(q) ||
          String(a.summary).toLowerCase().includes(q) ||
          String(a.source).toLowerCase().includes(q) ||
          a.relatedSymbols.some((s: string) => s.toLowerCase() === q),
      );
    }

    const total = articles.length;
    const skip = (page - 1) * limit;
    const from = total > 0 ? skip + 1 : 0;
    const to = Math.min(skip + limit, total);

    return {
      message: 'News articles fetched successfully',
      meta: createMeta(page, limit, total),
      data: {
        articles: articles.slice(skip, skip + limit).map((a) => ({
          _id: String(a.id),
          title: a.title,
          summary: a.summary,
          content: a.content,
          source: a.source,
          url: a.url || null,
          relatedSymbols: a.relatedSymbols,
          publishedAt: a.publishedAt,
          timeAgo: this.formatTimeAgo(a.publishedAt),
        })),
        paginationInfo: { from, to, total, label: `Showing ${from} to ${to} of ${total} results` },
      },
    };
  }

  private formatTimeAgo(date: string): string {
    const d = new Date(date);
    const diffMins = Math.floor((Date.now() - d.getTime()) / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);
    if (diffMins < 60) return `${Math.max(1, diffMins)}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 30) return `${diffDays}d ago`;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }
}
