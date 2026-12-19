import { Bar } from "@cpptrader/shared";

// Swing backtest: replays the previous trend and finds the BEST trading
// buy and sell points -- the theoretical maximum profit the lowball/
// highball strategy could have captured in the window. Used for (a)
// the hover simulation preview ("highest profit able to have been
// achieved") and (b) GA training: real trades are graded by the share
// of this maximum they captured, so the tuner evolves toward wide
// swings instead of penny-to-penny scalps.

export interface SimLeg {
  buyTs: number;
  buyPrice: number;
  sellTs: number;
  sellPrice: number;
  /** $ per share this leg would have captured */
  profit: number;
}

export interface SwingBacktest {
  /** total $ per share the window's swings could have produced */
  maxProfit: number;
  /** maxProfit relative to the average price (%) -- the wider the
   *  swing overall the higher this grades the stock for trading */
  maxProfitPct: number;
  /** the ideal buy->sell legs, earliest first */
  legs: SimLeg[];
  barCount: number;
}

// Minimal zig-zag pivot detection: walk the closes, mark a trough when
// the slope turns up and a peak when it turns down. Pairs each trough
// with the next peak -- every upward run is one ideal leg. Only legs
// worth more than MIN_LEG_PCT of the average price count as trades
// (below that it is the penny-to-penny noise the strategy should NOT
// be graded on).
const MIN_LEG_PCT = 0.001; // 0.1% of price

export function idealSwingTrades(bars: Bar[]): SwingBacktest {
  const valid = bars.filter((b) => b.c > 0 && b.t > 0);
  if (valid.length < 4) {
    return { maxProfit: 0, maxProfitPct: 0, legs: [], barCount: valid.length };
  }

  const avgPrice = valid.reduce((n, b) => n + b.c, 0) / valid.length;
  const minLeg = avgPrice * MIN_LEG_PCT;

  // Alternating local extremes of the close series. The first run's
  // starting extreme (bar 0) is seeded explicitly so a monotonic rise
  // still produces a full buy->sell leg.
  const pivots: Array<{ ts: number; price: number; isLow: boolean }> = [];
  let rising = valid[1].c >= valid[0].c;
  let extreme = 0; // index of the current run's extreme bar so far
  pivots.push({ ts: valid[0].t, price: valid[0].c, isLow: rising }); // rising start -> bar 0 is the trough
  for (let i = 1; i < valid.length; i++) {
    const up = valid[i].c >= valid[i - 1].c;
    if (up !== rising) {
      // The finished run's extreme is the pivot: a rising run ends at a
      // peak, a falling run at a trough.
      pivots.push({ ts: valid[extreme].t, price: valid[extreme].c, isLow: !rising });
      extreme = i;
      rising = up;
    } else if (up ? valid[i].c >= valid[extreme].c : valid[i].c <= valid[extreme].c) {
      extreme = i;
    }
  }
  pivots.push({ ts: valid[extreme].t, price: valid[extreme].c, isLow: !rising });

  // Pair every trough with the peak that follows it.
  const legs: SimLeg[] = [];
  for (let i = 0; i < pivots.length - 1; i++) {
    if (!pivots[i].isLow) continue;
    const trough = pivots[i];
    const peak = pivots[i + 1];
    if (peak.isLow) continue;
    const profit = peak.price - trough.price;
    if (profit >= minLeg) {
      legs.push({ buyTs: trough.ts, buyPrice: trough.price, sellTs: peak.ts, sellPrice: peak.price, profit });
    }
  }

  const maxProfit = legs.reduce((n, l) => n + l.profit, 0);
  return {
    maxProfit,
    maxProfitPct: avgPrice > 0 ? (maxProfit / avgPrice) * 100 : 0,
    legs,
    barCount: valid.length,
  };
}

/**
 * How much of the theoretical maximum the account's real trades
 * captured in the window (0..1, clamped). Kept for reporting.
 */
export function swingCapture(achievedPnl: number, maxProfit: number): number {
  if (maxProfit <= 0) return 0;
  return Math.max(0, Math.min(1, achievedPnl / maxProfit));
}

export interface SwingLegOutcome {
  leg: SimLeg;
  /** false = the genome's parameters would have missed this swing */
  traded: boolean;
  /** 0..1: share of the leg's range the genome would have captured */
  capture: number;
}

/**
 * Replays EVERY possible buy/sell pair of the window under one genome
 * (the GA's buffer_pct / cooldown_sec / momentum_guard_pct) and scores
 * how well that genome would have traded each swing:
 *
 *  - momentum_guard_pct: swings smaller than the guard are skipped
 *    entirely (the guard refuses to trade them) -> capture 0
 *  - cooldown_sec: a leg whose buy comes while the cooldown from the
 *    previous traded leg is still ticking is missed -> capture 0
 *  - buffer_pct: the lowball entry sits one buffer above the true
 *    bottom and the highball exit one buffer below the true top, so
 *    each traded leg captures slightly less than 100%
 *
 * Every pair -- traded or missed -- becomes a fitness sample, so the
 * GA trains on the full set of possible swings of the previous day,
 * not just on the trades that happened.
 */
export function simulateSwingLegs(
  legs: SimLeg[],
  genome: { buffer_pct: number; cooldown_sec: number; momentum_guard_pct: number }
): SwingLegOutcome[] {
  const out: SwingLegOutcome[] = [];
  let cooldownUntil = -Infinity;
  for (const leg of legs) {
    const range = leg.sellPrice - leg.buyPrice;
    if (range <= 0) continue;
    const movePct = (range / leg.buyPrice) * 100;
    if (movePct < genome.momentum_guard_pct) {
      out.push({ leg, traded: false, capture: 0 });
      continue;
    }
    if (leg.buyTs < cooldownUntil) {
      out.push({ leg, traded: false, capture: 0 });
      continue;
    }
    const entry = leg.buyPrice * (1 + genome.buffer_pct);
    const exit = leg.sellPrice * (1 - genome.buffer_pct);
    const capture = Math.max(0, Math.min(1, (exit - entry) / range));
    out.push({ leg, traded: true, capture });
    cooldownUntil = leg.sellTs + genome.cooldown_sec;
  }
  return out;
}

export interface ReplayTrade {
  entryTs: number;
  entryPrice: number;
  exitTs: number;
  exitPrice: number;
  shares: number;
  pnl: number;
}

export interface ReplayResult {
  trades: ReplayTrade[];
  /** realized P&L of the replayed day's trades */
  totalPnl: number;
  /** 0..1: share of the day's theoretical maximum the replay captured */
  capture: number;
  barsReplayed: number;
}

/**
 * Performs the day's trades at the correct spikes: buys at each spike
 * down (the swing trough), sells at each spike up (the swing peak),
 * sized by tradeDollars, with the genome's buffer/cooldown/momentum
 * guard applied exactly as in live trading. This is the trade-level
 * replay the GA training mode runs on the FULL previous day of data.
 */
export function replayDayTrades(
  bars: Bar[],
  genome: { buffer_pct: number; cooldown_sec: number; momentum_guard_pct: number },
  tradeDollars: number
): ReplayResult {
  const sim = idealSwingTrades(bars);
  const outcomes = simulateSwingLegs(sim.legs, genome);
  const trades: ReplayTrade[] = [];
  for (const o of outcomes) {
    if (!o.traded) continue;
    const entry = o.leg.buyPrice * (1 + genome.buffer_pct);
    const shares = Math.floor(tradeDollars / entry);
    if (shares <= 0) continue;
    trades.push({
      entryTs: o.leg.buyTs,
      entryPrice: entry,
      exitTs: o.leg.sellTs,
      exitPrice: o.leg.sellPrice * (1 - genome.buffer_pct),
      shares,
      pnl: (o.leg.sellPrice * (1 - genome.buffer_pct) - entry) * shares,
    });
  }
  const totalPnl = trades.reduce((n, t) => n + t.pnl, 0);
  // Share of the day's theoretical maximum (per-share) captured.
  const captured = outcomes.reduce((n, o) => n + (o.traded ? o.capture * (o.leg.sellPrice - o.leg.buyPrice) : 0), 0);
  return { trades, totalPnl, capture: swingCapture(captured, sim.maxProfit), barsReplayed: bars.length };
}
