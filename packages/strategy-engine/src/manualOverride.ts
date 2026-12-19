import { ManualOverrideEntry } from "@cpptrader/shared";
import { LocalBroker } from "./localBroker.js";

function round2(v: number): number {
  return Math.round(v * 100.0) / 100.0;
}

function standingAutobotOrder(broker: LocalBroker, symbol: string, side: "BUY" | "SELL") {
  for (const o of broker.account.orders) {
    if (
      o.symbol === symbol &&
      o.side === side &&
      o.limit_price > 0.0 &&
      (o.status === "OPEN" || o.status === "SUBMITTING") &&
      o.note.startsWith("autobot")
    ) {
      return o;
    }
  }
  return null;
}

// Faithful port of autotrader_bot.cpp's handleManualOverride(). While
// an override is active for a symbol, it replaces the strategy's own
// buy/sell targeting for that symbol entirely -- no profit-lock/panic/
// TP logic applies; the user's fixed price IS the exit plan.
export function handleManualOverride(
  broker: LocalBroker,
  symbol: string,
  livePrice: number,
  posIn: { shares: number; avg_price: number },
  override: ManualOverrideEntry,
  nowTs: number,
  log: (msg: string) => void
): void {
  const pos = posIn;

  if (pos.shares > 0) {
    if (override.sell_price === undefined) return;
    const target = round2(override.sell_price);
    const existing = standingAutobotOrder(broker, symbol, "SELL");
    if (existing) {
      if (livePrice >= existing.limit_price) return; // already fillable -- let it sit
      if (Math.abs(target - existing.limit_price) < 0.005) return;
      broker.cancel(existing.id);
    }
    try {
      broker.submitLimit(symbol, "SELL", pos.shares, target, "autobot (manual override)", nowTs);
      log(`MANUAL OVERRIDE: SELL ${pos.shares} ${symbol} @ $${target.toFixed(2)} (fixed)`);
    } catch (e) {
      log(`MANUAL OVERRIDE SELL failed ${symbol}: ${(e as Error).message}`);
    }
    return;
  }

  // Flat -- maintain a resting BUY at the override price, sized to the
  // override's own dollar amount (NOT trade_dollars -- "only trade for
  // the alloted amount" was explicit in the original).
  if (override.buy_price === undefined || override.dollars <= 0) return;
  const cap = round2(override.buy_price);
  const shares = Math.floor(override.dollars / cap);
  if (shares <= 0) return;

  const existing = standingAutobotOrder(broker, symbol, "BUY");
  if (existing) {
    if (livePrice <= existing.limit_price) return; // already fillable -- let it sit
    if (Math.abs(cap - existing.limit_price) < 0.005) return;
    broker.cancel(existing.id);
  }
  const cost = shares * cap;
  if (cost > broker.account.cash) return; // insufficient cash -- quietly wait, same as normal buyLow
  try {
    broker.submitLimit(symbol, "BUY", shares, cap, "autobot (manual override)", nowTs, false, true);
    log(`MANUAL OVERRIDE: BUY ${shares} ${symbol} @ $${cap.toFixed(2)} (fixed, $${override.dollars.toFixed(2)} alloted)`);
  } catch (e) {
    log(`MANUAL OVERRIDE BUY failed ${symbol}: ${(e as Error).message}`);
  }
}
