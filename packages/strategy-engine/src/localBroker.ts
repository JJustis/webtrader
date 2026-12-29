import { Account, newAccount, newOrder, Order, OrderSide, Position } from "@cpptrader/shared";

// Faithful port of PaperTrader3Broker.cpp's bookkeeping/matching --
// the local-sim-decides-then-mirrors engine the user chose for the
// web port (PaperTrader3 = paper mirror target, PaperTrader4 = live
// mirror target; the DECISION logic is identical, only which real
// Alpaca account gets the mirrored order differs, wired at the
// isolate-scheduler layer in Phase 5, not here).
//
// Unlike AlpacaV2Broker (real Alpaca order book decides fills),
// LocalBroker decides fills itself via PaperBroker's exact formulas --
// fast, deterministic, no network round-trip -- and the caller (the
// isolate scheduler) is responsible for mirroring every real fill onto
// a real Alpaca account via a provided callback.

export const BUY_DEBOUNCE_SEC = 10.0;
export const PLACEMENT_LATENCY_SEC = 0.25;

export type MirrorFillFn = (symbol: string, side: OrderSide, shares: number) => void;

let orderCounter = 0;
function nextOrderId(): string {
  orderCounter += 1;
  return `local-${orderCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function sameLocalDay(aTs: number, bTs: number): boolean {
  const a = new Date(aTs * 1000);
  const b = new Date(bTs * 1000);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function hhmmss(nowTs: number): string {
  const d = new Date(nowTs * 1000);
  return d.toTimeString().slice(0, 8);
}

export class LocalBroker {
  account: Account;
  private lastBuyTs = new Map<string, number>();
  private mirrorFill: MirrorFillFn | undefined;
  // Account-level policy for new BUYs: returns a reason to refuse, or null.
  buyGate?: (symbol: string, shares: number, price: number) => string | null;
  // Called after each fill has been booked.
  onFill?: (order: Order) => void;

  constructor(startingCash: number, mirrorFill?: MirrorFillFn) {
    this.account = newAccount("default", startingCash);
    this.mirrorFill = mirrorFill;
  }

  position(symbol: string): Position {
    if (!this.account.positions[symbol]) {
      this.account.positions[symbol] = { shares: 0, avg_price: 0 };
    }
    return this.account.positions[symbol];
  }

  // AlpacaV2Broker-style SELL clamp (not PaperBroker's refuse-outright):
  // reserves already-pending sells and clamps the request down to
  // whatever is genuinely available, only throwing if NOTHING is
  // available -- never oversells into a short.
  submitLimit(
    symbol: string,
    side: OrderSide,
    sharesIn: number,
    limitPrice: number,
    note: string,
    nowTs: number,
    allowShort = false,
    manual = false
  ): Order {
    if (sharesIn <= 0) throw new Error("Shares must be greater than zero.");
    if (limitPrice <= 0) throw new Error("Limit price must be greater than zero.");

    let shares = sharesIn;
    const pos = this.position(symbol);

    if (side === "SELL" && !allowShort) {
      let alreadyReserved = 0;
      for (const o of this.account.orders) {
        if (o.symbol === symbol && o.side === "SELL" && (o.status === "OPEN" || o.status === "SUBMITTING")) {
          alreadyReserved += o.shares;
        }
      }
      const available = pos.shares - alreadyReserved;
      if (available <= 0) {
        throw new Error(
          `Refusing SELL ${symbol}: no shares available locally (${pos.shares} held, ${alreadyReserved} already reserved by other pending sells) -- would open a short`
        );
      }
      if (shares > available) shares = available;
    }

    if (side === "BUY") {
      // A price the user typed by hand outranks the automatic strategy's
      // gates (position-size/duplicate/rate limits, kill switch, stale
      // Alpaca mirror): the only thing that can still stop it is not
      // having the cash to pay for it.
      if (!manual) {
        const last = this.lastBuyTs.get(symbol);
        if (last !== undefined && nowTs - last < BUY_DEBOUNCE_SEC) {
          throw new Error(
            `Refusing BUY ${symbol}: another buy for this symbol was just placed, waiting for the local position mirror to catch up with its fill`
          );
        }
      }
      const estimated = shares * limitPrice;
      let committed = 0;
      for (const o of this.account.orders) {
        if ((o.status === "OPEN" || o.status === "SUBMITTING") && o.side === "BUY") committed += o.limit_price * o.shares;
      }
      if (estimated + committed > this.account.cash) {
        throw new Error(
          `Insufficient cash. Need $${estimated.toFixed(2)} (plus $${committed.toFixed(2)} reserved), have $${this.account.cash.toFixed(2)}.`
        );
      }
      if (!manual) {
        const refusal = this.buyGate?.(symbol, shares, limitPrice);
        if (refusal) throw new Error(`Refusing BUY ${symbol}: ${refusal}`);
      }
      this.lastBuyTs.set(symbol, nowTs);
    }

    const order = newOrder({
      symbol,
      side,
      shares,
      limit_price: limitPrice,
      note,
    });
    order.id = nextOrderId();
    order.created = hhmmss(nowTs);
    order.created_ts = nowTs;
    order.status = "SUBMITTING"; // promoted to OPEN by process() after PLACEMENT_LATENCY_SEC
    this.account.orders.push(order);
    return order;
  }

  submitMarket(symbol: string, side: OrderSide, sharesIn: number, note: string, nowTs: number): Order {
    if (sharesIn <= 0) throw new Error("Shares must be greater than zero.");
    let shares = sharesIn;
    const pos = this.position(symbol);

    if (side === "SELL") {
      let alreadyReserved = 0;
      for (const o of this.account.orders) {
        if (o.symbol === symbol && o.side === "SELL" && (o.status === "OPEN" || o.status === "SUBMITTING")) {
          alreadyReserved += o.shares;
        }
      }
      const available = pos.shares - alreadyReserved;
      if (available <= 0) {
        throw new Error(`Refusing SELL ${symbol}: no shares available locally -- would open a short`);
      }
      if (shares > available) shares = available;
    }

    const order = newOrder({ symbol, side, shares, note });
    order.id = nextOrderId();
    order.created = hhmmss(nowTs);
    order.created_ts = nowTs;
    order.status = "SUBMITTING";
    order.limit_price = 0.0; // market order marker
    this.account.orders.push(order);
    return order;
  }

  cancel(orderId: string): boolean {
    for (const o of this.account.orders) {
      if (o.id === orderId && (o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING")) {
        o.status = "CANCELLED";
        // A cancelled buy never filled, so a replacement need not wait out the debounce.
        if (o.side === "BUY") this.lastBuyTs.delete(o.symbol);
        return true;
      }
    }
    return false;
  }

  cancelAll(): number {
    let n = 0;
    for (const o of this.account.orders) {
      if (o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING") {
        o.status = "CANCELLED";
        n++;
      }
    }
    return n;
  }

  cancelAutobotOrders(symbol: string): number {
    let n = 0;
    for (const o of this.account.orders) {
      if (o.symbol === symbol && o.status === "OPEN" && o.note.startsWith("autobot")) {
        o.status = "CANCELLED";
        n++;
      }
    }
    return n;
  }

  // Lifecycle transitions (SUBMITTING -> OPEN after placement latency,
  // OPEN -> EXPIRED across a day boundary) for ALL symbols, then
  // matches OPEN orders for `symbol` against `price` using PaperBroker's
  // exact fill formulas. Mirrors every real fill via the provided
  // callback, fire-and-forget, AFTER local bookkeeping completes.
  process(symbol: string, price: number, nowTs: number): boolean {
    let changed = false;
    const a = this.account;

    for (const order of a.orders) {
      if (order.status === "SUBMITTING" && nowTs - order.created_ts >= PLACEMENT_LATENCY_SEC) {
        order.status = "OPEN";
        changed = true;
      }
      if (order.status === "OPEN" && !sameLocalDay(order.created_ts, nowTs)) {
        order.status = "EXPIRED";
        changed = true;
      }
    }

    // NaN-safe zero check: a NaN price would slip past `<= 0` and
    // poison avg_price/cash through the fill math (NaN comparisons are
    // always false), which is how the equity graph once sampled NaN
    // for ten minutes straight.
    if (!(price > 0.0)) return changed;

    for (const order of a.orders) {
      if (order.status !== "OPEN" || order.symbol !== symbol) continue;

      const isMarket = order.limit_price <= 0.0;
      if (!isMarket) {
        if (order.side === "BUY" && price > order.limit_price) continue;
        if (order.side === "SELL" && price < order.limit_price) continue;
      }

      const fillPrice = price;
      const pos = this.position(symbol);

      // A non-finite price or share count would poison the ledger
      // permanently: cash becomes NaN, every later decision computes
      // NaN, and even deposits stop working (NaN + deposit = NaN). This
      // actually happened (Dec 2026 logs): one poisoned average price
      // turned $4,500 into $NaN, the account then traded blind for two
      // days. Reject the order instead of corrupting the books.
      if (!Number.isFinite(fillPrice) || !Number.isFinite(order.shares) || order.shares <= 0) {
        order.status = "REJECTED";
        changed = true;
        continue;
      }

      if (order.side === "BUY") {
        const cost = fillPrice * order.shares;
        if (cost > a.cash) {
          order.status = "REJECTED";
          changed = true;
          continue;
        }
        const oldValue = pos.shares * pos.avg_price;
        const newShares = pos.shares + order.shares;
        pos.avg_price = (oldValue + cost) / newShares;
        pos.shares = newShares;
        a.cash -= cost;
        a.total_bought += cost;
        order.pnl = 0.0;
      } else {
        // Green-sell rule for the STRATEGY's own limit sells only: a
        // red limit the strategy rested never fills (it waits for a
        // recovery). Anything the user or a protective rule commanded
        // directly overrides the auto rule: a market order (panic,
        // hard stop, sell-now) fills at the live price, and a manual
        // or manual-override limit fills at the user's price -- red or
        // green.
        const userCommanded =
          isMarket || order.note.startsWith("manual ") || order.note.startsWith("autobot (manual override)");
        if (!userCommanded && pos.avg_price > 0 && fillPrice <= pos.avg_price) continue;
        const proceeds = fillPrice * order.shares;
        const pnl = (fillPrice - pos.avg_price) * order.shares;
        a.cash += proceeds;
        a.realized_pnl += pnl;
        pos.shares -= order.shares;
        if (pos.shares === 0) pos.avg_price = 0;
        a.total_sold += proceeds;
        order.pnl = pnl;
      }

      order.status = "FILLED";
      order.filled_price = fillPrice;
      order.filled_at = hhmmss(nowTs);
      order.filled_ts = nowTs;
      a.total_fills += 1;
      changed = true;

      this.onFill?.(order);
      if (this.mirrorFill) this.mirrorFill(order.symbol, order.side, order.shares);
    }
    return changed;
  }

  cancelBuys(symbol?: string): void {
    for (const o of this.account.orders) {
      if (o.side === "BUY" && (symbol === undefined || o.symbol === symbol)) this.cancel(o.id);
    }
  }

  // Keeps every live order but only the most recent finished ones, so
  // the saved state does not grow without limit.
  trimOrders(maxFinished = 200): void {
    const isLive = (o: Order) => o.status === "OPEN" || o.status === "SUBMITTING" || o.status === "PENDING_PARENT";
    let excess = this.account.orders.filter((o) => !isLive(o)).length - maxFinished;
    if (excess <= 0) return;
    this.account.orders = this.account.orders.filter((o) => isLive(o) || excess-- <= 0);
  }

  marketValue(prices: Record<string, number>): number {
    let mv = 0;
    for (const [sym, pos] of Object.entries(this.account.positions)) {
      if (pos.shares && prices[sym] !== undefined) mv += pos.shares * prices[sym];
    }
    return mv;
  }

  equity(prices: Record<string, number>): number {
    return this.account.cash + this.marketValue(prices);
  }

  unrealized(symbol: string, price: number): number {
    const pos = this.account.positions[symbol];
    if (!pos || pos.shares === 0) return 0.0;
    return (price - pos.avg_price) * pos.shares;
  }
}
