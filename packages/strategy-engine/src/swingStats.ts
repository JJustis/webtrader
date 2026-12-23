import { SymbolState, SwingSnapshot } from "./engineState.js";

// Faithful port of autotrader_bot.cpp's recordPrice/windowedPrices/
// swingRange/swingAverage/cachedSwingSnapshot/recentMomentumPct/
// recentRangeWindow/recentRange120s/fastDropDetected.

// Minimum distinct samples required before swing/120s stats are
// trusted. Remote broker evaluation can run much faster than the
// provider anchor actually changes; counting duplicate anchors would
// treat the current price as a valid low after only a few ticks. Five
// distinct quotes gives the low/high/average a real warm-up window.
export const MIN_SWING_SAMPLES = 5;
export const SWING_REFRESH_SEC = 60.0; // cadence for cachedSwingSnapshot's recompute
export const SWING_WINDOW_SEC_DEFAULT = 300.0; // matches StrategySettings.swing_window_sec default

// The tape is kept long enough to serve the longest live-window user:
// the spike-average's 25-minute recent side (SPIKE_RECENT_WINDOW_SEC)
// plus headroom, whichever is longer -- so "the last 25 minutes" truly
// means 25 minutes of live cache, not just the 5-minute swing window.
export const TAPE_RETENTION_SEC = 1800.0; // 30 minutes of live cache

export function recordPrice(state: SymbolState, price: number, nowTs: number, swingWindowSec: number, sourceTs = 0.0): void {
  if (sourceTs > 0.0) {
    if (sourceTs <= state.lastRecordedSourceTs) return;
    state.lastRecordedSourceTs = sourceTs;
  }
  state.priceHistory.push([nowTs, price]);
  // Keep everything the swing window needs AND everything the 25-minute
  // spike-average needs -- the larger of the two cutoffs wins.
  const cutoff = nowTs - Math.max(swingWindowSec + 30, TAPE_RETENTION_SEC);
  while (state.priceHistory.length > 0 && state.priceHistory[0][0] < cutoff) {
    state.priceHistory.shift();
  }
}

function windowedPrices(state: SymbolState, nowTs: number, swingWindowSec: number): number[] {
  const cutoff = nowTs - swingWindowSec;
  return state.priceHistory.filter(([ts]) => ts >= cutoff).map(([, p]) => p);
}

export function swingRange(state: SymbolState, nowTs: number, swingWindowSec: number): { low: number; high: number } | null {
  const window = windowedPrices(state, nowTs, swingWindowSec);
  if (window.length < MIN_SWING_SAMPLES) return null;
  return { low: Math.min(...window), high: Math.max(...window) };
}

export function swingAverage(state: SymbolState, nowTs: number, swingWindowSec: number): number | null {
  const window = windowedPrices(state, nowTs, swingWindowSec);
  if (window.length < MIN_SWING_SAMPLES) return null;
  return window.reduce((a, b) => a + b, 0) / window.length;
}

// Refreshes on a fixed 5-minute-equivalent cadence (SWING_REFRESH_SEC),
// not every tick, so buy/sell targets hold steady long enough for a
// resting order to actually have a chance to fill.
export function cachedSwingSnapshot(
  state: SymbolState,
  nowTs: number,
  swingWindowSec: number
): SwingSnapshot {
  if (nowTs - state.swingSnapshot.computedTs < SWING_REFRESH_SEC) {
    return state.swingSnapshot;
  }
  const range = swingRange(state, nowTs, swingWindowSec);
  const avg = swingAverage(state, nowTs, swingWindowSec);
  state.swingSnapshot = {
    hasRange: range !== null,
    hasAvg: avg !== null,
    low: range?.low ?? state.swingSnapshot.low,
    high: range?.high ?? state.swingSnapshot.high,
    avg: avg ?? state.swingSnapshot.avg,
    computedTs: nowTs,
  };
  return state.swingSnapshot;
}

// 90s default lookback -- long enough to reflect a sustained climb
// while much shorter than the 5-min swing window.
export function recentMomentumPct(state: SymbolState, nowTs: number, lookbackSec = 90.0): number {
  if (state.priceHistory.length < 2) return 0.0;
  const cutoff = nowTs - lookbackSec;
  const recent = state.priceHistory.filter(([ts]) => ts >= cutoff).map(([, p]) => p);
  if (recent.length < 2 || recent[0] <= 0) return 0.0;
  return ((recent[recent.length - 1] - recent[0]) / recent[0]) * 100.0;
}

export function recentRangeWindow(
  state: SymbolState,
  nowTs: number,
  windowSec: number
): { low: number; high: number } | null {
  const cutoff = nowTs - windowSec;
  const recent = state.priceHistory.filter(([ts]) => ts >= cutoff).map(([, p]) => p);
  if (recent.length < MIN_SWING_SAMPLES) return null;
  return { low: Math.min(...recent), high: Math.max(...recent) };
}

export function recentRange120s(state: SymbolState, nowTs: number): { low: number; high: number } | null {
  return recentRangeWindow(state, nowTs, 120.0);
}

// True if position VALUE has dropped by at least fast_drop_dollars at
// ANY point within fast_drop_window_sec, regardless of whether total
// unrealized P/L is currently positive or negative -- looks for the
// single worst (highest-seen) price within the window, not just
// window-start vs now.
export function fastDropDetected(
  state: SymbolState,
  livePrice: number,
  shares: number,
  nowTs: number,
  fastDropWindowSec: number,
  fastDropDollars: number
): { detected: boolean; dropDollars: number } {
  const cutoff = nowTs - fastDropWindowSec;
  let worstPriceInWindow = livePrice;
  for (const [ts, p] of state.priceHistory) {
    if (ts < cutoff) continue;
    worstPriceInWindow = Math.max(worstPriceInWindow, p);
  }
  const dropDollars = (worstPriceInWindow - livePrice) * shares;
  return { detected: dropDollars >= fastDropDollars, dropDollars };
}
