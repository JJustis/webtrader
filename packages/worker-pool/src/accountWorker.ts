import { parentPort } from "node:worker_threads";
import { ManualOverrideEntry } from "@cpptrader/shared";
import { YahooMarketData, CachedMarketData, InMemoryCacheStore } from "@cpptrader/market-data";
import { AlpacaAdapter } from "@cpptrader/broker-adapter";
import { AccountEngine } from "./accountEngine.js";
import { WorkerInboundMessage, WorkerOutboundMessage } from "./protocol.js";

// Entry point run inside a worker_thread, one per account (see
// scheduler.ts). It only knows what the "init" message told it.
if (!parentPort) {
  throw new Error("accountWorker.ts must be run as a worker_thread, not the main thread");
}
const port = parentPort;

function send(msg: WorkerOutboundMessage): void {
  port.postMessage(msg);
}

function log(message: string): void {
  send({ type: "log", message, ts: Date.now() / 1000 });
}

let engine: AccountEngine | null = null;
const manualOverrides = new Map<string, ManualOverrideEntry>();

function buildAdapter(cred: { apiKey: string; apiSecret: string; isPaper: boolean } | null): AlpacaAdapter | null {
  return cred ? new AlpacaAdapter(cred) : null;
}

async function handleMessage(msg: WorkerInboundMessage): Promise<void> {
  switch (msg.type) {
    case "init": {
      for (const [symbol, override] of msg.manualOverrides) manualOverrides.set(symbol, override);
      const mirrorAdapter = buildAdapter(msg.mirrorCredentials);
      engine = new AccountEngine({
        variant: msg.variant,
        startingCash: msg.startingCash,
        settings: msg.settings,
        market: new CachedMarketData(new YahooMarketData(), new InMemoryCacheStore()),
        mirrorAdapter,
        displayQuoteAdapter: buildAdapter(msg.displayCredentials) ?? mirrorAdapter,
        manualOverrides,
        savedState: msg.savedState,
        log,
      });
      for (const symbol of msg.openSymbols) engine.openSymbol(symbol);
      sendSnapshot();
      send({ type: "ready" });
      return;
    }
    case "openSymbol":
      engine?.openSymbol(msg.symbol, msg.byUser === true);
      break;
    case "closeSymbol":
      engine?.closeSymbol(msg.symbol);
      break;
    case "setOverride":
      engine?.setOverride(msg.symbol, msg.override);
      break;
    case "sellNow":
      engine?.sellNow(msg.symbol, Date.now() / 1000);
      break;
    case "submitOrder":
      engine?.submitManualOrder(msg.symbol, msg.side, msg.shares, msg.limitPrice, Date.now() / 1000);
      break;
    case "panicClose":
      engine?.panicClose(Date.now() / 1000);
      break;
    case "refreshCullList":
      engine?.refreshCullList(Date.now() / 1000);
      break;
    case "deposit":
      engine?.deposit(msg.amount);
      break;
    case "resetTuner":
      engine?.resetTuner();
      break;
    case "setTraining":
      engine?.setTraining(msg.enabled);
      break;
    case "backtest": {
      if (!engine) return;
      const engineRef = engine;
      void (async () => {
        try {
          const data = await engineRef.runBacktest(msg.symbol, msg.kind);
          send({ type: "backtest", requestId: msg.requestId, symbol: msg.symbol, kind: msg.kind, ok: true, ...data });
        } catch (e) {
          send({
            type: "backtest",
            requestId: msg.requestId,
            symbol: msg.symbol,
            kind: msg.kind,
            ok: false,
            error: (e as Error).message,
          });
        }
      })();
      break;
    }
    case "marketDetail": {
      if (!engine) return;
      // Run the (possibly slow) Yahoo fetch off the message queue so a
      // stock tab opening its history/news can never stall the trading
      // tick loop -- the fetch only reads the cached provider, it never
      // touches engine/strategy state.
      const target = engine;
      void (async () => {
        try {
          const data = await target.fetchMarketDetail(msg.symbol, msg.kind);
          send({
            type: "marketDetail",
            requestId: msg.requestId,
            symbol: msg.symbol,
            kind: msg.kind,
            ok: true,
            ...data,
          });
        } catch (e) {
          send({
            type: "marketDetail",
            requestId: msg.requestId,
            symbol: msg.symbol,
            kind: msg.kind,
            ok: false,
            error: (e as Error).message,
          });
        }
      })();
      return;
    }
    case "updateSettings":
      engine?.updateSettings(msg.settings);
      break;
    case "tick": {
      if (!engine) return;
      const eng = engine;
      await eng.checkMirrors();
      // Hundreds of watched symbols cannot all get a fresh quote every
      // 3s: fetches run sequentially and Yahoo rate-limits. Symbols
      // with money or user intent on the line (a position, resting
      // orders, user prices) tick every cycle; the rest rotate in
      // fixed-size slices so a tick never runs long (the worker queue
      // stays responsive) and the full rotation stays predictable
      // (~30 quotes per tick, ~90s per full rotation at 1000 symbols;
      // bar backfill keeps swing stats warm in between).
      const priority: string[] = [];
      const rotating: string[] = [];
      for (const s of engine.listOpenSymbols()) (engine.isPrioritySymbol(s) ? priority : rotating).push(s);
      const sliceSize = 30;
      const sliceCount = Math.max(1, Math.ceil(rotating.length / sliceSize));
      const sliceStart = (tickRotation++ % sliceCount) * sliceSize;
      const slice = rotating.slice(sliceStart, sliceStart + sliceSize);
      const targets = [...priority, ...slice];
      // Prefetch every quote in parallel batches FIRST: sequential
      // fetches made a tick take 15-40s (the scheduler drops ticks
      // while the worker runs), so every position's live P&L and every
      // resting order lagged the market by that much -- slippage on
      // every trade. Prefetch populates the cached market port, so
      // each tickSymbol below gets its quote instantly and only the
      // decision logic runs serially.
      const CONCURRENCY = 8;
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        await Promise.allSettled(
          targets.slice(i, i + CONCURRENCY).map((s) => eng.prefetchQuote(s, msg.nowTs))
        );
      }
      for (const symbol of targets) {
        try {
          await engine.tickSymbol(symbol, msg.nowTs);
          if (priority.includes(symbol)) await engine.refreshAlpacaLiveQuote(symbol);
        } catch (e) {
          send({ type: "error", message: `${symbol}: ${(e as Error).message}` });
        }
      }
      await engine.runDiscovery(msg.nowTs);
      await engine.runDiscoveryVolatile(msg.nowTs);
      await engine.cullTickers(msg.nowTs);
      const sample = engine.maybeSampleEquity(msg.nowTs);
      if (sample) send({ type: "equitySample", ...sample });
      break;
    }
    case "shutdown": {
      await engine?.flushMirrors();
      if (engine) send({ type: "state", state: engine.exportState() });
      send({ type: "stopped" });
      return;
    }
  }
  if (!engine) return;
  sendSnapshot();
  send({ type: "state", state: engine.exportState() });
}

function sendSnapshot(): void {
  if (!engine) return;
  const a = engine.account;
  const positions: Record<string, { shares: number; avgPrice: number }> = {};
  for (const [symbol, pos] of Object.entries(a.positions)) {
    positions[symbol] = { shares: pos.shares, avgPrice: pos.avg_price };
  }
  const alpacaLiveQuotes: Record<string, number> = {};
  const lastPrices: Record<string, number> = {};
  for (const symbol of engine.listOpenSymbols()) {
    const q = engine.getAlpacaLiveQuote(symbol);
    if (q !== undefined) alpacaLiveQuotes[symbol] = q;
    const last = engine.getLastPrice(symbol);
    if (last !== undefined) lastPrices[symbol] = last;
  }

  send({
    type: "snapshot",
    cash: a.cash,
    realizedPnl: a.realized_pnl,
    totalBought: a.total_bought,
    totalSold: a.total_sold,
    positions,
    lastPrices,
    openSymbols: engine.listOpenSymbols(),
    symbols: engine.symbolViews(Date.now() / 1000),
    orders: a.orders.map((o) => ({
      id: o.id,
      symbol: o.symbol,
      side: o.side,
      shares: o.shares,
      limitPrice: o.limit_price,
      status: o.status,
      filledPrice: o.filled_price,
      filledTs: o.filled_ts,
      pnl: o.pnl,
      note: o.note,
    })),
    alpacaLiveQuotes,
    closedMarkets: engine.listClosedMarkets(),
    killSwitch: engine.risk.killSwitchActive(),
    training: engine.isTraining(),
    mirrorWarning: engine.mirrorWarning,
    overrides: engine.listOverrides(),
    tradingPerformance: engine.tradingPerformance(),
  });
}

// Messages are handled strictly one at a time, so a command can never
// change state halfway through a tick. A tick that arrives while one is
// still queued or running is dropped.
let queue: Promise<void> = Promise.resolve();
let tickQueued = false;
let tickRotation = 0; // rotating slice of non-priority symbols per tick (see the tick case)

port.on("message", (msg: WorkerInboundMessage) => {
  if (msg.type === "tick") {
    if (tickQueued) return;
    tickQueued = true;
  }
  queue = queue
    .then(() => handleMessage(msg))
    .catch((e) => send({ type: "error", message: `${msg.type} failed: ${(e as Error).message}` }))
    .finally(() => {
      if (msg.type === "tick") tickQueued = false;
    });
});
