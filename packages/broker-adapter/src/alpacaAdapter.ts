import { OrderSide, Quote, newQuote } from "@cpptrader/shared";

export class AlpacaApiError extends Error {}
// A SELL that has to wait for the mirrored BUY to settle before Alpaca can
// see the shares. Distinguished from a real API failure so the caller can
// retry instead of treating it as a broken mirror.
export class AlpacaNoSharesError extends AlpacaApiError {}

export interface AlpacaAdapterConfig {
  apiKey: string;
  apiSecret: string;
  // true -> paper-api.alpaca.markets (fake money), false -> real money.
  // Deliberately explicit per-instance, never inferred -- a `live_mirror`
  // account's adapter must be constructed with isPaper: false and its
  // OWN live credentials, never share an instance (or get its orders
  // routed through) a `paper_mirror` account's adapter. Each account in
  // the DB schema is independent; each gets its OWN AlpacaAdapter
  // instance at the isolate-scheduler layer (Phase 5), 1:1, by design.
  isPaper: boolean;
  // How long a SELL waits for the previously mirrored BUY to show up as a
  // real position before giving up (the two orders race otherwise). Default
  // 15s; tests pass 0.
  sellSettleTimeoutMs?: number;
  // Poll interval while waiting for that position to appear.
  sellSettlePollMs?: number;
}

const TIMEOUT_MS = 15000;
const DEFAULT_SELL_SETTLE_TIMEOUT_MS = 15_000;
const DEFAULT_SELL_SETTLE_POLL_MS = 750;


// Faithful port of AlpacaV2Broker.cpp's network layer (authedRequest/
// placeOrderInBackground/fetchMarketQuote/fetchQuote), simplified for
// the web architecture: the web version's LocalBroker (strategy-engine
// package) ALREADY decided fills synchronously and locally (the
// PaperTrader3/4 fill model) -- this class's job is narrower than the
// desktop AlpacaV2Broker's, which also had to reconcile against
// Alpaca's OWN asynchronous order book deciding fills on its own
// schedule (loadAccount()'s position-seeding, applyOrderUpdates()'s
// fill-polling, the various race-condition defenses around
// symbols_with_local_fill_history_). None of that reconciliation
// machinery is needed here: this adapter only ever (a) mirrors an
// already-decided fill as a real market order, fire-and-forget from
// the caller's perspective, and (b) fetches a real quote for display
// (the "Alpaca Live" price shown alongside Yahoo's live price).
export class AlpacaAdapter {
  private tradingBaseUrl: string;
  private dataBaseUrl = "https://data.alpaca.markets/v2";
  private apiKey: string;
  private apiSecret: string;
  private sellSettleTimeoutMs: number;
  private sellSettlePollMs: number;

  constructor(config: AlpacaAdapterConfig) {
    this.tradingBaseUrl = config.isPaper ? "https://paper-api.alpaca.markets/v2" : "https://api.alpaca.markets/v2";
    this.apiKey = config.apiKey;
    this.apiSecret = config.apiSecret;
    this.sellSettleTimeoutMs = config.sellSettleTimeoutMs ?? DEFAULT_SELL_SETTLE_TIMEOUT_MS;
    this.sellSettlePollMs = config.sellSettlePollMs ?? DEFAULT_SELL_SETTLE_POLL_MS;
  }

  private async authedRequest(method: string, url: string, body?: string): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const resp = await fetch(url, {
        method,
        headers: {
          "APCA-API-KEY-ID": this.apiKey,
          "APCA-API-SECRET-KEY": this.apiSecret,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body,
        redirect: "follow",
        signal: controller.signal,
      });
      const text = await resp.text();
      if (resp.status >= 400) {
        throw new AlpacaApiError(`Alpaca HTTP ${resp.status}: ${text}`);
      }
      return text;
    } catch (e) {
      if (e instanceof AlpacaApiError) throw e;
      throw new AlpacaApiError(`request error: ${(e as Error).message}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  // Authoritative real-shares check, done immediately before a real
  // SELL POST -- the local mirror (LocalBroker) can be stale/wrong in
  // exactly the ways Alpaca's own books never are, so a SELL mirror
  // call is re-verified against Alpaca directly before ever reaching
  // the order endpoint, same defense-in-depth as the C++ original.
  // Authoritative "does this asset exist and is it tradable" check
  // against Alpaca's asset endpoint. Discovery uses it BEFORE opening a
  // symbol, so fake stocks (FX pairs like JPY=X, indices, delisted
  // tickers) never enter the watchlist at all instead of being caught
  // only after a local fill fails to mirror. Results are cached for
  // the engine lifetime -- Alpaca's answer about an asset does not
  // change minute to minute.
  private assetChecked = new Map<string, boolean>();
  async assetTradable(symbol: string): Promise<boolean> {
    const hit = this.assetChecked.get(symbol);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
      const body = await this.authedRequest("GET", `${this.tradingBaseUrl}/assets/${encodeURIComponent(symbol)}`);
      const j = JSON.parse(body);
      ok = j.tradable === true && j.status === "active";
    } catch {
      ok = false; // 404 or any error -- treat as not tradable
    }
    this.assetChecked.set(symbol, ok);
    return ok;
  }

  async fetchRealHeldShares(symbol: string): Promise<number> {
    try {
      const body = await this.authedRequest("GET", `${this.tradingBaseUrl}/positions/${symbol}`);
      const j = JSON.parse(body);
      return Math.trunc(parseFloat(j.qty ?? "0"));
    } catch {
      return 0; // no position, or endpoint 404'd -- not an error, just "nothing held"
    }
  }

  // Mirrors a fill LocalBroker already decided onto this account's
  // real Alpaca endpoint as a true market order. Returns the real
  // Alpaca order id on success, or throws AlpacaApiError. Callers
  // (the isolate scheduler) treat this as fire-and-forget/best-effort
  // -- a failure here must never roll back or otherwise affect
  // LocalBroker's own already-committed local ledger.
  async submitMarket(symbol: string, side: OrderSide, sharesIn: number): Promise<string> {
    let shares = sharesIn;
    if (side === "SELL") {
      // The local engine fills a BUY and the matching SELL immediately, but
      // Alpaca fills the mirrored orders asynchronously. A SELL that arrives
      // before its BUY has settled sees no position and used to fail with
      // "no shares actually held". Wait briefly for the position to appear.
      let held = await this.fetchRealHeldShares(symbol);
      if (held <= 0) held = await this.waitForHeldShares(symbol);
      if (shares > held) {
        if (held <= 0) {
          throw new AlpacaNoSharesError(
            `Refusing SELL ${symbol}: no shares actually held on Alpaca yet (the mirrored BUY may still be filling)`
          );
        }
        shares = held;
      }
    }

    const body = JSON.stringify({
      symbol,
      qty: String(shares),
      side: side === "BUY" ? "buy" : "sell",
      type: "market",
      time_in_force: "day",
    });
    const respBody = await this.authedRequest("POST", `${this.tradingBaseUrl}/orders`, body);
    const resp = JSON.parse(respBody);
    const id = resp.id ?? "";
    if (id === "") throw new AlpacaApiError("Alpaca order POST returned no id");
    return id;
  }

  // Polls the real position until at least one share is visible, or the
  // settle timeout elapses. Returns the last observed share count (0 on
  // timeout / no position).
  private async waitForHeldShares(symbol: string): Promise<number> {
    let held = 0;
    const deadline = Date.now() + this.sellSettleTimeoutMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, this.sellSettlePollMs));
      held = await this.fetchRealHeldShares(symbol);
      if (held > 0) return held;
    }
    return held;
  }

  // Current state of a previously submitted order, used to confirm that a
  // mirrored fill really happened on Alpaca.
  async fetchOrderStatus(orderId: string): Promise<string> {
    const body = await this.authedRequest("GET", `${this.tradingBaseUrl}/orders/${encodeURIComponent(orderId)}`);
    return JSON.parse(body).status ?? "";
  }

  // Last-trade price only, for a lightweight connectivity/display
  // check -- mirrors AlpacaV2Broker::fetchQuote().
  async fetchQuote(symbol: string): Promise<number> {
    const body = await this.authedRequest("GET", `${this.dataBaseUrl}/stocks/${symbol}/trades/latest`);
    const j = JSON.parse(body);
    return j.trade?.p ?? 0.0;
  }

  // Real last trade plus bid/ask -- used for the "Alpaca Live" column
  // the user wants shown alongside Yahoo's live price (the desktop
  // app's equivalent feature, carried into the web version).
  async fetchMarketQuote(symbol: string): Promise<Quote> {
    const [tradeBody, quoteBody] = await Promise.all([
      this.authedRequest("GET", `${this.dataBaseUrl}/stocks/${symbol}/trades/latest`),
      this.authedRequest("GET", `${this.dataBaseUrl}/stocks/${symbol}/quotes/latest`),
    ]);
    const trade = JSON.parse(tradeBody);
    const quote = JSON.parse(quoteBody);

    const out = newQuote(symbol);
    out.price = trade.trade?.p ?? 0.0;
    out.bid = quote.quote?.bp ?? 0.0;
    out.ask = quote.quote?.ap ?? 0.0;
    out.bid_size = quote.quote?.bs ?? 0;
    out.ask_size = quote.quote?.as ?? 0;
    out.has_bid_ask = out.bid > 0.0 && out.ask > 0.0;
    out.bid_ask_estimated = !out.has_bid_ask || (out.price > 0.0 && (out.ask - out.bid) / out.price > 0.02);
    out.fetched_at = Date.now() / 1000;
    out.source = "live";
    return out;
  }

  // GET /account -- cash/account_number, used once at account creation
  // to seed the persisted starting_cash baseline (see
  // accountBaseline.ts), same reasoning as the C++ original's
  // loadOrSetStartingCash: raw current cash is a nonsense baseline to
  // recapture every time if cash is often tied up in open positions.
  async fetchAccount(): Promise<{ accountNumber: string; cash: number }> {
    const body = await this.authedRequest("GET", `${this.tradingBaseUrl}/account`);
    const j = JSON.parse(body);
    return {
      accountNumber: j.account_number ?? "alpaca",
      cash: parseFloat(j.cash ?? "0"),
    };
  }
}
