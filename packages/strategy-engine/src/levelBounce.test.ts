import { describe, it, expect } from "vitest";
import { Bar } from "@cpptrader/shared";
import { levelRepeatStats, levelRepeatBonus } from "./levelBounce.js";

// Synthetic 5-minute bars: bar(low, close, t, high?) -- high defaults to
// max(low, close) + 0.5. Tests use >= 6 bars (the analyzer's minimum)
// and keep the day's extreme-setting bar at the END of the series where
// no bars follow it, so only the intended touches create events.
function bar(l: number, c: number, t: number, h?: number): Bar {
  return { o: c, h: h ?? Math.max(l, c) + 0.5, l, c, t, v: 1000 };
}

describe("levelRepeatStats", () => {
  it("counts a support bounce: price reaches the low zone then rallies away", () => {
    const bars: Bar[] = [];
    let t = 1000;
    bars.push(bar(92, 93, t++));
    bars.push(bar(91, 92, t++));
    bars.push(bar(90, 90.5, t++)); // touch the day low zone
    bars.push(bar(92, 93, t++)); // rally away (93 - 90.5 >= trendMove)
    bars.push(bar(93, 94, t++));
    bars.push(bar(94, 95, t++)); // day high set here, nothing after it
    const s = levelRepeatStats(bars);
    expect(s.supportBounces).toBe(1);
    expect(s.resistanceRejections).toBe(0);
    expect(s.count).toBe(1);
    // One event alone proves nothing yet.
    expect(levelRepeatBonus(s)).toBe(0);
  });

  it("the same trend repeating twice off the low leans sentiment positive", () => {
    const bars: Bar[] = [];
    let t = 1000;
    bars.push(bar(92, 93, t++));
    bars.push(bar(90, 90.4, t++)); // touch 1
    bars.push(bar(92, 94, t++)); // rally away
    bars.push(bar(90, 90.4, t++)); // touch 2 -- same trend happens again
    bars.push(bar(92, 94, t++)); // rally away again
    bars.push(bar(94, 95, t++)); // day high at the end
    const s = levelRepeatStats(bars);
    expect(s.supportBounces).toBe(2);
    expect(levelRepeatBonus(s)).toBeGreaterThan(0);
  });

  it("rejections at the high falling away twice lean sentiment negative", () => {
    const bars: Bar[] = [];
    let t = 1000;
    bars.push(bar(100, 101, t++)); // day low set here
    bars.push(bar(108, 109, t++, 110)); // touch the high zone
    bars.push(bar(106, 107, t++)); // falls away (109 - 105 >= trendMove)
    bars.push(bar(104, 105, t++));
    bars.push(bar(108, 109, t++, 110)); // touch again
    bars.push(bar(106, 107, t++)); // falls away again
    const s = levelRepeatStats(bars);
    expect(s.resistanceRejections).toBe(2);
    expect(levelRepeatBonus(s)).toBeLessThan(0);
  });

  it("a lingering touch counts as ONE event, not several", () => {
    const bars: Bar[] = [];
    let t = 1000;
    bars.push(bar(92, 93, t++));
    bars.push(bar(90, 90.2, t++)); // touch, lingers in the zone...
    bars.push(bar(90, 90.3, t++)); // ...same touch continues...
    bars.push(bar(90.1, 90.4, t++)); // outside the zone (90.1 > 90 + zone)
    bars.push(bar(92, 94, t++));
    bars.push(bar(93, 95, t++)); // day high at the end
    const s = levelRepeatStats(bars);
    expect(s.supportBounces).toBe(1);
  });

  it("a touch whose trend never repeats is not counted", () => {
    const bars: Bar[] = [];
    let t = 1000;
    bars.push(bar(91, 92, t++, 92.5));
    bars.push(bar(90, 90.5, t++)); // touch the low zone
    // Then flat for more than the one-hour trend window -- the price
    // never moves trendMove away from the touch.
    for (let k = 0; k < 11; k++) {
      bars.push(bar(90.45 + k * 0.01, 90.52 + k * 0.005, t++));
    }
    bars.push(bar(90.58, 90.6, t++, 93)); // day high at the very end, but the close stays within trendMove of the touch
    const s = levelRepeatStats(bars);
    expect(s.count).toBe(0);
    expect(levelRepeatBonus(s)).toBe(0);
  });

  it("too few bars -> no stats, no bonus", () => {
    expect(levelRepeatStats([bar(90, 100, 1), bar(90, 100, 2)])).toEqual({
      count: 0,
      supportBounces: 0,
      resistanceRejections: 0,
    });
  });

  it("many repeats raise the bonus up to the cap", () => {
    const bars: Bar[] = [];
    let t = 1000;
    bars.push(bar(92, 93, t++));
    // Five dip-and-rally cycles off the day low. Each rally bar enters
    // the high zone and the next dip counts as a rejection too -- both
    // sides of the range repeating their trends.
    for (let k = 0; k < 5; k++) {
      bars.push(bar(90, 90.4, t++));
      bars.push(bar(92, 94, t++));
    }
    const s = levelRepeatStats(bars);
    expect(s.supportBounces).toBe(5);
    const bonus = levelRepeatBonus(s);
    expect(bonus).toBeGreaterThan(0);
    expect(bonus).toBeLessThanOrEqual(2.5); // cap: 5 repeats beyond the first proof * 0.5
  });
});
