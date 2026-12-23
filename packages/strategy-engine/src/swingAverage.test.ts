import { describe, it, expect } from "vitest";
import { Bar } from "@cpptrader/shared";
import { swingAverageStats } from "./swingAverage.js";

function bar(c: number, t: number): Bar {
  return { o: c, h: c, l: c, c, t, v: 1000 };
}

// 10% up-legs across "yesterday": 100 -> 110 -> 100 -> 110 ...
function prevDayBars(): Bar[] {
  const prices = [100, 105, 110, 105, 100, 105, 110];
  return prices.map((c, i) => bar(c, 86_000 + i * 300));
}

describe("swingAverageStats", () => {
  const nowTs = 2 * 86400 + 1000; // two UTC days after the "previous day" bars

  it("blends the previous day (weighted most) with the last 25 minutes", () => {
    // Recent tape also swings ~10%: 100 -> 110 -> 100 -> 110.
    const ticks: Array<[number, number]> = [];
    const prices = [100, 105, 110, 105, 100, 105, 110];
    prices.forEach((p, i) => ticks.push([nowTs - (prices.length - i) * 60, p]));
    const s = swingAverageStats(prevDayBars(), ticks, nowTs);
    expect(s).not.toBeNull();
    expect(s!.inProportion).toBe(true);
    expect(s!.prevDaySwings).toBe(2);
    // prev day avg = 10%, recent avg = 10%, expected = 0.7*10 + 0.3*10 = 10
    expect(s!.expectedPct).toBeCloseTo(10, 5);
  });

  it("flags out-of-proportion swings: wildly oversized recent tape", () => {
    // The band is +/- 10 percentage POINTS. Yesterday swung ~10%; a
    // recent tape spiking 30%+ legs is genuinely out of character.
    const ticks: Array<[number, number]> = [];
    const prices = [100, 115, 130, 115, 100, 115, 130];
    prices.forEach((p, i) => ticks.push([nowTs - (prices.length - i) * 60, p]));
    const s = swingAverageStats(prevDayBars(), ticks, nowTs);
    expect(s).not.toBeNull();
    expect(s!.inProportion).toBe(false);
  });

  it("a slightly smaller recent tape stays in proportion (0.2% vs 10% is only 9.8 points)", () => {
    // Recent tape wiggles ~0.2% while yesterday's swings were 10% --
    // 9.8 points apart, inside the +/- 10 point band.
    const ticks: Array<[number, number]> = [];
    const prices = [100, 100.1, 100.2, 100.1, 100, 100.1, 100.2];
    prices.forEach((p, i) => ticks.push([nowTs - (prices.length - i) * 60, p]));
    const s = swingAverageStats(prevDayBars(), ticks, nowTs);
    expect(s).not.toBeNull();
    expect(s!.inProportion).toBe(true);
  });

  it("returns null without a complete previous day", () => {
    const ticks: Array<[number, number]> = [[nowTs - 60, 100], [nowTs, 101]];
    expect(swingAverageStats([], ticks, nowTs)).toBeNull();
  });
});
