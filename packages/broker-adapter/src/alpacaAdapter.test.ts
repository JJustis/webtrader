import { describe, it, expect, vi, afterEach } from "vitest";
import { AlpacaAdapter, AlpacaApiError } from "./alpacaAdapter.js";

function mockFetch(handler: (url: string, init?: RequestInit) => { status: number; body: string }): void {
  (globalThis.fetch as unknown) = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const { status, body } = handler(url.toString(), init);
    return { status, text: async () => body } as Response;
  });
}

describe("AlpacaAdapter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the paper API base URL when isPaper is true", async () => {
    let capturedUrl = "";
    mockFetch((url) => {
      capturedUrl = url;
      return { status: 200, body: JSON.stringify({ trade: { p: 100 } }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    await adapter.fetchQuote("AAPL");
    expect(capturedUrl).toContain("data.alpaca.markets"); // data API is shared between paper/live
  });

  it("uses the live trading base URL (api.alpaca.markets) when isPaper is false", async () => {
    let capturedUrl = "";
    mockFetch((url) => {
      capturedUrl = url;
      return { status: 200, body: JSON.stringify({ account_number: "LIVE123", cash: "100.00" }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: false });
    await adapter.fetchAccount();
    expect(capturedUrl).toContain("api.alpaca.markets/v2/account");
    expect(capturedUrl).not.toContain("paper-api");
  });

  it("uses the paper trading base URL when isPaper is true", async () => {
    let capturedUrl = "";
    mockFetch((url) => {
      capturedUrl = url;
      return { status: 200, body: JSON.stringify({ account_number: "PAPER123", cash: "100.00" }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    await adapter.fetchAccount();
    expect(capturedUrl).toContain("paper-api.alpaca.markets/v2/account");
  });

  it("sends the real Alpaca auth headers on every request", async () => {
    let capturedHeaders: Record<string, string> = {};
    mockFetch((url, init) => {
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      return { status: 200, body: JSON.stringify({ trade: { p: 100 } }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "my-key", apiSecret: "my-secret", isPaper: true });
    await adapter.fetchQuote("AAPL");
    expect(capturedHeaders["APCA-API-KEY-ID"]).toBe("my-key");
    expect(capturedHeaders["APCA-API-SECRET-KEY"]).toBe("my-secret");
  });

  it("throws AlpacaApiError on HTTP 4xx/5xx", async () => {
    mockFetch(() => ({ status: 403, body: '{"message":"forbidden"}' }));
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    await expect(adapter.fetchQuote("AAPL")).rejects.toThrow(AlpacaApiError);
  });

  it("submitMarket posts the correct market-order body shape", async () => {
    let capturedBody = "";
    let capturedUrl = "";
    mockFetch((url, init) => {
      capturedUrl = url;
      capturedBody = (init?.body as string) ?? "";
      if (url.includes("/positions/")) return { status: 200, body: JSON.stringify({ qty: "10" }) };
      return { status: 200, body: JSON.stringify({ id: "real-alpaca-order-id" }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    const id = await adapter.submitMarket("AAPL", "SELL", 5);

    expect(id).toBe("real-alpaca-order-id");
    expect(capturedUrl).toContain("/orders");
    const body = JSON.parse(capturedBody);
    expect(body).toEqual({
      symbol: "AAPL",
      qty: "5",
      side: "sell",
      type: "market",
      time_in_force: "day",
    });
  });

  it("submitMarket clamps a SELL to actual held shares when fewer are available", async () => {
    let capturedBody = "";
    mockFetch((url, init) => {
      if (url.includes("/positions/")) return { status: 200, body: JSON.stringify({ qty: "3" }) }; // only 3 held
      capturedBody = (init?.body as string) ?? "";
      return { status: 200, body: JSON.stringify({ id: "order-id" }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    await adapter.submitMarket("AAPL", "SELL", 10); // requesting 10, only 3 actually held
    const body = JSON.parse(capturedBody);
    expect(body.qty).toBe("3");
  });

  it("submitMarket refuses a SELL with zero shares actually held on Alpaca (after the settle wait)", async () => {
    mockFetch((url) => {
      if (url.includes("/positions/")) return { status: 404, body: "not found" };
      return { status: 200, body: JSON.stringify({ id: "order-id" }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true, sellSettleTimeoutMs: 0 });
    await expect(adapter.submitMarket("AAPL", "SELL", 5)).rejects.toThrow(/no shares actually held/);
  });

  it("submitMarket waits for the mirrored BUY to settle before selling", async () => {
    let positionCalls = 0;
    let capturedBody = "";
    mockFetch((url, init) => {
      if (url.includes("/positions/")) {
        positionCalls += 1;
        // First check sees no position (BUY still filling), then shares appear.
        return positionCalls < 3
          ? { status: 404, body: "not found" }
          : { status: 200, body: JSON.stringify({ qty: "5" }) };
      }
      capturedBody = (init?.body as string) ?? "";
      return { status: 200, body: JSON.stringify({ id: "order-id" }) };
    });
    const adapter = new AlpacaAdapter({
      apiKey: "k",
      apiSecret: "s",
      isPaper: true,
      sellSettleTimeoutMs: 2000,
      sellSettlePollMs: 1,
    });
    const id = await adapter.submitMarket("AAPL", "SELL", 5);
    expect(id).toBe("order-id");
    expect(positionCalls).toBeGreaterThanOrEqual(3);
    expect(JSON.parse(capturedBody)).toEqual({
      symbol: "AAPL",
      qty: "5",
      side: "sell",
      type: "market",
      time_in_force: "day",
    });
  });

  it("submitMarket does not clamp or check shares for a BUY", async () => {
    let positionsCalled = false;
    mockFetch((url) => {
      if (url.includes("/positions/")) positionsCalled = true;
      return { status: 200, body: JSON.stringify({ id: "order-id" }) };
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    await adapter.submitMarket("AAPL", "BUY", 10);
    expect(positionsCalled).toBe(false);
  });

  it("fetchMarketQuote parses price/bid/ask and flags a wide/missing spread as estimated", async () => {
    mockFetch((url) => {
      if (url.includes("/trades/latest")) return { status: 200, body: JSON.stringify({ trade: { p: 100 } }) };
      return { status: 200, body: JSON.stringify({ quote: { bp: 0, ap: 0 } }) }; // missing bid/ask
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    const q = await adapter.fetchMarketQuote("AAPL");
    expect(q.price).toBe(100);
    expect(q.has_bid_ask).toBe(false);
    expect(q.bid_ask_estimated).toBe(true);
  });

  it("fetchMarketQuote flags an absurdly wide spread as estimated even with real bid/ask", async () => {
    mockFetch((url) => {
      if (url.includes("/trades/latest")) return { status: 200, body: JSON.stringify({ trade: { p: 100 } }) };
      return { status: 200, body: JSON.stringify({ quote: { bp: 50, ap: 150 } }) }; // 100% spread on a $100 stock
    });
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    const q = await adapter.fetchMarketQuote("AAPL");
    expect(q.has_bid_ask).toBe(true);
    expect(q.bid_ask_estimated).toBe(true);
  });

  it("fetchRealHeldShares returns 0 (not an error) when the position endpoint 404s", async () => {
    mockFetch(() => ({ status: 404, body: "not found" }));
    const adapter = new AlpacaAdapter({ apiKey: "k", apiSecret: "s", isPaper: true });
    expect(await adapter.fetchRealHeldShares("AAPL")).toBe(0);
  });
});
