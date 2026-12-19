import { useEffect, useRef, useState } from "react";
import { StatsRow } from "./StatsRow";
import { ProfitTimeline } from "./ProfitTimeline";
import { AvgProfitRates } from "./AvgProfitRates";
import { OpenOrdersTable } from "./OpenOrdersTable";
import { PositionsTable } from "./PositionsTable";
import { FilledOrdersTable } from "./FilledOrdersTable";
import { SymbolDiagnostic } from "./SymbolDiagnostic";
import { SimulationLab } from "./SimulationLab";
import { TradeTimeline, CompletedTrade } from "./TradeTimeline";
import { AuthedFetch } from "./AccountControls";
import { AccountSnapshot, OrderView } from "../types";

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
  // Clicking a filled SELL opens that trade's buy-to-sell timeline.
  // Hovering the "timeline →" link pops it up as a floating modal;
  // clicking pins it open until closed.
  const [timeline, setTimeline] = useState<CompletedTrade | null>(null);
  const [pinned, setPinned] = useState(false);
  // Hovering a position's ticker opens the Simulation Lab preview
  // (ideal swings + arm swing trade) as the same kind of modal.
  const [simSymbol, setSimSymbol] = useState<string | null>(null);
  const [simPinned, setSimPinned] = useState(false);
  const simHoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function hoverSim(symbol: string | null): void {
    if (simPinned) return;
    if (simHoverTimer.current) clearTimeout(simHoverTimer.current);
    if (!symbol) {
      simHoverTimer.current = setTimeout(() => setSimSymbol(null), 250);
      return;
    }
    simHoverTimer.current = setTimeout(() => setSimSymbol(symbol), 300);
  }

  // Moving the mouse onto the preview cancels the pending close so the
  // user can reach it and click Full view / Arm swing trade.
  function keepSimOpen(): void {
    if (simHoverTimer.current) clearTimeout(simHoverTimer.current);
  }

  async function armSwing(symbol: string, buyPrice: number, sellPrice: number, dollars: number): Promise<string> {
    await authedFetch(`/api/accounts/${accountId}/override`, {
      method: "PUT",
      body: JSON.stringify({ symbol, buyPrice, sellPrice, dollars }),
    });
    return `Swing trade armed: buy ${symbol} at $${buyPrice.toFixed(2)} ($${dollars.toFixed(0)}), sell at $${sellPrice.toFixed(2)} -- overrides the auto strategy.`;
  }
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function pairTrade(sell: OrderView): CompletedTrade | null {
    // The trade's BUY legs are every BUY fill for this symbol since
    // the previous SELL fill of that symbol. Blended average = basis.
    const buys = snapshot.orders
      .filter((o) => o.symbol === sell.symbol && o.side === "BUY" && o.status === "FILLED" && o.filledTs <= sell.filledTs)
      .sort((a, b) => b.filledTs - a.filledTs);
    const prevSellTs = snapshot.orders
      .filter((o) => o.symbol === sell.symbol && o.side === "SELL" && o.status === "FILLED" && o.filledTs < sell.filledTs)
      .sort((a, b) => b.filledTs - a.filledTs)[0]?.filledTs ?? 0;
    const legs = buys.filter((b) => b.filledTs > prevSellTs);
    if (legs.length === 0) return null;
    const shares = legs.reduce((n, b) => n + b.shares, 0);
    const cost = legs.reduce((n, b) => n + b.shares * b.filledPrice, 0);
    return {
      symbol: sell.symbol,
      shares,
      buyTs: legs[legs.length - 1].filledTs,
      buyPrice: shares > 0 ? cost / shares : 0,
      sellTs: sell.filledTs,
      sellPrice: sell.filledPrice,
      pnl: sell.pnl,
    };
  }

  function hoverTrade(sell: OrderView | null): void {
    if (pinned) return;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (!sell) {
      // Grace period: moving from the link onto the modal keeps it up.
      hoverTimer.current = setTimeout(() => setTimeline(null), 250);
      return;
    }
    hoverTimer.current = setTimeout(() => {
      const trade = pairTrade(sell);
      if (trade) {
        setDiagSymbol(null);
        setTimeline(trade);
      }
    }, 250);
  }

  function pinTrade(sell: OrderView): void {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    if (pinned) {
      setPinned(false);
      setTimeline(null);
      return;
    }
    const trade = pairTrade(sell);
    if (trade) {
      setDiagSymbol(null);
      setSimSymbol(null);
      setSimPinned(false);
      setTimeline(trade);
      setPinned(true);
    }
  }

  // Clear pins when the account switches.
  useEffect(() => {
    setPinned(false);
    setTimeline(null);
    setSimPinned(false);
    setSimSymbol(null);
  }, [accountId]);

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
      {simSymbol && snapshot.openSymbols.includes(simSymbol) && (
        <SimulationLab
          key={simSymbol}
          symbol={simSymbol}
          accountId={accountId}
          authedFetch={authedFetch}
          onError={onError}
          onArm={(d) => armSwing(simSymbol, d.buyPrice, d.sellPrice as number, d.dollars as number)}
          onMouseEnter={keepSimOpen}
          onClose={() => {
            setSimSymbol(null);
            setSimPinned(false);
          }}
          onPin={(s) => {
            setSimPinned(true);
            setDiagSymbol(null);
            onSelectSymbol?.(s);
          }}
        />
      )}
      <PositionsTable
        positions={snapshot.positions}
        lastPrices={snapshot.lastPrices}
        orders={snapshot.orders}
        onSelectSymbol={setDiagSymbol}
        onHoverSymbol={hoverSim}
      />
      <OpenOrdersTable
        orders={snapshot.orders}
        lastPrices={snapshot.lastPrices}
        alpacaLiveQuotes={snapshot.alpacaLiveQuotes}
        onSelectSymbol={setDiagSymbol}
      />
      <ProfitTimeline history={snapshot.equityHistory} />
      <AvgProfitRates history={snapshot.equityHistory} />
      {timeline && (
        <TradeTimeline
          key={`${timeline.symbol}-${timeline.sellTs}`}
          trade={timeline}
          accountId={accountId}
          authedFetch={authedFetch}
          modal={!pinned}
          onClose={() => {
            setTimeline(null);
            setPinned(false);
          }}
        />
      )}
      <FilledOrdersTable orders={snapshot.orders} onSelectTrade={pinTrade} onHoverTrade={hoverTrade} />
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
