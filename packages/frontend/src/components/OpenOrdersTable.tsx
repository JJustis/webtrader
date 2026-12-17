import { theme, buyColor, sellColor } from "../theme";
import { DataTable, Row, Cell } from "./Table";
import { OrderView } from "../types";

// Port of UiApp.cpp's Open Orders table (Symbol/Side/Shares/Cap/Live/
// Alpaca Live/Status/Note -- see UiApp.cpp around line 1293). The
// desktop app also has synthetic "Bid"/"Ask"/"Real Ask-Bid" columns
// computed client-side from MarketCache's 120s-low/5min-high strategy
// targets -- NOT yet emitted by the backend's SnapshotMessage, so
// omitted here until that data is wired through (see worker-pool's
// protocol.ts for where to add it). Only shows orders with status
// OPEN/PENDING_PARENT/SUBMITTING, same filter as the desktop app.
export function OpenOrdersTable({
  orders,
  lastPrices,
  alpacaLiveQuotes,
  onSelectSymbol,
}: {
  orders: OrderView[];
  lastPrices: Record<string, number>;
  alpacaLiveQuotes: Record<string, number>;
  onSelectSymbol?: (symbol: string) => void;
}) {
  const open = orders.filter((o) => o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING");

  return (
    <div className="card">
      <div className="card-head">
        <h3>Open Orders</h3>
      </div>
      <DataTable empty="No orders waiting." columns={["Symbol", "Side", "Shares", "Cap", "Live", "Alpaca Live", "Status", "Note"]}>
        {open.map((o) => {
          const live = lastPrices[o.symbol];
          const alpacaLive = alpacaLiveQuotes[o.symbol];
          return (
            <Row key={o.id}>
              <Cell>
                {onSelectSymbol ? (
                  <button type="button" className="symbol-link" onClick={() => onSelectSymbol(o.symbol)}>
                    {o.symbol}
                  </button>
                ) : (
                  o.symbol
                )}
              </Cell>
              <Cell color={o.side === "BUY" ? sellColor : buyColor}>{o.side}</Cell>
              <Cell>{o.shares}</Cell>
              <Cell>{o.limitPrice > 0 ? o.limitPrice.toFixed(2) : <span style={{ color: theme.fgDim }}>MKT</span>}</Cell>
              <Cell>{live !== undefined ? live.toFixed(2) : <span style={{ color: theme.fgDim }}>-</span>}</Cell>
              <Cell>{alpacaLive !== undefined ? alpacaLive.toFixed(2) : <span style={{ color: theme.fgDim }}>-</span>}</Cell>
              <Cell>{o.status}</Cell>
              <Cell color={theme.fgDim}>{o.note}</Cell>
            </Row>
          );
        })}
      </DataTable>
    </div>
  );
}
