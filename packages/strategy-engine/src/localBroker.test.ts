import { describe, it, expect } from "vitest";
import { LocalBroker, BUY_DEBOUNCE_SEC, PLACEMENT_LATENCY_SEC } from "./localBroker.js";

describe("LocalBroker (port of PaperTrader3Broker.cpp)", () => {
  it("BUY fill uses the weighted-average cost formula", () => {
    const b = new LocalBroker(10000);
    const t0 = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "autobot (lowball)", t0);
    // promote SUBMITTING -> OPEN
    b.process("AAPL", 0, t0 + PLACEMENT_LATENCY_SEC + 0.01);
    // fill at 100 (BUY fills when price <= limit)
    b.process("AAPL", 100, t0 + PLACEMENT_LATENCY_SEC + 0.02);

    const pos = b.position("AAPL");
    expect(pos.shares).toBe(10);
    expect(pos.avg_price).toBeCloseTo(100, 6);
    expect(b.account.cash).toBeCloseTo(10000 - 1000, 6);
  });

  it("second BUY blends weighted-average cost correctly", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "autobot (lowball)", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    // second buy must wait out the debounce
    t += BUY_DEBOUNCE_SEC + 0.01;
    b.submitLimit("AAPL", "BUY", 10, 120, "autobot (lowball)", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 120, t);

    const pos = b.position("AAPL");
    expect(pos.shares).toBe(20);
    // (10*100 + 10*120) / 20 = 110
    expect(pos.avg_price).toBeCloseTo(110, 6);
  });

  it("BUY within debounce window throws", () => {
    const b = new LocalBroker(10000);
    const t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "autobot (lowball)", t);
    expect(() => b.submitLimit("AAPL", "BUY", 5, 100, "autobot (lowball)", t + 1)).toThrow(/debounce|another buy/i);
  });

  it("SELL fill computes real pnl against avg_price, not zero", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    t += 1;
    b.submitLimit("AAPL", "SELL", 10, 110, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 110, t);

    expect(b.account.realized_pnl).toBeCloseTo(100, 6); // (110-100)*10
    const pos = b.position("AAPL");
    expect(pos.shares).toBe(0);
    expect(pos.avg_price).toBe(0);
  });

  it("a market SELL fills below cost -- panic, sell-now and the hard stop are never blocked", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    t += 1;
    b.submitMarket("AAPL", "SELL", 10, "sell now", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 95, t); // red market sell must execute at the live price

    expect(b.position("AAPL").shares).toBe(0);
    expect(b.account.realized_pnl).toBeCloseTo(-50, 6); // (95-100)*10
  });

  it("a manual SELL fills below cost at the live market price", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    t += 1;
    b.submitLimit("AAPL", "SELL", 10, 90, "manual (sell limit)", t, false, true);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 95, t); // limit 90 is fillable at 95; below cost must still fill

    expect(b.position("AAPL").shares).toBe(0);
    expect(b.account.realized_pnl).toBeCloseTo(-50, 6); // filled at the live price 95
  });

  it("a manual-override SELL target fills below cost when its price is reached", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    t += 1;
    b.submitLimit("AAPL", "SELL", 10, 95, "autobot (manual override)", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 95, t);

    expect(b.position("AAPL").shares).toBe(0);
    expect(b.account.realized_pnl).toBeCloseTo(-50, 6);
  });

  it("a manual BUY bypasses the automatic buy gate and debounce", () => {
    const b = new LocalBroker(10000);
    b.buyGate = () => "blocked by the automatic strategy";
    const t = 1000;
    expect(() => b.submitLimit("AAPL", "BUY", 10, 100, "autobot (lowball)", t)).toThrow(/Refusing BUY/);
    expect(() => b.submitLimit("AAPL", "BUY", 10, 100, "manual (buy limit)", t, false, true)).not.toThrow();
    // A second manual buy doesn't wait out the automatic debounce either.
    expect(() => b.submitLimit("AAPL", "BUY", 5, 100, "autobot (manual override)", t + 1, false, true)).not.toThrow();
  });

  it("ignores a non-finite (NaN) price instead of poisoning positions or cash", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", Number.NaN, t);

    expect(b.position("AAPL").shares).toBe(0);
    expect(b.account.cash).toBe(10000);
    expect(Number.isFinite(b.account.cash)).toBe(true);
  });

  it("a SELL below cost never fills; it fills only once the price is green", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    t += 1;
    b.submitLimit("AAPL", "SELL", 10, 90, "", t); // willing to dump underwater...
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 90, t); // ...but the price is below cost
    expect(b.position("AAPL").shares).toBe(10); // not sold at a loss
    expect(b.account.realized_pnl).toBe(0);

    b.process("AAPL", 100, t + 1); // still exactly at cost -- not green yet
    expect(b.position("AAPL").shares).toBe(10);

    b.process("AAPL", 101, t + 2); // green
    expect(b.position("AAPL").shares).toBe(0);
    expect(b.account.realized_pnl).toBeGreaterThan(0);
  });

  it("SELL clamps to available shares instead of overselling into a short", () => {
    const b = new LocalBroker(10000);
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 5, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    t += 1;
    const order = b.submitLimit("AAPL", "SELL", 999, 90, "", t); // request far more than held
    expect(order.shares).toBe(5); // clamped down to what's actually held
  });

  it("SELL throws if nothing is available at all", () => {
    const b = new LocalBroker(10000);
    expect(() => b.submitLimit("AAPL", "SELL", 5, 90, "", 1000)).toThrow(/would open a short/);
  });

  it("mirrorFill callback fires exactly once per real fill, after local bookkeeping", () => {
    const mirrored: Array<[string, string, number]> = [];
    const b = new LocalBroker(10000, (symbol, side, shares) => {
      mirrored.push([symbol, side, shares]);
    });
    let t = 1000;
    b.submitLimit("AAPL", "BUY", 10, 100, "", t);
    t += PLACEMENT_LATENCY_SEC + 0.01;
    b.process("AAPL", 100, t);

    expect(mirrored).toEqual([["AAPL", "BUY", 10]]);
  });

  it("order EXPIRES if it crosses a local calendar day unfilled", () => {
    const b = new LocalBroker(10000);
    const day1 = new Date(2024, 0, 1, 23, 0, 0).getTime() / 1000;
    const day2 = new Date(2024, 0, 2, 1, 0, 0).getTime() / 1000;
    b.submitLimit("AAPL", "BUY", 10, 50, "", day1); // cap far below any price we'll test with
    b.process("AAPL", 0, day1 + PLACEMENT_LATENCY_SEC + 0.01); // promote to OPEN, no fill (price=0 skips matching)
    b.process("AAPL", 999, day2); // next day, never filled
    const order = b.account.orders[0];
    expect(order.status).toBe("EXPIRED");
  });
});
