import { AccountRiskConfig, defaultAccountRiskConfig } from "@cpptrader/shared";

// Faithful port of c++trader/src/risk/AccountRiskManager.{h,cpp}.
// Account-wide risk policy independent of any one strategy's own
// tuning knobs: a kill switch that halts all NEW entries once today's
// realized loss crosses a limit, a cap on how much equity can be
// concentrated in one symbol, a trade-rate limiter, and duplicate-
// order suppression. Stateful, per-user (per-account) instance.
//
// Deliberately NOT persisted across restarts in the original C++ app
// (daily loss limits reset with the trading day, not the app's
// lifetime) -- the plan's risk_state table is an intentional
// improvement over that gap (a worker restart mid-day shouldn't
// silently reset a tripped kill switch), so restore()/exportState()
// are provided for that table even though the original class had none.

function nowTs(): number {
  return Date.now() / 1000;
}

// Days since epoch for the LOCAL calendar date (not UTC) -- "today"
// for a daily loss limit should match the trader's own day, matching
// the C++ version's reasoning (it explicitly avoids resetting at an
// arbitrary UTC midnight that might fall mid-session).
function daysSinceEpochLocal(): number {
  const now = new Date();
  const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor(localMidnight.getTime() / 86400000);
}

interface LastOrderKey {
  price: number;
  ts: number;
}

export interface AccountRiskState {
  todayPnl: number;
  todayDayMarker: number;
  killSwitchActive: boolean;
}

export class AccountRiskManager {
  private config: AccountRiskConfig;
  private todayPnl = 0;
  private killSwitchActiveFlag = false;
  private todayDayMarker = -1;
  private tradeTimestamps: number[] = [];
  private lastOrderBySymbolSide = new Map<string, LastOrderKey>();

  constructor(config: AccountRiskConfig = defaultAccountRiskConfig()) {
    this.config = config;
  }

  private rollDailyWindowIfNeeded(): void {
    const today = daysSinceEpochLocal();
    if (this.todayDayMarker !== today) {
      this.todayDayMarker = today;
      this.todayPnl = 0;
      this.killSwitchActiveFlag = false;
    }
  }

  // Call once when a fill's realized P/L is known -- accumulates
  // toward the daily loss kill switch.
  recordRealizedPnl(pnl: number): void {
    this.rollDailyWindowIfNeeded();
    this.todayPnl += pnl;
    if (this.todayPnl <= this.config.max_daily_loss_dollars) {
      this.killSwitchActiveFlag = true;
    }
  }

  // True once max_daily_loss_dollars has been crossed -- once tripped,
  // stays tripped for the rest of the trading day (does not un-trip on
  // a subsequent winning trade).
  killSwitchActive(): boolean {
    this.rollDailyWindowIfNeeded(); // a switch tripped yesterday must clear today
    return this.killSwitchActiveFlag;
  }

  todayRealizedPnl(): number {
    this.rollDailyWindowIfNeeded();
    return this.todayPnl;
  }

  manualKillSwitch(): void {
    this.killSwitchActiveFlag = true;
  }

  resetKillSwitch(): void {
    this.killSwitchActiveFlag = false;
    this.todayPnl = 0;
  }

  // Call before buying `symbol` for `additionalCost` dollars against a
  // portfolio currently worth `totalEquity` -- rejects if this
  // purchase would push that symbol's post-trade value over
  // max_symbol_exposure_pct of equity.
  exceedsSymbolExposure(existingPositionValue: number, additionalCost: number, totalEquity: number): boolean {
    if (totalEquity <= 0) return true; // no equity to measure against -- refuse rather than divide by zero
    const postTradeValue = existingPositionValue + additionalCost;
    const pct = (postTradeValue / totalEquity) * 100.0;
    return pct > this.config.max_symbol_exposure_pct;
  }

  // Call before placing any order -- records the attempt and returns
  // false if this would exceed max_trades_per_window trades within
  // trade_rate_window_sec. Call only once per actual placement attempt.
  allowTrade(): boolean {
    const now = nowTs();
    const cutoff = now - this.config.trade_rate_window_sec;
    while (this.tradeTimestamps.length > 0 && this.tradeTimestamps[0] < cutoff) {
      this.tradeTimestamps.shift();
    }
    if (this.tradeTimestamps.length >= this.config.max_trades_per_window) {
      return false;
    }
    this.tradeTimestamps.push(now);
    return true;
  }

  // True if an order for this exact symbol/side/price combination was
  // placed within duplicate_order_window_sec.
  isDuplicateOrder(symbol: string, side: string, price: number): boolean {
    const key = `${symbol}|${side}`;
    const last = this.lastOrderBySymbolSide.get(key);
    if (!last) return false;
    const now = nowTs();
    const withinWindow = now - last.ts < this.config.duplicate_order_window_sec;
    const samePrice = Math.abs(last.price - price) < 0.001;
    return withinWindow && samePrice;
  }

  recordOrderPlacement(symbol: string, side: string, price: number): void {
    const key = `${symbol}|${side}`;
    this.lastOrderBySymbolSide.set(key, { price, ts: nowTs() });
  }

  getConfig(): AccountRiskConfig {
    return this.config;
  }

  setConfig(c: AccountRiskConfig): void {
    this.config = c;
  }

  exportState(): AccountRiskState {
    return {
      todayPnl: this.todayPnl,
      todayDayMarker: this.todayDayMarker,
      killSwitchActive: this.killSwitchActiveFlag,
    };
  }

  restore(state: AccountRiskState): void {
    this.todayPnl = state.todayPnl;
    this.todayDayMarker = state.todayDayMarker;
    this.killSwitchActiveFlag = state.killSwitchActive;
  }
}
