import { describe, it, expect } from "vitest";
import { defaultStrategySettings, newQuote } from "@cpptrader/shared";
import { MarketDataPort } from "@cpptrader/strategy-engine";
import { AlpacaAdapter, AlpacaApiError, AlpacaNoSharesError } from "@cpptrader/broker-adapter";
import { AccountEngine, EngineState, MAX_WATCHED_SYMBOLS } from "./accountEngine.js";

// Drives the real engine (broker, strategy, risk) with a price feed the
// test controls. The market is "open" when the last trade time is recent.
function setup(savedState?: EngineState, manual = new Map(), mirror: AlpacaAdapter | null = null) {
  const feed = { price: 100, tradedTs: null as number | null, now: Date.now() / 1000 };
  const market: MarketDataPort = {
    trending: async () => [],
    news: async () => [],
    quote: async (symbol) => ({
      ...newQuote(symbol),
      price: feed.price,
      market_timestamp: feed.tradedTs ?? feed.now,
      fetched_at: feed.now,
    }),
    historyBars: async () => [],
    weeklyBars: async () => [],
  };
  const logs: string[] = [];
  const engine = new AccountEngine({
    variant: "yahoo_only",
    startingCash: 10000,
    settings: { ...defaultStrategySettings(), enabled: true, auto_discover: false },
    market,
    mirrorAdapter: mirror,
    displayQuoteAdapter: null,
    manualOverrides: manual,
    savedState,
    log: (m) => logs.push(m),
  });
  const tick = async (price: number, seconds = 3) => {
    feed.price = price;
    feed.now += seconds;
    await engine.tickSymbol("ABC", feed.now);
  };
  return { engine, feed, tick, logs };
}

// Warm up the swing window, then dip so the resting buy fills.
async function buyIn(tick: (price: number, seconds?: number) => Promise<void>) {
  for (const p of [100, 102, 99, 101, 100, 102, 101]) await tick(p, 12);
  for (let i = 0; i < 6; i++) await tick(99, 12);
}

describe("AccountEngine end to end", () => {
  it("places a buy and fills it when the price reaches it", async () => {
    const { engine, tick } = setup();
    engine.openSymbol("ABC");
    await buyIn(tick);
    expect(engine.account.positions.ABC.shares).toBeGreaterThan(0);
    expect(engine.account.cash).toBeLessThan(10000);
  });

  it("exposes per-symbol tab data without changing the algorithm", async () => {
    const { engine, feed, tick } = setup();
    engine.openSymbol("ABC");
    await buyIn(tick);
    const before = engine.account.positions.ABC.shares;
    const view = engine.symbolViews(feed.now).ABC;
    expect(view).toBeDefined();
    expect(view.lastPrice).toBeGreaterThan(0);
    expect(view.priceHistory.length).toBeGreaterThan(0);
    expect(view.holding.shares).toBe(before);
    expect(view.ga.population).toBeGreaterThan(1);
    expect(view.tradingEnabled).toBe(true);
    // Purely a read: the engine's own position is untouched.
    expect(engine.account.positions.ABC.shares).toBe(before);
  });

  it("sells a falling position at market once the -$5 hard stop is hit", async () => {
    const { engine, tick } = setup();
    engine.openSymbol("ABC");
    await buyIn(tick);
    expect(engine.account.positions.ABC.shares).toBeGreaterThan(0);
    for (const p of [92, 90, 88, 86, 86, 86]) await tick(p);
    // The stop places a market sell and it actually fills -- it never
    // gets stuck as an unfilled MKT order below cost. (The strategy may
    // then legitimately re-buy at the new low -- that is the lowball
    // doing its job, not the stop failing.)
    const stopSell = engine.account.orders.find((o) => o.side === "SELL" && o.note.startsWith("autobot (hard stop loss"));
    expect(stopSell).toBeDefined();
    expect(stopSell!.status).toBe("FILLED");
    expect(stopSell!.limit_price).toBe(0); // MKT marker
    expect(engine.account.realized_pnl).toBeLessThan(0);
  });
  it("places and fills nothing while the market is closed; unpinned closed stocks are culled", async () => {
    const { engine, feed, tick } = setup();
    engine.openSymbol("ABC");
    engine.openSymbol("MINE", true); // user pins are immune to the closed-market cull
    feed.tradedTs = feed.now - 3600;
    await buyIn(tick);
    expect(engine.account.orders).toEqual([]);
    expect(engine.listOpenSymbols()).toContain("MINE");
  });

  it("resumes cash and positions from saved state", async () => {
    const first = setup();
    first.engine.openSymbol("ABC");
    await buyIn(first.tick);
    const saved = JSON.parse(JSON.stringify(first.engine.exportState())) as EngineState;
    const { engine } = setup(saved);
    expect(engine.account.cash).toBe(first.engine.account.cash);
    expect(engine.account.positions.ABC).toEqual(first.engine.account.positions.ABC);
    expect(engine.listOpenSymbols()).toEqual(["ABC"]);
    expect(engine.equity()).toBeCloseTo(first.engine.equity());
  });

  it("blocks new buys once the daily loss limit is hit", async () => {
    const { engine, tick } = setup();
    engine.openSymbol("ABC");
    engine.risk.recordRealizedPnl(-600);
    await buyIn(tick);
    expect(engine.account.positions.ABC?.shares ?? 0).toBe(0);
  });

  it("cancels waiting orders when trading is switched off", async () => {
    const { engine, tick } = setup();
    engine.openSymbol("ABC");
    for (const p of [100, 102, 99, 101, 100, 102, 101]) await tick(p, 12);
    engine.updateSettings({ ...defaultStrategySettings(), enabled: false });
    expect(engine.account.orders.filter((o) => o.status === "OPEN" || o.status === "SUBMITTING")).toEqual([]);
  });

  it("user-added symbols make room at the watchlist cap; discovery picks do not", () => {
    const { engine } = setup();
    for (let i = 0; i < MAX_WATCHED_SYMBOLS; i++) engine.openSymbol(`S${i}`); // discovery-style adds fill the cap
    engine.openSymbol("MINE"); // discovery-style add at cap -> refused
    expect(engine.listOpenSymbols()).not.toContain("MINE");
    engine.openSymbol("MINE", true); // user's own pick -> evicts a discovery pick
    expect(engine.listOpenSymbols()).toContain("MINE");
    expect(engine.listOpenSymbols().length).toBe(MAX_WATCHED_SYMBOLS);
  });

  it("priority symbols are exactly those with money or user intent on the line", () => {
    const { engine } = setup();
    engine.openSymbol("FLAT"); // just watched -- not priority
    expect(engine.isPrioritySymbol("FLAT")).toBe(false);
    engine.setOverride("FLAT", { buy_price: 95, dollars: 1000 }); // user prices -> priority
    expect(engine.isPrioritySymbol("FLAT")).toBe(true);
  });

  it("deposit adds cash and raises the P&L baseline (a deposit is not profit)", () => {
    const { engine } = setup();
    const before = { cash: engine.account.cash, baseline: engine.account.starting_cash, pnl: engine.account.realized_pnl };
    engine.deposit(5000);
    expect(engine.account.cash).toBeCloseTo(before.cash + 5000);
    expect(engine.account.starting_cash).toBeCloseTo(before.baseline + 5000); // baseline moves too
    expect(engine.account.realized_pnl).toBe(before.pnl); // P&L untouched
  });

  it("panic close: cancels all orders, sells everything, turns trading off", async () => {
    const { engine, feed, tick } = setup();
    engine.openSymbol("ABC");
    await buyIn(tick); // holds ABC
    engine.setOverride("ABC", { buy_price: 95, dollars: 2000 }); // user prices, no resting order at 101
    engine.submitManualOrder("ABC", "BUY", 10, 95, feed.now); // a resting buy order
    expect(engine.account.orders.filter((o) => o.status === "OPEN" || o.status === "SUBMITTING").length).toBeGreaterThan(0);

    engine.panicClose(feed.now);
    // User prices cleared, auto-trading off, panic market sell submitted.
    expect(engine.listOverrides()).toEqual({});
    expect(engine.symbolViews(feed.now).ABC.tradingEnabled).toBe(false);
    expect(engine.account.orders.filter((o) => o.side === "BUY" && (o.status === "OPEN" || o.status === "SUBMITTING"))).toEqual([]);

    await tick(101); // fills the panic market sell (fills work while trading is off)
    expect(engine.account.positions.ABC?.shares ?? 0).toBe(0);
    expect(engine.account.orders.filter((o) => o.status === "OPEN" || o.status === "SUBMITTING")).toEqual([]);
  });

  it("auto-resumes trading after a mirror rejection once books match Alpaca again", async () => {
    let failNext = false;
    let alpacaHeld = 0;
    const mirror = {
      submitMarket: async (symbol: string, side: "BUY" | "SELL", shares: number) => {
        if (failNext) throw new AlpacaApiError("insufficient buying power");
        return `mirror-${side}-${shares}`;
      },
      fetchOrderStatus: async () => "filled",
      fetchQuote: async () => 100,
      fetchRealHeldShares: async () => alpacaHeld,
    } as unknown as AlpacaAdapter;
    const { engine, feed, tick } = setup(undefined, new Map(), mirror);
    engine.openSymbol("ABC");
    await buyIn(tick); // holds ABC, mirrors fine
    alpacaHeld = engine.account.positions.ABC.shares;
    expect(engine.mirrorWarning).toBeNull();

    failNext = true; // Alpaca rejects the next mirrored submission
    engine.sellNow("ABC", feed.now);
    await tick(101); // local fill; mirror rejected -> pause
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.mirrorWarning).toContain("New buys are paused");

    // While paused, a fresh position cannot open even via user prices:
    engine.openSymbol("DEF");
    engine.setOverride("DEF", { buy_price: 90, dollars: 500 });
    for (const p of [100, 102, 99, 101, 100, 102, 101]) await tick(p, 12);
    expect(engine.account.positions.DEF?.shares ?? 0).toBe(0);

    // Recovery: the ABC sell actually went through on Alpaca (held drops
    // to 0) and the books now agree -> reconciliation lifts the pause.
    failNext = false;
    alpacaHeld = 0;
    await engine.checkMirrors();
    expect(engine.mirrorWarning).toBeNull();
  });

  it("reconciles the books against Alpaca and auto-resumes after a rejected mirror", async () => {
    const mirror = {
      submitMarket: async () => {
        throw new AlpacaApiError("would exceed buying power");
      },
      fetchOrderStatus: async () => "filled",
      fetchQuote: async () => 100,
      fetchRealHeldShares: async () => 0, // the mirrored BUY was rejected: Alpaca holds nothing
    } as unknown as AlpacaAdapter;
    const { engine, feed, tick } = setup(undefined, new Map(), mirror);
    engine.openSymbol("ABC");
    await buyIn(tick); // local buy fills; every mirror submission is rejected
    await new Promise((r) => setTimeout(r, 10));
    expect(engine.mirrorWarning).toContain("New buys are paused");
    const shares = engine.account.positions.ABC.shares;
    const avgPrice = engine.account.positions.ABC.avg_price;
    const cashBefore = engine.account.cash;

    await engine.checkMirrors(); // reconciliation runs on the next tick
    // Books corrected: phantom position gone, cash refunded at avg price.
    expect(engine.account.positions.ABC?.shares ?? 0).toBe(0);
    expect(engine.account.cash).toBeCloseTo(cashBefore + shares * avgPrice);
    expect(engine.mirrorWarning).toBeNull(); // trading auto-resumed
  });

  it("retries a sell mirror Alpaca could not see yet instead of pausing trading", async () => {
    // A SELL whose mirrored BUY is still filling on Alpaca: the first two
    // mirror submissions see no shares, the third goes through.
    let sellSubmissions = 0;
    const mirror = {
      submitMarket: async (symbol: string, side: "BUY" | "SELL", shares: number) => {
        if (side === "SELL" && ++sellSubmissions <= 2) throw new AlpacaNoSharesError("no shares actually held on Alpaca yet");
        return `mirror-${sellSubmissions}`;
      },
      fetchOrderStatus: async () => "filled",
      fetchQuote: async () => 100,
    } as unknown as AlpacaAdapter;
    const { engine, feed, tick, logs } = setup(undefined, new Map(), mirror);
    engine.openSymbol("ABC");
    await buyIn(tick);
    engine.sellNow("ABC", feed.now);
    await tick(101); // green -- the sell fills, its mirror submission fails
    await new Promise((resolve) => setTimeout(resolve, 10)); // let the fire-and-forget mirror settle
    expect(engine.mirrorWarning).toBeNull(); // trading NOT paused
    expect(engine.account.positions.ABC.shares).toBe(0);

    const queue = (
      engine as unknown as { mirrorRetries: { lastAttemptTs: number }[] }
    ).mirrorRetries;
    expect(queue).toHaveLength(1);

    // First automatic retry still sees no shares -- still not paused.
    queue[0].lastAttemptTs = Date.now() - 60_000;
    await engine.checkMirrors();
    expect(engine.mirrorWarning).toBeNull();

    // Next retry goes through.
    queue[0].lastAttemptTs = Date.now() - 60_000;
    await engine.checkMirrors();
    expect(engine.mirrorWarning).toBeNull();
    expect(sellSubmissions).toBe(3);
    expect(logs.some((l) => l.startsWith("RECOVERED"))).toBe(true);
  });

  it("a retried sell that never lands: flagged, then auto-resumed once books are flat", async () => {
    const mirror = {
      submitMarket: async () => {
        throw new AlpacaNoSharesError("no shares actually held on Alpaca yet");
      },
      fetchOrderStatus: async () => "filled",
      fetchQuote: async () => 100,
    } as unknown as AlpacaAdapter;
    const { engine, feed, tick, logs } = setup(undefined, new Map(), mirror);
    engine.openSymbol("ABC");
    await buyIn(tick);
    engine.sellNow("ABC", feed.now);
    await tick(101);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(engine.mirrorWarning).toBeNull();

    // Push the queue past its give-up window: the mirror is flagged...
    const queue = (
      engine as unknown as { mirrorRetries: { lastAttemptTs: number; firstAttemptTs: number }[] }
    ).mirrorRetries;
    queue[0].firstAttemptTs = Date.now() - 11 * 60_000;
    queue[0].lastAttemptTs = Date.now() - 60_000;
    await engine.checkMirrors();
    expect(logs.some((l) => l.startsWith("MIRROR PROBLEM"))).toBe(true);
    // ...but the account is flat and nothing is queued, so the books
    // trivially agree and reconciliation auto-resumes trading.
    expect(engine.mirrorWarning).toBeNull();
  });
});

describe("AccountEngine user controls", () => {
  it("buys and sells at the user's prices, even with automatic trading off", async () => {
    const { engine, tick } = setup();
    engine.updateSettings({ ...defaultStrategySettings(), enabled: false });
    engine.setOverride("ABC", { buy_price: 95, sell_price: 105, dollars: 1000 });
    for (const p of [100, 100]) await tick(p, 12);
    expect(engine.account.positions.ABC?.shares ?? 0).toBe(0);
    for (const p of [94, 94]) await tick(p, 12);
    expect(engine.account.positions.ABC.shares).toBe(10);
    for (const p of [104, 106, 106]) await tick(p, 12);
    expect(engine.account.positions.ABC.shares).toBe(0);
    expect(engine.account.realized_pnl).toBeGreaterThan(0);
  });

  it("sells everything on request and drops the user's prices", async () => {
    const { engine, feed, tick } = setup();
    engine.setOverride("ABC", { buy_price: 101, dollars: 1000 });
    for (const p of [100, 100]) await tick(p, 12);
    expect(engine.account.positions.ABC.shares).toBeGreaterThan(0);
    engine.sellNow("ABC", feed.now);
    await tick(100); // a direct market sell fills at the live price, even at/below cost
    expect(engine.account.positions.ABC.shares).toBe(0);
    expect(engine.listOverrides()).toEqual({});
  });

  it("a manual sell price below cost fills at market value when reached", async () => {
    const { engine, tick, logs } = setup();
    engine.openSymbol("ABC");
    await buyIn(tick);
    const avg = engine.account.positions.ABC.avg_price;
    expect(engine.account.positions.ABC.shares).toBeGreaterThan(0);
    const target = Math.round((avg - 2) * 100) / 100; // deliberately red vs cost
    engine.setOverride("ABC", { sell_price: target, dollars: 0 });
    await tick(target + 1, 12); // places the SELL at the user's price
    await tick(target + 1, 12); // reaches it -> fills at the market price, below cost
    expect(engine.account.positions.ABC.shares).toBe(0);
    // The manual SELL itself closed below cost (the account total can
    // include other profitable trades the autobot took in between).
    const manualSell = engine.account.orders
      .filter((o) => o.side === "SELL" && o.status === "FILLED")
      .pop();
    expect(manualSell?.pnl).toBeLessThan(0);
  });

  it("panic sells every position at market even below cost and clears user prices", async () => {
    const { engine, feed, tick } = setup();
    engine.openSymbol("ABC");
    await buyIn(tick);
    engine.setOverride("ABC", { buy_price: 80, sell_price: 200, dollars: 1000 });
    expect(engine.account.positions.ABC.shares).toBeGreaterThan(0);
    engine.panicClose(feed.now);
    await tick(50, 12); // far below cost -- the market sell must still execute
    expect(engine.account.positions.ABC.shares).toBe(0);
    expect(engine.account.realized_pnl).toBeLessThan(0);
    expect(engine.listOverrides()).toEqual({});
    expect(
      engine.account.orders.filter((o) => o.status === "OPEN" || o.status === "SUBMITTING")
    ).toEqual([]);
    expect(engine.symbolViews(feed.now).ABC?.tradingEnabled).toBe(false);
  });

  it("keeps the user's prices across a restart", () => {
    const first = setup();
    first.engine.setOverride("ABC", { sell_price: 120, dollars: 0 });
    const { engine } = setup(JSON.parse(JSON.stringify(first.engine.exportState())));
    expect(engine.listOverrides()).toEqual({ ABC: { sell_price: 120, dollars: 0 } });
  });
});
