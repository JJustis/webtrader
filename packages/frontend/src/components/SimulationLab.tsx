import { useEffect, useState } from "react";
import { theme, buyColor, sellColor } from "../theme";
import { BarView, OrderView } from "../types";
import { AuthedFetch } from "./AccountControls";
import { HistoryChart } from "./PriceChart";

const money = (v: number) => `$${v.toFixed(2)}`;
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

interface BacktestLeg {
  buyTs: number;
  buyPrice: number;
  sellTs: number;
  sellPrice: number;
  profit: number;
}

interface BacktestData {
  symbol: string;
  kind: string;
  maxProfit: number;
  maxProfitPct: number;
  legs: BacktestLeg[];
  bars: Array<{ t: number; o: number; h: number; l: number; c: number; v: number }>;
  swingAvg: {
    prevDayAvgPct: number;
    recentAvgPct: number;
    expectedPct: number;
    inProportion: boolean;
    prevDaySwings: number;
  } | null;
}

// The Simulation Lab: hover a stock ticker and this floating preview
// replays the previous trends -- the ideal buy and sell points the
// backtest found, the highest profit the window could have produced,
// and a form to arm the swing trade yourself (buy/sell/amount).
export function SimulationLab({
  symbol,
  accountId,
  authedFetch,
  onError,
  onArm,
  onClose,
  onPin,
  onMouseEnter,
}: {
  symbol: string;
  accountId: string;
  authedFetch: AuthedFetch;
  onError: (message: string | null) => void;
  onArm: (data: { buyPrice: number; sellPrice: number; dollars: number }) => Promise<string>;
  /** entering the modal cancels the pending hover-close so the user can reach it */
  onMouseEnter?: () => void;
  onClose: () => void;
  onPin: (symbol: string) => void;
}) {
  const [data, setData] = useState<BacktestData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Default to the current 24 hours: every ideal swing of today plus
  // the spike-swing expectation the strategy trades on.
  const [kind, setKind] = useState<"24h" | "1w" | "20w">("24h");

  const [buyAt, setBuyAt] = useState("");
  const [sellAt, setSellAt] = useState("");
  const [amount, setAmount] = useState("500");
  const [arming, setArming] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    setBuyAt("");
    setSellAt("");
    setAmount("500");
    setDone(null);
    authedFetch(`/api/accounts/${accountId}/backtest/${symbol}?kind=${kind}`)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          // Prefill with the simulation's best first leg -- the trader's
          // ideal entry/exit -- so arming is one click away.
          const leg = d.legs?.[d.legs.length - 1]; // most recent ideal swing
          if (leg) {
            setBuyAt(leg.buyPrice.toFixed(2));
            setSellAt(leg.sellPrice.toFixed(2));
          }
        }
      })
      .catch((e) => {
        if (!cancelled) setError((e as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, accountId, authedFetch, kind]);

  async function arm() {
    const low = Number(buyAt);
    const high = Number(sellAt);
    const dollars = Number(amount);
    if (!(low > 0)) {
      onError("Enter a buy price above 0.");
      return;
    }
    if (!(high > low)) {
      onError("The sell price must be above the buy price.");
      return;
    }
    if (!(dollars >= low)) {
      onError(`The amount must cover at least one share at ${money(low)}.`);
      return;
    }
    setArming(true);
    onError(null);
    setDone(null);
    try {
      const msg = await onArm({ buyPrice: low, sellPrice: high, dollars });
      setDone(msg);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setArming(false);
    }
  }

  // Ideal legs as fill markers so HistoryChart draws them on the line.
  const legOrders: OrderView[] = (data?.legs ?? []).map((l, i) => ({
    id: `sim-buy-${i}`,
    symbol,
    side: "BUY" as const,
    shares: 1,
    limitPrice: l.buyPrice,
    status: "FILLED",
    filledPrice: l.buyPrice,
    filledTs: l.buyTs,
    pnl: 0,
    note: "",
  }));
  const legSellOrders: OrderView[] = (data?.legs ?? []).map((l, i) => ({
    id: `sim-sell-${i}`,
    symbol,
    side: "SELL" as const,
    shares: 1,
    limitPrice: l.sellPrice,
    status: "FILLED",
    filledPrice: l.sellPrice,
    filledTs: l.sellTs,
    pnl: l.profit,
    note: "",
  }));
  const bars: BarView[] = data?.bars ?? [];

  return (
    <div
      className="trade-modal"
      role="dialog"
      aria-label={`${symbol} simulation preview`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onClose}
    >
      <section className="card diag" style={{ margin: 0 }}>
        <div className="card-head">
          <h3>
            {symbol} <span className="hint">simulation · previous trends</span>
          </h3>
          <span className="spacer" />
          <button type="button" className="btn quiet" onClick={() => onPin(symbol)} title="Open the full stock tab">
            Full view →
          </button>
          <button type="button" className="btn quiet" onClick={onClose} aria-label="Close simulation">
            ×
          </button>
        </div>

        <div className="row" style={{ gap: 6 }}>
          {(
            [
              ["24h", "Current 24 hours"],
              ["1w", "5 days"],
              ["20w", "20 weeks"],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`btn quiet${kind === k ? " active" : ""}`}
              onClick={() => setKind(k)}
            >
              {label}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="hint">running the swing simulation…</p>
        ) : error ? (
          <p className="hint">{error} — start the account and hover again.</p>
        ) : data ? (
          <>
            <div className="stat-grid">
              <div className="stat">
                <span className="tile-label">Highest achievable profit</span>
                <span className="stat-value" style={{ color: theme.up }}>
                  {money(data.maxProfit)}/share
                </span>
                <span className="tile-note">the window's swings, captured perfectly</span>
              </div>
              <div className="stat">
                <span className="tile-label">Swing grade</span>
                <span className="stat-value">{pct(data.maxProfitPct)}</span>
                <span className="tile-note">wider swing = better graded for trading</span>
              </div>
              <div className="stat">
                <span className="tile-label">Spike-swing average</span>
                <span className="stat-value">
                  {data.swingAvg ? `${data.swingAvg.expectedPct.toFixed(2)}%` : "–"}
                </span>
                <span className="tile-note">
                  {data.swingAvg
                    ? `prev day ${data.swingAvg.prevDayAvgPct.toFixed(2)}% · 25m ${data.swingAvg.recentAvgPct.toFixed(2)}%`
                    : "not measured yet"}
                </span>
              </div>
              <div className="stat">
                <span className="tile-label">In proportion?</span>
                <span
                  className="stat-value"
                  style={{ color: data.swingAvg ? (data.swingAvg.inProportion ? theme.up : theme.warn) : theme.fgDim }}
                >
                  {data.swingAvg ? (data.swingAvg.inProportion ? "YES ±10%" : "NO") : "–"}
                </span>
                <span className="tile-note">the strategy only buys in-proportion swings</span>
              </div>
            </div>

            {bars.length > 0 && (
              <HistoryChart bars={bars} label="1w" orders={[...legOrders, ...legSellOrders]} />
            )}

            <form className="row diag-sell" onSubmit={(e) => e.preventDefault()}>
              <label className="field">
                Buy at ($)
                <input inputMode="decimal" aria-label="Simulation buy price" value={buyAt} onChange={(e) => setBuyAt(e.target.value)} />
              </label>
              <label className="field">
                Sell at ($)
                <input inputMode="decimal" aria-label="Simulation sell price" value={sellAt} onChange={(e) => setSellAt(e.target.value)} />
              </label>
              <label className="field">
                Amount ($)
                <input inputMode="numeric" aria-label="Swing trade amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <button type="button" className="btn primary" disabled={arming} onClick={arm}>
                {arming ? "Arming…" : "Arm swing trade"}
              </button>
              {done && (
                <span className="hint" style={{ color: theme.up }}>
                  {done}
                </span>
              )}
            </form>
            <p className="hint">
              Armed prices <strong>override the auto strategy</strong>: a resting buy at your low, then the held shares
              rest a sell at your high -- and it re-arms for the next swing.
            </p>
          </>
        ) : null}
      </section>
    </div>
  );
}
