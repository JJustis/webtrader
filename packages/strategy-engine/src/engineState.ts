import { Quote } from "@cpptrader/shared";

// Per-symbol/per-account working state, equivalent to AutoTraderBot's
// private std::map<string, T> members in autotrader_bot.h. Explicit
// state object (rather than class fields mutated in place) so the
// engine is a pure function of (state, inputs) -> (state, actions),
// which is what makes it safe to run inside a V8 isolate and testable
// against recorded fixtures without any broker/network dependency.

export interface SwingSnapshot {
  hasRange: boolean;
  hasAvg: boolean;
  low: number;
  high: number;
  avg: number;
  computedTs: number;
}

export interface FlatTrendInfo {
  computed: boolean;
  isFlat: boolean;
  recurringHigh: number;
  computedTs: number;
}

export interface SentimentCacheEntry {
  score: number;
  headline: string;
  seenHeadlines: Set<string>;
  /** Bonus from repeated level trends in the intraday timeline
   *  (levelBounce.ts) -- 0 until a previous-day low/high repeated its
   *  trend at least twice. Added to score wherever sentiment gates buys. */
  bounce?: number;
  /** Trend/swing-grading component (swingAverage.ts trendSentimentScore):
   *  24h trend (flat/up positive, down weighted harder negative), the
   *  width of the stock's swings (wider = higher grade), and the 20-week
   *  trend (down = strongly negative). Keeps buyability with the
   *  high-earning stocks. */
  trend?: number;
  /** Weighted bonus from the past week's average swing (weekly bars):
   *  the wider the week swung, the more positive this is. */
  weeklySwing?: number;
  /** 20-week trend bonus: +10 when the trend is +5% or more, plus one
   *  more point for each additional 5% (+10% -> 11, +15% -> 12, ...). */
  weeklyTrendBonus?: number;
  /** +5 when the past week's history closed positive. */
  weeklyHistoryBonus?: number;
  /** Day-swing sentiment: the day's swing average earns credit --
   *  the higher the swings it made today, the better it grades. */
  daySwing?: number;
  /** +1 for every profitable completed trade with this ticker. */
  tradeWins?: number;
  /** Negative lifetime realized P&L with this ticker -- subtracted from
   *  sentiment 1:1, so bad payers trade less and at -$15 total the
   *  ticker is culled. */
  tradeLosses?: number;
}

export interface SymbolState {
  priceHistory: Array<[number, number]>; // [ts, price], append-only, trimmed
  lastRecordedSourceTs: number;
  lastTradeTs: number;
  lastResearchTs: number;
  sentiment: SentimentCacheEntry;
  swingSnapshot: SwingSnapshot;
  flatTrend: FlatTrendInfo;
  weeklyTrend: "" | "up" | "down" | "flat";
  weeklyTrendTs: number;
  /** % change over the 20-week window, stored at trend-refresh time
   *  (feeds the ticker cull's deep-drop test without extra fetches). */
  weeklyTrendPct?: number;
  yearlyTrend: "" | "up" | "down" | "flat";
  yearlyTrendTs: number;
  yearlyHadBigDip: boolean;
  openTradeTs: number | null; // null = not currently holding
  openTradePeak: number;
  /** Price of the last completed exit for this ticker. The re-buy rule
   *  refuses to buy back at or above this price -- wait for a drop. */
  lastExitPrice: number;
  lastBuyNudgeTs: number;
  lastStatusTs: number;
}

export function newSymbolState(): SymbolState {
  return {
    priceHistory: [],
    lastRecordedSourceTs: 0,
    lastTradeTs: 0,
    lastResearchTs: 0,
    sentiment: { score: 0, headline: "", seenHeadlines: new Set(), bounce: 0 },
    swingSnapshot: { hasRange: false, hasAvg: false, low: 0, high: 0, avg: 0, computedTs: 0 },
    flatTrend: { computed: false, isFlat: false, recurringHigh: 0, computedTs: 0 },
    weeklyTrend: "",
    weeklyTrendTs: 0,
    weeklyTrendPct: 0,
    yearlyTrend: "",
    yearlyTrendTs: 0,
    yearlyHadBigDip: false,
    openTradeTs: null,
    openTradePeak: 0,
    lastExitPrice: 0,
    lastBuyNudgeTs: 0,
    lastStatusTs: 0,
  };
}

// Everything evaluate() needs per-tick that ISN'T per-symbol state --
// mirrors the parameters/captured context at the top of the C++
// evaluate() function.
export interface TickInput {
  symbol: string;
  livePrice: number;
  nowTs: number; // unix seconds
  anchor: Quote | null; // MarketCache::anchorQuote() equivalent
  dataStale: boolean; // MarketCache::isStale()
  remoteBroker: boolean; // true for a real Alpaca-style broker
}
