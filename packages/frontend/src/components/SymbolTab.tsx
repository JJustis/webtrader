import { useEffect, useState } from "react";
import { theme, buyColor, sellColor } from "../theme";
import { AccountSnapshot, BarView, MarketDetailKind, NewsView, OrderView, SimLegView, SymbolView } from "../types";
import { AuthedFetch } from "./AccountControls";
import { PriceChart, HistoryChart } from "./PriceChart";
import { AvgProfitRates } from "./AvgProfitRates";

const money = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`;
const signedMoney = (v: number) => `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)}`;
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;

function heldFor(openTradeTs: number | null, now: number): string {
  if (!openTradeTs) return "—";
  const s = Math.max(0, Math.floor(now - openTradeTs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function cooldownRemaining(view: SymbolView | undefined, now: number): string {
  if (!view) return "—";
  const remaining = view.lastTradeTs + view.cooldownSec - now;
  if (remaining <= 0) return "Ready";
  if (remaining < 60) return `${Math.ceil(remaining)}s`;
  return `${Math.ceil(remaining / 60)}m`;
}

function statusOf(view: SymbolView | undefined, price: number, variant: AccountSnapshot["strategyVariant"]): { label: string; color: string } {
  if (view?.closedMarket) return { label: "MARKET CLOSED", color: theme.warn };
  if (!(price > 0)) return { label: "NO DATA", color: theme.fgDim };
  if (view?.dataStale) return { label: "STALE QUOTE", color: theme.warn };
  if (variant === "yahoo_only") return { label: "SIMULATED", color: theme.accentAlt };
  return { label: "LIVE", color: theme.up };
}

export function SymbolTab({
  accountId,
  symbol,
  snapshot,
  authedFetch,
  onError,
}: {
  accountId: string;
  symbol: string;
  snapshot: AccountSnapshot;
  authedFetch: AuthedFetch;
  onError: (message: string | null) => void;
}) {
  const now = Date.now() / 1000;
  const view = snapshot.symbols?.[symbol];
  const price = view?.lastPrice ?? snapshot.lastPrices[symbol] ?? 0;
  const change = view?.change ?? 0;
  const changePct = view?.pct ?? 0;
  const alpaca = snapshot.alpacaLiveQuotes[symbol];
  const position = snapshot.positions[symbol];
  const shares = position?.shares ?? 0;
  const avgPrice = position?.avgPrice ?? 0;
  const status = statusOf(view, price, snapshot.strategyVariant);
  const unrealized = shares > 0 ? (price - avgPrice) * shares : 0;
  const history = view?.priceHistory ?? [];
  const symbolOrders = snapshot.orders.filter((o) => o.symbol === symbol);

  const [historyKind, setHistoryKind] = useState<MarketDetailKind | null>(null);
  const [bars, setBars] = useState<BarView[] | null>(null);
  // Training data for the loaded history view: the ideal buy/sell pairs
  // the backtest found in the same window, shown as diamond markers so
  // you can see where buys and sells would have been.
  const [simLegs, setSimLegs] = useState<SimLegView[] | null>(null);
  // Past-week view on the live chart card: "live" = the quote tape,
  // "week" = the last week of 5-minute bars with training diamonds.
  const [chartView, setChartView] = useState<"live" | "week">("live");
  const [weekBars, setWeekBars] = useState<BarView[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  // LIVE price-history view: re-fetches the current day's bars every
  // 15 seconds so the timeline tracks the session as it prints.
  const [liveRefresh, setLiveRefresh] = useState(false);
  const [news, setNews] = useState<NewsView[] | null>(null);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [newsLoading, setNewsLoading] = useState(false);
  const [limit, setLimit] = useState("");
  const [qty, setQty] = useState("10");
  const [ordering, setOrdering] = useState(false);

  // Start each stock tab fresh; never show another symbol's history.
  useEffect(() => {
    setHistoryKind(null);
    setBars(null);
    setHistoryError(null);
    setNews(null);
    setNewsError(null);
    setLimit("");
    setQty("10");
    setChartView("live");
    setWeekBars(null);
    setSimLegs(null);
  }, [symbol]);

  useEffect(() => {
    if (price > 0 && limit === "") setLimit(price.toFixed(2));
  }, [price, limit]);

  // LIVE: keep the current-day price timeline fresh (15s re-fetch).
  useEffect(() => {
    if (!liveRefresh) return;
    loadHistory("1d");
    const id = setInterval(() => loadHistory("1d"), 15_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveRefresh, symbol]);

  async function loadHistory(kind: MarketDetailKind) {
    setHistoryKind(kind);
    if (kind === "news") {
      setNewsLoading(true);
      setNewsError(null);
      try {
        const data = await authedFetch(`/api/accounts/${accountId}/market/${symbol}/news`);
        setNews(data.news ?? []);
      } catch (e) {
        setNewsError((e as Error).message);
      } finally {
        setNewsLoading(false);
      }
      return;
    }
    setHistoryLoading(true);
    setHistoryError(null);
    setSimLegs(null);
    try {
      const data = await authedFetch(`/api/accounts/${accountId}/market/${symbol}/${kind}`);
      setBars(data.bars ?? []);
      // Matching training data for the same window (1d -> the current
      // 24 hours, longer views -> the 20-week backtest). Optional: the
      // chart still renders if the simulation is unavailable.
      const simKind = kind === "1d" ? "24h" : kind === "1w" ? "1w" : "20w";
      try {
        const sim = await authedFetch(`/api/accounts/${accountId}/backtest/${symbol}?kind=${simKind}`);
        setSimLegs(sim.legs ?? []);
      } catch {
        setSimLegs(null);
      }
    } catch (e) {
      setHistoryError((e as Error).message);
    } finally {
      setHistoryLoading(false);
    }
  }

  // Past-week view for the chart card: a week of 5-minute bars plus
  // the training swings for the same window.
  async function loadWeek() {
    onError(null);
    try {
      const data = await authedFetch(`/api/accounts/${accountId}/market/${symbol}/1w`);
      setWeekBars(data.bars ?? []);
      try {
        const sim = await authedFetch(`/api/accounts/${accountId}/backtest/${symbol}?kind=1w`);
        setSimLegs(sim.legs ?? []);
      } catch {
        /* the chart still renders without the simulation */
      }
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function submitOrder(side: "BUY" | "SELL") {
    setOrdering(true);
    onError(null);
    try {
      await authedFetch(`/api/accounts/${accountId}/order`, {
        method: "POST",
        body: JSON.stringify({ symbol, side, shares: Number(qty), limitPrice: Number(limit) }),
      });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setOrdering(false);
    }
  }

  async function resetGa() {
    onError(null);
    try {
      await authedFetch(`/api/accounts/${accountId}/reset-tuner`, { method: "POST" });
    } catch (e) {
      onError((e as Error).message);
    }
  }

  const sentiment = view?.sentiment;
  const sentimentText =
    sentiment === undefined ? "—" : sentiment.score >= 0.2 ? "Positive" : sentiment.score <= -0.2 ? "Negative" : "Neutral";
  const sentimentColor =
    sentiment === undefined ? theme.fgDim : sentiment.score >= 0.2 ? theme.up : sentiment.score <= -0.2 ? theme.down : theme.fgDim;
  const trendArrow = view?.weeklyTrend === "up" ? "▲ Up" : view?.weeklyTrend === "down" ? "▼ Down" : view?.weeklyTrend === "flat" ? "► Flat" : "—";
  const trendColor = view?.weeklyTrend === "up" ? theme.up : view?.weeklyTrend === "down" ? theme.down : theme.fgDim;

  const openOrders = symbolOrders.filter(
    (o) => o.status === "OPEN" || o.status === "PENDING_PARENT" || o.status === "SUBMITTING"
  );
  const nextBuy = openOrders.filter((o) => o.side === "BUY").sort((a, b) => b.limitPrice - a.limitPrice)[0];
  const nextSell = openOrders.filter((o) => o.side === "SELL").sort((a, b) => a.limitPrice - b.limitPrice)[0];

  return (
    <>
      <section className="card symbol-head">
        <div className="symbol-title">
          <h2>{symbol}</h2>
          <span className="live-badge" style={{ color: status.color, borderColor: status.color }}>
            {status.label}
          </span>
          {view?.override && <span className="pill warn">your prices</span>}
        </div>
        <div className="symbol-price">
          <span className="big-price">{price > 0 ? money(price) : "—"}</span>
          <span className={change >= 0 ? "up" : "down"}>
            {price > 0 ? `${signedMoney(change)} (${pct(changePct)})` : ""}
          </span>
        </div>
        <div className="symbol-alpaca">
          <span className="tile-label">Alpaca Live</span>
          <span className="chart-value">{alpaca !== undefined && alpaca > 0 ? money(alpaca) : "—"}</span>
        </div>
      </section>

      <AvgProfitRates history={snapshot.equityHistory} />

      <section className="card">
        <div className="card-head">
          <h3>Trading performance in {symbol}</h3>
          <span className="hint">current trade and lifetime, this ticker</span>
        </div>
        <div className="stat-grid" style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
          <div>
            <div className="tile-label">Current trade / today</div>
            <b style={{ color: (shares > 0 ? unrealized : snapshot.tradingPerformance?.[symbol]?.openPnl ?? 0) >= 0 ? "var(--up, #3fbf62)" : "#e5484d" }}>
              {(shares > 0 ? unrealized : snapshot.tradingPerformance?.[symbol]?.openPnl ?? 0) >= 0 ? "+" : ""}
              {money(shares > 0 ? unrealized : snapshot.tradingPerformance?.[symbol]?.openPnl ?? 0)}
            </b>
          </div>
          <div>
            <div className="tile-label">Lifetime trading in {symbol}</div>
            <b style={{ color: (snapshot.tradingPerformance?.[symbol]?.lifetime ?? 0) >= 0 ? "var(--up, #3fbf62)" : "#e5484d" }}>
              {(snapshot.tradingPerformance?.[symbol]?.lifetime ?? 0) >= 0 ? "+" : ""}
              {money(snapshot.tradingPerformance?.[symbol]?.lifetime ?? 0)}
            </b>
            <div className="tile-label">cull threshold lives in Account controls</div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Live stats</h3>
          <span className="hint">updates every 3s</span>
        </div>
        <div className="stat-grid">
          <Stat label="Position" value={shares === 0 ? "None" : `${shares} sh`} note={shares > 0 ? `avg ${money(avgPrice)}` : "flat"} />
          <Stat
            label="Market value"
            value={shares > 0 ? money(shares * price) : "—"}
            note={shares > 0 ? `last ${money(price)}` : undefined}
          />
          <Stat
            label="Unrealized"
            value={shares > 0 ? signedMoney(unrealized) : "—"}
            valueColor={shares > 0 ? (unrealized >= 0 ? theme.up : theme.down) : undefined}
            note={shares > 0 ? pct(avgPrice > 0 ? ((price - avgPrice) / avgPrice) * 100 : 0) : undefined}
          />
          <Stat label="Held for" value={heldFor(view?.holding.openTradeTs ?? null, now)} note={view?.holding.openTradeTs ? "since entry" : undefined} />
          <Stat
            label="Peak while held"
            value={view && view.holding.peak > 0 ? money(view.holding.peak) : "—"}
            note={view && view.holding.peak > 0 && shares > 0 ? `${signedMoney((view.holding.peak - avgPrice) * shares)} at peak` : undefined}
          />
          <Stat
            label="Profit-lock projection"
            value={
              shares > 0 && view && view.profitLockDollars > 0
                ? money(avgPrice + view.profitLockDollars / shares)
                : "—"
            }
            valueColor={theme.up}
            note={shares > 0 && view && view.profitLockDollars > 0 ? `locks +${money(view.profitLockDollars)}` : "no position"}
          />
          <Stat
            label="5-minute low"
            value={view?.swing.hasRange ? money(view.swing.low) : "—"}
            note={view?.swing.hasRange ? `avg ${money(view.swing.avg)}` : "warming up"}
          />
          <Stat
            label="5-minute high"
            value={view?.swing.hasRange ? money(view.swing.high) : "—"}
            note={view?.swing.hasRange ? `range ${money(view.swing.high - view.swing.low)}` : "warming up"}
          />
          <Stat label="Sentiment" value={sentimentText} valueColor={sentimentColor} note={sentiment ? `score ${sentiment.score.toFixed(2)}` : undefined} />
          <Stat label="Weekly trend" value={trendArrow} valueColor={trendColor} note={view?.weeklyTrend ? "last weekly refresh" : "not computed"} />
          <Stat
            label="Bot"
            value={view?.tradingEnabled ? "Trading on" : "Trading off"}
            valueColor={view?.tradingEnabled ? theme.up : theme.warn}
            note={`next entry ${cooldownRemaining(view, now)}`}
          />
          <Stat label="Open orders" value={`${openOrders.length}`} note={openOrders.length ? "resting limits below" : "none"} />
        </div>
        {sentiment?.headline && (
          <p className="hint headline">
            <strong>Headline:</strong> {sentiment.headline}
          </p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Price chart</h3>
          <div className="row">
            <button
              type="button"
              className={`btn ${chartView === "live" ? "primary" : "quiet"}`}
              onClick={() => setChartView("live")}
            >
              Live
            </button>
            <button
              type="button"
              className={`btn ${chartView === "week" ? "primary" : "quiet"}`}
              title="The past week of 5-minute bars, with the training buys/sells marked"
              onClick={() => {
                setChartView("week");
                if (!weekBars) void loadWeek();
              }}
            >
              Past week
            </button>
          </div>
          <span className="hint">
            {nextBuy ? (
              <>
                next buy <span style={{ color: sellColor }}>{money(nextBuy.limitPrice)}</span>
              </>
            ) : (
              "no resting buy"
            )}
            {" · "}
            {nextSell ? (
              <>
                next sell <span style={{ color: buyColor }}>{money(nextSell.limitPrice)}</span>
              </>
            ) : (
              "no resting sell"
            )}
          </span>
        </div>
        {chartView === "live" ? (
          <PriceChart symbol={symbol} history={history} orders={symbolOrders} lastPrice={price} closed={view?.closedMarket ?? false} />
        ) : weekBars ? (
          <HistoryChart bars={weekBars} label="Past week (5-minute bars)" orders={symbolOrders} simLegs={simLegs ?? undefined} />
        ) : (
          <p className="hint">loading the past week…</p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Manual limit order</h3>
          <span className="hint">places one real local order now; it does not change the strategy</span>
        </div>
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            submitOrder("BUY");
          }}
        >
          <label className="field">
            Shares
            <input type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </label>
          <label className="field">
            Limit price ($)
            <input type="number" min={0} step="any" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </label>
          <button type="submit" className="btn primary" disabled={ordering || !(Number(qty) >= 1) || !(Number(limit) > 0)}>
            BUY LIMIT
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={ordering || shares <= 0 || !(Number(qty) >= 1) || !(Number(limit) > 0)}
            onClick={() => submitOrder("SELL")}
          >
            SELL LIMIT
          </button>
          <span className="hint">Your sell is capped at the shares you hold.</span>
        </form>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Genetic tuner</h3>
          <button className="btn" onClick={resetGa}>
            Reset GA
          </button>
        </div>
        {view ? (
          <div className="kv-grid">
            <span>Generation</span>
            <strong>{view.ga.generation}</strong>
            <span>Population</span>
            <strong>{view.ga.population}</strong>
            <span>Buy buffer</span>
            <strong>{view.ga.bufferPct.toFixed(3)}%</strong>
            <span>Cooldown</span>
            <strong>{view.ga.cooldownSec.toFixed(1)}s</strong>
            <span>Momentum guard</span>
            <strong>{view.ga.momentumGuardPct.toFixed(2)}%</strong>
            <span>Validation P&amp;L</span>
            <strong className={view.ga.validationPnl >= 0 ? "up" : "down"}>{signedMoney(view.ga.validationPnl)}</strong>
          </div>
        ) : (
          <p className="hint">Waiting for the first snapshot from the engine…</p>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Price history</h3>
          <div className="row">
            <button className={`btn ${historyKind === "1d" ? "primary" : ""}`} onClick={() => loadHistory("1d")}>
              1 Day
            </button>
            <button className={`btn ${historyKind === "1w" ? "primary" : ""}`} onClick={() => loadHistory("1w")}>
              1 Week
            </button>
            <button
              className={`btn ${liveRefresh ? "primary" : ""}`}
              onClick={() => {
                const next = !liveRefresh;
                setLiveRefresh(next);
                if (next) loadHistory("1d");
              }}
            >
              {liveRefresh ? "LIVE (refreshing)" : "Live"}
            </button>
            <button className={`btn ${historyKind === "20w" ? "primary" : ""}`} onClick={() => loadHistory("20w")}>
              20 Week
            </button>
            <button className={`btn ${historyKind === "1y" ? "primary" : ""}`} onClick={() => loadHistory("1y")}>
              1 Year
            </button>
            <button className={`btn ${historyKind === "all" ? "primary" : ""}`} onClick={() => loadHistory("all")}>
              All-Time
            </button>
          </div>
        </div>
        {historyLoading && <p className="hint">Loading price history…</p>}
        {historyError && <p className="hint down">{historyError}</p>}
        {!historyLoading && !historyError && bars && (
          <HistoryChart bars={bars} label={historyKind ?? "price"} orders={symbolOrders} simLegs={simLegs ?? undefined} />
        )}
        {!historyLoading && !bars && !historyError && <p className="hint">Choose a range to load it from Yahoo Finance.</p>}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>News</h3>
          <button className="btn" onClick={() => loadHistory("news")} disabled={newsLoading}>
            {newsLoading ? "Loading…" : news ? "Refresh" : "Load news"}
          </button>
        </div>
        {newsError && <p className="hint down">{newsError}</p>}
        {news && news.length === 0 && <p className="hint">No recent headlines for {symbol}.</p>}
        {news && news.length > 0 && (
          <ul className="news">
            {news.map((n, i) => (
              <li key={`${n.link}-${i}`}>
                <a href={n.link} target="_blank" rel="noreferrer">
                  {n.title}
                </a>
                <span className="hint">
                  {n.source}
                  {n.published ? ` · ${n.published}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        {!news && !newsLoading && !newsError && <p className="hint">Load the latest headlines for this stock.</p>}
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Orders for {symbol}</h3>
          <span className="hint">all statuses, newest first</span>
        </div>
        {symbolOrders.length === 0 ? (
          <p className="hint">No orders for this stock yet.</p>
        ) : (
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Side</th>
                  <th>Shares</th>
                  <th>Limit</th>
                  <th>Status</th>
                  <th>Filled</th>
                  <th>P&amp;L</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {symbolOrders
                  .slice()
                  .reverse()
                  .map((o) => (
                    <OrderLine key={o.id} order={o} />
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function Stat({
  label,
  value,
  note,
  valueColor,
}: {
  label: string;
  value: string;
  note?: string;
  valueColor?: string;
}) {
  return (
    <div className="stat">
      <span className="tile-label">{label}</span>
      <span className="stat-value" style={valueColor ? { color: valueColor } : undefined}>
        {value}
      </span>
      {note && <span className="tile-note">{note}</span>}
    </div>
  );
}

function OrderLine({ order }: { order: OrderView }) {
  return (
    <tr>
      <td style={{ color: order.side === "BUY" ? sellColor : buyColor }}>{order.side}</td>
      <td>{order.shares}</td>
      <td>{money(order.limitPrice)}</td>
      <td>{order.status}</td>
      <td>{order.filledPrice > 0 ? money(order.filledPrice) : "—"}</td>
      <td className={order.side === "SELL" && order.pnl !== 0 ? (order.pnl >= 0 ? "up" : "down") : undefined}>
        {order.side === "SELL" && order.status === "FILLED" ? signedMoney(order.pnl) : "—"}
      </td>
      <td className="hint">{order.note}</td>
    </tr>
  );
}
