import { Bar, ManualOverrideEntry, NewsItem, OrderSide, StrategySettings } from "@cpptrader/shared";
import { EngineState, StrategyVariant } from "./accountEngine.js";

// Per-symbol state for the dashboard's stock tabs (the web equivalent of
// the desktop client's per-symbol detail screen). Everything here is
// read-only display data; none of it changes the trading algorithm.
export interface SymbolViewMessage {
  lastPrice: number;
  change: number;
  pct: number;
  dataStale: boolean;
  closedMarket: boolean;
  swing: { low: number; avg: number; high: number; hasRange: boolean };
  sentiment: { score: number; headline: string };
  weeklyTrend: "" | "up" | "down" | "flat";
  priceHistory: Array<[number, number]>;
  // Today's session range from the quote's meta block (0 = unknown).
  // Display-only for the Day Low / Day High columns.
  dayLow: number;
  dayHigh: number;
  holding: { shares: number; avgPrice: number; openTradeTs: number | null; peak: number };
  lastTradeTs: number;
  // Effective cooldown (genome * aggressiveness) and the settings the
  // symbol screen needs for its projections.
  cooldownSec: number;
  profitLockDollars: number;
  tradingEnabled: boolean;
  ga: {
    generation: number;
    population: number;
    bufferPct: number;
    cooldownSec: number;
    momentumGuardPct: number;
    validationPnl: number;
  };
  override: ManualOverrideEntry | null;
}

export type MarketDetailKind = "1d" | "1w" | "20w" | "1y" | "all" | "news";

// Message protocol between the main-thread Scheduler and an
// AccountWorker (worker_thread). Deliberately plain, structured-
// cloneable data only -- no class instances, no functions -- since
// worker_threads messages are serialized via the structured clone
// algorithm, and this boundary IS the account-isolation boundary: an
// AccountWorker only ever learns what the Scheduler explicitly sends
// it (this account's own credentials/settings), never anything about
// any other account.

export interface InitMessage {
  type: "init";
  accountId: string;
  variant: StrategyVariant;
  startingCash: number;
  settings: StrategySettings;
  // Decrypted credentials, handed to this worker ONLY -- decryption
  // happens on the main thread (CredentialRepository), the raw values
  // cross this boundary once at init and never get logged/returned.
  mirrorCredentials: { apiKey: string; apiSecret: string; isPaper: boolean } | null;
  displayCredentials: { apiKey: string; apiSecret: string; isPaper: boolean } | null;
  manualOverrides: Array<[string, ManualOverrideEntry]>;
  openSymbols: string[];
  savedState: EngineState | null;
}

export interface TickMessage {
  type: "tick";
  nowTs: number;
}

export interface OpenSymbolMessage {
  type: "openSymbol";
  symbol: string;
  byUser?: boolean; // "Add stock" picks outrank discovery picks at the watchlist cap
}

export interface CloseSymbolMessage {
  type: "closeSymbol";
  symbol: string;
}

export interface SetOverrideMessage {
  type: "setOverride";
  symbol: string;
  override: ManualOverrideEntry | null; // null clears it
}

export interface SellNowMessage {
  type: "sellNow";
  symbol: string;
}

export interface UpdateSettingsMessage {
  type: "updateSettings";
  settings: StrategySettings;
}

// Manual limit order from the stock tab (shares + limit price).
export interface SubmitOrderMessage {
  type: "submitOrder";
  symbol: string;
  side: OrderSide;
  shares: number;
  limitPrice: number;
}

export interface PanicCloseMessage {
  type: "panicClose";
}

export interface RefreshCullListMessage {
  type: "refreshCullList";
}

export interface DepositMessage {
  type: "deposit";
  amount: number;
}

export interface ResetTunerMessage {
  type: "resetTuner";
}

// GA training mode toggle (the Start training button): replays the
// previous trading days' full data as spike buy/sell trades to
// evolve the GA.
export interface SetTrainingMessage {
  type: "setTraining";
  enabled: boolean;
}

// Lazy market data for the stock tab's Price History / News sections.
export interface MarketDetailMessage {
  type: "marketDetail";
  requestId: string;
  symbol: string;
  kind: MarketDetailKind;
}

export interface ShutdownMessage {
  type: "shutdown";
}

// Swing-backtest simulation for one symbol (the dashboard's Simulation
// Lab / hover preview): replays the previous trend and reports the
// ideal buy/sell points plus the maximum profit the window could have
// produced.
export interface BacktestMessage {
  type: "backtest";
  requestId: string;
  symbol: string;
  kind: "1w" | "20w" | "24h";
}

export interface BacktestLeg {
  buyTs: number;
  buyPrice: number;
  sellTs: number;
  sellPrice: number;
  profit: number;
}

export interface BacktestResultMessage {
  type: "backtest";
  requestId: string;
  symbol: string;
  kind: "1w" | "20w" | "24h";
  ok: boolean;
  error?: string;
  maxProfit?: number;
  maxProfitPct?: number;
  legs?: BacktestLeg[];
  bars?: Bar[];
  swingAvg?: {
    prevDayAvgPct: number;
    recentAvgPct: number;
    expectedPct: number;
    inProportion: boolean;
    prevDaySwings: number;
  } | null;
}

export type WorkerInboundMessage =
  | InitMessage
  | TickMessage
  | OpenSymbolMessage
  | CloseSymbolMessage
  | SetOverrideMessage
  | SellNowMessage
  | UpdateSettingsMessage
  | SubmitOrderMessage
  | PanicCloseMessage
  | RefreshCullListMessage
  | DepositMessage
  | ResetTunerMessage
  | SetTrainingMessage
  | MarketDetailMessage
  | BacktestMessage
  | ShutdownMessage;

// Worker -> Scheduler.
export interface ReadyMessage {
  type: "ready";
}

export interface LogMessage {
  type: "log";
  message: string;
  ts: number;
}

export interface SnapshotMessage {
  type: "snapshot";
  // GA training mode active (Start training toggle).
  training: boolean;
  // Serializable snapshot of this account's current state, for the
  // API server to persist/serve to the frontend. Sent after each tick
  // batch completes, not after every single symbol (keeps message
  // volume reasonable).
  cash: number;
  realizedPnl: number;
  totalBought: number;
  totalSold: number;
  positions: Record<string, { shares: number; avgPrice: number }>;
  orders: Array<{
    id: string;
    symbol: string;
    side: string;
    shares: number;
    limitPrice: number;
    status: string;
    filledPrice: number;
    filledTs: number;
    pnl: number;
    note: string;
  }>;
  alpacaLiveQuotes: Record<string, number>;
  closedMarkets: string[];
  killSwitch: boolean;
  mirrorWarning: string | null;
  overrides: Record<string, ManualOverrideEntry>;
  tradingPerformance: Record<string, { openPnl: number; lifetime: number }>;
  lastPrices: Record<string, number>;
  openSymbols: string[];
  symbols: Record<string, SymbolViewMessage>;
}

// Result of a lazy market-data fetch for one stock tab section.
export interface MarketDetailResultMessage {
  type: "marketDetail";
  requestId: string;
  symbol: string;
  kind: MarketDetailKind;
  ok: boolean;
  error?: string;
  bars?: Bar[];
  news?: NewsItem[];
}

export interface ErrorMessage {
  type: "error";
  message: string;
}

// Sent at most once per EQUITY_SAMPLE_INTERVAL_SEC (30s, matching the
// desktop app's UiApp::sampleEquity() cadence) -- the Scheduler
// forwards these to whatever persistence layer is wired in (the API
// server writes them to the equity_history table) so the Profit
// Timeline chart has real data across restarts, not just this
// process's in-memory session.
export interface EquitySampleMessage {
  type: "equitySample";
  ts: number;
  equity: number;
  realizedPnl: number;
}

export interface StateMessage {
  type: "state";
  state: EngineState;
}

// Sent once the worker has finished its last piece of work.
export interface StoppedMessage {
  type: "stopped";
}

export type WorkerOutboundMessage =
  | ReadyMessage
  | LogMessage
  | SnapshotMessage
  | ErrorMessage
  | EquitySampleMessage
  | MarketDetailResultMessage
  | BacktestResultMessage
  | StateMessage
  | StoppedMessage;
