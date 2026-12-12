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
