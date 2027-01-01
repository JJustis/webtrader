import { StrategySettings } from "@cpptrader/shared";
import { SymbolState, newSymbolState } from "./engineState.js";
import { MarketDataPort } from "./marketDataPort.js";
import { scoreTitle } from "./sentiment.js";
import { confirmedUptrend } from "./trends.js";
import { maybeRefreshWeeklyTrend, maybeRefreshYearlyTrend } from "./trendRefresh.js";

// Faithful port of autotrader_bot.cpp's maybeDiscover() --
// sentiment-only discovery over Yahoo's trending-tickers list every
// discover_sec (default 120s). A confirmed uptrend halves the
// sentiment bar a candidate needs to clear.
export interface DiscoveryDeps {
  settings: StrategySettings;
  market: MarketDataPort;
  symbolStates: Map<string, SymbolState>; // per-candidate-symbol state, created on demand
  openSymbols: () => Set<string>;
  openPositionCount: () => number;
  // C++'s open_symbol_cb takes a second `select` bool (whether to also
  // switch the UI's focused tab to the newly-opened symbol) -- both
  // discovery call sites always pass false, since discovery opens
  // symbols in the background without stealing focus. That's a
  // UI-only concern with no server-side equivalent, so omitted here.
  openSymbolCb: (symbol: string) => void | Promise<void>;
  nowTs: number;
  log: (msg: string) => void;
}

function getOrCreateState(deps: DiscoveryDeps, symbol: string): SymbolState {
  let s = deps.symbolStates.get(symbol);
  if (!s) {
    s = newSymbolState();
    deps.symbolStates.set(symbol, s);
  }
  return s;
}

export async function maybeDiscover(deps: DiscoveryDeps): Promise<void> {
  if (!deps.settings.enabled || !deps.settings.auto_discover) return;
  // discovery_boost > 1 pulls a wider trending list and scans more
  // unseen candidates per cycle (see StrategySettings.discovery_boost).
  const boost = deps.settings.discovery_boost || 1;

  let candidates: string[];
  try {
    candidates = await deps.market.trending(Math.round(20 * boost));
  } catch (e) {
    deps.log(`DISCOVER: trending lookup failed (${(e as Error).message})`);
    return;
  }

  const already = deps.openSymbols();
  const unseen: string[] = [];
  for (const s of candidates) {
    if (!already.has(s)) unseen.push(s);
    if (unseen.length >= Math.ceil(8 * boost)) break;
  }
  if (unseen.length === 0) {
    deps.log("DISCOVER: no new trending symbols.");
    return;
  }
  deps.log(`DISCOVER: scanning ${unseen.length} trending symbols (${unseen.join(", ")})`);

  for (const symbol of unseen) {
    // NOTE: no position-capacity gate here -- watching a symbol is not
    // bidding on it. Discovery keeps the watchlist full even when all
    // position slots are taken; evaluate()'s own capacity gate decides
    // whether an actual buy may fire.

    let items;
    try {
      items = await deps.market.news(symbol, 10);
    } catch {
      continue;
    }

    const state = getOrCreateState(deps, symbol);
    let delta = 0;
    let hitHeadline = "";
    for (const item of items) {
      if (state.sentiment.seenHeadlines.has(item.title)) continue;
      state.sentiment.seenHeadlines.add(item.title);
      const s = scoreTitle(item.title.toLowerCase());
      if (s !== 0 && hitHeadline === "") hitHeadline = item.title;
      delta += s;
    }
    const score = state.sentiment.score + (state.sentiment.bounce ?? 0) + (state.sentiment.trend ?? 0) + (state.sentiment.weeklySwing ?? 0) + (state.sentiment.weeklyTrendBonus ?? 0) + (state.sentiment.weeklyHistoryBonus ?? 0) + (state.sentiment.daySwing ?? 0) + (state.sentiment.tradeWins ?? 0) + (state.sentiment.tradeLosses ?? 0) + delta;
    state.sentiment.score = state.sentiment.score + delta;
    if (hitHeadline !== "") state.sentiment.headline = hitHeadline;
    state.lastResearchTs = deps.nowTs;

    await maybeRefreshWeeklyTrend(state, symbol, deps.market, deps.nowTs, deps.log);
    await maybeRefreshYearlyTrend(state, symbol, deps.market, deps.nowTs, deps.log);
    const strongTrend = confirmedUptrend(state.weeklyTrend, state.yearlyTrend, state.yearlyHadBigDip);
    let effectiveMin = deps.settings.discover_min_sentiment * (1.0 - 0.7 * deps.settings.aggressiveness);
    if (strongTrend) effectiveMin *= 0.5;

    if (score >= effectiveMin) {
      deps.log(
        `DISCOVER: ${symbol} looks bullish (${score >= 0 ? "+" : ""}${score}${strongTrend ? ", confirmed 20wk+1yr uptrend" : ""}) -- opening & watching.` +
          (hitHeadline === "" ? "" : ` "${hitHeadline}"`)
      );
      await deps.openSymbolCb(symbol);
    } else {
      deps.log(`DISCOVER: ${symbol} sentiment ${score >= 0 ? "+" : ""}${score}, skipping.`);
    }
  }
}

// Faithful port of maybeDiscoverVolatile() -- scans the same trending
// list every discover_volatile_sec for symbols showing BOTH high
// intraday volatility AND a strong upward move, requiring sentiment to
// also clear the bar.
export async function maybeDiscoverVolatile(deps: DiscoveryDeps): Promise<void> {
  if (!deps.settings.enabled || !deps.settings.auto_discover) return;
  const boost = deps.settings.discovery_boost || 1;

  let candidates: string[];
  try {
    candidates = await deps.market.trending(Math.round(20 * boost));
  } catch (e) {
    deps.log(`DISCOVER(volatile): trending lookup failed (${(e as Error).message})`);
    return;
  }

  const already = deps.openSymbols();
  const unseen: string[] = [];
  for (const s of candidates) {
    if (!already.has(s)) unseen.push(s);
    if (unseen.length >= Math.ceil(8 * boost)) break;
  }
  if (unseen.length === 0) {
    deps.log("DISCOVER(volatile): no new trending symbols.");
    return;
  }

  for (const symbol of unseen) {
    // Same as maybeDiscover: watching is not bidding. No capacity gate
    // here -- evaluate() gates the actual buys.

    let q;
    try {
      q = await deps.market.quote(symbol, "1d", "5m", false);
    } catch {
      continue;
    }
    if (!q.has_history || q.bars.length === 0) continue;

    let hi = q.bars[0].h;
    let lo = q.bars[0].l;
    for (const b of q.bars) {
      hi = Math.max(hi, b.h);
      lo = Math.min(lo, b.l);
    }
    const volatilityPct = lo > 0 ? ((hi - lo) / lo) * 100.0 : 0.0;
    const onTheRise = q.pct >= deps.settings.discover_min_rise_pct;
    const highVol = volatilityPct >= deps.settings.discover_min_volatility_pct;
    if (!highVol || !onTheRise) continue;

    let items;
    try {
      items = await deps.market.news(symbol, 10);
    } catch {
      continue;
    }

    const state = getOrCreateState(deps, symbol);
    let delta = 0;
    let hitHeadline = "";
    for (const item of items) {
      if (state.sentiment.seenHeadlines.has(item.title)) continue;
      state.sentiment.seenHeadlines.add(item.title);
      const s = scoreTitle(item.title.toLowerCase());
      if (s !== 0 && hitHeadline === "") hitHeadline = item.title;
      delta += s;
    }
    const score = state.sentiment.score + (state.sentiment.bounce ?? 0) + (state.sentiment.trend ?? 0) + (state.sentiment.weeklySwing ?? 0) + (state.sentiment.weeklyTrendBonus ?? 0) + (state.sentiment.weeklyHistoryBonus ?? 0) + (state.sentiment.daySwing ?? 0) + (state.sentiment.tradeWins ?? 0) + (state.sentiment.tradeLosses ?? 0) + delta;
    state.sentiment.score = state.sentiment.score + delta;
    if (hitHeadline !== "") state.sentiment.headline = hitHeadline;
    state.lastResearchTs = deps.nowTs;

    const effectiveMin = deps.settings.discover_min_sentiment * (1.0 - 0.7 * deps.settings.aggressiveness);
    if (score >= effectiveMin) {
      deps.log(
        `DISCOVER(volatile): ${symbol} volatility ${volatilityPct.toFixed(1)}%, up ${q.pct.toFixed(1)}% today, sentiment ${score >= 0 ? "+" : ""}${score} -- opening & watching.`
      );
      await deps.openSymbolCb(symbol);
    } else {
      deps.log(
        `DISCOVER(volatile): ${symbol} volatility ${volatilityPct.toFixed(1)}%, up ${q.pct.toFixed(1)}% today, but sentiment ${score >= 0 ? "+" : ""}${score} too low, skipping.`
      );
    }
  }
}
