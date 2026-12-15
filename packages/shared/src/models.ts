// Ported directly from c++trader/src/models.h -- keep field names and
// semantics identical to the C++ source of truth so the strategy
// engine port (Phase 4) can be verified against the original app's
// behavior on recorded fixtures.

export type OrderSide = "BUY" | "SELL";
export type OrderStatus =
  | "OPEN"
  | "FILLED"
  | "CANCELLED"
  | "REJECTED"
  | "PENDING_PARENT"
  | "SUBMITTING"
  | "EXPIRED";

export interface Order {
  id: string;
  symbol: string;
  side: OrderSide;
  shares: number;
  limit_price: number;
  created: string; // HH:MM:SS display string
  created_ts: number; // unix seconds
  status: OrderStatus;
  filled_price: number;
  filled_at: string;
  filled_ts: number; // unix seconds, for chart marker placement
  pnl: number;
  account: string;
  parent_id: string;
  child_id: string;
  note: string;
}

export function newOrder(partial: Partial<Order> & Pick<Order, "symbol" | "side" | "shares">): Order {
  return {
    id: "",
    created: "",
    created_ts: 0,
    status: "OPEN",
    filled_price: 0,
    filled_at: "",
    filled_ts: 0,
    pnl: 0,
    account: "default",
    parent_id: "",
    child_id: "",
    note: "",
    limit_price: 0,
    ...partial,
  };
}

export interface Position {
  shares: number;
  avg_price: number;
}

export function newPosition(): Position {
  return { shares: 0, avg_price: 0 };
}

export interface Alert {
  id: string;
  symbol: string;
  op: ">" | "<";
  price: number;
  fired: boolean;
  created: string;
  note: string;
}

export interface Account {
  name: string;
  cash: number;
  starting_cash: number;
  positions: Record<string, Position>;
  orders: Order[];
  alerts: Alert[];
  realized_pnl: number;
  total_bought: number;
  total_sold: number;
  total_fills: number;
}

export function newAccount(name: string, cash: number): Account {
  return {
    name,
    cash,
    starting_cash: cash,
    positions: {},
    orders: [],
    alerts: [],
    realized_pnl: 0,
    total_bought: 0,
    total_sold: 0,
    total_fills: 0,
  };
}

export interface Bar {
  t: number; // unix seconds
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

// Where a Quote's data actually came from -- the strategy must never
// trade on anything but "live" (ported from Phase 3's requirement in
// the C++ app: "never interpret a missing or stale quote as a valid
// trading opportunity").
export type DataSource = "live" | "delayed" | "historical" | "simulated";

export interface Quote {
  symbol: string;
  price: number;
  change: number;
  pct: number;
  history: number[]; // recent closes
  bars: Bar[];
  has_history: boolean;

  // bid/ask are not available from Yahoo's public chart endpoint;
  // has_bid_ask stays false until a provider that actually has them
  // (Alpaca's data API) is used. volume/previous_close/timestamp ARE
  // real, from the same endpoint's meta block.
  bid: number;
  ask: number;
  bid_size: number;
  ask_size: number;
  has_bid_ask: boolean;
  // True when bid/ask look broken (missing, or an absurdly wide
  // spread) -- Alpaca's free IEX feed sometimes returns ask=0 or a
  // nonsensically wide spread for a thin/choppy symbol. bid/ask still
  // hold the raw (possibly-broken) values; callers substitute a 5-min
  // low/high instead of trusting these when this flag is set.
  bid_ask_estimated: boolean;
  volume: number;
  previous_close: number;
  // Today's session range, from the provider's meta block (0 = not
  // known). Display-only for the Day Low / Day High columns, and the
  // diversifier's grading input -- never a trade decision.
  day_high: number;
  day_low: number;
  market_timestamp: number; // unix seconds, provider's regularMarketTime
  fetched_at: number; // unix seconds, when we received this
  source: DataSource;
}

export function newQuote(symbol: string): Quote {
  return {
    symbol,
    price: 0,
    change: 0,
    pct: 0,
    history: [],
    bars: [],
    has_history: false,
    bid: 0,
    ask: 0,
    bid_size: 0,
    ask_size: 0,
    has_bid_ask: false,
    bid_ask_estimated: false,
    volume: 0,
    previous_close: 0,
    day_high: 0,
    day_low: 0,
    market_timestamp: 0,
    fetched_at: 0,
    source: "live",
  };
}

// Ported from c++trader/src/core/ManualOverride.h. Account-wide, keyed
// by symbol only -- while active, it replaces the strategy's own
// buy/sell targeting for that symbol entirely (a single order at the
// exact price specified, sized to `dollars`, not trade_dollars).
export interface ManualOverrideEntry {
  buy_price?: number;
  sell_price?: number;
  dollars: number;
}

export interface NewsItem {
  title: string;
  link: string;
  published: string;
  source: string;
}
