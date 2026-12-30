// Mirrors the worker-pool's SnapshotMessage shape (see
// @cpptrader/worker-pool's protocol.ts) -- duplicated here rather than
// imported since the frontend talks to the API server over HTTP/JSON,
// not directly to worker-pool's in-process types.
export interface OrderView {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  shares: number;
  limitPrice: number;
  status: string;
  filledPrice: number;
  filledTs: number;
  pnl: number;
  note: string;
}

export interface PositionView {
  shares: number;
  avgPrice: number;
}

// Per-symbol detail for the stock tabs -- mirrors worker-pool's
// SymbolViewMessage. Purely display data, never strategy input.
export interface SymbolView {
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
  dayLow: number;
  dayHigh: number;
  holding: { shares: number; avgPrice: number; openTradeTs: number | null; peak: number };
  lastTradeTs: number;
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
  override: { buy_price?: number; sell_price?: number; dollars: number } | null;
}

export interface BarView {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface NewsView {
  title: string;
  link: string;
  published: string;
  source: string;
}

export type MarketDetailKind = "1d" | "1w" | "20w" | "1y" | "all" | "news";

export interface AccountSnapshot {
  accountId: string;
  name: string;
  strategyVariant: "paper_mirror" | "live_mirror" | "yahoo_only";
  cash: number;
  realizedPnl: number;
  totalBought: number;
  totalSold: number;
  positions: Record<string, PositionView>;
  orders: OrderView[];
  alpacaLiveQuotes: Record<string, number>;
  lastPrices: Record<string, number>; // live Yahoo price per open symbol, for mark-to-market
  openSymbols: string[];
  symbols?: Record<string, SymbolView>;
  closedMarkets: string[];
  killSwitch: boolean;
  training?: boolean;
  mirrorWarning: string | null;
  overrides: Record<string, { buy_price?: number; sell_price?: number; dollars: number }>;
  tradingPerformance?: Record<string, { openPnl: number; lifetime: number }>;
  equityHistory: Array<{ ts: number; equity: number; realizedPnl: number }>;
  logs: string[];
}

// One ideal swing from the training backtest (Simulation Lab): the
// buy at the spike-down trough and the sell at the spike-up peak.
export interface SimLegView {
  buyTs: number;
  buyPrice: number;
  sellTs: number;
  sellPrice: number;
  profit: number;
}
