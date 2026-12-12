import { MarketDataPort } from "@cpptrader/strategy-engine";
import { Bar, NewsItem, Quote } from "@cpptrader/shared";

// Minimal cache abstraction so this can run against a real Redis
// client in production or an in-memory Map in tests, without this
// class knowing which.
export interface CacheStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export class InMemoryCacheStore implements CacheStore {
  private store = new Map<string, { value: string; expiresAt: number }>();

  async get(key: string): Promise<string | undefined> {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }
}

// Wraps a real MarketDataPort implementation (YahooMarketData) with a
// shared cache -- the single highest-leverage scaling decision from
// the architecture plan: 100,000 users all watching AAPL make ONE
// upstream Yahoo request per cache window, not 100,000. Also
// deduplicates CONCURRENT in-flight requests for the same key (two
// requests arriving within the same uncached instant share one
// upstream call rather than both missing the cache and firing twice).
export class CachedMarketData implements MarketDataPort {
  private cache: CacheStore;
  private inner: MarketDataPort;
  private inFlight = new Map<string, Promise<unknown>>();

  // TTLs chosen to match the C++ app's own refresh cadences where an
  // equivalent exists: quotes are polled every ~3-15s there, trending
  // every 120-360s (discover_sec/discover_volatile_sec), weekly/yearly
  // trend every 6h. News is NOT cached here beyond the dedup window --
  // each user's own seen-headlines set (in SymbolState) already
  // prevents re-scoring, but the raw feed itself should stay fresh.
  private static readonly QUOTE_TTL_SEC = 10;
  private static readonly HISTORY_TTL_SEC = 3600; // daily/weekly/yearly bars change slowly
  private static readonly NEWS_TTL_SEC = 60;
  private static readonly TRENDING_TTL_SEC = 120;

  constructor(inner: MarketDataPort, cache: CacheStore) {
    this.inner = inner;
    this.cache = cache;
  }

  private async cached<T>(key: string, ttlSeconds: number, fetcher: () => Promise<T>): Promise<T> {
    const existing = await this.cache.get(key);
    if (existing !== undefined) return JSON.parse(existing) as T;

    const inFlightExisting = this.inFlight.get(key);
    if (inFlightExisting) return inFlightExisting as Promise<T>;

    const promise = (async () => {
      try {
        const result = await fetcher();
        await this.cache.set(key, JSON.stringify(result), ttlSeconds);
        return result;
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.inFlight.set(key, promise);
    return promise;
  }

  async trending(limit: number): Promise<string[]> {
    return this.cached(`trending:${limit}`, CachedMarketData.TRENDING_TTL_SEC, () => this.inner.trending(limit));
  }

  async news(symbol: string, limit: number): Promise<NewsItem[]> {
    return this.cached(`news:${symbol}:${limit}`, CachedMarketData.NEWS_TTL_SEC, () => this.inner.news(symbol, limit));
  }

  async quote(symbol: string, range: string, interval: string, includePrePost: boolean): Promise<Quote> {
    return this.cached(
      `quote:${symbol}:${range}:${interval}:${includePrePost}`,
      CachedMarketData.QUOTE_TTL_SEC,
      () => this.inner.quote(symbol, range, interval, includePrePost)
    );
  }

  async historyBars(symbol: string, range: string, interval: string): Promise<Bar[]> {
    return this.cached(`history:${symbol}:${range}:${interval}`, CachedMarketData.HISTORY_TTL_SEC, () =>
      this.inner.historyBars(symbol, range, interval)
    );
  }

  async weeklyBars(symbol: string, weeks: number): Promise<number[]> {
    return this.cached(`weekly:${symbol}:${weeks}`, CachedMarketData.HISTORY_TTL_SEC, () =>
      this.inner.weeklyBars(symbol, weeks)
    );
  }
}
