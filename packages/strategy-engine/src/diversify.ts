import { effectiveMaxPositions } from "@cpptrader/shared";
import { hasPositionCapacity } from "./riskManagerPure.js";
import { DiscoveryDeps } from "./discovery.js";

// The aggressive stock diversifier (web-port addition -- NOT a C++
// port). The regular discovery passes only open a candidate once its
// news sentiment clears the bar; this pass widens the funnel: every
// remaining trending candidate is fetched once and GRADED by its
// history of change over the day -- how much price moved between the
// day's low and high (plus the 5-minute bar's span as a tiebreaker).
// The widest-ranging candidates are opened to be watched and traded by
// the SAME strategy rules as everything else -- evaluate() runs
// untouched, with its own swing targeting (300s window, 120s ranges),
// profit lock, panic exits, cooldowns and sentiment-based entry
// gating. The day range only decides WHO gets a seat, never how the
// trade is run: in this mode the swing isn't what earns the open, it
// just tells us how much room there is between the low and high
// estimates for the day and the last five minutes.
export async function maybeDiversify(deps: DiscoveryDeps): Promise<void> {
  const boost = deps.settings.diversifier_boost || 1;
  if (!deps.settings.enabled || !deps.settings.auto_discover || boost <= 1) return;

  let candidates: string[];
  try {
    // Same widened pool the feed boost pulls; the diversifier fishes in it.
    candidates = await deps.market.trending(Math.round(20 * (deps.settings.discovery_boost || 1)));
  } catch (e) {
    deps.log(`DIVERSIFY: trending lookup failed (${(e as Error).message})`);
    return;
  }

  const already = deps.openSymbols();
  const unseen: string[] = [];
  for (const s of candidates) {
    if (!already.has(s)) unseen.push(s);
    if (unseen.length >= 20) break; // grading budget per cycle: 20 quotes max
  }
  if (unseen.length === 0) {
    deps.log("DIVERSIFY: no new candidates to grade.");
    return;
  }

  interface Graded {
    symbol: string;
    grade: number; // day range %, the diversifier's score
    dayLow: number;
    dayHigh: number;
    range5m: number; // last 5-minute bar's span %
  }

  const graded: Graded[] = [];
  for (const symbol of unseen) {
    let q;
    try {
      q = await deps.market.quote(symbol, "1d", "5m", false);
    } catch {
      continue;
    }
    const dayLow = q.day_low;
    const dayHigh = q.day_high;
    if (!(dayLow > 0) || !(dayHigh > dayLow)) continue; // no gradable range (no data / not trading yet)
    const dayRangePct = ((dayHigh - dayLow) / dayLow) * 100.0;
    const lastBar = q.bars.length > 0 ? q.bars[q.bars.length - 1] : null;
    const range5m = lastBar && lastBar.l > 0 ? ((lastBar.h - lastBar.l) / lastBar.l) * 100.0 : 0.0;
    graded.push({ symbol, grade: dayRangePct + range5m, dayLow, dayHigh, range5m });
  }

  if (graded.length === 0) {
    deps.log("DIVERSIFY: no candidates had a gradable day range.");
    return;
  }
  graded.sort((a, b) => b.grade - a.grade);

  // How many extra seats the slider buys per cycle: 2x -> 4, 3x -> 8, 5x -> 16.
  const slots = Math.ceil(4 * (boost - 1));
  let opened = 0;
  for (const g of graded) {
    if (opened >= slots) break;
    if (!hasPositionCapacity(deps.openPositionCount(), effectiveMaxPositions(deps.settings))) break;
    deps.log(
      `DIVERSIFY: ${g.symbol} graded in at ${g.grade.toFixed(1)}% day range ($${g.dayLow.toFixed(2)}-$${g.dayHigh.toFixed(
        2
      )}, 5-min ${g.range5m.toFixed(1)}%) -- opening & watching, same strategy rules, no sentiment gate.`
    );
    deps.openSymbolCb(g.symbol);
    opened++;
  }
  if (opened === 0) deps.log(`DIVERSIFY: graded ${graded.length}, but no position capacity left.`);
}
