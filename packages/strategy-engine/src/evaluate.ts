import { Quote, StrategySettings, effectiveMaxPositions } from "@cpptrader/shared";
import { SymbolState } from "./engineState.js";
import { LocalBroker } from "./localBroker.js";
import { AccountRiskManager } from "./accountRiskManager.js";
import { GeneticTuner } from "./geneticTuner.js";
import {
  cachedSwingSnapshot,
  recentMomentumPct,
  recentRange120s,
  recentRangeWindow,
  recordPrice,
  fastDropDetected,
  swingAverage,
} from "./swingStats.js";
import { classifyFlatTrend, confirmedDowntrend, FLAT_TREND_MAX_HOLD_SEC } from "./trends.js";
import { isPanicLoss, hasPositionCapacity, hasSufficientCash } from "./riskManagerPure.js";
import { handleManualOverride } from "./manualOverride.js";
import { ManualOverrideEntry } from "@cpptrader/shared";
import { SwingAverageStats } from "./swingAverage.js";

// Faithful port of AutoTraderBot::evaluate() from autotrader_bot.cpp.
// Orchestrates the full per-symbol per-tick decision loop: swing-range
// buy/sell targeting, profit-lock, panic, trend-reversal trailing
// stop, 300s "never sell at a loss" rule, take-profit, the 5-day
// flat-trend override, and new-entry gating (sentiment/momentum/
// weekly-trend/position-capacity). Discovery (maybeDiscover/
// maybeDiscoverVolatile), research() dispatch, and weekly/yearly
// trend REFRESH (the async fetch side) are deliberately NOT in this
// module -- those belong at the isolate-scheduler layer (Phase 5),
// which owns the actual MarketData HTTP calls; this module is pure
// decision logic over already-fetched state.
//
// Simplification vs. the C++ original: `remoteBroker`/forced-market-
// sell dedup/stale-cap-cancel guards that exist purely to coordinate
// ASYNC broker order placement (Alpaca's real order book deciding
// fills on its own schedule) are NOT ported here, since LocalBroker
// decides fills synchronously and deterministically (see
// localBroker.ts's header comment -- this is the PaperTrader3/4 fill
// model the user explicitly chose for the web port). Those guards
// existed specifically to handle races that cannot occur with a
// synchronous local matching engine. Manual overrides (handled via
// manualOverride.ts) ARE ported and checked first, same priority as
// the original.

export interface EvaluateDeps {
  state: SymbolState;
  settings: StrategySettings;
  broker: LocalBroker;
  risk: AccountRiskManager;
  tuner: GeneticTuner;
  symbol: string;
  livePrice: number;
  nowTs: number;
  dataStale: boolean;
  processStartTs: number;
  manualOverride: ManualOverrideEntry | null;
  flatTrendBars: { o: number; h: number; l: number; c: number; t: number; v: number }[] | null; // already-fetched 5d/1d bars, or null if not available/refreshed yet
  weeklyTrend: "" | "up" | "down" | "flat";
  openPositionCount: number;
  /** seconds left in the market-open warmup (0 = free to buy) */
  buyWarmupRemainingSec: number;
  /** spike-swing expectation from the previous day + last 25 minutes, or null while unmeasured */
  spikeAvg: SwingAverageStats | null;
  log: (msg: string) => void;
}

const START_UP_GRACE_SEC = 900.0;
const MIN_HOLD_SEC = 300.0;

// Hard stop loss: when a position's unrealized loss reaches this many
// dollars it is sold at market immediately (rule 0 in evaluateHolding),
// never held for a recovery. Checked before every other exit rule.
export const STOP_LOSS_DOLLARS = 5.0;
const MIN_HOLD_STARTUP_SEC = 600.0;
// The buy target is anchored to the lowest price actually traded in the
// previous 20 minutes -- a deep, real, reachable dip. Independent of the
// (configurable, up to one-hour) swing window.
const BUY_LOW_WINDOW_SEC = 1200.0;
// The highball sell target is anchored to the highest price actually
// traded in the previous 25 minutes.
const SELL_HIGH_WINDOW_SEC = 1500.0;
// At market open the account waits this long watching the tape before
// its FIRST automatic buys -- 20 minutes of trends to learn from, so
// the spike-swing average has real data to work with.
export const MARKET_OPEN_WAIT_SEC = 1200.0;

function effectiveCooldown(tuner: GeneticTuner, aggressiveness: number, hyper = false): number {
  // Hyper-trade mode trades every spike pair: quarter-length cooldowns
  // between them.
  const base = tuner.current().cooldown_sec * (1.0 - 0.8 * aggressiveness);
  return hyper ? base * 0.25 : base;
}
function swingBufferPct(tuner: GeneticTuner, aggressiveness: number): number {
  return tuner.current().buffer_pct * (1.0 - 0.5 * aggressiveness);
}
function effectiveMomentumGuard(tuner: GeneticTuner): number {
  return tuner.current().momentum_guard_pct;
}
function minBuySentiment(aggressiveness: number): number {
  return aggressiveness < 0.6 ? 0 : -3;
}

// Sentiment that gates buys: the news-keyword score plus the
// level-repeat bonus from the intraday timeline (levelBounce.ts) --
// the more times the previous day's low/high repeated the same trend,
// the more the stock leans tradeable.
function effectiveSentiment(state: SymbolState): number {
  return (
    state.sentiment.score +
    (state.sentiment.bounce ?? 0) +
    (state.sentiment.trend ?? 0) +
    (state.sentiment.weeklySwing ?? 0) +
    (state.sentiment.weeklyTrendBonus ?? 0) +
    (state.sentiment.weeklyHistoryBonus ?? 0) +
    (state.sentiment.daySwing ?? 0) +
    (state.sentiment.tradeWins ?? 0) +
    (state.sentiment.tradeLosses ?? 0)
  );
}

function round2(v: number): number {
  return Math.round(v * 100.0) / 100.0;
}

// Returns true if a real order was placed (BUY or SELL), for the
// caller (isolate scheduler) to know whether to re-poll/re-render.
export function evaluate(deps: EvaluateDeps): boolean {
  const { state, settings, broker, risk, tuner, symbol, nowTs, dataStale, processStartTs, log } = deps;
  let livePrice = deps.livePrice;

  if (!settings.enabled || livePrice <= 0) return false;

  // Manual override replaces the strategy's own decision for this
  // symbol entirely -- checked before any of the normal swing/
  // staleness/sentiment logic below, same priority as the original.
  if (deps.manualOverride) {
    const pos = broker.position(symbol);
    handleManualOverride(broker, symbol, livePrice, pos, deps.manualOverride, nowTs, log);
    return true;
  }

  // Simplified anchor handling vs. the C++ remoteBroker branch: this
  // engine always trusts `livePrice` as the tradeable price (no
  // separate bid/ask split), since LocalBroker's synchronous matching
  // doesn't need the real-ask-vs-bid distinction that exists purely to
  // keep a remote broker's forced market exit from firing on an
  // unreachable price.
  const buyTriggerPrice = livePrice;
  const sellTriggerPrice = livePrice;

  if (dataStale) log("data stale -- exits still allowed, no new entries");

  if (!dataStale) {
    recordPrice(state, livePrice, nowTs, settings.swing_window_sec);
  }

  const pos = broker.position(symbol);

  // Short-cover safety net -- see localBroker.ts: this engine's own
  // SELL clamp makes a short structurally impossible, but kept as a
  // defensive mirror of the C++ original's "it needs to be impossible"
  // philosophy in case a future change reintroduces a path to one.
  if (pos.shares < 0) {
    try {
      broker.submitMarket(symbol, "BUY", -pos.shares, "cover short", nowTs);
      log(`COVER SHORT: BUY ${-pos.shares} ${symbol} (should never have been short -- closing immediately)`);
    } catch (e) {
      log(`COVER SHORT failed ${symbol}: ${(e as Error).message}`);
    }
    return true;
  }

  const snap = cachedSwingSnapshot(state, nowTs, settings.swing_window_sec);
  const haveHigh = snap.hasRange;
  const haveAvg = snap.hasAvg;
  const swingLow = snap.low;
  const swingHigh = snap.high;
  const swingAvg = snap.avg;

  if (pos.shares > 0) {
    return evaluateHolding(deps, pos, swingHigh, haveHigh);
  }

  // Flat -- cooldown only throttles NEW entries.
  const lastTradeTs = state.lastTradeTs;
  if (nowTs - lastTradeTs < effectiveCooldown(tuner, settings.aggressiveness, settings.hyper_trade === true)) {
    log("no buy: on cooldown");
    return false;
  }

  const weeklyDown = deps.weeklyTrend === "down";
  const minSentiment = minBuySentiment(settings.aggressiveness);
  const sentiment = effectiveSentiment(state);
  const momentum = recentMomentumPct(state, nowTs);
  const momentumOk = momentum <= effectiveMomentumGuard(tuner);

  // Market-open warmup: no new entries until the account has watched
  // MARKET_OPEN_WAIT_SEC of the session's trends. Exits still work.
  if (deps.buyWarmupRemainingSec > 0) {
    log(
      `no buy: market-open warmup -- ${Math.ceil(deps.buyWarmupRemainingSec / 60)}m left of watching the tape before trading`
    );
    return false;
  }

  // First buy of the day for this ticker must land BELOW the average
  // price of the past 10 minutes: no buying at or above the tape's
  // mean -- the first entry earns the dip or it doesn't happen. Later
  // buys (after a completed trade) are governed by the re-buy rule.
  const dayStart = Math.floor(nowTs / 86400) * 86400;
  if (state.lastTradeTs < dayStart) {
    const avg10 = swingAverage(state, nowTs, 600.0);
    if (avg10 !== null && livePrice >= avg10) {
      log(`no buy: first buy of the day must be below the 10-minute average $${avg10.toFixed(2)} -- now $${livePrice.toFixed(2)}`);
      return false;
    }
  }

  // Spike-swing proportion: the stock's live swings should match the
  // expectation built from the previous day (weighted most) and the
  // last 25 minutes -- a spike behaving out of character is not chased
  // mid-range. BUT the gate never blocks the actual spike-down entry:
  // when the live price is sitting at (or within 0.2% of) the bottom
  // of its recent window, this IS the low the strategy waits for --
  // a forming swing cannot be measured yet, and missing the exact buy
  // point would starve the account of trades.
  if (deps.spikeAvg && !deps.spikeAvg.inProportion) {
    const atSpikeLow = state.swingSnapshot.hasRange && livePrice <= state.swingSnapshot.low * 1.002;
    if (!atSpikeLow) {
      log(
        `no buy: swings out of proportion -- last 25m avg ${deps.spikeAvg.recentAvgPct.toFixed(2)}% vs expected ${deps.spikeAvg.expectedPct.toFixed(2)}% (+/-10%)`
      );
      return false;
    }
    log(`spike-down entry at the window low $${livePrice.toFixed(2)} -- proportion gate waived`);
  }

  // Re-buy rule (applies in normal AND hyper trading): if the last
  // completed trade for this ticker exited at the current price or
  // higher, do not rebuy -- wait until the price drops below that exit
  // and buy the drop instead. Prevents churn: sell at $20, rebuy at
  // $20, lose the spread.
  const lastExit = state.lastExitPrice;
  if (lastExit > 0 && livePrice >= lastExit) {
    log(`no buy: waiting for the next drop -- last exit was $${lastExit.toFixed(2)}, now $${livePrice.toFixed(2)}`);
    return false;
  }

  if (
    !dataStale &&
    !weeklyDown &&
    sentiment >= minSentiment &&
    hasPositionCapacity(deps.openPositionCount, effectiveMaxPositions(settings)) &&
    momentumOk
  ) {
    // The 5-minute tape mean (haveAvg) only sizes fallback targets --
    // it is NOT a buy precondition. Rotating symbols are quoted about
    // every 90 seconds and can never hold five fresh samples, which
    // locked most of the watchlist out of buying forever.
    return buyLow(deps, buyTriggerPrice, haveAvg ? swingAvg : buyTriggerPrice, sentiment, haveHigh ? swingLow : 0.0, swingHigh, haveHigh);
  }

  const reasons: string[] = [];
  if (dataStale) reasons.push("data stale, no new entries");
  if (weeklyDown) {
    // A weekly downtrend outweighs every shorter signal: it nullifies
    // the day trend and the 5-minute tape for buying, so a stock that
    // is falling on the week is never bought at a low and left stuck
    // falling, no matter how green its short-term chart looks.
    reasons.push(`20-week trend is down (nullifies day/5m uptrends, sentiment weighted as ${Math.min(sentiment, -10).toFixed(1)})`);
  } else if (sentiment < minSentiment) reasons.push(`sentiment ${sentiment}`);
  if (!hasPositionCapacity(deps.openPositionCount, effectiveMaxPositions(settings))) reasons.push("max positions reached");
  if (!momentumOk) reasons.push(`already climbing (${momentum >= 0 ? "+" : ""}${momentum.toFixed(2)}% last 20s)`);
  log(`no buy: ${reasons.join(", ")}`);
  return false;
}

function evaluateHolding(
  deps: EvaluateDeps,
  pos: { shares: number; avg_price: number },
  swingHigh: number,
  haveHigh: boolean
): boolean {
  const { state, settings, broker, risk, tuner, symbol, nowTs, log } = deps;
  const sellPrice = deps.livePrice;
  const unrealized = (sellPrice - pos.avg_price) * pos.shares;

  const tradeOpenedTs = state.openTradeTs ?? nowTs;
  const peak = Math.max(state.openTradePeak, sellPrice);
  state.openTradePeak = peak;
  if (state.openTradeTs === null) state.openTradeTs = nowTs;

  const tradeAge = nowTs - tradeOpenedTs;
  const tooYoung = tradeAge < settings.min_loss_exit_age_sec;

  // 0. Hard stop loss -- checked before every other rule and on
  // every tick (positions re-tick as fast as new prices arrive, about
  // every 3s), so a position that sinks to the configured per-share
  // loss is dumped at market immediately: no min-hold age, no
  // green-only rule, no waiting for the next full evaluation pass.
  // stop_loss_dollars = 0 disables the hard stop entirely.
  const stopDollars = settings.stop_loss_dollars;
  if (stopDollars > 0 && unrealized <= -stopDollars) {
    sellAll(deps, sellPrice, pos, `hard stop loss -- unrealized ${unrealized.toFixed(2)} reached -$${stopDollars.toFixed(2)}/share, selling immediately`, true);
    return true;
  }

  // 1. Profit target. The limit is the lowest price that still earns the
  // target, so a small dip does not leave the order unfilled and it never
  // sells for less than asked.
  if (unrealized >= settings.profit_lock_dollars) {
    const floor = Math.min(sellPrice, pos.avg_price + settings.profit_lock_dollars / pos.shares);
    sellAll(deps, floor, pos, `profit target $${settings.profit_lock_dollars.toFixed(2)}`);
    return true;
  }

  // 2. Confirmed-downtrend exit.
  if (
    confirmedDowntrend(deps.weeklyTrend) &&
    sellPrice >= pos.avg_price * (1.0 + settings.downtrend_sell_rise_pct / 100.0)
  ) {
    sellAll(
      deps,
      sellPrice,
      pos,
      `confirmed-downtrend exit +${settings.downtrend_sell_rise_pct.toFixed(1)}% rise (20wk down)`
    );
    return true;
  }

  // 3. Aged profit-take.
  if (!tooYoung && unrealized >= settings.aged_profit_take_dollars) {
    sellAll(deps, sellPrice, pos, `aged profit-take +$${unrealized.toFixed(2)} (${tradeAge.toFixed(0)}s old)`);
    return true;
  }

  // 4. Fast-drop panic (only completes green -- see the green-sell rule).
  const { detected, dropDollars } = fastDropDetected(
    state,
    sellPrice,
    pos.shares,
    nowTs,
    settings.fast_drop_window_sec,
    settings.fast_drop_dollars
  );
  if (detected && sellPrice > pos.avg_price) {
    sellAll(deps, sellPrice, pos, `fast drop panic -- lost $${dropDollars.toFixed(2)} in the last ${settings.fast_drop_window_sec.toFixed(0)}s`, true);
    return true;
  }

  // 5. Trend-reversal trailing stop.
  const peakGain = (peak - pos.avg_price) * pos.shares;
  if (peakGain >= settings.trend_reversal_arm_dollars) {
    const retraceDollars = (peak - sellPrice) * pos.shares;
    const retracePct = ((peak - sellPrice) / peak) * 100.0;
    if (
      sellPrice > pos.avg_price &&
      (retraceDollars >= settings.trend_reversal_dollars || retracePct >= settings.trend_reversal_pct)
    ) {
      sellAll(
        deps,
        sellPrice,
        pos,
        `trend reversal -- retraced $${retraceDollars.toFixed(2)} (${retracePct.toFixed(2)}%) off peak $${peak.toFixed(2)}`
      );
      return true;
    }
  }

  const pct = ((sellPrice - pos.avg_price) / pos.avg_price) * 100.0;

  // 6. Hard panic circuit-breaker -- only ever exits in profit. Every
  // completed sell must be green, so a deep loss is held rather than
  // dumped at a loss (the green trailing stop protects it once it
  // recovers). Kept explicit to document the rule.
  if (isPanicLoss(pct, unrealized, settings.panic_loss_pct, settings.panic_loss_dollars) && sellPrice > pos.avg_price) {
    sellAll(deps, sellPrice, pos, `panic sell ${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% (${unrealized >= 0 ? "+" : ""}${unrealized.toFixed(2)})`, true);
    return true;
  }

  // 7. Never sell at a loss -- not while young, and not after the 300s
  // mark either: a SELL only completes green, so a losing position keeps
  // resting (or keeps waiting) until the price recovers above cost.
  if (pct < 0) {
    if (tooYoung) {
      log(
        `holding a ${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% loss -- too young to exit (${tradeAge.toFixed(0)}s/${settings.min_loss_exit_age_sec.toFixed(0)}s)`
      );
    } else if (peak > pos.avg_price) {
      restingForcedSell(deps, pos, round2(peak), "autobot (300s stale, peak exit)");
      log(`300s stale at ${pct.toFixed(2)}% -- resting sell at best price seen ($${peak.toFixed(2)}) instead of dumping at live ($${sellPrice.toFixed(2)})`);
    } else {
      log(`holding a ${pct.toFixed(2)}% loss -- sells only complete green, waiting for price to recover above $${pos.avg_price.toFixed(2)}`);
    }
    return false;
  }

  // 8. Take-profit.
  if (pct >= settings.take_profit_pct) {
    sellAll(deps, sellPrice, pos, `TP +${pct.toFixed(2)}%`);
    return true;
  }

  const minHold = nowTs - deps.processStartTs < START_UP_GRACE_SEC ? MIN_HOLD_STARTUP_SEC : MIN_HOLD_SEC;
  // Hyper-trade mode: no minimum hold between spike pairs -- the sell
  // for the next spike rests as soon as the position exists.
  const hyper = settings.hyper_trade === true;
  const heldLongEnough = tradeAge >= minHold || hyper;

  // 9. 5-day flat-trend override.
  const flatInfo = deps.flatTrendBars ? classifyFlatTrend(deps.flatTrendBars) : null;
  if (flatInfo && flatInfo.isFlat && flatInfo.recurringHigh > pos.avg_price) {
    if (tradeAge < FLAT_TREND_MAX_HOLD_SEC) {
      if (heldLongEnough) {
        sellHigh(deps, pos, flatInfo.recurringHigh);
      } else {
        log(`flat 5-day trend -- waiting out min hold before targeting recurring high $${flatInfo.recurringHigh}`);
      }
    } else if (haveHigh && heldLongEnough) {
      sellHigh(deps, pos, swingHigh);
    }
    return false;
  }

  if (!heldLongEnough) {
    log(`holding -- minimum hold not reached yet (${tradeAge.toFixed(0)}s/${minHold.toFixed(0)}s)`);
    return false;
  }
  if (haveHigh) {
    sellHigh(deps, pos, swingHigh);
  } else {
    // No 5-minute range yet: rest the highball at the day's expected
    // swing above the entry instead of refusing to sell.
    const expected = deps.spikeAvg ? Math.max(0.5, deps.spikeAvg.expectedPct) : 0.5;
    sellHigh(deps, pos, Math.max(pos.avg_price * (1.0 + expected / 100.0), sellPrice));
  }
  return false;
}

function restingForcedSell(
  deps: EvaluateDeps,
  pos: { shares: number; avg_price: number },
  target: number,
  note: string
): void {
  const { broker, symbol, nowTs } = deps;
  // Standing-order drift check: only replace if the existing resting
  // sell differs from the new target by >= 2%.
  const existing = standingAutobotOrder(deps, "SELL");
  let needsNew = true;
  if (existing) {
    const drift = Math.abs(target - existing.limit_price) / existing.limit_price;
    needsNew = drift >= 0.02;
    if (needsNew) broker.cancel(existing.id);
  }
  if (needsNew) {
    try {
      broker.submitLimit(symbol, "SELL", pos.shares, target, note, nowTs);
    } catch (e) {
      deps.log(`SELL failed ${symbol}: ${(e as Error).message}`);
    }
  }
}

function standingAutobotOrder(deps: EvaluateDeps, side: "BUY" | "SELL") {
  for (const o of deps.broker.account.orders) {
    if (
      o.symbol === deps.symbol &&
      o.side === side &&
      o.limit_price > 0.0 &&
      (o.status === "OPEN" || o.status === "SUBMITTING") &&
      o.note.startsWith("autobot")
    ) {
      return o;
    }
  }
  return null;
}

// Forced exit -- this engine's LocalBroker decides fills synchronously,
// so (unlike the C++ original's remote-broker market-sell branches)
// there's no async "forced market sell" dedup needed: cancel/replace
// is unconditional and safe here.
function sellAll(
  deps: EvaluateDeps,
  price: number,
  pos: { shares: number; avg_price: number },
  reason: string,
  urgent = false // panic exits go to market: a limit at a falling price would never fill
): void {
  const { broker, symbol, nowTs, log } = deps;
  const existing = standingAutobotOrder(deps, "SELL");
  if (existing) broker.cancel(existing.id);
  broker.cancelAutobotOrders(symbol);
  try {
    if (urgent) broker.submitMarket(symbol, "SELL", pos.shares, `autobot (${reason})`, nowTs);
    else broker.submitLimit(symbol, "SELL", pos.shares, price, `autobot (${reason})`, nowTs);
    deps.state.lastTradeTs = nowTs;
    log(`SELL ${pos.shares} ${symbol} @ $${price.toFixed(2)} [${reason}]`);
  } catch (e) {
    log(`SELL failed ${symbol}: ${(e as Error).message}`);
  }
}

function sellHigh(deps: EvaluateDeps, pos: { shares: number; avg_price: number }, swingHighIn: number): boolean {
  const { state, settings, broker, symbol, nowTs, log } = deps;
  let target = swingHighIn;
  const tradeAge = state.openTradeTs !== null ? nowTs - state.openTradeTs : 0;
  if (tradeAge >= settings.min_loss_exit_age_sec) {
    // After the 300s mark the target becomes the highest price actually
    // traded in the previous 25 minutes.
    const r = recentRangeWindow(state, nowTs, SELL_HIGH_WINDOW_SEC);
    if (r) target = r.high;
  }
  target = round2(target);
  if (target <= pos.avg_price) return false;

  const existing = standingAutobotOrder(deps, "SELL");
  if (existing) {
    const drift = Math.abs(target - existing.limit_price) / existing.limit_price;
    if (drift < 0.02) return false;
    broker.cancel(existing.id);
  }

  try {
    broker.submitLimit(symbol, "SELL", pos.shares, target, "autobot (highball)", nowTs);
    state.lastTradeTs = nowTs;
    log(`SELL ${pos.shares} ${symbol} limit @ $${target.toFixed(2)} -- highball (25-min high $${target.toFixed(2)}, swing high $${swingHighIn.toFixed(2)})`);
    return true;
  } catch (e) {
    log(`SELL failed ${symbol}: ${(e as Error).message}`);
    return false;
  }
}

function buyLow(
  deps: EvaluateDeps,
  livePrice: number,
  swingAvg: number,
  sentiment: number,
  swingLow5min: number,
  swingHigh: number,
  haveHigh: boolean
): boolean {
  const { state, settings, broker, tuner, symbol, nowTs, log } = deps;
  // The buy target is the lowest price the stock actually traded at in the
  // last 5 minutes -- a real, reachable price. The swing snapshot can span a
  // configurable window (up to an hour), so its "low" may be a price the
  // stock has not traded near for a long time and the BUY never fills.
  // Anchor to a hard 5-minute window instead.
  const range5min = recentRangeWindow(state, nowTs, BUY_LOW_WINDOW_SEC);
  const have5min = range5min !== null;
  const low5min = range5min?.low ?? 0;
  const high5min = range5min?.high ?? 0;
  const range120 = recentRange120s(state, nowTs);
  const have120 = range120 !== null;
  const low120 = range120?.low ?? 0;
  const high120 = range120?.high ?? 0;

  let useRelaxedFloor = false;
  const standingBuy = standingAutobotOrder(deps, "BUY");
  if (standingBuy && nowTs - standingBuy.created_ts >= 300.0) {
    useRelaxedFloor = true;
  }

  let target: number;
  if (useRelaxedFloor && have120) {
    target = low120;
  } else if (have5min) {
    target = low5min;
  } else if (swingLow5min > 0) {
    target = swingLow5min;
  } else {
    target = swingAvg * (1.0 - swingBufferPct(tuner, settings.aggressiveness));
  }
  let cap = round2(target);

  // Penny-chase.
  if (!useRelaxedFloor && standingBuy) {
    const lastNudge = state.lastBuyNudgeTs || standingBuy.created_ts;
    if (nowTs - lastNudge >= 15.0 && standingBuy.limit_price >= cap - 0.001) {
      const nudged = standingBuy.limit_price + 0.01;
      const ceiling = haveHigh ? swingHigh : have5min ? high5min : have120 ? high120 : nudged;
      if (nudged <= ceiling) {
        cap = round2(nudged);
        state.lastBuyNudgeTs = nowTs;
      }
    }
  }

  // Reachability guard. A target anchored to the real 5-minute low is
  // reachable by definition (the stock traded there), so only guard
  // computed targets that land below every price in the last 120s.
  if (!have5min && have120 && cap < low120 * (1.0 - 0.001)) {
    log(`skipping buy: computed cap $${cap.toFixed(2)} is well below the last 120s low $${low120.toFixed(2)} -- unreachable, not a real dip`);
    return false;
  }

  // Loss-guaranteed / min-discount guards. Reference the same 5-minute
  // window as the target when available, so a long (e.g. one-hour) swing
  // window cannot drag the average down and make a normal entry look too
  // expensive.
  if (haveHigh) {
    const MIN_ENTRY_DISCOUNT_PCT = 0.25;
    const recentPrices = state.priceHistory
      .filter(([ts]) => ts >= nowTs - BUY_LOW_WINDOW_SEC)
      .map(([, p]) => p);
    const refAvg =
      recentPrices.length > 0 ? recentPrices.reduce((a, b) => a + b, 0) / recentPrices.length : swingAvg;
    if (refAvg > 0.0 && cap >= refAvg * (1.0 - MIN_ENTRY_DISCOUNT_PCT / 100.0)) {
      log(`skipping buy: low $${cap.toFixed(2)} is less than ${MIN_ENTRY_DISCOUNT_PCT.toFixed(2)}% below average $${refAvg.toFixed(2)}`);
      return false;
    }
    if (swingHigh <= cap) {
      log(`skipping buy: swing high $${swingHigh.toFixed(2)} is at or below cap $${cap.toFixed(2)} -- no room to sell for a gain`);
      return false;
    }
  }

  let committed = 0;
  for (const o of broker.account.orders) {
    if ((o.status === "OPEN" || o.status === "SUBMITTING") && o.side === "BUY") {
      committed += o.limit_price * o.shares;
    }
  }
  // Spend idle cash aggressively. A fixed trade_dollars parks the tail
  // of the bankroll forever whenever max_positions * trade_dollars is
  // less than cash -- the remainder never trades. Whatever is idle
  // (cash minus open-buy reservations) is spread evenly across the
  // position slots still open, on top of the user's trade_dollars
  // floor. Still capped by the real cash check below, and the buy
  // targets/cooldowns/gates are unchanged.
  const slotsLeft = Math.max(1, effectiveMaxPositions(settings) - deps.openPositionCount);
  const idle = broker.account.cash - committed;
  const budget = Math.max(settings.trade_dollars, idle / slotsLeft);
  const shares = Math.floor(budget / cap);
  if (shares <= 0) return false;
  const cost = shares * cap;
  if (!hasSufficientCash(cost, committed, broker.account.cash)) {
    log(`skipping buy: would need $${cost.toFixed(2)} ($${committed.toFixed(2)} already reserved), have $${broker.account.cash.toFixed(2)}`);
    return false;
  }

  if (standingBuy) {
    const drift = Math.abs(cap - standingBuy.limit_price) / standingBuy.limit_price;
    if (drift < 0.02) return false;
    broker.cancel(standingBuy.id);
  }

  try {
    if (settings.hyper_trade === true) {
      // Hyper-trade: buy AT MARKET on each low -- the pair is bought
      // the moment the dip is seen instead of resting a lowball and
      // hoping price returns to it.
      broker.submitMarket(symbol, "BUY", shares, "autobot (hyper buy)", nowTs);
      state.lastTradeTs = nowTs;
      log(`BUY ${shares} ${symbol} MARKET (~$${cap.toFixed(2)}) -- hyper buy on the low (5min avg $${swingAvg.toFixed(2)}, sentiment ${sentiment >= 0 ? "+" : ""}${sentiment})`);
      return true;
    }
    broker.submitLimit(symbol, "BUY", shares, cap, "autobot (lowball)", nowTs);
    state.lastTradeTs = nowTs;
    log(`BUY ${shares} ${symbol} limit @ $${cap.toFixed(2)} -- lowball (5min avg $${swingAvg.toFixed(2)}, sentiment ${sentiment >= 0 ? "+" : ""}${sentiment})`);
    return true;
  } catch (e) {
    log(`BUY failed ${symbol}: ${(e as Error).message}`);
    return false;
  }
}
