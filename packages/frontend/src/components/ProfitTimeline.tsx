import { useState } from "react";

export interface EquitySamplePoint {
  ts: number;
  equity: number;
  realizedPnl: number;
}

const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
const time = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// Account value and realized P&L are drawn as two separate charts: they
// have very different scales, and sharing one plot would suggest that the
// lines can be compared by height.
export function ProfitTimeline({ history }: { history: EquitySamplePoint[] }) {
  return (
    <div className="charts">
      <LineChart title="Account value" color="#4f8cff" points={history.map((h) => ({ ts: h.ts, value: h.equity }))} />
      <LineChart title="Realized profit / loss" color="#c98500" points={history.map((h) => ({ ts: h.ts, value: h.realizedPnl }))} />
    </div>
  );
}

function LineChart({ title, color, points }: { title: string; color: string; points: Array<{ ts: number; value: number }> }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = points.length;

  if (n < 2) {
    return (
      <div className="card">
        <h3>{title}</h3>
        <div className="chart-empty">Collecting data (one point every 30 seconds)...</div>
      </div>
    );
  }

  let lo = Math.min(...points.map((p) => p.value));
  let hi = Math.max(...points.map((p) => p.value));
  if (hi - lo < 1e-6) {
    lo -= 1;
    hi += 1;
  }
  const x = (i: number) => (i / (n - 1)) * 100;
  const y = (v: number) => 95 - ((v - lo) / (hi - lo)) * 90;
  const at = hover === null ? n - 1 : Math.min(hover, n - 1);
  const shown = points[at];

  return (
    <div className="card">
      <div className="card-head">
        <h3>{title}</h3>
        <div>
          <span className="chart-value">{money(shown.value)}</span>{" "}
          <span className="hint">{hover === null ? "now" : time(shown.ts)}</span>
        </div>
      </div>
      <div
        className="chart-plot"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const share = (e.clientX - box.left) / box.width;
          setHover(Math.max(0, Math.min(n - 1, Math.round(share * (n - 1)))));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`${title}, now ${money(points[n - 1].value)}`}>
          {[5, 50, 95].map((line) => (
            <line key={line} x1="0" x2="100" y1={line} y2={line} stroke="#2a2f3d" vectorEffect="non-scaling-stroke" />
          ))}
          <polyline
            points={points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {hover !== null && <div className="chart-cross" style={{ left: `${x(at)}%` }} />}
        <div className="chart-dot" style={{ left: `${x(at)}%`, top: `${y(shown.value)}%`, background: color }} />
      </div>
      <div className="chart-axis">
        <span>{time(points[0].ts)}</span>
        <span>
          low {money(Math.min(...points.map((p) => p.value)))} · high {money(Math.max(...points.map((p) => p.value)))}
        </span>
        <span>{time(points[n - 1].ts)}</span>
      </div>
    </div>
  );
}
