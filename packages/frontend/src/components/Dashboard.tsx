import { useState } from "react";
import { StatsRow } from "./StatsRow";
import { ProfitTimeline } from "./ProfitTimeline";
import { AvgProfitRates } from "./AvgProfitRates";
import { OpenOrdersTable } from "./OpenOrdersTable";
import { PositionsTable } from "./PositionsTable";
import { FilledOrdersTable } from "./FilledOrdersTable";
import { SymbolDiagnostic } from "./SymbolDiagnostic";
import { AuthedFetch } from "./AccountControls";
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
  authedFetch,
  onError,
  accountId,
}: {
  snapshot: AccountSnapshot;
  onSelectSymbol?: (symbol: string) => void;
  authedFetch: AuthedFetch;
  onError: (message: string | null) => void;
  accountId: string;
}) {
  // Clicking a stock in Positions or Open Orders opens the inline
  // diagnostic preview (past week, day swing, sell-at box) instead of
  // jumping straight to the full stock tab.
  const [diagSymbol, setDiagSymbol] = useState<string | null>(null);

  return (
    <>
      {diagSymbol && snapshot.openSymbols.includes(diagSymbol) && (
        <SymbolDiagnostic
          key={diagSymbol}
          accountId={accountId}
          symbol={diagSymbol}
          snapshot={snapshot}
          authedFetch={authedFetch}
          onError={onError}
          onOpenTab={(s) => {
            setDiagSymbol(null);
            onSelectSymbol?.(s);
          }}
          onClose={() => setDiagSymbol(null)}
        />
      )}
      <PositionsTable
        positions={snapshot.positions}
        lastPrices={snapshot.lastPrices}
        orders={snapshot.orders}
        onSelectSymbol={setDiagSymbol}
      />
      <OpenOrdersTable
        orders={snapshot.orders}
        lastPrices={snapshot.lastPrices}
        alpacaLiveQuotes={snapshot.alpacaLiveQuotes}
        onSelectSymbol={setDiagSymbol}
      />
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
