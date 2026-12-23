import { Bar } from "@cpptrader/shared";
import { idealSwingTrades } from "./backtest.js";

// Spike-swing average: the educated-guess layer that decides WHEN a
// stock is worth trading. The average size of the previous day's
// swings (weighted most) blended with the average of the swings in
// the last 25 minutes is the "expected swing". A stock only gets
// bought when its recent swings are IN PROPORTION to that expectation
// -- within +/- PROPORTION_TOL_PCT of it -- so the strategy trades
// swings shaped like the ones it has been rehearsing, buying at the
// low and selling at the projected high.
//
// Uses the same pivot detection as the backtest (idealSwingTrades), so
// "swing" means the same thing everywhere: a real trough->peak move,
// with penny-level noise folded away.

export const PROPORTION_TOL_PCT = 10.0; // +/- 10 percentage POINTS of swing size
export const SPIKE_RECENT_WINDOW_SEC = 1500.0; // the most recent 25 minutes
// Previous day's swings drive the expectation most; the live 25-minute
// tape adapts it to today's volatility.
export const PREV_DAY_WEIGHT = 0.7;
export const RECENT_WEIGHT = 0.3;

export interface SwingAverageStats {
  /** average swing size (%) of the PREVIOUS DAY's up-legs */
  prevDayAvgPct: number;
  /** average swing size (%) of the up-legs in the last 25 minutes */
  recentAvgPct: number;
  /** blended expectation (%) -- what the next swing should measure */
  expectedPct: number;
  /** true when the recent swings are within +/-10% of the expectation */
  inProportion: boolean;
  /** how many previous-day swings the average was built from */
  prevDaySwings: number;
}

function legMovePct(buyPrice: number, sellPrice: number): number {
  return buyPrice > 0 ? ((sellPrice - buyPrice) / buyPrice) * 100.0 : 0;
}

function averageUpLegPct(bars: Bar[]): { avgPct: number; count: number } {
  const legs = idealSwingTrades(bars).legs;
  if (legs.length === 0) return { avgPct: 0, count: 0 };
  const avg = legs.reduce((n, l) => n + legMovePct(l.buyPrice, l.sellPrice), 0) / legs.length;
  return { avgPct: avg, count: legs.length };
}

/**
 * Builds the spike-swing expectation from the previous day's bars
 * (start to finish) and the live tick tape. The recent side uses the
 * LAST `recentWindowSec` of tape -- so once the market has been open
 * 30+ minutes, that window (25 min by default) is entirely today's
 * trading; earlier in the session it simply sees whatever the tape
 * holds, and returns null until a complete swing exists.
 */
export function swingAverageStats(
  prevDayBars: Bar[],
  recentTicks: Array<[number, number]>, // [ts, price] pairs, the live tape
  nowTs: number,
  recentWindowSec: number = SPIKE_RECENT_WINDOW_SEC
): SwingAverageStats | null {
  // Previous day only: everything before today's UTC day boundary.
  const dayStart = Math.floor(nowTs / 86400) * 86400;
  const prevDay = prevDayBars.filter((b) => b.t < dayStart && b.t >= dayStart - 2 * 86400);
  const prev = averageUpLegPct(prevDay);
  if (prev.count === 0) return null;

  // The live tape as pseudo-bars so the same pivot code runs on it.
  const recentBars = recentTicks
    .filter(([ts]) => ts >= nowTs - recentWindowSec)
    .map(([ts, price]) => ({ t: ts, o: price, h: price, l: price, c: price, v: 0 }));
  const recent = averageUpLegPct(recentBars);
  if (recent.count === 0) return null;

  const expectedPct = PREV_DAY_WEIGHT * prev.avgPct + RECENT_WEIGHT * recent.avgPct;
  if (!(expectedPct > 0)) return null;
  // The band is +/- 10 percentage POINTS of swing size -- a stock
  // swinging 0.3% against an expected 0.4% is well within bounds; only
  // a wild mismatch (recent swings several points off the expectation)
  // reads as out of character.
  const tolerance = PROPORTION_TOL_PCT;
  return {
    prevDayAvgPct: prev.avgPct,
    recentAvgPct: recent.avgPct,
    expectedPct,
    inProportion: Math.abs(recent.avgPct - expectedPct) <= tolerance,
    prevDaySwings: prev.count,
  };
}

// ---- Trend-aware sentiment grading ------------------------------------
//
// Sentiment must tell the truth about direction: a stock that is flat
// or up over the last 24 hours grades POSITIVE -- higher than one that
// fell during the last trading day -- and a negative 20-week trend
// lowers the grade strongly. The width of a stock's swings (its swing
// grade, % of value) adds on top, so wide-swing stocks grade for
// trading HIGHER than penny-trend ones. Negative moves are weighted
// harder than positive ones, keeping buyability with the high-earning
// stocks.

export const TREND_FLAT_BAND_PCT = 0.5; // |24h move| below this counts as flat
export const TREND_DAY_CAP = 3.0; // max positive credit from the 24h trend
export const TREND_NEGATIVE_WEIGHT = 1.5; // down-trends hurt 1.5x more than ups help
export const SWING_GRADE_WEIGHT = 0.3; // sentiment per 1% of swing width
export const SWING_GRADE_CAP_PCT = 10.0;
export const WEEKLY_DOWN_PENALTY = 3.0;

export function trendSentimentScore(bars: Bar[], weeklyTrend: string): number {
  if (bars.length < 10) return 0;
  const last = bars[bars.length - 1];
  const dayAgo = last.t - 86400;
  const window = bars.filter((b) => b.t >= dayAgo);
  if (window.length < 10) return 0;
  const first = window[0].c;
  const dayPct = first > 0 ? ((last.c - first) / first) * 100 : 0;

  let s = 0;
  // 24-hour trend: flat or up is positive (flat earns a floor of
  // +0.5 -- still above any negative-day stock); a down day weighs
  // 1.5x harder than an equal up day.
  if (dayPct >= -TREND_FLAT_BAND_PCT) {
    s += Math.min(TREND_DAY_CAP, Math.max(TREND_FLAT_BAND_PCT, dayPct));
  } else {
    s += dayPct * TREND_NEGATIVE_WEIGHT;
  }

  // Swing grade: the wider the stock's percentage swings, the higher
  // it grades for trading.
  const swingPct = idealSwingTrades(window).maxProfitPct;
  s += Math.min(SWING_GRADE_CAP_PCT, swingPct) * SWING_GRADE_WEIGHT;

  // The 20-week trend sets the floor: down = strongly negative, up =
  // mild positive.
  if (weeklyTrend === "down") s -= WEEKLY_DOWN_PENALTY;
  else if (weeklyTrend === "up") s += 1.0;

  return Math.round(s * 100) / 100;
}
