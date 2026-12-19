import { describe, it, expect } from "vitest";
import { handleManualOverride } from "./manualOverride.js";
import { LocalBroker } from "./localBroker.js";

describe("handleManualOverride", () => {
  it("holding: rests a SELL at the fixed override price", () => {
    const broker = new LocalBroker(10000);
    const pos = broker.position("AAPL");
    pos.shares = 10;
    pos.avg_price = 90;

    handleManualOverride(broker, "AAPL", 95, pos, { sell_price: 100, dollars: 500 }, 1000, () => {});

    const sellOrders = broker.account.orders.filter((o) => o.side === "SELL");
    expect(sellOrders.length).toBe(1);
    expect(sellOrders[0].limit_price).toBe(100);
    expect(sellOrders[0].note).toContain("manual override");
  });

  it("holding with no sell_price set: does nothing", () => {
    const broker = new LocalBroker(10000);
    const pos = broker.position("AAPL");
    pos.shares = 10;
    pos.avg_price = 90;

    handleManualOverride(broker, "AAPL", 95, pos, { dollars: 500 }, 1000, () => {});
    expect(broker.account.orders.length).toBe(0);
  });

  it("flat: rests a BUY sized to override.dollars, not trade_dollars", () => {
    const broker = new LocalBroker(10000);
    const pos = broker.position("AAPL");

    handleManualOverride(broker, "AAPL", 50, pos, { buy_price: 10, dollars: 250 }, 1000, () => {});

    const buyOrders = broker.account.orders.filter((o) => o.side === "BUY");
    expect(buyOrders.length).toBe(1);
    expect(buyOrders[0].limit_price).toBe(10);
    expect(buyOrders[0].shares).toBe(25); // 250 / 10
  });

  it("flat with insufficient cash: quietly does nothing (no throw)", () => {
    const broker = new LocalBroker(100); // tiny cash
    const pos = broker.position("AAPL");

    expect(() =>
      handleManualOverride(broker, "AAPL", 50, pos, { buy_price: 10, dollars: 5000 }, 1000, () => {})
    ).not.toThrow();
    expect(broker.account.orders.length).toBe(0);
  });

  it("swing override: buys at the low, then sells at the high even below the buy cost", () => {
    const broker = new LocalBroker(10000);
    const swing = { buy_price: 100, sell_price: 95, dollars: 1000 };
    let t = 1000;

    // Flat at 99: rests the lowball BUY at 100, which fills at the live price.
    const pos = broker.position("AAPL");
    handleManualOverride(broker, "AAPL", 99, pos, swing, t, () => {});
    t += 0.3;
    broker.process("AAPL", 99, t);
    expect(broker.position("AAPL").shares).toBe(10);
    expect(broker.position("AAPL").avg_price).toBeCloseTo(99, 6);

    // Holding at 94: rests the SELL high at 95.
    handleManualOverride(broker, "AAPL", 94, broker.position("AAPL"), swing, t, () => {});
    const sellOrders = broker.account.orders.filter((o) => o.side === "SELL" && o.status !== "CANCELLED");
    expect(sellOrders.length).toBe(1);
    expect(sellOrders[0].limit_price).toBe(95);

    // Price reaches the high: sells at 95 even though that is below the $99 cost.
    t += 0.3;
    broker.process("AAPL", 95, t);
    expect(broker.position("AAPL").shares).toBe(0);
    expect(broker.account.realized_pnl).toBeCloseTo(-40, 6); // (95-99)*10
  });

  it("flat buy bypasses the automatic buy gate", () => {
    const broker = new LocalBroker(10000);
    broker.buyGate = () => "blocked by auto rules";
    const pos = broker.position("AAPL");
    expect(() =>
      handleManualOverride(broker, "AAPL", 50, pos, { buy_price: 49, dollars: 490 }, 1000, () => {})
    ).not.toThrow();
    expect(broker.account.orders.filter((o) => o.side === "BUY").length).toBe(1);
  });

  it("does not replace an already-fillable standing order", () => {
    const broker = new LocalBroker(10000);
    const pos = broker.position("AAPL");
    broker.submitLimit("AAPL", "BUY", 10, 50, "autobot (manual override)", 1000);

    // live price already at/below the standing cap -- let it sit
    handleManualOverride(broker, "AAPL", 50, pos, { buy_price: 55, dollars: 1000 }, 1001, () => {});

    const buyOrders = broker.account.orders.filter((o) => o.side === "BUY");
    expect(buyOrders.length).toBe(1);
    expect(buyOrders[0].limit_price).toBe(50); // unchanged
  });
});
