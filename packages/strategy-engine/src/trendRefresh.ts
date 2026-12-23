import { SymbolState } from "./engineState.js";
import { MarketDataPort } from "./marketDataPort.js";
import { classifyTrend, hadBigDip } from "./trends.js";
import { averageSwingPctFromCloses, SWING_WEEKLY_CAP, SWING_WEEKLY_WEIGHT } from "./swingAverage.js";

// Faithful port of autotrader_bot.cpp's maybeRefreshWeeklyTrend()/
// maybeRefreshYearlyTrend() -- the async fetch+classify+cache side
// (classifyTrend/hadBigDip in trends.ts are the pure math; this is
// the I/O + caching wrapper). 6h refresh cadence for both, matching
// the C++ original exactly.
const TREND_REFRESH_SEC = 6 * 3600.0;

export async function maybeRefreshWeeklyTrend(
  state: SymbolState,
  symbol: string,
  market: MarketDataPort,
  nowTs: number,
  log: (msg: string) => void
): Promise<void> {
  if (nowTs - state.weeklyTrendTs < TREND_REFRESH_SEC) return;
  let closes: number[];
  try {
    closes = await market.weeklyBars(symbol, 20);
  } catch (e) {
    log(`WEEKLY ${symbol}: lookup failed (${(e as Error).message})`);
    return;
  }
  if (closes.length < 4) return;

  const trend = classifyTrend(closes);
  const overallPct = closes[0] !== 0 ? ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100.0 : 0.0;
  state.weeklyTrend = trend;
  state.weeklyTrendTs = nowTs;
  state.weeklyTrendPct = overallPct;
  // The last week's average swing earns sentiment credit: the wider
  // the week swung, the better the stock grades for trading.
  state.sentiment.weeklySwing = Math.min(SWING_WEEKLY_CAP, averageSwingPctFromCloses(closes)) * SWING_WEEKLY_WEIGHT;
  // 20-week trend sentiment: +5% or more earns 10 points, plus one
  // more point for each additional 5% (+10% -> 11, +15% -> 12, ...).
  state.sentiment.weeklyTrendBonus = overallPct >= 5.0 ? 10.0 + Math.floor((overallPct - 5.0) / 5.0) : 0;
  // A positive week's history earns +5: the stock just made money
  // for anyone who held it the past week.
  const lastWeek = closes.length >= 2 && closes[closes.length - 2] > 0
    ? ((closes[closes.length - 1] - closes[closes.length - 2]) / closes[closes.length - 2]) * 100.0
    : 0.0;
  state.sentiment.weeklyHistoryBonus = lastWeek > 0 ? 5.0 : 0;
  log(`WEEKLY ${symbol}: ${closes.length}wk trend ${trend} (${overallPct >= 0 ? "+" : ""}${overallPct.toFixed(1)}% over the period)`);
}

export async function maybeRefreshYearlyTrend(
  state: SymbolState,
  symbol: string,
  market: MarketDataPort,
  nowTs: number,
  log: (msg: string) => void
): Promise<void> {
  if (nowTs - state.yearlyTrendTs < TREND_REFRESH_SEC) return;
  let bars;
  try {
    bars = await market.historyBars(symbol, "1y", "1wk");
  } catch (e) {
    log(`YEARLY ${symbol}: lookup failed (${(e as Error).message})`);
    return;
  }
  if (bars.length < 8) return;

  const closes = bars.map((b) => b.c);
  const trend = classifyTrend(closes);
  const dip = hadBigDip(closes);
  const overallPct = closes[0] !== 0 ? ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100.0 : 0.0;
  state.yearlyTrend = trend;
  state.yearlyTrendTs = nowTs;
  state.yearlyHadBigDip = dip;
  log(
    `YEARLY ${symbol}: 1yr trend ${trend} (${overallPct >= 0 ? "+" : ""}${overallPct.toFixed(1)}% over the period)` +
      (dip ? ", dipped 10%+ off its peak somewhere in that history" : "")
  );
}
