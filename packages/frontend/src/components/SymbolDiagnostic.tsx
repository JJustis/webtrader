import { useEffect, useState } from "react";
import { theme, buyColor, sellColor } from "../theme";
import { AccountSnapshot, BarView, MarketDetailKind, OrderView } from "../types";
import { AuthedFetch } from "./AccountControls";
import { HistoryChart } from "./PriceChart";

const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
const signedMoney = (v: number) => `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)}`;
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

// Diagnostic preview shown on the dashboard when you click a stock in
// the Positions or Open Orders tables: the past week's chart, the
// day's swing and other live specs, plus a "sell at" box that sets the
// price the engine will sell the position at.
export function SymbolDiagnostic({
  accountId,
  symbol,
  snapshot,
  authedFetch,
  onError,
  onOpenTab,
  onClose,
}: {
  accountId: string;
  symbol: string;
  snapshot: AccountSnapshot;
  authedFetch: AuthedFetch;
  onError: (message: string | null) => void;
  onOpenTab: (symbol: string) => void;
  onClose: () => void;
}) {
  const view = snapshot.symbols?.[symbol];
  const price = view?.lastPrice ?? snapshot.lastPrices[symbol] ?? 0;
  const position = snapshot.positions[symbol];
  const shares = position?.shares ?? 0;
  const avgPrice = position?.avgPrice ?? 0;
  const unrealized = shares > 0 ? (price - avgPrice) * shares : 0;
  const orders = snapshot.orders.filter((o) => o.symbol === symbol);
  const openOrders = orders.filter((o) => o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING");
  const nextBuy = openOrders.filter((o) => o.side === "BUY").sort((a, b) => b.limitPrice - a.limitPrice)[0];
  const nextSell = openOrders.filter((o) => o.side === "SELL").sort((a, b) => a.limitPrice - b.limitPrice)[0];
  const override = snapshot.overrides[symbol] ?? null;

  const [chartKind, setChartKind] = useState<MarketDetailKind>("1w");
  const [bars, setBars] = useState<BarView[] | null>(null);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartLoading, setChartLoading] = useState(false);

  const [sellAt, setSellAt] = useState("");
  const [selling, setSelling] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  // Manual order entry: off by default, so a stray click on a row can
  // never place an order. Flipping it on reveals the buy/sell form.
  const [manualMode, setManualMode] = useState(false);
  const [qty, setQty] = useState("10");
  const [orderPrice, setOrderPrice] = useState("");
  const [ordering, setOrdering] = useState(false);

  // Fresh chart per symbol; never show one stock's bars under another.
  useEffect(() => {
    setChartKind("1w");
    setBars(null);
    setChartError(null);
    setSellAt("");
    setDone(null);
    setManualMode(false);
    setOrderPrice("");
  }, [symbol]);

  // Load the selected chart range as soon as the panel opens.
  useEffect(() => {
    let cancelled = false;
    setChartLoading(true);
    setChartError(null);
    authedFetch(`/api/accounts/${accountId}/market/${symbol}/${chartKind}`)
      .then((data) => {
        if (!cancelled) setBars(data.bars ?? []);
      })
      .catch((e) => {
        if (!cancelled) {
          setBars(null);
          setChartError((e as Error).message);
        }
      })
      .finally(() => {
        if (!cancelled) setChartLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // accountId/symbol guard against a stale panel after switching accounts.
  }, [symbol, chartKind, accountId, authedFetch]);

  // Prefill the sell box once the price is known (2% above the last
  // price), unless the user already typed something.
  useEffect(() => {
    if (price > 0 && sellAt === "") setSellAt((price * 1.02).toFixed(2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [price]);

  async function submitSellTarget() {
    const target = Number(sellAt);
    if (!Number.isFinite(target) || target <= 0) {
      onError("Enter a price above 0.");
      return;
    }
    setSelling(true);
    onError(null);
    setDone(null);
    try {
      // Keep any existing buy target; the backend replaces the whole
      // override, so pass its buy_price/dollars straight through.
      const existing = override;
      await authedFetch(`/api/accounts/${accountId}/override`, {
        method: "PUT",
        body: JSON.stringify({
          symbol,
          sellPrice: target,
          buyPrice: existing?.buy_price ?? null,
          dollars: existing?.buy_price ? existing.dollars : null,
        }),
      });
      setDone(
        shares > 0
          ? `Sell target set at ${money(target)} -- your ${shares} shares sell when the price reaches it.`
          : `Sell target set at ${money(target)} -- the engine will sell at this price once you hold shares.`
      );
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSelling(false);
    }
  }

  async function clearTargets() {
    setSelling(true);
    onError(null);
    setDone(null);
    try {
      await authedFetch(`/api/accounts/${accountId}/override`, {
        method: "PUT",
        body: JSON.stringify({ symbol, sellPrice: null, buyPrice: null, dollars: null }),
      });
      setDone("Sell target cleared.");
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSelling(false);
    }
  }

  // Manual limit order (same endpoint as the stock tab's order form).
  async function submitManualOrder(side: "BUY" | "SELL") {
    const shares = Math.floor(Number(qty));
    const limitPrice = Number(orderPrice);
    if (!Number.isFinite(shares) || shares <= 0) {
      onError("Shares must be a whole number above 0.");
      return;
    }
    if (!Number.isFinite(limitPrice) || limitPrice <= 0) {
      onError("Enter a limit price above 0.");
      return;
    }
    setOrdering(true);
    onError(null);
    setDone(null);
    try {
      await authedFetch(`/api/accounts/${accountId}/order`, {
        method: "POST",
        body: JSON.stringify({ symbol, side, shares, limitPrice }),
      });
      setDone(`${side} ${shares} ${symbol} limit @ ${money(limitPrice)} submitted.`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setOrdering(false);
    }
  }

  // Today's session swing from the quote's day low/high.
  const dayLow = view?.dayLow ?? 0;
  const dayHigh = view?.dayHigh ?? 0;
  const hasDayRange = dayLow > 0 && dayHigh > 0;
  const daySwing = hasDayRange ? dayHigh - dayLow : 0;
  const daySwingPct = hasDayRange ? (daySwing / dayLow) * 100 : 0;
  const inDayRange = hasDayRange && price > 0 ? Math.min(100, Math.max(0, ((price - dayLow) / daySwing) * 100)) : 0;

  const swing = view?.swing;
  const trend = view?.weeklyTrend;

  return (
    <section className="card diag" aria-label={`${symbol} diagnostic preview`}>
      <div className="card-head">
        <h3>
          {symbol} <span className="hint">diagnostics</span>
        </h3>
        <span className="spacer" />
        <button type="button" className="btn quiet" onClick={() => onOpenTab(symbol)} title="Open the full stock tab">
          Full view →
        </button>
        <button type="button" className="btn quiet" onClick={onClose} aria-label="Close diagnostics">
          ×
        </button>
      </div>

      <div className="diag-strip">
        <span className="big-price">{price > 0 ? money(price) : "—"}</span>
        {view && (
          <span className={view.change >= 0 ? "up" : "down"}>
            {signedMoney(view.change)} ({pct(view.pct)})
          </span>
        )}
        {shares > 0 && (
          <span>
            holding <strong>{shares}</strong> @ {money(avgPrice)} ·{" "}
            <strong style={{ color: unrealized >= 0 ? theme.up : theme.down }}>
              {signedMoney(unrealized)} ({pct(avgPrice > 0 ? ((price - avgPrice) / avgPrice) * 100 : 0)})
            </strong>
          </span>
        )}
      </div>

      <div className="stat-grid">
        <Stat
          label="Today's swing"
          value={hasDayRange ? `${money(dayLow)} – ${money(dayHigh)}` : "—"}
          note={hasDayRange ? `${daySwingPct.toFixed(2)}% range · price at ${inDayRange.toFixed(0)}% of the day's range` : "no day range yet"}
        />
        <Stat
          label="5-minute swing"
          value={swing?.hasRange ? `${money(swing.low)} – ${money(swing.high)}` : "—"}
          note={swing?.hasRange ? `avg ${money(swing.avg)}` : "warming up"}
        />
        <Stat
          label="Weekly trend"
          value={trend === "up" ? "▲ Up" : trend === "down" ? "▼ Down" : trend === "flat" ? "► Flat" : "—"}
          valueColor={trend === "up" ? theme.up : trend === "down" ? theme.down : theme.fgDim}
        />
        <Stat
          label="News sentiment"
          value={view?.sentiment ? (view.sentiment.score >= 0.2 ? "Positive" : view.sentiment.score <= -0.2 ? "Negative" : "Neutral") : "—"}
          valueColor={view?.sentiment ? (view.sentiment.score >= 0.2 ? theme.up : view.sentiment.score <= -0.2 ? theme.down : theme.fgDim) : undefined}
          note={view?.sentiment ? `score ${view.sentiment.score.toFixed(2)}` : undefined}
        />
        <Stat
          label="Next resting buy"
          value={nextBuy ? money(nextBuy.limitPrice) : "—"}
          valueColor={nextBuy ? sellColor : undefined}
          note={`${openOrders.length} open ${openOrders.length === 1 ? "order" : "orders"}`}
        />
        <Stat
          label="Next resting sell"
          value={nextSell ? money(nextSell.limitPrice) : override?.sell_price ? `${money(override.sell_price)} (armed)` : "—"}
          valueColor={nextSell || override?.sell_price ? buyColor : undefined}
          note={override?.sell_price ? "your sell target" : "none"}
        />
      </div>

      <div className="chart-toolbar">
        <button type="button" className={`btn ${chartKind === "1w" ? "primary" : ""}`} onClick={() => setChartKind("1w")}>
          Past week
        </button>
        <button type="button" className={`btn ${chartKind === "1d" ? "primary" : ""}`} onClick={() => setChartKind("1d")}>
          Today
        </button>
        <span className="hint">{chartLoading ? "loading…" : chartError ? chartError : `${bars?.length ?? 0} bars`}</span>
      </div>
      {bars && bars.length > 0 && (
        <HistoryChart bars={bars} label={chartKind} orders={orders as OrderView[]} />
      )}

      <form
        className="row diag-sell"
        onSubmit={(e) => {
          e.preventDefault();
          submitSellTarget();
        }}
      >
        <label className="field">
          Sell at ($)
          <input
            inputMode="decimal"
            aria-label={`Sell ${symbol} at price`}
            placeholder={price > 0 ? (price * 1.02).toFixed(2) : "0.00"}
            value={sellAt}
            onChange={(e) => setSellAt(e.target.value)}
          />
        </label>
        <button type="submit" className="btn primary" disabled={selling || !sellAt}>
          {selling ? "Setting…" : "Set sell target"}
        </button>
        {(override?.sell_price || override?.buy_price) && (
          <button type="button" className="btn quiet" disabled={selling} onClick={clearTargets}>
            Clear targets
          </button>
        )}
        {done && (
          <span className="hint" style={{ color: theme.up }}>
            {done}
          </span>
        )}
      </form>

      <div className="diag-manual">
        <label className="diag-toggle">
          <input type="checkbox" checked={manualMode} onChange={(e) => setManualMode(e.target.checked)} />
          Manual orders
        </label>
        {manualMode && (
          <form
            className="row diag-sell"
            onSubmit={(e) => e.preventDefault()}
          >
            <label className="field">
              Shares
              <input inputMode="numeric" aria-label="Shares" value={qty} onChange={(e) => setQty(e.target.value)} />
            </label>
            <label className="field">
              Limit price ($)
              <input
                inputMode="decimal"
                aria-label="Manual order limit price"
                placeholder={price > 0 ? price.toFixed(2) : "0.00"}
                value={orderPrice}
                onChange={(e) => setOrderPrice(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn go"
              disabled={ordering || !orderPrice}
              onClick={() => submitManualOrder("BUY")}
            >
              {ordering ? "…" : "Buy"}
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={ordering || !orderPrice}
              onClick={() => submitManualOrder("SELL")}
            >
              {ordering ? "…" : "Sell"}
            </button>
            <span className="hint">places a real limit order at the price above</span>
          </form>
        )}
      </div>
    </section>
  );
}

function Stat({ label, value, note, valueColor }: { label: string; value: string; note?: string; valueColor?: string }) {
  return (
    <div className="stat">
      <span className="tile-label">{label}</span>
      <span className="stat-value" style={valueColor ? { color: valueColor } : undefined}>
        {value}
      </span>
      {note && <span className="tile-note">{note}</span>}
    </div>
  );
}
