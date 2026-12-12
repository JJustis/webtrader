import { useCallback, useEffect, useState } from "react";
import { AuthedFetch } from "./AccountControls";

export interface LeaderboardEntry {
  rank: number;
  traderName: string;
  isYou: boolean;
  paperAccounts: number;
  topAccountName: string;
  startingCash: number;
  equity: number;
  realizedPnl: number;
  profit: number;
  returnPct: number;
}

const money = (v: number) =>
  `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signedMoney = (v: number) => (v > 0 ? "+" : "") + money(v);
const signedPct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

export function Leaderboard({
  authedFetch,
  onError,
}: {
  authedFetch: AuthedFetch;
  onError: (message: string | null) => void;
}) {
  const [entries, setEntries] = useState<LeaderboardEntry[] | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      onError(null);
      const data = await authedFetch("/api/leaderboard");
      setEntries(data.entries ?? []);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [authedFetch, onError]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h3>Paper trading leaderboard</h3>
          <p className="hint">Ranked by total profit across paper accounts (live real-money accounts are excluded).</p>
        </div>
        <button type="button" className="btn" disabled={loading} onClick={load}>
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>
      {!entries ? (
        <p className="hint">Loading leaderboard...</p>
      ) : entries.length === 0 ? (
        <p className="hint">No paper trading accounts yet.</p>
      ) : (
        <div className="scroll">
          <table className="data">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Trader</th>
                <th>Paper accounts</th>
                <th>Best account</th>
                <th>Starting</th>
                <th>Current value</th>
                <th>Realized P&amp;L</th>
                <th>Paper profit</th>
                <th>Return</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const tone = entry.profit > 0.004 ? "up" : entry.profit < -0.004 ? "down" : "";
                const realizedTone = entry.realizedPnl > 0.004 ? "up" : entry.realizedPnl < -0.004 ? "down" : "";
                return (
                  <tr key={`${entry.rank}-${entry.traderName}`}>
                    <td>#{entry.rank}</td>
                    <td>
                      <strong>{entry.traderName}</strong>{" "}
                      {entry.isYou && <span className="pill on">You</span>}
                    </td>
                    <td>{entry.paperAccounts}</td>
                    <td>{entry.topAccountName}</td>
                    <td>{money(entry.startingCash)}</td>
                    <td>{money(entry.equity)}</td>
                    <td className={realizedTone}>{signedMoney(entry.realizedPnl)}</td>
                    <td className={tone}>
                      <strong>{signedMoney(entry.profit)}</strong>
                    </td>
                    <td className={tone}>{signedPct(entry.returnPct)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
