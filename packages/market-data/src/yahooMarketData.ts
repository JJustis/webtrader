import { Bar, newQuote, NewsItem, Quote } from "@cpptrader/shared";
import { parseRssItems } from "./rssParser.js";

export class MarketDataError extends Error {}

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15000;

async function httpGet(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: controller.signal,
    });
    if (resp.status === 429) throw new MarketDataError("Yahoo rate-limited (HTTP 429)");
    if (resp.status >= 400) throw new MarketDataError(`HTTP ${resp.status}`);
    return await resp.text();
  } catch (e) {
    if (e instanceof MarketDataError) throw e;
    throw new MarketDataError(`curl error: ${(e as Error).message}`);
  } finally {
    clearTimeout(timeout);
  }
}

function toUpper(s: string): string {
  return s.toUpperCase();
}

// Faithful port of MarketData.cpp's quote()/history_bars()/news()/
// trending()/weekly_bars(). Same public, unauthenticated Yahoo Finance
// endpoints, no API keys. One instance can be shared across many
// concurrent requests (unlike the C++ original's per-call curl handle
// concern, which doesn't apply to fetch()).
export class YahooMarketData {
  async quote(symbolIn: string, range = "1d", interval = "1m", full = true): Promise<Quote> {
    const symbol = toUpper(symbolIn);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=${range}&interval=${interval}&includePrePost=true`;
    const body = await httpGet(url);
    const payload = JSON.parse(body);

    const resultArr = payload?.chart?.result;
    if (!Array.isArray(resultArr) || resultArr.length === 0) {
      throw new MarketDataError(`No data for '${symbol}'.`);
    }
    const data = resultArr[0];
    const meta = data.meta ?? {};
    const quoteObj = data.indicators?.quote?.[0] ?? {};

    const closes: number[] = (quoteObj.close ?? []).filter((v: number | null) => v !== null);
    if (closes.length === 0) {
      throw new MarketDataError(`No price data for '${symbol}'.`);
    }

    const q = newQuote(meta.symbol ?? symbol);
    q.price = meta.regularMarketPrice ?? closes[closes.length - 1];

    const previous = meta.previousClose ?? 0.0;
    if (previous !== 0.0) {
      q.change = q.price - previous;
      q.pct = (q.change / previous) * 100.0;
    }
    q.previous_close = previous;
    q.volume = meta.regularMarketVolume ?? 0;
    q.day_high = meta.regularMarketDayHigh ?? 0;
    q.day_low = meta.regularMarketDayLow ?? 0;
    q.market_timestamp = meta.regularMarketTime ?? 0;
    q.fetched_at = Date.now() / 1000;
    q.source = "live";

    if (!full) {
      q.has_history = false;
      return q;
    }

    const grab = (key: string): number[] => (quoteObj[key] ?? []).map((v: number | null) => v ?? 0.0);
    const opens = grab("open");
    const highs = grab("high");
    const lows = grab("low");
    const volumes = grab("volume");
    const stamps: number[] = data.timestamp ?? [];

    const n = Math.min(closes.length, stamps.length);
    const bars: Bar[] = [];
    for (let i = 0; i < n; i++) {
      bars.push({
        t: stamps[i],
        o: i < opens.length ? opens[i] : closes[i],
        h: i < highs.length ? highs[i] : closes[i],
        l: i < lows.length ? lows[i] : closes[i],
        c: closes[i],
        v: i < volumes.length ? volumes[i] : 0.0,
      });
    }
    q.bars = bars.length > 500 ? bars.slice(bars.length - 500) : bars;
    // Fall back to the bars' own extremes when the meta block lacks
    // the session range.
    if (q.day_high === 0 || q.day_low === 0) {
      for (const b of bars) {
        q.day_high = Math.max(q.day_high, b.h);
        q.day_low = q.day_low === 0 ? b.l : Math.min(q.day_low, b.l);
      }
    }

    const histStart = closes.length > 120 ? closes.length - 120 : 0;
    q.history = closes.slice(histStart);
    q.has_history = true;
    return q;
  }

  async historyBars(symbolIn: string, range: string, interval: string): Promise<Bar[]> {
    const symbol = toUpper(symbolIn);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=${range}&interval=${interval}`;
    const body = await httpGet(url);
    const payload = JSON.parse(body);

    const resultArr = payload?.chart?.result;
    if (!Array.isArray(resultArr) || resultArr.length === 0) {
      throw new MarketDataError(`No data for '${symbol}'.`);
    }
    const data = resultArr[0];
    const quoteObj = data.indicators?.quote?.[0] ?? {};
    if (!("close" in quoteObj)) return [];

    const stamps: number[] = data.timestamp ?? [];
    const closesArr = quoteObj.close ?? [];
    const opensArr = quoteObj.open ?? [];
    const highsArr = quoteObj.high ?? [];
    const lowsArr = quoteObj.low ?? [];
    const volsArr = quoteObj.volume ?? [];

    const n = Math.min(stamps.length, closesArr.length);
    const bars: Bar[] = [];
    for (let i = 0; i < n; i++) {
      if (closesArr[i] === null) continue; // market holiday/gap -- skip, don't fabricate
      const c = closesArr[i];
      bars.push({
        t: stamps[i],
        c,
        o: i < opensArr.length && opensArr[i] !== null ? opensArr[i] : c,
        h: i < highsArr.length && highsArr[i] !== null ? highsArr[i] : c,
        l: i < lowsArr.length && lowsArr[i] !== null ? lowsArr[i] : c,
        v: i < volsArr.length && volsArr[i] !== null ? volsArr[i] : 0.0,
      });
    }
    return bars;
  }

  async news(symbolIn: string, maxItems = 15): Promise<NewsItem[]> {
    const symbol = toUpper(symbolIn);
    const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${symbol}&region=US&lang=en-US`;
    let body: string;
    try {
      body = await httpGet(url);
    } catch (e) {
      throw new MarketDataError(`News feed error: ${(e as Error).message}`);
    }
    return parseRssItems(body, maxItems);
  }

  async trending(maxSymbols = 20): Promise<string[]> {
    // count widens Yahoo's own response; bigger boosts need bigger lists.
    const url = `https://query1.finance.yahoo.com/v1/finance/trending/US?count=${Math.max(20, maxSymbols)}`;
    const body = await httpGet(url);
    const payload = JSON.parse(body);

    const resultArr = payload?.finance?.result;
    const symbols: string[] = [];
    if (!Array.isArray(resultArr) || resultArr.length === 0) return symbols;

    for (const q of resultArr[0]?.quotes ?? []) {
      const sym: string = q.symbol ?? "";
      if (sym !== "" && !sym.includes("-") && !sym.includes(".")) {
        symbols.push(toUpper(sym));
      }
      if (symbols.length >= maxSymbols) break;
    }
    return symbols;
  }

  async weeklyBars(symbol: string, weeks = 20): Promise<number[]> {
    const bars = await this.historyBars(symbol, "2y", "1wk");
    const closes = bars.map((b) => b.c);
    return closes.length > weeks ? closes.slice(closes.length - weeks) : closes;
  }
}
