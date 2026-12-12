import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { YahooMarketData, MarketDataError } from "./yahooMarketData.js";

function mockFetchOnce(status: number, body: string): void {
  (globalThis.fetch as unknown) = vi.fn(async () => ({
    status,
    text: async () => body,
  }));
}

const CHART_FIXTURE = {
  chart: {
    result: [
      {
        meta: {
          symbol: "AAPL",
          regularMarketPrice: 150.25,
          previousClose: 148.0,
          regularMarketVolume: 1000000,
          regularMarketTime: 1700000000,
        },
        timestamp: [1699990000, 1699993600, 1699997200],
        indicators: {
          quote: [
            {
              open: [148.5, 149.0, 150.0],
              high: [149.5, 150.5, 151.0],
              low: [148.0, 148.8, 149.5],
              close: [149.0, 150.0, 150.25],
              volume: [100, 200, 300],
            },
          ],
        },
      },
    ],
  },
};

describe("YahooMarketData", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses a quote() response into the Quote shape with real change/pct", async () => {
    mockFetchOnce(200, JSON.stringify(CHART_FIXTURE));
    const md = new YahooMarketData();
    const q = await md.quote("aapl"); // lowercase in -- should uppercase

    expect(q.symbol).toBe("AAPL");
    expect(q.price).toBe(150.25);
    expect(q.previous_close).toBe(148.0);
    expect(q.change).toBeCloseTo(2.25, 5);
    expect(q.pct).toBeCloseTo((2.25 / 148.0) * 100, 5);
    expect(q.has_history).toBe(true);
    expect(q.bars.length).toBe(3);
    expect(q.bars[2].c).toBe(150.25);
    expect(q.source).toBe("live");
  });

  it("quote() with full=false skips bars/history", async () => {
    mockFetchOnce(200, JSON.stringify(CHART_FIXTURE));
    const md = new YahooMarketData();
    const q = await md.quote("AAPL", "1d", "1m", false);
    expect(q.has_history).toBe(false);
    expect(q.bars).toEqual([]);
  });

  it("throws MarketDataError on HTTP 429 (rate limit)", async () => {
    mockFetchOnce(429, "");
    const md = new YahooMarketData();
    await expect(md.quote("AAPL")).rejects.toThrow(MarketDataError);
    await expect(md.quote("AAPL")).rejects.toThrow(/rate-limited/);
  });

  it("throws MarketDataError when chart.result is empty", async () => {
    mockFetchOnce(200, JSON.stringify({ chart: { result: [] } }));
    const md = new YahooMarketData();
    await expect(md.quote("BADSYM")).rejects.toThrow(/No data for/);
  });

  it("historyBars skips null/holiday gaps instead of fabricating data", async () => {
    const fixtureWithGap = {
      chart: {
        result: [
          {
            meta: {},
            timestamp: [1, 2, 3],
            indicators: {
              quote: [
                {
                  open: [10, null, 12],
                  high: [11, null, 13],
                  low: [9, null, 11],
                  close: [10, null, 12],
                  volume: [100, null, 300],
                },
              ],
            },
          },
        ],
      },
    };
    mockFetchOnce(200, JSON.stringify(fixtureWithGap));
    const md = new YahooMarketData();
    const bars = await md.historyBars("AAPL", "5d", "1d");
    expect(bars.length).toBe(2); // the null-close entry is skipped entirely
    expect(bars.map((b) => b.c)).toEqual([10, 12]);
  });

  it("trending() filters out symbols containing '-' or '.'", async () => {
    const fixture = {
      finance: {
        result: [
          {
            quotes: [{ symbol: "AAPL" }, { symbol: "BRK-B" }, { symbol: "BF.B" }, { symbol: "TSLA" }],
          },
        ],
      },
    };
    mockFetchOnce(200, JSON.stringify(fixture));
    const md = new YahooMarketData();
    const symbols = await md.trending(20);
    expect(symbols).toEqual(["AAPL", "TSLA"]);
  });

  it("weeklyBars trims to the most recent N closes", async () => {
    const fixture = {
      chart: {
        result: [
          {
            meta: {},
            timestamp: [1, 2, 3, 4, 5],
            indicators: {
              quote: [{ close: [100, 101, 102, 103, 104] }],
            },
          },
        ],
      },
    };
    mockFetchOnce(200, JSON.stringify(fixture));
    const md = new YahooMarketData();
    const closes = await md.weeklyBars("AAPL", 3);
    expect(closes).toEqual([102, 103, 104]);
  });
});
