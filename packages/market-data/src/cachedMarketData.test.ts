import { describe, it, expect, vi } from "vitest";
import { CachedMarketData, InMemoryCacheStore } from "./cachedMarketData.js";
import { MarketDataPort } from "@cpptrader/strategy-engine";
import { Quote } from "@cpptrader/shared";

function fakeInner(): MarketDataPort {
  return {
    trending: vi.fn(async () => ["AAPL"]),
    news: vi.fn(async () => []),
    quote: vi.fn(async (symbol: string) => ({ symbol } as Quote)),
    historyBars: vi.fn(async () => []),
    weeklyBars: vi.fn(async () => []),
  };
}

describe("CachedMarketData", () => {
  it("serves a second request for the same key from cache without calling inner again", async () => {
    const inner = fakeInner();
    const md = new CachedMarketData(inner, new InMemoryCacheStore());

    await md.quote("AAPL", "1d", "1m", true);
    await md.quote("AAPL", "1d", "1m", true);

    expect(inner.quote).toHaveBeenCalledTimes(1);
  });

  it("different cache keys (different symbols) each trigger their own upstream call", async () => {
    const inner = fakeInner();
    const md = new CachedMarketData(inner, new InMemoryCacheStore());

    await md.quote("AAPL", "1d", "1m", true);
    await md.quote("TSLA", "1d", "1m", true);

    expect(inner.quote).toHaveBeenCalledTimes(2);
  });

  it("dedupes CONCURRENT in-flight requests for the same key into one upstream call", async () => {
    let resolveFn: (v: Quote) => void = () => {};
    const slowQuote = vi.fn(
      () =>
        new Promise<Quote>((resolve) => {
          resolveFn = resolve;
        })
    );
    const inner: MarketDataPort = { ...fakeInner(), quote: slowQuote };
    const md = new CachedMarketData(inner, new InMemoryCacheStore());

    const p1 = md.quote("AAPL", "1d", "1m", true);
    const p2 = md.quote("AAPL", "1d", "1m", true); // fired before p1 resolves -- should share the same upstream call
    // Both calls above are still awaiting the (synchronous, but still
    // async-function-wrapped) cache lookup at this exact point -- give
    // the microtask queue a turn so the inner fetcher() call actually
    // starts (and resolveFn gets assigned) before resolving it.
    await new Promise((r) => setTimeout(r, 0));
    resolveFn({ symbol: "AAPL" } as Quote);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(slowQuote).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(r2);
  });

  it("different limits for trending() are independent cache keys", async () => {
    const inner = fakeInner();
    const md = new CachedMarketData(inner, new InMemoryCacheStore());

    await md.trending(10);
    await md.trending(20);

    expect(inner.trending).toHaveBeenCalledTimes(2);
  });
});
