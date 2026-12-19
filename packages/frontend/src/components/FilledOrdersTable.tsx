import { theme, buyColor, sellColor } from "../theme";
import { DataTable, Row, Cell } from "./Table";
import { OrderView } from "../types";

// Exact port of UiApp.cpp's Filled Orders table (Symbol/Side/Shares/
// Fill Price/Filled At/P&L -- see UiApp.cpp around line 1553). Most
// recent first, capped to the last 30, P&L only shown on the SELL
// (closing) leg -- same as the desktop app. Clicking the SELL leg
// opens that trade's buy-to-sell timeline.
export function FilledOrdersTable({
  orders,
  onSelectTrade,
  onHoverTrade,
}: {
  orders: OrderView[];
  onSelectTrade?: (sell: OrderView) => void;
  onHoverTrade?: (sell: OrderView | null) => void;
}) {
  const filled = orders
    .filter((o) => o.status === "FILLED")
    .slice()
    .reverse()
    .slice(0, 30);

  return (
    <div className="card">
      <div className="card-head">
        <h3>Filled Orders</h3>
        {onSelectTrade && <span className="hint">hover a SELL for its trade timeline · click to pin</span>}
      </div>
      <DataTable empty="Nothing has been bought or sold yet." columns={["Symbol", "Side", "Shares", "Fill Price", "Filled At", "P&L"]}>
        {filled.map((o) => (
          <Row key={o.id}>
            <Cell>{o.symbol}</Cell>
            <Cell color={o.side === "BUY" ? sellColor : buyColor}>{o.side}</Cell>
            <Cell>{o.shares}</Cell>
            <Cell>{o.filledPrice.toFixed(2)}</Cell>
            <Cell>{new Date(o.filledTs * 1000).toLocaleTimeString()}</Cell>
            <Cell color={o.side === "SELL" ? (o.pnl >= 0 ? theme.up : theme.down) : theme.fgDim}>
              {o.side === "SELL" ? `${o.pnl >= 0 ? "+" : ""}${o.pnl.toFixed(2)}` : "-"}
            </Cell>
            {onSelectTrade && o.side === "SELL" && (
              <Cell>
                <button
                  type="button"
                  className="symbol-link"
                  onClick={() => onSelectTrade(o)}
                  onMouseEnter={() => onHoverTrade?.(o)}
                  onMouseLeave={() => onHoverTrade?.(null)}
                >
                  timeline →
                </button>
              </Cell>
            )}
          </Row>
        ))}
      </DataTable>
    </div>
  );
}
