import { theme } from "../theme";
import { DataTable, Row, Cell } from "./Table";
import { OrderView, PositionView } from "../types";

// Port of UiApp.cpp's Positions table (Symbol/Shares/Avg/Last/
// Sell target/Unrealized -- see UiApp.cpp around line 1380). The sell
// target is the lowest resting SELL limit for that symbol, exactly the
// order the strategy would fill next. Negative shares (a short) are
// still shown, in red, rather than filtered out -- same reasoning as
// the desktop app: no strategy here manages a short, so if one ever
// appears it should be glaringly visible, not silently hidden.
export function PositionsTable({
  positions,
  lastPrices,
  orders = [],
  onSelectSymbol,
  onHoverSymbol,
}: {
  positions: Record<string, PositionView>;
  lastPrices: Record<string, number>;
  orders?: OrderView[];
  onSelectSymbol?: (symbol: string) => void;
  /** hovering a ticker opens the Simulation Lab preview */
  onHoverSymbol?: (symbol: string | null) => void;
}) {
  const rows = Object.entries(positions).filter(([, pos]) => pos.shares !== 0);
  const sellTarget = (symbol: string): number | undefined => {
    const sells = orders.filter(
      (o) => o.symbol === symbol && o.side === "SELL" && (o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING")
    );
    if (sells.length === 0) return undefined;
    return Math.min(...sells.map((o) => o.limitPrice));
  };

  return (
    <div className="card">
      <div className="card-head">
        <h3>Positions</h3>
      </div>
      <DataTable empty="You do not hold any shares." columns={["Symbol", "Shares", "Avg", "Last", "Sell target", "Unrealized"]}>
        {rows.map(([symbol, pos]) => {
          const last = lastPrices[symbol];
          const isShort = pos.shares < 0;
          const unrealized = last !== undefined ? (last - pos.avgPrice) * pos.shares : null;
          const target = sellTarget(symbol);
          return (
            <Row key={symbol}>
              <Cell color={isShort ? theme.down : theme.fg}>
                {onSelectSymbol ? (
                  <button
                    type="button"
                    className="symbol-link"
                    onClick={() => onSelectSymbol(symbol)}
                    onMouseEnter={() => onHoverSymbol?.(symbol)}
                    onMouseLeave={() => onHoverSymbol?.(null)}
                  >
                    {symbol}
                  </button>
                ) : (
                  symbol
                )}
              </Cell>
              <Cell color={isShort ? theme.down : theme.fg}>{pos.shares}</Cell>
              <Cell>{pos.avgPrice.toFixed(2)}</Cell>
              <Cell>{last !== undefined ? last.toFixed(2) : "-"}</Cell>
              <Cell color={theme.up}>{target !== undefined ? target.toFixed(2) : "-"}</Cell>
              <Cell color={unrealized === null ? theme.fgDim : unrealized >= 0 ? theme.up : theme.down}>
                {unrealized === null ? "-" : `${unrealized >= 0 ? "+" : ""}${unrealized.toFixed(2)}`}
              </Cell>
            </Row>
          );
        })}
      </DataTable>
    </div>
  );
}
