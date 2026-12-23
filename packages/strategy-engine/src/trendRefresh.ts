import { SymbolState } from "./engineState.js";
import { MarketDataPort } from "./marketDataPort.js";
import { classifyTrend, hadBigDip } from "./trends.js";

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
