import { describe, it, expect } from "vitest";
import { evaluate, EvaluateDeps } from "./evaluate.js";
import { newSymbolState } from "./engineState.js";
import { LocalBroker, PLACEMENT_LATENCY_SEC } from "./localBroker.js";
import { AccountRiskManager } from "./accountRiskManager.js";
import { GeneticTuner } from "./geneticTuner.js";
import { defaultStrategySettings, defaultAccountRiskConfig } from "@cpptrader/shared";

function makeDeps(overrides: Partial<EvaluateDeps> = {}): EvaluateDeps {
  const broker = new LocalBroker(10000);
  return {
    state: newSymbolState(),
    settings: { ...defaultStrategySettings(), enabled: true },
    broker,
    risk: new AccountRiskManager(defaultAccountRiskConfig()),
    tuner: new GeneticTuner(),
    symbol: "AAPL",
    livePrice: 100,
    nowTs: 1_000_000,
    dataStale: false,
    processStartTs: 1_000_000 - 1000, // well past startup grace
    manualOverride: null,
    flatTrendBars: null,
    weeklyTrend: "",
    openPositionCount: 0,
    buyWarmupRemainingSec: 0,
    spikeAvg: null,
    log: () => {},
    ...overrides,
  };
}

// Feeds `count` distinct price samples spaced 1s apart, ending at
// `nowTs`, so swing stats (which need >= 5 distinct samples) are warm.
function warmUpSwingHistory(deps: EvaluateDeps, prices: number[], endTs: number): void {
  let t = endTs - prices.length;
  for (const p of prices) {
    deps.state.priceHistory.push([t, p]);
    t += 1;
  }
}

describe("evaluate() -- buy side", () => {
  it("buys when a real dip is seen and all gates pass", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    // 5min window: prices ranging 95-105, average ~100, dip to 95 is a real low
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.state.sentiment.score = 0;

    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const buyOrders = deps.broker.account.orders.filter((o) => o.side === "BUY");
    expect(buyOrders.length).toBe(1);
    expect(buyOrders[0].limit_price).toBeCloseTo(95, 2); // targets the real 5-min low
  });

  it("targets the real 5-minute low, not an older low from a long swing window", () => {
    // Simulate the reported failure: the swing window is set to an hour, so
    // its low is a price the stock hasn't traded near recently and a BUY
    // there would never fill. The buy must use the last 5 minutes instead.
    const deps = makeDeps({ livePrice: 100, nowTs: 4000 });
    deps.settings.swing_window_sec = 3600;
    // Ancient low 30 min ago, then a normal recent range over the last minute.
    deps.state.priceHistory.push([deps.nowTs - 1800, 50]);
    warmUpSwingHistory(deps, [100, 102, 101, 100.5, 100.0], deps.nowTs);

    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const buyOrders = deps.broker.account.orders.filter((o) => o.side === "BUY");
    expect(buyOrders.length).toBe(1);
    expect(buyOrders[0].limit_price).toBeCloseTo(100.0, 2); // 5-min low, not the hour low of $50
  });

  it("a weekly downtrend nullifies day/5m uptrends -- no buy even with positive sentiment", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000, weeklyTrend: "down" });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.state.sentiment.score = 1; // strongly positive day/5m picture

    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("does not buy when sentiment is below the minimum", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.state.sentiment.score = -5; // aggressiveness 0.3 -> minSentiment 0, -5 fails

    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("repeated level trends lift neutral sentiment over the buy gate", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    // Flat news score, but the intraday timeline showed the previous
    // day's low repeating its rally five times (+2.0 bonus).
    deps.state.sentiment.score = -1; // alone: below the gate
    deps.state.sentiment.bounce = 2.0; // level repeats: -1 + 2 = +1 clears it

    const acted = evaluate(deps);
    expect(acted).toBe(true);
    expect(deps.broker.account.orders.filter((o) => o.side === "BUY").length).toBe(1);
  });

  it("negative level repeats sink sentiment below the buy gate", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    // Mildly positive news, but the high zone kept rejecting and
    // falling away (-2.0 bonus): net negative, no buy.
    deps.state.sentiment.score = 1;
    deps.state.sentiment.bounce = -2.0;

    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("does not buy when at max position capacity", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000, openPositionCount: 5 }); // default max_positions = 5
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);

    expect(evaluate(deps)).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("does not buy on cooldown", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.state.lastTradeTs = deps.nowTs - 1; // just traded 1s ago, cooldown default 30s

    expect(evaluate(deps)).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("does not open a new entry while data is stale", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000, dataStale: true });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);

    expect(evaluate(deps)).toBe(false);
  });

  it("skips buy when there's no room to sell for a gain (swing high <= cap)", () => {
    const deps = makeDeps({ livePrice: 99.5, nowTs: 2000 });
    // Flat/narrow window: low=99, high=100 but computed cap could land >= high
    warmUpSwingHistory(deps, [100, 99.8, 99.6, 99.4, 99.5], deps.nowTs);

    const acted = evaluate(deps);
    // Whatever happens, no order should rest at or above the swing high
    const buyOrders = deps.broker.account.orders.filter((o) => o.side === "BUY");
    for (const o of buyOrders) {
      expect(o.limit_price).toBeLessThan(100);
    }
  });
});

describe("evaluate() -- holding a position, exits", () => {
  function openPosition(deps: EvaluateDeps, avgPrice: number, shares: number): void {
    const pos = deps.broker.position(deps.symbol);
    pos.avg_price = avgPrice;
    pos.shares = shares;
    deps.broker.account.cash -= avgPrice * shares;
    deps.state.openTradeTs = deps.nowTs - 1; // opened 1s ago by default
    deps.state.openTradePeak = avgPrice;
  }

  it("hard stop: a -$5 loss sells immediately at market, even young and red", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    openPosition(deps, 100.5, 10); // unrealized = (95 - 100.5) * 10 = -$55, opened 1s ago
    deps.state.openTradePeak = 101;

    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const sells = deps.broker.account.orders.filter((o) => o.side === "SELL");
    expect(sells.length).toBe(1);
    expect(sells[0].limit_price).toBe(0); // market order -- not a resting limit
    expect(sells[0].note).toContain("hard stop loss");
  });

  it("hard stop threshold is configurable per share", () => {
    // -$2.50/share stop: a shallower loss already fires.
    const deps = makeDeps({ livePrice: 99.5, nowTs: 2000 });
    deps.settings.stop_loss_dollars = 2.5;
    openPosition(deps, 100, 10); // unrealized = (99.5 - 100) * 10 = -$5 (=-$0.50/share)
    deps.state.openTradePeak = 100;

    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const sells = deps.broker.account.orders.filter((o) => o.side === "SELL");
    expect(sells.length).toBe(1);
    expect(sells[0].note).toContain("-$2.50/share");
  });

  it("stop_loss_dollars = 0 disables the hard stop entirely", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    deps.settings.stop_loss_dollars = 0;
    openPosition(deps, 100.5, 10); // -$55 unrealized, young and deep red
    deps.state.openTradePeak = 101;

    const acted = evaluate(deps);
    // No hard-stop sell. (Other exit rules still apply on their own
    // terms; a young red position qualifies for none of them.)
    const stopSells = deps.broker.account.orders.filter((o) => o.side === "SELL" && o.note.includes("hard stop"));
    expect(stopSells.length).toBe(0);
    expect(acted).toBe(deps.broker.account.orders.length > 0);
  });

  it("sells once unrealized profit hits the target", () => {
    const deps = makeDeps({ livePrice: 100.6, nowTs: 2000 });
    deps.settings.profit_lock_dollars = 5;
    openPosition(deps, 100, 10); // unrealized = 0.6*10 = 6 >= 5
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const sellOrders = deps.broker.account.orders.filter((o) => o.side === "SELL");
    expect(sellOrders.length).toBe(1);
    expect(sellOrders[0].note).toContain("profit target");
  });

  it("starts with a $0.50 profit target", () => {
    const below = makeDeps({ livePrice: 100.04, nowTs: 2000 }); // +$0.40 on 10 shares
    openPosition(below, 100, 10);
    evaluate(below);
    expect(below.broker.account.orders).toEqual([]);

    const above = makeDeps({ livePrice: 100.06, nowTs: 2000 }); // +$0.60
    openPosition(above, 100, 10);
    evaluate(above);
    expect(above.broker.account.orders[0].note).toContain("profit target $0.50");
  });

  it("still fills after a small dip, but never below the target", () => {
    const deps = makeDeps({ livePrice: 100.2, nowTs: 2000 });
    openPosition(deps, 100, 10); // target $0.50 -> 100.05 or better
    evaluate(deps);
    deps.broker.process("AAPL", 100.04, 2003);
    expect(deps.broker.position("AAPL").shares).toBe(10);
    deps.broker.process("AAPL", 100.1, 2006);
    expect(deps.broker.position("AAPL").shares).toBe(0);
    expect(deps.broker.account.realized_pnl).toBeCloseTo(1.0);
  });

  it("does not panic-sell at a loss (sells only complete green)", () => {
    const deps = makeDeps({ livePrice: 99.6, nowTs: 2000 }); // -$4: red, under the -$5 hard stop
    openPosition(deps, 100, 10);
    deps.state.openTradeTs = deps.nowTs; // brand new position (0s old)
    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.filter((o) => o.side === "SELL")).toEqual([]);
  });

  it("a large dollar loss hits the -$5 hard stop and sells at market immediately", () => {
    const deps = makeDeps({ livePrice: 99.4, nowTs: 2000 }); // -$60 on 100 shares
    openPosition(deps, 100, 100);
    deps.state.openTradeTs = deps.nowTs; // brand new: no age gate applies
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const sells = deps.broker.account.orders.filter((o) => o.side === "SELL");
    expect(sells.length).toBe(1);
    expect(sells[0].limit_price).toBe(0); // market
    expect(sells[0].note).toContain("hard stop loss");
  });

  it("never sells a shallow loss while too young (under min_loss_exit_age_sec)", () => {
    const deps = makeDeps({ livePrice: 99.7, nowTs: 2000 }); // -$3, under the hard stop
    openPosition(deps, 100, 10);
    deps.state.openTradeTs = deps.nowTs - 10; // only 10s old, min_loss_exit_age_sec=300
    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("holds a shallow losing position past 300s instead of resting a below-cost sell", () => {
    const deps = makeDeps({ livePrice: 99.7, nowTs: 2000 }); // -$3, under the hard stop
    openPosition(deps, 100, 10);
    deps.state.openTradeTs = deps.nowTs - 301; // just past min_loss_exit_age_sec
    deps.state.openTradePeak = 100; // peak never exceeded avg_price -- no green exit available
    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.filter((o) => o.side === "SELL")).toEqual([]);
  });

  it("rests a 300s stale-peak sell when the position was once in profit", () => {
    const deps = makeDeps({ livePrice: 99.7, nowTs: 2000 }); // -$3 now, was up big
    openPosition(deps, 100, 10);
    deps.state.openTradeTs = deps.nowTs - 301;
    deps.state.openTradePeak = 105; // was once up $5/share
    const acted = evaluate(deps);
    const sellOrders = deps.broker.account.orders.filter((o) => o.side === "SELL");
    expect(sellOrders.length).toBe(1);
    expect(sellOrders[0].note).toContain("300s stale, peak exit");
    expect(sellOrders[0].limit_price).toBeCloseTo(105, 2);
  });

  it("take-profit fires once pct crosses take_profit_pct and min hold has elapsed", () => {
    // Small avg_price (1 share @ $10) so a %-move just over take_profit_pct
    // (3.0%) stays under every $-denominated higher-priority rule
    // (profit target $0.50, aged_profit_take $3) in absolute dollar terms:
    // 3.1% of $10 = $0.31, well under both.
    const deps = makeDeps({ livePrice: 10.31, nowTs: 2000 });
    openPosition(deps, 10, 1);
    deps.state.openTradeTs = deps.nowTs - 301; // past min hold (300s, not in startup grace)
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    expect(deps.broker.account.orders[0].note).toContain("TP");
  });

  it("take-profit is a hard override that fires even before the minimum hold window elapses", () => {
    // Verified against the C++ source directly (autotrader_bot.cpp
    // around the take-profit check): take_profit_pct is checked and
    // fires BEFORE the minHold/heldLongEnough gate even exists in the
    // function -- only the plain swing-high sellHigh() path below it
    // waits for minHold. TP itself is a hard override, same tier as
    // profit-lock/panic/aged-profit-take above it.
    const deps = makeDeps({ livePrice: 10.31, nowTs: 2000 });
    openPosition(deps, 10, 1);
    deps.state.openTradeTs = deps.nowTs - 10; // well under 300s min hold -- shouldn't matter for TP
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    expect(deps.broker.account.orders[0].note).toContain("TP");
  });

  it("trend-reversal trailing stop fires after arming and retracing", () => {
    // 1 share so dollar-denominated higher-priority rules (profit-lock
    // $5, aged-profit-take $3) don't fire first: unrealized here is
    // only $1 (101-100), well under both, while the trailing-stop
    // retrace math is scaled the same way (peak-to-current, also $1
    // scale) so trend_reversal_pct (1.0%) is what actually trips it.
    const deps = makeDeps({ livePrice: 101, nowTs: 2000 });
    openPosition(deps, 100, 1);
    deps.settings.profit_lock_dollars = 5; // keep the profit target out of the way
    deps.state.openTradeTs = deps.nowTs - 301; // old enough that the 300s rules don't apply (pct is positive anyway)
    deps.state.openTradePeak = 103; // armed (peakGain = 3*1=3 >= arm $1), retrace 103->101 = 1.94% >= 1.0% threshold, $2 < $3 aged-profit-take
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    expect(deps.broker.account.orders[0].note).toContain("trend reversal");
  });

  it("cover-short safety net fires if shares go negative", () => {
    const deps = makeDeps({ livePrice: 100, nowTs: 2000 });
    const pos = deps.broker.position(deps.symbol);
    pos.shares = -5;
    pos.avg_price = 100;
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    const buyOrders = deps.broker.account.orders.filter((o) => o.side === "BUY");
    expect(buyOrders.length).toBe(1);
    expect(buyOrders[0].shares).toBe(5);
    expect(buyOrders[0].note).toContain("cover short");
  });
});

describe("evaluate() -- market-open warmup and spike-swing proportion", () => {
  it("refuses buys during the market-open warmup", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000, buyWarmupRemainingSec: 600 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    const logs: string[] = [];
    deps.log = (m) => logs.push(m);
    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
    expect(logs.some((m) => m.includes("warmup"))).toBe(true);
  });

  it("refuses buys while swings are out of proportion and the price is mid-range", () => {
    const deps = makeDeps({ livePrice: 98, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs); // window low 95
    deps.spikeAvg = { dayAvgPct: 0, prevDayAvgPct: 10, recentAvgPct: 0.2, expectedPct: 7.06, inProportion: false, prevDaySwings: 3 };
    const acted = evaluate(deps);
    expect(acted).toBe(false);
    expect(deps.broker.account.orders.length).toBe(0);
  });

  it("waives the proportion gate at the spike-down: the fresh window low always gets bought", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs); // live price AT the window low
    deps.spikeAvg = { dayAvgPct: 0, prevDayAvgPct: 10, recentAvgPct: 0.2, expectedPct: 7.06, inProportion: false, prevDaySwings: 3 };
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    expect(deps.broker.account.orders.some((o) => o.side === "BUY")).toBe(true);
  });

  it("buys when swings are in proportion and every other gate passes", () => {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.spikeAvg = { dayAvgPct: 9.8, prevDayAvgPct: 10, recentAvgPct: 9.5, expectedPct: 9.85, inProportion: true, prevDaySwings: 3 };
    const acted = evaluate(deps);
    expect(acted).toBe(true);
    expect(deps.broker.account.orders.some((o) => o.side === "BUY")).toBe(true);
  });
});

describe("evaluate() -- hyper_trade mode", () => {
  function dipDeps(hyper: boolean) {
    const deps = makeDeps({ livePrice: 95, nowTs: 2000 });
    deps.settings.hyper_trade = hyper;
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    return deps;
  }

  it("OFF: buys rest a lowball limit as always", () => {
    const deps = dipDeps(false);
    expect(evaluate(deps)).toBe(true);
    const buy = deps.broker.account.orders.find((o) => o.side === "BUY")!;
    expect(buy.note).toContain("lowball");
    expect(buy.limit_price).toBeGreaterThan(0);
  });

  it("ON: buys at market the moment the low is seen", () => {
    const deps = dipDeps(true);
    expect(evaluate(deps)).toBe(true);
    const buy = deps.broker.account.orders.find((o) => o.side === "BUY")!;
    expect(buy.note).toContain("hyper buy");
    expect(buy.limit_price).toBe(0); // MKT marker
  });

  it("ON: a just-bought position immediately gets a sell for the next spike (no min hold)", () => {
    const deps = dipDeps(true);
    expect(evaluate(deps)).toBe(true);
    // The market buy fills on the next broker process cycle.
    deps.nowTs += 1;
    deps.livePrice = 95.4; // slightly above cost, below profit target
    deps.broker.process(deps.symbol, deps.livePrice, deps.nowTs);
    expect(deps.broker.position(deps.symbol).shares).toBeGreaterThan(0);
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.state.openTradeTs = deps.nowTs - 1;
    evaluate(deps);
    const sells = deps.broker.account.orders.filter((o) => o.side === "SELL");
    expect(sells.some((o) => o.note.includes("highball"))).toBe(true); // resting sell for the next spike
  });

  it("OFF: the same young position waits out the minimum hold", () => {
    const deps = dipDeps(false);
    expect(evaluate(deps)).toBe(true);
    deps.nowTs += 1;
    deps.livePrice = 95.4;
    warmUpSwingHistory(deps, [105, 102, 100, 98, 95], deps.nowTs);
    deps.state.openTradeTs = deps.nowTs - 1;
    evaluate(deps);
    const sells = deps.broker.account.orders.filter((o) => o.side === "SELL" && o.note.includes("highball"));
    expect(sells.length).toBe(0); // min hold still applies without the toggle
  });
});
