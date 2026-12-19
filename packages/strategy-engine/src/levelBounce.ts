import { Bar } from "@cpptrader/shared";

// Level-repeat analysis from the intraday price timeline. The idea: when
// the price reaches a level (the previous day's low or high and their
// neighborhoods) and then trends away from it -- and the SAME trend
// happens AGAIN the next time the level is reached -- the level is real
// and the stock is tradeable by the lowball/highball strategy. The more
// times a level repeats its trend, the more sentiment leans toward
// trading the symbol.
//
// Events counted from 5-minute bars:
//  - support bounce:  price dips into the day-low zone, then recovers
//    (rally repeats off the previous day's low)  -> bullish evidence
//  - resistance rejection: price spikes into the day-high zone, then
//    falls away again (sellers keep defending the high) -> bearish
//    evidence for buying, but still evidence the level is REAL
//
// The bonus magnitude grows with the total repeat count; its sign leans
// with which side repeated more (support bounces -> positive, resistance
// rejections -> negative, balanced -> mildly positive because a working
// range is exactly what buy-low/sell-high needs).

export interface LevelRepeatStats {
  /** total number of repeated-trend events (support + resistance) */
  count: number;
  /** times the low zone was reached and price rallied away */
  supportBounces: number;
  /** times the high zone was reached and price fell away again */
  resistanceRejections: number;
}

/** How far past the extreme counts as "reaching" the level. */
const ZONE_PCT = 0.003;
/** A trend "repeats" if price moves this far away from the level afterward. */
const TREND_MOVE_PCT = 0.005;
/** Within this many 5-minute bars after the touch the trend must repeat. */
const TREND_WINDOW_BARS = 12; // one hour
/** Bonus per effective repeat, capped. */
const BONUS_PER_REPEAT = 0.5;
const MAX_REPEATS_COUNTED = 6;
/** Balanced ranges still earn a mild positive bonus. */
const BALANCED_BONUS = 0.25;

export function levelRepeatStats(bars: Bar[]): LevelRepeatStats {
  const valid = bars.filter((b) => b.c > 0 && b.l > 0 && b.h > 0);
  if (valid.length < 6) return { count: 0, supportBounces: 0, resistanceRejections: 0 };

  const dayLow = Math.min(...valid.map((b) => b.l));
  const dayHigh = Math.max(...valid.map((b) => b.h));
  const span = dayHigh - dayLow;
  const zone = Math.max(span * ZONE_PCT, dayHigh * 0.0008);
  const trendMove = Math.max(span * TREND_MOVE_PCT, dayHigh * 0.0012);

  let supportBounces = 0;
  let resistanceRejections = 0;

  // Walk the timeline, collapsing consecutive touches of the same zone
  // into one event (a bar whose low dips into the low zone may linger
  // there for several bars -- that is ONE reach, not several).
  let i = 0;
  while (i < valid.length) {
    const bar = valid[i];
    const inLowZone = bar.l <= dayLow + zone;
    const inHighZone = bar.h >= dayHigh - zone;

    if (!inLowZone && !inHighZone) {
      i += 1;
      continue;
    }
    // Skip over the rest of this touch.
    let j = i + 1;
    while (j < valid.length) {
      const b = valid[j];
      const still = inLowZone ? b.l <= dayLow + zone : b.h >= dayHigh - zone;
      if (!still) break;
      j += 1;
    }
    const touchBar = valid[j - 1]; // deepest/last bar of the touch
    const after = valid.slice(j, j + TREND_WINDOW_BARS);
    if (after.length > 0) {
      const maxClose = Math.max(...after.map((b) => b.c));
      const minClose = Math.min(...after.map((b) => b.c));
      if (inLowZone) {
        // Same trend happened again if price rallied away from the low...
        if (maxClose - touchBar.c >= trendMove) supportBounces += 1;
      } else {
        // ...or fell away from the high again.
        if (touchBar.c - minClose >= trendMove) resistanceRejections += 1;
      }
    }
    i = j;
  }

  return { count: supportBounces + resistanceRejections, supportBounces, resistanceRejections };
}

/**
 * Sentiment bonus from repeated level trends. 0 until a level repeated
 * at least twice, then it grows with every further repetition, capped
 * at MAX_REPEATS_COUNTED repeats' worth. Sign: support repeats lean
 * positive, resistance repeats negative, a balanced range mildly
 * positive (a working range is the strategy's home turf).
 */
export function levelRepeatBonus(stats: LevelRepeatStats): number {
  if (stats.count < 2) return 0;
  const counted = Math.min(stats.count, MAX_REPEATS_COUNTED) - 1; // repeats BEYOND the first proof
  const bias = stats.supportBounces - stats.resistanceRejections;
  const magnitude = counted * BONUS_PER_REPEAT;
  if (bias > 0) return magnitude;
  if (bias < 0) return -magnitude;
  return magnitude * BALANCED_BONUS;
}
