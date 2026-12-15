import { describe, it, expect, vi } from "vitest";
import { maybeDiscover, maybeDiscoverVolatile, DiscoveryDeps } from "./discovery.js";
import { MarketDataPort } from "./marketDataPort.js";
import { defaultStrategySettings } from "@cpptrader/shared";
import { Quote } from "@cpptrader/shared";

function fakeMarket(overrides: Partial<MarketDataPort> = {}): MarketDataPort {
  return {
    trending: vi.fn(async () => ["AAPL", "TSLA"]),
    news: vi.fn(async () => []),
    quote: vi.fn(async () => ({} as Quote)),
    historyBars: vi.fn(async () => []),
    weeklyBars: vi.fn(async () => []),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<DiscoveryDeps> = {}): DiscoveryDeps {
  return {
    settings: { ...defaultStrategySettings(), enabled: true, auto_discover: true },
    market: fakeMarket(),
    symbolStates: new Map(),
    openSymbols: () => new Set(),
    openPositionCount: () => 0,
    openSymbolCb: vi.fn(),
    nowTs: 1000,
    log: () => {},
    ...overrides,
  };
}

describe("maybeDiscover", () => {
  it("does nothing if disabled", async () => {
    const market = fakeMarket();
    const deps = makeDeps({ settings: { ...defaultStrategySettings(), enabled: false }, market });
    await maybeDiscover(deps);
    expect(market.trending).not.toHaveBeenCalled();
  });

  it("does nothing if auto_discover is off", async () => {
    const market = fakeMarket();
    const deps = makeDeps({ settings: { ...defaultStrategySettings(), enabled: true, auto_discover: false }, market });
    await maybeDiscover(deps);
    expect(market.trending).not.toHaveBeenCalled();
  });

  it("opens a symbol whose headlines clear the sentiment bar", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["AAPL"]),
      news: vi.fn(async () => [
        { title: "Company beats estimates and shares surge", link: "", published: "", source: "" },
      ]),
    });
    const deps = makeDeps({ market, openSymbolCb });
    await maybeDiscover(deps);
    expect(openSymbolCb).toHaveBeenCalledWith("AAPL");
  });

  it("skips a symbol whose sentiment doesn't clear the bar", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["AAPL"]),
      news: vi.fn(async () => [{ title: "Nothing notable happened today", link: "", published: "", source: "" }]),
    });
    const deps = makeDeps({ market, openSymbolCb });
    await maybeDiscover(deps);
    expect(openSymbolCb).not.toHaveBeenCalled();
  });

  it("skips symbols already open", async () => {
    const market = fakeMarket({ trending: vi.fn(async () => ["AAPL", "TSLA"]) });
    const deps = makeDeps({ market, openSymbols: () => new Set(["AAPL"]) });
    await maybeDiscover(deps);
    expect(market.news).toHaveBeenCalledTimes(1);
    expect(market.news).toHaveBeenCalledWith("TSLA", 10);
  });

  it("keeps scanning even when position capacity is reached (watching is not bidding)", async () => {
    const market = fakeMarket({ trending: vi.fn(async () => ["AAPL", "TSLA"]) });
    const deps = makeDeps({
      market,
      settings: { ...defaultStrategySettings(), enabled: true, auto_discover: true, max_positions: 1 },
      openPositionCount: () => 1,
    });
    await maybeDiscover(deps);
    expect(market.news).toHaveBeenCalled(); // watchlist stays stocked; buys are gated in evaluate()
  });
});

describe("maybeDiscoverVolatile", () => {
  function volatileQuote(pct: number, bars: Array<{ h: number; l: number }>): Quote {
    return {
      symbol: "AAPL",
      price: 100,
      change: 0,
      pct,
      history: [],
      bars: bars.map((b) => ({ t: 0, o: 0, h: b.h, l: b.l, c: 0, v: 0 })),
      has_history: true,
      bid: 0,
      ask: 0,
      bid_size: 0,
      ask_size: 0,
      has_bid_ask: false,
      bid_ask_estimated: false,
      volume: 0,
      previous_close: 0,
      market_timestamp: 0,
      fetched_at: 0,
      day_high: 0,
      day_low: 0,
      source: "live",
    };
  }

  it("opens a symbol with high volatility, a strong rise, and decent sentiment", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["AAPL"]),
      quote: vi.fn(async () => volatileQuote(5.0, [{ h: 110, l: 100 }])), // 10% range, +5% today
      // effectiveMin here is discover_min_sentiment(2) * (1-0.7*0.3) =
      // 1.58, so a single +1 keyword hit isn't enough -- needs 2 real
      // hits to clear the bar (surge + record).
      news: vi.fn(async () => [{ title: "Shares surge to a new record high", link: "", published: "", source: "" }]),
    });
    const deps = makeDeps({ market, openSymbolCb });
    await maybeDiscoverVolatile(deps);
    expect(openSymbolCb).toHaveBeenCalledWith("AAPL");
  });

  it("skips a symbol that isn't volatile enough", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["AAPL"]),
      quote: vi.fn(async () => volatileQuote(5.0, [{ h: 100.5, l: 100 }])), // 0.5% range -- too calm
    });
    const deps = makeDeps({ market, openSymbolCb });
    await maybeDiscoverVolatile(deps);
    expect(openSymbolCb).not.toHaveBeenCalled();
    expect(market.news).not.toHaveBeenCalled(); // should short-circuit before even checking news
  });

  it("skips a symbol that's volatile but not rising", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["AAPL"]),
      quote: vi.fn(async () => volatileQuote(-1.0, [{ h: 110, l: 100 }])), // volatile but negative today
    });
    const deps = makeDeps({ market, openSymbolCb });
    await maybeDiscoverVolatile(deps);
    expect(openSymbolCb).not.toHaveBeenCalled();
  });
});
