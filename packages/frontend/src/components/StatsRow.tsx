const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => (v > 0 ? "+" : "") + money(v);
const tone = (v: number) => (v > 0.004 ? "up" : v < -0.004 ? "down" : "");

export function StatsRow({
  equity,
  startingCash,
  cash,
  positionsValue,
  realizedPnl,
  unrealizedPnl,
  totalBought,
  totalSold,
}: {
  equity: number;
  startingCash: number | undefined;
  cash: number;
  positionsValue: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalBought: number;
  totalSold: number;
}) {
  const change = startingCash === undefined ? null : equity - startingCash;
  return (
    <div className="tiles">
      <Tile label="Account value" value={money(equity)}>
        {change !== null && <span className={tone(change)}>{signed(change)} since start</span>}
      </Tile>
      <Tile label="Cash" value={money(cash)}>
        {money(positionsValue)} in shares
      </Tile>
      <Tile label="Realized profit / loss" value={signed(realizedPnl)} valueClass={tone(realizedPnl)}>
        Bought {money(totalBought)} · Sold {money(totalSold)}
      </Tile>
      <Tile label="Unrealized profit / loss" value={signed(unrealizedPnl)} valueClass={tone(unrealizedPnl)}>
        on shares you still hold
      </Tile>
    </div>
  );
}

function Tile({ label, value, valueClass = "", children }: { label: string; value: string; valueClass?: string; children: React.ReactNode }) {
  return (
    <div className="card">
      <div className="tile-label">{label}</div>
      <div className={`tile-value ${valueClass}`}>{value}</div>
      <div className="tile-note">{children}</div>
    </div>
  );
}
