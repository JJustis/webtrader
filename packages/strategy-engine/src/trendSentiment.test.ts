import { describe, it, expect } from "vitest";
import { Bar } from "@cpptrader/shared";
import { trendSentimentScore } from "./swingAverage.js";

function bar(c: number, t: number): Bar {
  return { o: c, h: c, l: c, c, t, v: 1000 };
}

// A day of 5-minute bars, one per ~5min, ending "now".
function dayBars(prices: number[], endTs: number, stepSec = 300): Bar[] {
  return prices.map((c, i) => bar(c, endTs - (prices.length - 1 - i) * stepSec));
}

const now = 3 * 86400; // a UTC boundary well inside the last day window

describe("trendSentimentScore -- direction now grades the stock", () => {
  it("flat over 24h grades positive; a falling day grades negative, weighted harder", () => {
    const flat = trendSentimentScore(dayBars([100, 100.2, 99.9, 100.1, 100, 100.1, 100, 99.9, 100, 100.2, 100.1, 100], now), "");
    const down = trendSentimentScore(dayBars([100, 99.5, 99, 98.5, 98, 97.5, 97, 96.5, 97, 97.2, 97, 97], now), "");
    const up = trendSentimentScore(dayBars([100, 100.5, 101, 101.5, 102, 102.5, 103, 103.2, 103, 103.4, 103.5, 103.6], now), "");
    expect(flat).toBeGreaterThan(0); // flat 24h = positive
    expect(down).toBeLessThan(0); // negative last trading day = negative
    expect(up).toBeGreaterThan(flat);
    // Down 3% should hurt more than an equal 3% up helps.
    expect(Math.abs(down)).toBeGreaterThan(up - 0.1);
  });

  it("wider percentage swings grade the stock higher", () => {
    const narrow = trendSentimentScore(dayBars([100, 100.5, 100, 100.5, 100, 100.5, 100, 100.2, 100, 100.5, 100.3, 100], now), "");
    const wide = trendSentimentScore(dayBars([100, 104, 100, 104, 100, 104, 100, 103, 100.5, 104, 100.5, 104], now), "");
    expect(wide).toBeGreaterThan(narrow + 0.5);
  });

  it("a negative 20-week trend is penalized; the up side earns its bonus by trend size elsewhere", () => {
    const bars = dayBars([100, 101, 100.5, 101, 100.8, 101.2, 101, 100.9, 101, 101.1, 101, 101.2], now);
    const weeklyDown = trendSentimentScore(bars, "down");
    const weeklyUp = trendSentimentScore(bars, "up");
    // Down costs WEEKLY_DOWN_PENALTY; up adds nothing here (its bonus
    // is the pct-based weeklyTrendBonus, computed at trend refresh).
    expect(weeklyDown).toBeLessThan(weeklyUp - 2.5);
    expect(weeklyUp).toBeGreaterThanOrEqual(0);
  });

  it("a wide-swing up stock beats a dead-falling 20-week downtrend stock", () => {
    const earner = trendSentimentScore(dayBars([100, 104, 100, 104, 100, 104, 101, 103, 101, 104, 101.5, 104], now), "up");
    const loser = trendSentimentScore(dayBars([100, 99, 98, 97, 96, 95, 94, 93.5, 94, 94.2, 94, 94], now), "down");
    expect(earner).toBeGreaterThan(loser);
  });
});
