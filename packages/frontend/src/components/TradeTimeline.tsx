import { useEffect, useState } from "react";
import { theme, buyColor, sellColor } from "../theme";
import { BarView, MarketDetailKind, OrderView } from "../types";
import { AuthedFetch } from "./AccountControls";
import { HistoryChart } from "./PriceChart";

const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
const signedMoney = (v: number) => `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)}`;
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

export interface CompletedTrade {
  symbol: string;
  shares: number;
  buyTs: number;
  buyPrice: number;
  sellTs: number;
  sellPrice: number;
  pnl: number;
}

// Timeline of one completed trade (buy -> sell), opened by clicking the
// SELL leg in Filled Orders. Shows the chart of the trade's window with
// both fills marked, so you can judge whether the trader bought at the
// right moment: where the entry sat in the window's range, how far the
// price moved after the exit, and the hold time.
export function TradeTimeline({
  trade,
  authedFetch,
  accountId,
  onClose,
  modal = false,
}: {
  trade: CompletedTrade;
  authedFetch: AuthedFetch;
  accountId: string;
  onClose: () => void;
  /** true = render as a floating hover modal instead of an inline card */
  modal?: boolean;
}) {
  const spanSec = trade.sellTs - trade.buyTs;
  const kind: MarketDetailKind = spanSec < 12 * 3600 ? "1d" : spanSec < 6 * 86400 ? "1w" : "20w";
  const kindLabel = kind === "1d" ? "that day" : kind === "1w" ? "that week" : "those 20 weeks";

  const [bars, setBars] = useState<BarView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setBars(null);
    authedFetch(`/api/accounts/${accountId}/market/${trade.symbol}/${kind}`)
      .then((data) => {
        if (!cancelled) setBars(data.bars ?? []);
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
  }, [trade.symbol, kind, accountId, authedFetch]);

  const holdingSec = spanSec;
  const holdLabel =
    holdingSec >= 86400
      ? `${(holdingSec / 86400).toFixed(1)} days`
      : holdingSec >= 3600
        ? `${(holdingSec / 3600).toFixed(1)} hours`
        : `${Math.round(holdingSec / 60)} min`;

  const pnlPct = trade.buyPrice > 0 ? ((trade.sellPrice - trade.buyPrice) / trade.buyPrice) * 100 : 0;

  // Where the entry sat in the chart's price range (0% = at the bottom).
  const inWindow = bars?.filter((b) => b.c > 0) ?? [];
  const windowLow = inWindow.length ? Math.min(...inWindow.map((b) => b.l)) : 0;
  const windowHigh = inWindow.length ? Math.max(...inWindow.map((b) => b.h)) : 0;
  const entryPct =
    windowHigh > windowLow ? ((trade.buyPrice - windowLow) / (windowHigh - windowLow)) * 100 : 50;

  // What happened after the exit: best price seen after the sell within
  // the chart window. Tells you if the trader left money on the table
  // or dodged a fall.
  const afterSell = inWindow.filter((b) => b.t >= trade.sellTs);
  const afterHigh = afterSell.length ? Math.max(...afterSell.map((b) => b.h)) : 0;
  const afterLow = afterSell.length ? Math.min(...afterSell.map((b) => b.l)) : 0;
  const afterMoveUp = afterHigh ? ((afterHigh - trade.sellPrice) / trade.sellPrice) * 100 : 0;
  const afterMoveDown = afterLow ? ((afterLow - trade.sellPrice) / trade.sellPrice) * 100 : 0;

  // The two fills as OrderViews so HistoryChart can mark them.
  const buyOrder: OrderView = {
    id: `timeline-buy-${trade.buyTs}`,
    symbol: trade.symbol,
    side: "BUY",
    shares: trade.shares,
    limitPrice: trade.buyPrice,
    status: "FILLED",
    filledPrice: trade.buyPrice,
    filledTs: trade.buyTs,
    pnl: 0,
    note: "",
  };
  const sellOrder: OrderView = {
    id: `timeline-sell-${trade.sellTs}`,
    symbol: trade.symbol,
    side: "SELL",
    shares: trade.shares,
    limitPrice: trade.sellPrice,
    status: "FILLED",
    filledPrice: trade.sellPrice,
    filledTs: trade.sellTs,
    pnl: trade.pnl,
    note: "",
  };

  const body = (
    <section
      className="card diag"
      aria-label={`${trade.symbol} trade timeline`}
      onMouseLeave={modal ? onClose : undefined}
    >
      <div className="card-head">
        <h3>
          {trade.symbol} <span className="hint">trade timeline</span>
        </h3>
        <span className="spacer" />
        <span className={trade.pnl >= 0 ? "up" : "down"} style={{ fontWeight: 700 }}>
          {signedMoney(trade.pnl)} ({pct(pnlPct)})
        </span>
        <button type="button" className="btn quiet" onClick={onClose} aria-label="Close trade timeline">
          ×
        </button>
      </div>

      <div className="stat-grid">
        <div className="stat">
          <span className="tile-label">Bought</span>
          <span className="stat-value" style={{ color: sellColor }}>
            {money(trade.buyPrice)}
          </span>
          <span className="tile-note">
            {trade.shares} shares · {new Date(trade.buyTs * 1000).toLocaleString()}
          </span>
        </div>
        <div className="stat">
          <span className="tile-label">Sold</span>
          <span className="stat-value" style={{ color: buyColor }}>
            {money(trade.sellPrice)}
          </span>
          <span className="tile-note">{new Date(trade.sellTs * 1000).toLocaleString()}</span>
        </div>
        <div className="stat">
          <span className="tile-label">Hold time</span>
          <span className="stat-value">{holdLabel}</span>
          <span className="tile-note">{kindLabel} shown below</span>
        </div>
        <div className="stat">
          <span className="tile-label">Entry position</span>
          <span className="stat-value">{entryPct.toFixed(0)}% of range</span>
          <span className="tile-note">
            {entryPct <= 30
              ? "bought near the window's low -- good timing"
              : entryPct >= 70
                ? "bought near the window's high -- chased it"
                : "bought mid-range"}
          </span>
        </div>
        <div className="stat">
          <span className="tile-label">After the exit</span>
          <span className="stat-value" style={{ color: afterMoveUp >= 0 ? theme.up : theme.down }}>
            {afterSell.length ? `${pct(Math.abs(afterMoveUp) > Math.abs(afterMoveDown) ? afterMoveUp : afterMoveDown)}` : "—"}
          </span>
          <span className="tile-note">
            {afterSell.length
              ? `ranged ${money(afterLow)} – ${money(afterHigh)} after the sell`
              : "no data after the exit"}
          </span>
        </div>
      </div>

      <div className="chart-toolbar">
        <span className="hint">{loading ? "loading…" : error ? error : `${bars?.length ?? 0} bars`}</span>
      </div>
      {bars && bars.length > 0 && (
        <HistoryChart bars={bars} label={kind} orders={[buyOrder, sellOrder]} />
      )}
    </section>
  );

  if (!modal) return body;
  return (
    <div className="trade-modal" role="dialog" aria-label="Trade timeline">
      {body}
    </div>
  );
}
