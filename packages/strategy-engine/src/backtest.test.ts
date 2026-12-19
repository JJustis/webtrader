import { describe, it, expect } from "vitest";
import { Bar } from "@cpptrader/shared";
import { idealSwingTrades, swingCapture } from "./backtest.js";
import { GeneticTuner } from "./geneticTuner.js";

function bar(c: number, t: number): Bar {
  return { o: c, h: c, l: c, c, t, v: 1000 };
}

describe("idealSwingTrades", () => {
  it("a monotonic rise is one ideal leg: buy first, sell last", () => {
    const bars = [100, 101, 102, 103, 104].map((c, i) => bar(c, 1000 + i * 300));
    const r = idealSwingTrades(bars);
    expect(r.legs.length).toBe(1);
    expect(r.legs[0].buyPrice).toBe(100);
    expect(r.legs[0].sellPrice).toBe(104);
    expect(r.maxProfit).toBeCloseTo(4, 6);
  });

  it("a zigzag produces several legs and the max profit is their sum", () => {
    // 100 -> 90 (down) -> 95 (up: leg 5) -> 85 (down) -> 91 (up: leg 6)
    const prices = [100, 95, 90, 92, 95, 92, 88, 85, 88, 91];
    const r = idealSwingTrades(prices.map((c, i) => bar(c, 1000 + i * 300)));
    expect(r.legs.length).toBe(2);
    expect(r.maxProfit).toBeCloseTo(11, 6); // (95-90) + (91-85)
  });

  it("a flat window has no ideal trades", () => {
    const bars = [100, 100, 100, 100, 100].map((c, i) => bar(c, 1000 + i * 300));
    const r = idealSwingTrades(bars);
    expect(r.legs.length).toBe(0);
    expect(r.maxProfit).toBe(0);
  });

  it("penny-level noise between pivots is not graded as a swing", () => {
    // Down 2, up 0.05, down 2, up 0.05: the 0.05 wriggles are below the
    // min-leg threshold and get folded into the bigger legs.
    const prices = [100, 98, 98.05, 96, 96.05, 94];
    const r = idealSwingTrades(prices.map((c, i) => bar(c, 1000 + i * 300)));
    expect(r.legs.length).toBe(0);
    expect(r.maxProfit).toBe(0);
  });

  it("swingCapture clamps to 0..1", () => {
    expect(swingCapture(5, 10)).toBe(0.5);
    expect(swingCapture(-5, 10)).toBe(0);
    expect(swingCapture(50, 10)).toBe(1);
    expect(swingCapture(5, 0)).toBe(0);
  });

  it("recordSwingCapture feeds the GA fitness and evolves", () => {
    const tuner = new GeneticTuner(4, 2, 3); // evolve every 2 samples
    const before = tuner.current();
    tuner.recordSwingCapture(1); // perfect capture
    tuner.recordSwingCapture(1); // triggers evolve
    expect(tuner.generationNumber()).toBe(1);
    expect(tuner.current()).toBeDefined();
    expect(before).toBeDefined();
  });
});

import { simulateSwingLegs } from "./backtest.js";

function leg(buyTs: number, buyPrice: number, sellTs: number, sellPrice: number) {
  return { buyTs, buyPrice, sellTs, sellPrice, profit: sellPrice - buyPrice };
}

describe("simulateSwingLegs -- every possible pair trains the GA", () => {
  const legs = [
    leg(1000, 90, 1400, 95), // 5.5% move: traded by default genome
    leg(1600, 100, 1900, 100.1), // 0.1% move: tiny
    leg(2400, 50, 3000, 55), // 10% move: traded
    leg(2600, 60, 3200, 66), // overlaps leg 3: its buy is before leg 3's cooldown ends
  ];

  it("trades wide swings and captures almost all of each", () => {
    const genome = { buffer_pct: 0.001, cooldown_sec: 45, momentum_guard_pct: 0.03 };
    const out = simulateSwingLegs(legs, genome);
    expect(out.length).toBe(4);
    // Leg 1: traded, entry 90*1.001, exit 95*0.999.
    expect(out[0].traded).toBe(true);
    expect(out[0].capture).toBeGreaterThan(0.95);
    // Leg 3 traded; leg 2 (0.1% move < 0.03% guard? no -- guard is 0.03, 0.1 > 0.03 so traded...)
  });

  it("the momentum guard skips swings smaller than its threshold", () => {
    const genome = { buffer_pct: 0.001, cooldown_sec: 45, momentum_guard_pct: 0.4 }; // 0.4% guard
    const out = simulateSwingLegs(legs, genome);
    // Leg 2's 0.1% move is under the 0.4% guard -> missed.
    expect(out[1].traded).toBe(false);
    expect(out[1].capture).toBe(0);
    // Legs 1 and 3 still traded.
    expect(out[0].traded).toBe(true);
    expect(out[2].traded).toBe(true);
  });

  it("the cooldown makes overlapping swings missed", () => {
    const genome = { buffer_pct: 0.001, cooldown_sec: 45, momentum_guard_pct: 0.03 };
    const out = simulateSwingLegs(legs, genome);
    // Leg 3 traded at sellTs 3000 -> cooldown until 3045; leg 4 buys at 2600 -- missed.
    expect(out[2].traded).toBe(true);
    expect(out[3].traded).toBe(false);
    expect(out[3].capture).toBe(0);
  });

  it("a bigger buffer_pct captures strictly less of each swing", () => {
    const tight = simulateSwingLegs([legs[0]], { buffer_pct: 0.0005, cooldown_sec: 45, momentum_guard_pct: 0.03 });
    const loose = simulateSwingLegs([legs[0]], { buffer_pct: 0.0025, cooldown_sec: 45, momentum_guard_pct: 0.03 });
    expect(loose[0].capture).toBeLessThan(tight[0].capture);
  });
});

import { replayDayTrades } from "./backtest.js";

describe("replayDayTrades -- the training replay performs the spike trades", () => {
  const genome = { buffer_pct: 0.001, cooldown_sec: 45, momentum_guard_pct: 0.03 };

  it("buys at each spike down and sells at each spike up, in dollars", () => {
    // Two clean 10% swings across the day: 100 -> 110 -> 100 -> 110.
    const prices = [100, 105, 110, 105, 100, 105, 110];
    const r = replayDayTrades(prices.map((c, i) => bar(c, 86_000 + i * 300)), genome, 1000);
    expect(r.trades.length).toBe(2);
    expect(r.totalPnl).toBeGreaterThan(0);
    // Each trade: ~10 shares ($1000 / ~$100), ~10% gain minus buffer slippage.
    for (const t of r.trades) {
      expect(t.shares).toBeGreaterThan(8);
      expect(t.pnl).toBeGreaterThan(80); // ~9.8% of $1000
      expect(t.exitPrice).toBeGreaterThan(t.entryPrice);
    }
    expect(r.capture).toBeGreaterThan(0.9);
    expect(r.barsReplayed).toBe(7);
  });

  it("respects the momentum guard: guarded swings are not traded", () => {
    const guarded = { ...genome, momentum_guard_pct: 50 }; // refuses everything
    const prices = [100, 105, 110, 105, 100, 105, 110];
    const r = replayDayTrades(prices.map((c, i) => bar(c, 86_000 + i * 300)), guarded, 1000);
    expect(r.trades.length).toBe(0);
    expect(r.totalPnl).toBe(0);
    expect(r.capture).toBe(0);
  });

  it("pays for the trade budget: bigger dollars, proportionally bigger P&L", () => {
    const prices = [100, 105, 110, 105, 100, 105, 110];
    const small = replayDayTrades(prices.map((c, i) => bar(c, 86_000 + i * 300)), genome, 500);
    const big = replayDayTrades(prices.map((c, i) => bar(c, 86_000 + i * 300)), genome, 2000);
    expect(big.totalPnl).toBeGreaterThan(small.totalPnl * 3.5);
  });
});
