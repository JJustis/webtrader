import { theme } from "../theme";
import { EquitySamplePoint } from "./ProfitTimeline";

// Exact port of UiApp.cpp's drawAvgProfitRates(), including the
// "require at least 25% of the target window to have actually
// elapsed" guard -- confirmed live on the desktop app that
// extrapolating a short observed window out to a full day can
// massively amplify a tiny blip (a one-time formula correction once
// read as a multi-hundred-thousand-dollar-per-minute "profit rate").
function rateFor(history: EquitySamplePoint[], windowSec: number): string | null {
  const now = history[history.length - 1].ts;
  const nowEquity = history[history.length - 1].equity;
  const cutoff = now - windowSec;
  let oldest = history[0];
  for (const p of history) {
    if (p.ts >= cutoff) {
      oldest = p;
      break;
    }
  }
  const elapsed = now - oldest.ts;
  if (elapsed < windowSec * 0.25) return null; // "--" placeholder, same as the desktop app
  const change = nowEquity - oldest.equity;
  const rate = (change / elapsed) * windowSec;
  return `${rate >= 0 ? "+" : ""}${rate.toFixed(2)}`;
}

export function AvgProfitRates({ history }: { history: EquitySamplePoint[] }) {
  if (history.length < 2) {
    return <div style={{ color: theme.fgDim, fontSize: 13 }}>Avg profit rate: gathering data...</div>;
  }

  const perMin = rateFor(history, 60.0);
  const perHr = rateFor(history, 3600.0);
  const perDay = rateFor(history, 86400.0);

  const Rate = ({ value, suffix }: { value: string | null; suffix: string }) => (
    <span style={{ color: value === null ? theme.fgDim : value.startsWith("-") ? theme.down : theme.up, marginLeft: 8 }}>
      {value === null ? `--${suffix}` : `${value}${suffix}`}
    </span>
  );

  return (
    <div className="card" style={{ fontSize: 13 }}>
      <span style={{ color: theme.fgDim }}>Average profit rate (including unrealized):</span>
      <Rate value={perMin} suffix="/min" />
      <Rate value={perHr} suffix="/hr" />
      <Rate value={perDay} suffix="/day" />
    </div>
  );
}
