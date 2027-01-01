import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { appendFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { Bar, ManualOverrideEntry, NewsItem, OrderSide, StrategySettings } from "@cpptrader/shared";
import { EngineState, StrategyVariant } from "./accountEngine.js";
import { MarketDetailKind, WorkerInboundMessage, WorkerOutboundMessage, SnapshotMessage, BacktestResultMessage } from "./protocol.js";

export interface MarketDetailData {
  bars?: Bar[];
  news?: NewsItem[];
}

interface PendingDetail {
  resolve: (data: MarketDetailData) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface PendingBacktest {
  resolve: (data: BacktestResultMessage) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface AccountCredentials {
  apiKey: string;
  apiSecret: string;
  isPaper: boolean;
}

export interface StartAccountOptions {
  accountId: string;
  variant: StrategyVariant;
  startingCash: number;
  settings: StrategySettings;
  // Already-decrypted plaintext credentials -- decryption happens at
  // the API-server layer (CredentialRepository), never inside the
  // Scheduler or a worker. mirrorCredentials is what the account's
  // fills get mirrored to (paper_mirror -> the user's Alpaca PAPER
  // creds, live_mirror -> their LIVE creds, yahoo_only -> null, never
  // mirrors anything). displayCredentials is independent -- the
  // read-only "Alpaca Live" comparison quote, which a yahoo_only
  // account can still have (e.g. the user's paper creds, purely for
  // display) without ever placing a real order through them.
  mirrorCredentials: AccountCredentials | null;
  displayCredentials: AccountCredentials | null;
  manualOverrides: Map<string, ManualOverrideEntry>;
  openSymbols: string[];
  // State from an earlier run to resume from, and where to save new state.
  savedState?: EngineState | null;
  onState?: (state: EngineState) => void;
  // Called at most once per ~30s with a new equity sample -- the
  // Scheduler itself has no persistence/DB dependency (keeps
  // worker-pool a pure compute/orchestration package); the caller
  // (api-server) supplies this to actually write each sample into the
  // equity_history table.
  onEquitySample?: (sample: { ts: number; equity: number; realizedPnl: number }) => void;
}

interface ManagedWorker {
  worker: Worker;
  ready: boolean;
  lastSnapshot: SnapshotMessage | null;
  logs: string[]; // capped ring buffer, newest first
  onState?: (state: EngineState) => void;
  onStopped?: () => void;
  onEquitySample?: (sample: { ts: number; equity: number; realizedPnl: number }) => void;
}

// Main-thread side: one worker_thread per account, never shared. This
// is the actual isolation boundary from the plan -- each account's
// strategy state (positions, orders, GA genome, price history) lives
// ONLY inside its own worker's V8 instance; the Scheduler only ever
// sees the serialized snapshots a worker chooses to send back. A
// crashed/misbehaving worker is detected (via the 'error'/'exit'
// events) and can be restarted without touching any other account's
// worker.
export class Scheduler {
  private workers = new Map<string, ManagedWorker>();
  private workerScriptPath: string;
  private ticker: NodeJS.Timeout | null = null;
  private pendingDetails = new Map<string, PendingDetail>();
  private pendingBacktests = new Map<string, PendingBacktest>();
  private backtestCache = new Map<string, { ts: number; data: BacktestResultMessage }>();
  private detailCache = new Map<string, { ts: number; data: MarketDetailData }>();
  private static readonly MAX_LOG_LINES = 200;
  private static readonly DETAIL_TIMEOUT_MS = 25000;

  // Every engine line also lands in a per-account daily log file under
  // <repo>/logs/ -- the dashboard log panel only keeps 200 lines in
  // memory, so the files are the durable record for diagnosing why the
  // bot is or isn't trading. One file per account per UTC day; failures
  // to write are swallowed (logging must never take trading down).
  private static logDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "logs");
  private static logDay = "";

  static writeLogFile(accountId: string, line: string): void {
    try {
      const day = new Date().toISOString().slice(0, 10);
      if (day !== Scheduler.logDay) {
        Scheduler.logDay = day;
        mkdirSync(Scheduler.logDir, { recursive: true });
      }
      const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
      appendFileSync(join(Scheduler.logDir, `account-${accountId}-${day}.log`), `${ts} ${line}\n`);
    } catch {
      // never let logging break trading
    }
  }
  private static readonly CACHE_TTL_MS: Record<MarketDetailKind, number> = {
    "1d": 120_000,
    "1w": 300_000,
    "20w": 300_000,
    "1y": 300_000,
    all: 300_000,
    news: 120_000,
  };

  // Accepts either a plain filesystem path or a file:// URL (e.g.
  // `new URL("./accountWorker.js", import.meta.url)`, the standard way
  // to reference a sibling file in an ESM module) -- normalized to a
  // plain path once here so the rest of this class doesn't care which
  // form the caller used.
  constructor(workerScriptPath: string | URL) {
    this.workerScriptPath =
      typeof workerScriptPath === "string" ? workerScriptPath : fileURLToPath(workerScriptPath);
  }

  async startAccount(opts: StartAccountOptions): Promise<void> {
    if (this.workers.has(opts.accountId)) {
      throw new Error(`Account ${opts.accountId} is already running`);
    }
    Scheduler.writeLogFile(opts.accountId, `=== account started (${opts.variant}) ===`);

    const worker = new Worker(this.workerScriptPath);
    const managed: ManagedWorker = {
      worker,
      ready: false,
      lastSnapshot: null,
      logs: [],
      onEquitySample: opts.onEquitySample,
      onState: opts.onState,
    };
    this.workers.set(opts.accountId, managed);

    worker.on("message", (msg: WorkerOutboundMessage) => this.handleMessage(opts.accountId, msg));
    worker.on("error", (err) => {
      managed.logs.unshift(`WORKER ERROR: ${err.message}`);
      this.trimLogs(managed);
    });
    worker.on("exit", (code) => {
      if (code !== 0) {
        managed.logs.unshift(`WORKER EXITED with code ${code}`);
        this.trimLogs(managed);
      }
      managed.onStopped?.();
      // The account may already have been restarted with a new worker.
      if (this.workers.get(opts.accountId) === managed) this.workers.delete(opts.accountId);
    });

    const init: WorkerInboundMessage = {
      type: "init",
      accountId: opts.accountId,
      variant: opts.variant,
      startingCash: opts.startingCash,
      settings: opts.settings,
      mirrorCredentials: opts.mirrorCredentials,
      displayCredentials: opts.displayCredentials,
      manualOverrides: Array.from(opts.manualOverrides.entries()),
      openSymbols: opts.openSymbols,
      savedState: opts.savedState ?? null,
    };
    worker.postMessage(init);

    // Wait for the worker's "ready" ack before returning, so a caller
    // awaiting startAccount() knows the account is actually up before
    // the first tick could plausibly be sent.
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = (why: string) => {
          clearTimeout(timeout);
          reject(new Error(`Account ${opts.accountId} ${why}`));
        };
        const timeout = setTimeout(() => fail("did not become ready in time"), 10000);
        worker.once("error", (err) => fail(`failed to start: ${err.message}`));
        worker.once("exit", () => fail("exited while starting"));
        const check = (msg: WorkerOutboundMessage) => {
          if (msg.type !== "ready" && msg.type !== "error") return;
          worker.off("message", check);
          if (msg.type === "error") return fail(`failed to start: ${msg.message}`);
          clearTimeout(timeout);
          resolve();
        };
        worker.on("message", check);
      });
    } catch (e) {
      await worker.terminate();
      this.workers.delete(opts.accountId);
      throw e;
    }
  }

  // Drives every running account on a fixed interval.
  startTicking(intervalMs: number): void {
    this.stopTicking();
    this.ticker = setInterval(() => this.tickAll(Date.now() / 1000), intervalMs);
    this.ticker.unref();
  }

  stopTicking(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  private handleMessage(accountId: string, msg: WorkerOutboundMessage): void {
    const managed = this.workers.get(accountId);
    if (!managed) return;
    switch (msg.type) {
      case "ready":
        managed.ready = true;
        break;
      case "log":
        managed.logs.unshift(msg.message);
        this.trimLogs(managed);
        Scheduler.writeLogFile(accountId, msg.message);
        break;
      case "snapshot":
        managed.lastSnapshot = msg;
        break;
      case "error": {
        const text = `ERROR: ${msg.message}`;
        managed.logs.unshift(text);
        this.trimLogs(managed);
        Scheduler.writeLogFile(accountId, text);
        break;
      }
      case "state":
        managed.onState?.(msg.state);
        break;
      case "stopped":
        managed.onStopped?.();
        break;
      case "equitySample":
        managed.onEquitySample?.({ ts: msg.ts, equity: msg.equity, realizedPnl: msg.realizedPnl });
        break;
      case "marketDetail": {
        const pending = this.pendingDetails.get(msg.requestId);
        if (!pending) break;
        this.pendingDetails.delete(msg.requestId);
        clearTimeout(pending.timer);
        if (!msg.ok) pending.reject(new Error(msg.error ?? "market data request failed"));
        else pending.resolve({ bars: msg.bars, news: msg.news });
        break;
      }
      case "backtest": {
        const bt = this.pendingBacktests.get(msg.requestId);
        if (!bt) break;
        this.pendingBacktests.delete(msg.requestId);
        clearTimeout(bt.timer);
        if (!msg.ok) bt.reject(new Error(msg.error ?? "backtest failed"));
        else bt.resolve(msg);
        break;
      }
    }
  }

  private trimLogs(managed: ManagedWorker): void {
    if (managed.logs.length > Scheduler.MAX_LOG_LINES) {
      managed.logs.length = Scheduler.MAX_LOG_LINES;
    }
  }

  tick(accountId: string, nowTs: number): void {
    const managed = this.workers.get(accountId);
    if (!managed || !managed.ready) return;
    managed.worker.postMessage({ type: "tick", nowTs } satisfies WorkerInboundMessage);
  }

  tickAll(nowTs: number): void {
    for (const accountId of this.workers.keys()) this.tick(accountId, nowTs);
  }

  openSymbol(accountId: string, symbol: string): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "openSymbol", symbol, byUser: true } satisfies WorkerInboundMessage);
  }

  closeSymbol(accountId: string, symbol: string): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "closeSymbol", symbol } satisfies WorkerInboundMessage);
  }

  setOverride(accountId: string, symbol: string, override: ManualOverrideEntry | null): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "setOverride", symbol, override } satisfies WorkerInboundMessage);
  }

  sellNow(accountId: string, symbol: string): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "sellNow", symbol } satisfies WorkerInboundMessage);
  }

  updateSettings(accountId: string, settings: StrategySettings): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "updateSettings", settings } satisfies WorkerInboundMessage);
  }

  submitOrder(accountId: string, symbol: string, side: OrderSide, shares: number, limitPrice: number): void {
    this.workers
      .get(accountId)
      ?.worker.postMessage({ type: "submitOrder", symbol, side, shares, limitPrice } satisfies WorkerInboundMessage);
  }

  // The panic button: cancel every order, sell every position at
  // market, and turn the account's automatic trading off.
  panicClose(accountId: string): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "panicClose" } satisfies WorkerInboundMessage);
  }

  // The Refresh cull list button: clear the badie ledger and queue a
  // fresh discovery sweep on the account's next tick.
  refreshCullList(accountId: string): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "refreshCullList" } satisfies WorkerInboundMessage);
  }

  // Adds new cash to a running account (a funding transfer in a real
  // run). Raises the P&L baseline by the same amount so a deposit is
  // never counted as profit.
  deposit(accountId: string, amount: number): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "deposit", amount } satisfies WorkerInboundMessage);
  }

  // Swing backtest for the Simulation Lab (hover preview): asks the
  // account's worker to replay the previous trends; cached 5 minutes
  // on the main thread.
  requestBacktest(accountId: string, symbol: string, kind: "1w" | "20w" | "24h"): Promise<BacktestResultMessage> {
    const cacheKey = `${accountId}:${symbol}:${kind}:backtest`;
    const cached = this.backtestCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 300_000) {
      return Promise.resolve(cached.data);
    }
    const managed = this.workers.get(accountId);
    if (!managed || !managed.ready) {
      return Promise.reject(new Error(`Account ${accountId} is not running`));
    }
    const requestId = `${accountId}:${symbol}:${kind}:bt:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    return new Promise<BacktestResultMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingBacktests.delete(requestId);
        reject(new Error("backtest request timed out"));
      }, Scheduler.DETAIL_TIMEOUT_MS);
      this.pendingBacktests.set(requestId, {
        resolve: (data) => {
          this.backtestCache.set(cacheKey, { ts: Date.now(), data });
          resolve(data);
        },
        reject,
        timer,
      });
      managed.worker.postMessage({ type: "backtest", requestId, symbol, kind } satisfies WorkerInboundMessage);
    });
  }

  resetTuner(accountId: string): void {
    this.workers.get(accountId)?.worker.postMessage({ type: "resetTuner" } satisfies WorkerInboundMessage);
  }

  // GA training mode toggle (Start training button).
  setTraining(accountId: string, enabled: boolean): void {
    const managed = this.workers.get(accountId);
    if (!managed || !managed.ready) throw new Error(`Account ${accountId} is not running`);
    managed.worker.postMessage({ type: "setTraining", enabled } satisfies WorkerInboundMessage);
  }

  // Lazily asks the account's own worker for history/news (the worker
  // already owns the cached market-data provider). Results are cached
  // briefly on the main thread so opening the same section twice does
  // not re-hit Yahoo.
  requestMarketDetail(accountId: string, symbol: string, kind: MarketDetailKind): Promise<MarketDetailData> {
    const cacheKey = `${accountId}:${symbol}:${kind}`;
    const cached = this.detailCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < Scheduler.CACHE_TTL_MS[kind]) {
      return Promise.resolve(cached.data);
    }
    const managed = this.workers.get(accountId);
    if (!managed || !managed.ready) {
      return Promise.reject(new Error(`Account ${accountId} is not running`));
    }
    const requestId = `${accountId}:${symbol}:${kind}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    return new Promise<MarketDetailData>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingDetails.delete(requestId);
        reject(new Error("market data request timed out"));
      }, Scheduler.DETAIL_TIMEOUT_MS);
      this.pendingDetails.set(requestId, {
        resolve: (data) => {
          this.detailCache.set(cacheKey, { ts: Date.now(), data });
          resolve(data);
        },
        reject,
        timer,
      });
      managed.worker.postMessage({ type: "marketDetail", requestId, symbol, kind } satisfies WorkerInboundMessage);
    });
  }

  getSnapshot(accountId: string): SnapshotMessage | null {
    return this.workers.get(accountId)?.lastSnapshot ?? null;
  }

  getLogs(accountId: string): string[] {
    return this.workers.get(accountId)?.logs ?? [];
  }

  isRunning(accountId: string): boolean {
    const managed = this.workers.get(accountId);
    return !!managed && managed.ready;
  }

  async stopAccount(accountId: string): Promise<void> {
    const managed = this.workers.get(accountId);
    if (!managed) return;
    // Let the worker finish its current tick and hand back its final state.
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 20000);
      managed.onStopped = () => {
        clearTimeout(timeout);
        resolve();
      };
      managed.worker.postMessage({ type: "shutdown" } satisfies WorkerInboundMessage);
    });
    await managed.worker.terminate();
    this.workers.delete(accountId);
  }

  async stopAll(): Promise<void> {
    await Promise.all(Array.from(this.workers.keys()).map((id) => this.stopAccount(id)));
  }

  runningAccountIds(): string[] {
    return Array.from(this.workers.keys());
  }
}
