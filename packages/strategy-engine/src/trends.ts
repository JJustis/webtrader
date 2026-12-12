import { Bar } from "@cpptrader/shared";

export type TrendReading = "up" | "down" | "flat";

// Faithful port of autotrader_bot.cpp's maybeRefreshWeeklyTrend/
// maybeRefreshYearlyTrend classification math (identical formula,
// different source bars -- weekly_bars(20) vs history_bars("1y","1wk")).
export function classifyTrend(closes: number[]): TrendReading {
  const first = closes[0];
  const last = closes[closes.length - 1];
  const overallPct = first !== 0 ? ((last - first) / first) * 100.0 : 0.0;
  const half = Math.floor(closes.length / 2);
  let firstHalfAvg = 0;
  for (let i = 0; i < half; i++) firstHalfAvg += closes[i];
  firstHalfAvg /= half;
  let secondHalfAvg = 0;
  for (let i = half; i < closes.length; i++) secondHalfAvg += closes[i];
  secondHalfAvg /= closes.length - half;
  const driftPct = firstHalfAvg !== 0 ? ((secondHalfAvg - firstHalfAvg) / firstHalfAvg) * 100.0 : 0.0;

  if (overallPct > 3 && driftPct > 0) return "up";
  if (overallPct < -3 && driftPct < 0) return "down";
  return "flat";
}

// "Hiked up then crashed at the end" check -- a running peak that
// later gave back 10%+ isn't a clean sustained climb, even if the
// overall first-to-last move still reads "up".
export function hadBigDip(closes: number[]): boolean {
  let peak = closes[0];
  for (const c of closes) {
    peak = Math.max(peak, c);
    if (peak > 0 && ((peak - c) / peak) * 100.0 >= 10.0) return true;
  }
  return false;
}

export function confirmedUptrend(weekly: TrendReading | "", yearly: TrendReading | "", yearlyHadBigDip: boolean): boolean {
  if (weekly !== "up" || yearly !== "up") return false;
  return !yearlyHadBigDip;
}

// Loosened per direct feedback in the original app (AMZN: a plain 20wk-
// down reading was blocking a buy on an otherwise healthy swing-range
// dip) -- a 20wk downtrend alone is enough; 1yr agreeing is no longer
// required.
export function confirmedDowntrend(weekly: TrendReading | ""): boolean {
  return weekly === "down";
}

export interface FlatTrendResult {
  isFlat: boolean;
  recurringHigh: number;
}

// 5-day flat/near-breakeven trend classification from daily bars,
// faithful port of flatTrendSnapshot()'s background-fetch logic
// (the async/caching wrapper belongs at the isolate-scheduler layer;
// this is the pure classification given already-fetched bars).
export const FLAT_TREND_MAX_NET_PCT = 0.1;
export const FLAT_TREND_REFRESH_SEC = 3600.0;
export const FLAT_TREND_MAX_HOLD_SEC = 28.0 * 3600.0;

export function classifyFlatTrend(bars: Bar[]): FlatTrendResult | null {
  if (bars.length < 3) return null; // not enough real days to judge a 5-day trend

  const firstOpen = bars[0].o;
  const lastClose = bars[bars.length - 1].c;
  const netPct = firstOpen !== 0 ? ((lastClose - firstOpen) / firstOpen) * 100.0 : 0.0;
  const isFlat = Math.abs(netPct) <= FLAT_TREND_MAX_NET_PCT;

  // A "recurring" high is a price level (rounded to the cent) that
  // appears as the day's high on more than one of the last 5 days.
  let recurringHigh = 0.0;
  if (isFlat) {
    const highCounts = new Map<number, number>();
    for (const b of bars) {
      const rounded = Math.round(b.h * 100.0) / 100.0;
      highCounts.set(rounded, (highCounts.get(rounded) ?? 0) + 1);
    }
    for (const [price, count] of highCounts) {
      if (count >= 2 && price > recurringHigh) recurringHigh = price;
    }
  }

  return { isFlat, recurringHigh };
}
