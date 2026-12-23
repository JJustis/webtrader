
// ---- Ticker culling ----------------------------------------------------
//
// The watchlist is a scarce resource (300-symbol cap, tiered ticking).
// Culling trims the lowest-ranked watched stocks -- ones with negative
// sentiment AND a 20-week downtrend AND a loss over the past week --
// so discovery keeps the list full of stocks actually worth trading.
// A stock failing just one of the tests stays. See cullCandidates().

export const CULL_MAX_PER_CYCLE = 5; // trim at most this many per pass
export const CULL_MIN_WATCHLIST = 10; // never cull below this many watched
export const CULL_EVERY_SEC = 600.0; // one pass every 10 minutes
// -25% or worse over 20 weeks: culled unconditionally (no week check).
export const CULL_WEEK_DROP_PCT = -25.0;
// -10% or worse over 20 weeks: culled when the passed week is down too.
export const CULL_MODERATE_DROP_PCT = -10.0;
// -40% or worse over 20 weeks: culled IMMEDIATELY when first reported
// (no 10-minute wait, no watchlist floor) -- a deep wreck is dead money.
export const CULL_DEEP_DROP_PCT = -40.0;

export function shouldCull(sentiment: number, weeklyTrend: string, weekPct: number): boolean {
  return sentiment < 0 && weeklyTrend === "down" && weekPct < 0;
}

/** Worst first (most negative sentiment leads). */
export function rankCullCandidates(
  candidates: Array<{ symbol: string; sentiment: number; weeklyTrend: string; weekPct: number }>
): Array<{ symbol: string; sentiment: number; weeklyTrend: string; weekPct: number }> {
  return candidates
    .filter((c) => shouldCull(c.sentiment, c.weeklyTrend, c.weekPct))
    .sort((a, b) => a.sentiment - b.sentiment);
}

export interface CullCandidate {
  symbol: string;
  sentiment: number;
  weeklyTrend: string;
  /** % change of the past week (5 trading days) of closes */
  weekPct: number;
  /** % change over the past 20 weeks */
  twentyWeekPct: number;
}

/**
 * Cull verdict: EITHER a 20-week drop of -25% or worse (no other
 * check -- the depth alone ends it), OR a -10%+ 20-week drop WHEN the
 * passed week is also negative, OR a down 20-week trend combined with
 * a negative week. Anything with money or user intent on it is
 * filtered out by the caller before this runs.
 */
export function cullCandidates(input: Array<CullCandidate>): CullCandidate[] {
  return input
    .filter(
      (c) =>
        c.twentyWeekPct <= CULL_DEEP_DROP_PCT || // -40%+: culled immediately, depth alone
        c.twentyWeekPct <= CULL_WEEK_DROP_PCT || // -25%+: depth alone
        (c.twentyWeekPct <= CULL_MODERATE_DROP_PCT && c.weekPct < 0) || // -10%+ and the week is down too
        (c.weeklyTrend === "down" && c.weekPct < 0)
    )
    .sort((a, b) => a.twentyWeekPct - b.twentyWeekPct); // deepest drop first
}
