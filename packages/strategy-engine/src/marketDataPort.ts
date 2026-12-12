import { Bar, NewsItem, Quote } from "@cpptrader/shared";

// Interface boundary the strategy engine needs from a real market
// data provider -- implemented for real in Phase 2 (the shared,
// Redis-cached Yahoo/Alpaca market data service). Kept here (not
// imported from a market-data package) so strategy-engine has zero
// runtime dependency on how data is actually fetched -- it only needs
// this shape, which keeps it testable against fixtures and safe to
// run inside a V8 isolate without network access of its own (the
// isolate scheduler is what actually implements/proxies this port).
export interface MarketDataPort {
  trending(limit: number): Promise<string[]>;
  news(symbol: string, limit: number): Promise<NewsItem[]>;
  quote(symbol: string, range: string, interval: string, includePrePost: boolean): Promise<Quote>;
  historyBars(symbol: string, range: string, interval: string): Promise<Bar[]>;
  weeklyBars(symbol: string, weeks: number): Promise<number[]>; // closes only
}
