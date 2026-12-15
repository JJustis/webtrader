import { describe, it, expect, vi } from "vitest";
import { maybeDiversify } from "./diversify.js";
import { DiscoveryDeps } from "./discovery.js";
import { MarketDataPort } from "./marketDataPort.js";
import { defaultStrategySettings, newQuote } from "@cpptrader/shared";
import { Quote } from "@cpptrader/shared";

// A candidate quote: the diversifier grades by the day's low-high span
// (plus the last 5-minute bar's span as a tiebreaker).
function gradedQuote(dayLow: number, dayHigh: number, lastBarHigh: number, lastBarLow: number): Quote {
  const q = newQuote("X");
  q.price = (dayLow + dayHigh) / 2;
  q.pct = 3; // "on the rise" is irrelevant here -- no sentiment gate
  q.day_low = dayLow;
  q.day_high = dayHigh;
  q.bars = [{ t: 0, o: lastBarLow, h: lastBarHigh, l: lastBarLow, c: q.price, v: 0 }];
  return q;
}

function fakeMarket(overrides: Partial<MarketDataPort> = {}): MarketDataPort {
  return {
    trending: vi.fn(async () => ["AAPL", "TSLA"]),
    news: vi.fn(async () => []),
    quote: vi.fn(async () => newQuote("X")),
    historyBars: vi.fn(async () => []),
    weeklyBars: vi.fn(async () => []),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<DiscoveryDeps> = {}): DiscoveryDeps {
  return {
    settings: { ...defaultStrategySettings(), enabled: true, auto_discover: true, diversifier_boost: 2 },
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

describe("maybeDiversify", () => {
  it("does nothing at boost 1 (off)", async () => {
    const market = fakeMarket();
    const deps = makeDeps({ settings: { ...defaultStrategySettings(), enabled: true, auto_discover: true, diversifier_boost: 1 }, market });
    await maybeDiversify(deps);
    expect(market.trending).not.toHaveBeenCalled();
  });

  it("does nothing when trading or auto-discover is off", async () => {
    const market = fakeMarket();
    await maybeDiversify(makeDeps({ market, settings: { ...defaultStrategySettings(), enabled: false, diversifier_boost: 3 } }));
    await maybeDiversify(makeDeps({ market, settings: { ...defaultStrategySettings(), enabled: true, auto_discover: false, diversifier_boost: 3 } }));
    expect(market.trending).not.toHaveBeenCalled();
  });

  it("opens the widest-day-range candidates with NO sentiment gate", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["CALM", "WILD", "MIDDAY"]),
      // CALM: 1% day range. WILD: 12% day range. MIDDAY: 5%.
      // Zero news -- the sentiment gate would never open these.
      quote: vi.fn(async (symbol: string) =>
        symbol === "WILD"
          ? gradedQuote(100, 112, 111, 110)
          : symbol === "MIDDAY"
            ? gradedQuote(100, 105, 104, 103)
            : gradedQuote(100, 101, 100.9, 100.8)
      ),
    });
    const deps = makeDeps({ market, openSymbolCb, settings: { ...defaultStrategySettings(), enabled: true, diversifier_boost: 2 } });
    await maybeDiversify(deps);
    // 2x buys 4 slots, only 3 candidates graded -- all open, widest first.
    expect(openSymbolCb.mock.calls.map((c) => c[0])).toEqual(["WILD", "MIDDAY", "CALM"]);
  });

  it("opens only the top-graded candidates when the grade list outruns the slots", async () => {
    const openSymbolCb = vi.fn();
    const symbols = ["S1", "S2", "S3", "S4", "S5", "S6"];
    const market = fakeMarket({
      trending: vi.fn(async () => symbols),
      quote: vi.fn(async (symbol: string) => {
        const i = symbols.indexOf(symbol); // ranges 1%..6% -- S6 widest
        return gradedQuote(100, 101 + i, 100.9, 100.8);
      }),
    });
    // 2x buys 4 slots.
    const deps = makeDeps({ market, openSymbolCb, settings: { ...defaultStrategySettings(), enabled: true, diversifier_boost: 2 } });
    await maybeDiversify(deps);
    expect(openSymbolCb.mock.calls.map((c) => c[0])).toEqual(["S6", "S5", "S4", "S3"]);
  });

  it("keeps the watchlist stocked even when position capacity is full (bids stay gated)", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["WILD", "CALM"]),
      quote: vi.fn(async () => gradedQuote(100, 112, 111, 110)),
    });
    const deps = makeDeps({
      market,
      openSymbolCb,
      // max_positions 5, boost 1 -> effective cap 5; already 5 open.
      settings: { ...defaultStrategySettings(), enabled: true, max_positions: 5, discovery_boost: 1, diversifier_boost: 3 },
      openPositionCount: () => 5,
    });
    await maybeDiversify(deps);
    // Symbols are still opened to be watched; evaluate()'s capacity
    // gate is what blocks an actual BUY while the slots are full.
    expect(openSymbolCb.mock.calls.map((c) => c[0])).toEqual(["WILD", "CALM"]);
  });

  it("skips candidates with no gradable range", async () => {
    const openSymbolCb = vi.fn();
    const market = fakeMarket({
      trending: vi.fn(async () => ["NOTRADE"]),
      quote: vi.fn(async () => gradedQuote(0, 0, 0, 0)),
    });
    const deps = makeDeps({ market, openSymbolCb });
    await maybeDiversify(deps);
    expect(openSymbolCb).not.toHaveBeenCalled();
  });
});
