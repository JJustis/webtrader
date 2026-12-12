import { StatsRow } from "./StatsRow";
import { ProfitTimeline } from "./ProfitTimeline";
import { AvgProfitRates } from "./AvgProfitRates";
import { OpenOrdersTable } from "./OpenOrdersTable";
import { PositionsTable } from "./PositionsTable";
import { FilledOrdersTable } from "./FilledOrdersTable";
import { AccountSnapshot } from "../types";

// The headline numbers, shown above the controls.
export function Summary({ snapshot, startingCash }: { snapshot: AccountSnapshot; startingCash: number | undefined }) {
  let marketValue = 0;
  let unrealized = 0;
  for (const [symbol, pos] of Object.entries(snapshot.positions)) {
    const price = snapshot.lastPrices[symbol] ?? pos.avgPrice;
    marketValue += pos.shares * price;
    unrealized += (price - pos.avgPrice) * pos.shares;
  }

  return (
    <StatsRow
      equity={snapshot.cash + marketValue}
      startingCash={startingCash}
      cash={snapshot.cash}
      positionsValue={marketValue}
      realizedPnl={snapshot.realizedPnl}
      unrealizedPnl={unrealized}
      totalBought={snapshot.totalBought}
      totalSold={snapshot.totalSold}
    />
  );
}

export function Dashboard({
  snapshot,
  onSelectSymbol,
}: {
  snapshot: AccountSnapshot;
  onSelectSymbol?: (symbol: string) => void;
}) {
  return (
    <>
      <PositionsTable
        positions={snapshot.positions}
        lastPrices={snapshot.lastPrices}
        orders={snapshot.orders}
        onSelectSymbol={onSelectSymbol}
      />
      <OpenOrdersTable orders={snapshot.orders} lastPrices={snapshot.lastPrices} alpacaLiveQuotes={snapshot.alpacaLiveQuotes} />
      <ProfitTimeline history={snapshot.equityHistory} />
      <AvgProfitRates history={snapshot.equityHistory} />
      <FilledOrdersTable orders={snapshot.orders} />
      <div className="card">
        <div className="card-head">
          <h3>Activity</h3>
          <span className="hint">newest first</span>
        </div>
        <pre className="log">{snapshot.logs.join("\n") || "Nothing yet."}</pre>
      </div>
    </>
  );
}
