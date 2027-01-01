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
    // Yahoo's per-symbol feed first (it is the only one that knows the
    // ticker), then the general financial feeds (CNBC, MarketWatch,
    // Investing.com, Financial Times) filtered to headlines that
    // mention the company or its ticker. Yahoo failing alone is not
    // fatal while the others answer; all failing is.
    const feeds: Array<{ url: string; source: string }> = [
      { url: `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${symbol}&region=US&lang=en-US`, source: "Yahoo Finance" },
      { url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114", source: "CNBC" }, // top news
      { url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258", source: "CNBC Markets" },
      { url: "https://www.marketwatch.com/rss/topstories", source: "MarketWatch" },
      { url: "https://www.investing.com/rss/news_25.rss", source: "Investing.com" },
      { url: "https://www.ft.com/rss/home", source: "Financial Times" },
    ];
    const results = await Promise.allSettled(
      feeds.map(async ({ url, source }) => {
        const body = await httpGet(url);
        const items = parseRssItems(body, maxItems);
        for (const item of items) if (item.source === "Yahoo Finance") item.source = source;
        return { symbol, items };
      })
    );
    const all: NewsItem[] = [];
    let anyOk = false;
    for (const r of results) {
      if (r.status === "fulfilled") {
        anyOk = true;
        all.push(...r.value.items);
      }
    }
    if (!anyOk) throw new MarketDataError("All news feeds failed");
    // Relevance filter for the general feeds: keep a headline when it
    // mentions the ticker (word boundary) or any significant word of
    // the feed item overlaps... simpler and predictable: the ticker
    // itself, or the symbol's company fragment users recognize. Since
    // we only have the ticker here, match the ticker as a whole word
    // (e.g. "TSLA", "$TSLA"); Yahoo's own per-symbol feed items are
    // always relevant and pass unfiltered.
    const names = this.companyNames(symbol);
    const relevant = all.filter((item) => {
      if (item.source === "Yahoo Finance") return true;
      return names.some((name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(`(^|[^A-Za-z])(\\$)?${escaped}([^A-Za-z]|$)`, "i");
        return re.test(item.title);
      });
    });
    // Symbol-specific first, then the general feeds' newest.
    relevant.sort((a, b) => (a.source === "Yahoo Finance" ? -1 : 0) - (b.source === "Yahoo Finance" ? -1 : 0));
    return relevant.slice(0, maxItems);
  }

  /** Looks up a stock's display names for headline matching: the ticker
   *  itself plus known company names (general financial headlines say
   *  "Nvidia" or "Tesla", never "NVDA"). Companies beyond the map fall
   *  back to ticker-word matching only. */
  private companyNames(symbol: string): string[] {
    const wellKnown: Record<string, string[]> = {
      AAPL: ["Apple"], MSFT: ["Microsoft"], NVDA: ["Nvidia"], GOOGL: ["Google", "Alphabet"], GOOG: ["Google", "Alphabet"],
      AMZN: ["Amazon"], META: ["Meta", "Facebook"], TSLA: ["Tesla"], NFLX: ["Netflix"], AMD: ["AMD", "Advanced Micro Devices"],
      INTC: ["Intel"], DIS: ["Disney"], WMT: ["Walmart"], KO: ["Coca-Cola"], PEP: ["Pepsi"],
      JPM: ["JPMorgan", "JP Morgan"], BAC: ["Bank of America"], XOM: ["Exxon"], CVX: ["Chevron"],
      BA: ["Boeing"], F: ["Ford"], GM: ["General Motors"], GE: ["General Electric"],
      V: ["Visa"], MA: ["Mastercard"], NFLX2: [], UBER: ["Uber"], ABNB: ["Airbnb"],
      MCD: ["McDonald's"], NKE: ["Nike"], SBUX: ["Starbucks"], T: ["AT&T"], VZ: ["Verizon"],
      ORCL: ["Oracle"], CRM: ["Salesforce"], IBM: ["IBM"], CSCO: ["Cisco"], ADBE: ["Adobe"],
      INTC2: [], PYPL: ["PayPal"], SQ: ["Block", "Square"], COIN: ["Coinbase"], NVDA2: [],
      TSM: ["TSMC"], BABA: ["Alibaba"], JNJ: ["Johnson & Johnson"], PFE: ["Pfizer"], MRK: ["Merck"],
      X: ["US Steel"], TSLA3: [], GME: ["GameStop"], AMC: ["AMC"], RIVN: ["Rivian"], LCID: ["Lucid"],
    };
    const names = wellKnown[symbol.replace(/=X$/, "")] ?? [];
    const ticker = symbol.replace(/=X$/, "");
    return [ticker, ...names];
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
