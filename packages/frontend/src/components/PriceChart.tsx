import { theme, buyColor, sellColor } from "../theme";
import { OrderView } from "../types";

interface Point {
  ts: number;
  price: number;
}

const W = 1000;
const H = 260;
const PAD = { left: 62, right: 84, top: 16, bottom: 26 };

const money = (v: number) => `$${v.toFixed(2)}`;
const clock = (ts: number) =>
  new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// The stock tab's live price chart: the last ~5 minutes of quotes, plus
// the resting buy/sell limit prices and fill markers -- the web version
// of UiApp.cpp's drawPriceChart(). Read-only: it draws what the engine
// already decided, it never changes an order.
export function PriceChart({
  symbol,
  history,
  orders,
  lastPrice,
  closed,
}: {
  symbol: string;
  history: Array<[number, number]>;
  orders: OrderView[];
  lastPrice: number;
  closed: boolean;
}) {
  const points: Point[] = history
    .filter(([ts, p]) => ts > 0 && p > 0)
    .map(([ts, price]) => ({ ts, price }));

  const symbolOrders = orders.filter((o) => o.symbol === symbol);
  const openOrders = symbolOrders.filter(
    (o) => o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING"
  );
  const fills = symbolOrders.filter((o) => o.status === "FILLED" && o.filledTs > 0);

  if (points.length === 0) {
    return (
      <div className="chart-empty">
        {closed ? "Market closed: no live prices yet." : "Waiting for the first live quote…"}
      </div>
    );
  }

  const lastTs = points[points.length - 1].ts;
  const firstTs = points[0].ts;
  const minTs = firstTs === lastTs ? firstTs - 60 : firstTs;
  const maxTs = firstTs === lastTs ? lastTs + 60 : lastTs;

  // Scale to the prices we draw (quotes and any order lines inside the
  // window) so a resting target near the edge is never clipped away.
  let lo = Math.min(...points.map((p) => p.price));
  let hi = Math.max(...points.map((p) => p.price));
  for (const o of openOrders) {
    if (!(o.limitPrice > 0)) continue;
    lo = Math.min(lo, o.limitPrice);
    hi = Math.max(hi, o.limitPrice);
  }
  if (lastPrice > 0) {
    lo = Math.min(lo, lastPrice);
    hi = Math.max(hi, lastPrice);
  }
  if (hi - lo < 0.02) {
    hi += 0.01;
    lo -= 0.01;
  }
  const span = hi - lo;
  lo -= span * 0.08;
  hi += span * 0.08;

  const x = (ts: number) =>
    PAD.left + ((Math.min(Math.max(ts, minTs), maxTs) - minTs) / Math.max(1, maxTs - minTs)) * (W - PAD.left - PAD.right);
  const y = (price: number) =>
    PAD.top + (1 - (Math.min(Math.max(price, lo), hi) - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);

  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.ts).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");
  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ price: lo + (hi - lo) * f, yy: y(lo + (hi - lo) * f) }));

  const changeColor = points.length > 1 ? (points[points.length - 1].price >= points[0].price ? theme.up : theme.down) : theme.fg;
  // Market open = LIVE scheme: the tape renders in amber with a
  // pulsing last-price dot, visually distinct from the closed-market
  // green/red change coloring.
  const live = !closed;
  const lineColor = live ? theme.warn : changeColor;

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label={`${symbol} price chart`}>
        <rect x={PAD.left} y={PAD.top} width={W - PAD.left - PAD.right} height={H - PAD.top - PAD.bottom} fill={theme.bgAlt} rx={4} />
        {gridLines.map((g) => (
          <g key={g.price}>
            <line x1={PAD.left} x2={W - PAD.right} y1={g.yy} y2={g.yy} stroke={theme.grid} strokeWidth={1} />
            <text x={PAD.left - 8} y={g.yy + 4} fill={theme.fgDim} fontSize={12} textAnchor="end" fontFamily="ui-monospace, Consolas, monospace">
              {money(g.price)}
            </text>
          </g>
        ))}
        {openOrders.map((o) => {
          const yy = y(o.limitPrice);
          const color = o.side === "BUY" ? sellColor : buyColor;
          return (
            <g key={`line-${o.id}`}>
              <line x1={PAD.left} x2={W - PAD.right} y1={yy} y2={yy} stroke={color} strokeWidth={1.5} strokeDasharray="6 4" opacity={0.9} />
              <text x={W - PAD.right + 6} y={yy + 4} fill={color} fontSize={12} fontFamily="ui-monospace, Consolas, monospace">
                {o.side} {money(o.limitPrice)}
              </text>
            </g>
          );
        })}
        <path d={path} fill="none" stroke={lineColor} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {fills.map((o) => (
          <g key={`fill-${o.id}`}>
            <circle cx={x(o.filledTs)} cy={y(o.filledPrice)} r={4.5} fill={o.side === "BUY" ? sellColor : buyColor} stroke={theme.bgAlt} strokeWidth={1.5} />
          </g>
        ))}
        {points.length > 0 && (
          <>
            {live ? (
              <circle cx={x(points[points.length - 1].ts)} cy={y(points[points.length - 1].price)} r={4} fill={theme.warn}>
                <animate attributeName="r" values="4;7;4" dur="1.6s" repeatCount="indefinite" />
                <animate attributeName="opacity" values="1;0.35;1" dur="1.6s" repeatCount="indefinite" />
              </circle>
            ) : (
              <circle cx={x(points[points.length - 1].ts)} cy={y(points[points.length - 1].price)} r={4} fill={theme.accent} />
            )}
            <text x={PAD.left} y={H - 6} fill={theme.fgDim} fontSize={11} fontFamily="ui-monospace, Consolas, monospace">
              {clock(firstTs)}
            </text>
            <text x={W - PAD.right} y={H - 6} fill={theme.fgDim} fontSize={11} fontFamily="ui-monospace, Consolas, monospace" textAnchor="end">
              {clock(lastTs)}
            </text>
          </>
        )}
      </svg>
      <div className="chart-axis">
        <span>
          {live ? (
            <span style={{ color: theme.warn }}>● LIVE · market open</span>
          ) : (
            <span style={{ color: theme.fgDim }}>market closed</span>
          )}
          {" · "}
          {points.length} quotes · 5-minute swing window
        </span>
        <span>
          <span style={{ color: sellColor }}>●</span> buy fill &nbsp;
          <span style={{ color: buyColor }}>●</span> sell fill
        </span>
      </div>
    </div>
  );
}

// Close-price line for the Price History section (20 week /
// 1 year / all-time), with this symbol's fills marked on top of the
// bars they fall inside -- the same buy/sell dots as the live chart,
// so a historical preview also shows where trades actually happened.
export function HistoryChart({
  bars,
  label,
  orders = [],
  simLegs,
}: {
  bars: Array<{ t: number; c: number }>;
  label: string;
  orders?: OrderView[];
  /** training data: the ideal buy/sell pairs from the swing backtest */
  simLegs?: Array<{ buyTs: number; buyPrice: number; sellTs: number; sellPrice: number; profit: number }>;
}) {
  const points = bars.filter((b) => b.c > 0 && b.t > 0);
  if (points.length === 0) return <div className="chart-empty">No price history available.</div>;

  const minTs = points[0].t;
  const maxTs = points[points.length - 1].t;
  // Only fills inside the loaded bar range can be placed; older ones
  // belong to a longer view.
  const fills = orders.filter(
    (o) => o.status === "FILLED" && o.filledTs > 0 && o.filledPrice > 0 && o.filledTs >= minTs && o.filledTs <= maxTs
  );
  // Training markers inside the loaded window, same clipping.
  const legs = (simLegs ?? []).filter((l) => l.buyTs >= minTs && l.sellTs <= maxTs && l.buyPrice > 0 && l.sellPrice > 0);
  let lo = Math.min(...points.map((p) => p.c));
  let hi = Math.max(...points.map((p) => p.c));
  const pad = (hi - lo) * 0.08 || 0.5;
  lo -= pad;
  hi += pad;

  const x = (ts: number) => PAD.left + ((ts - minTs) / Math.max(1, maxTs - minTs)) * (W - PAD.left - PAD.right);
  const y = (price: number) => PAD.top + (1 - (Math.min(Math.max(price, lo), hi) - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.c).toFixed(1)}`).join(" ");
  const up = points[points.length - 1].c >= points[0].c;
  // A one-day view is intraday 5-minute bars: label the axis with clock
  // times instead of dates. Longer views stay on dates.
  const intraday = label === "1d" && maxTs - minTs <= 60 * 60 * 25;
  const fmtTick = (ts: number) =>
    intraday
      ? new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : new Date(ts * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label={`${label} price history`}>
        <rect x={PAD.left} y={PAD.top} width={W - PAD.left - PAD.right} height={H - PAD.top - PAD.bottom} fill={theme.bgAlt} rx={4} />
        <line x1={PAD.left} x2={W - PAD.right} y1={y(lo)} y2={y(lo)} stroke={theme.grid} />
        <line x1={PAD.left} x2={W - PAD.right} y1={y((lo + hi) / 2)} y2={y((lo + hi) / 2)} stroke={theme.grid} />
        <line x1={PAD.left} x2={W - PAD.right} y1={y(hi)} y2={y(hi)} stroke={theme.grid} />
        <text x={PAD.left - 8} y={y(lo) + 4} fill={theme.fgDim} fontSize={12} textAnchor="end" fontFamily="ui-monospace, Consolas, monospace">
          {money(lo)}
        </text>
        <text x={PAD.left - 8} y={y(hi) + 4} fill={theme.fgDim} fontSize={12} textAnchor="end" fontFamily="ui-monospace, Consolas, monospace">
          {money(hi)}
        </text>
        <path d={path} fill="none" stroke={up ? theme.up : theme.down} strokeWidth={2} strokeLinejoin="round" />
        {legs.map((l, i) => (
          <g key={`sim-${i}`}>
            {/* diamond = where a trade WOULD have been (training data) */}
            <rect
              x={x(l.buyTs) - 4.5}
              y={y(l.buyPrice) - 4.5}
              width={9}
              height={9}
              transform={`rotate(45 ${x(l.buyTs)} ${y(l.buyPrice)})`}
              fill="none"
              stroke={theme.accent}
              strokeWidth={2}
            >
              <title>{`SIMULATION BUY @ ${money(l.buyPrice)} · ${new Date(l.buyTs * 1000).toLocaleString()}`}</title>
            </rect>
            <rect
              x={x(l.sellTs) - 4.5}
              y={y(l.sellPrice) - 4.5}
              width={9}
              height={9}
              transform={`rotate(45 ${x(l.sellTs)} ${y(l.sellPrice)})`}
              fill={theme.accent}
              stroke={theme.bgAlt}
              strokeWidth={1.5}
            >
              <title>{`SIMULATION SELL @ ${money(l.sellPrice)} · +${money(l.profit)}/share · ${new Date(l.sellTs * 1000).toLocaleString()}`}</title>
            </rect>
          </g>
        ))}
        {fills.map((o) => (
          <circle
            key={`fill-${o.id}`}
            cx={x(o.filledTs)}
            cy={y(o.filledPrice)}
            r={4.5}
            fill={o.side === "BUY" ? sellColor : buyColor}
            stroke={theme.bgAlt}
            strokeWidth={1.5}
          >
            <title>{`${o.side} ${o.shares} @ ${money(o.filledPrice)} · ${new Date(o.filledTs * 1000).toLocaleString()}`}</title>
          </circle>
        ))}
        <text x={PAD.left} y={H - 6} fill={theme.fgDim} fontSize={11} fontFamily="ui-monospace, Consolas, monospace">
          {fmtTick(minTs)}
        </text>
        <text x={W - PAD.right} y={H - 6} fill={theme.fgDim} fontSize={11} textAnchor="end" fontFamily="ui-monospace, Consolas, monospace">
          {fmtTick(maxTs)}
        </text>
      </svg>
      {(fills.length > 0 || legs.length > 0) && (
        <div className="chart-axis">
          <span>
            {fills.length} {fills.length === 1 ? "fill" : "fills"} in view{legs.length > 0 ? ` · ${legs.length} simulated swing${legs.length === 1 ? "" : "s"}` : ""} · hover a dot for details
          </span>
          <span>
            <span style={{ color: sellColor }}>●</span> buy fill &nbsp;
            <span style={{ color: buyColor }}>●</span> sell fill &nbsp;
            {legs.length > 0 && (
              <>
                <span style={{ color: theme.accent }}>◇</span> training buy &nbsp;
                <span style={{ color: theme.accent }}>◆</span> training sell
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
