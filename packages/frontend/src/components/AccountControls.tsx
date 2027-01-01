import { useCallback, useEffect, useRef, useState } from "react";
import { AccountSnapshot } from "../types";
import { SimulationLab } from "./SimulationLab";

export type AuthedFetch = (path: string, options?: RequestInit) => Promise<any>;

const NUMBER_SETTINGS = [
  ["profit_lock_dollars", "Sell at profit ($)"],
  ["take_profit_pct", "Take profit (%)"],
  ["trade_dollars", "Amount per trade ($)"],
  ["max_positions", "Max positions"],
  ["aggressiveness", "Aggressiveness (0 to 1)"],
  ["stop_loss_dollars", "Hard stop loss per share ($, 0 = off)"],
  ["cull_stock_loss_dollars", "Cull stock on historical loss ($, 0 = off)"],
] as const;

type Settings = Record<string, number | boolean>;

// Trading switch, main settings and the watched stocks of one account.
export function AccountControls({
  accountId,
  snapshot,
  authedFetch,
  onError,
}: {
  accountId: string;
  snapshot: AccountSnapshot | null;
  authedFetch: AuthedFetch;
  onError: (message: string | null) => void;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [symbol, setSymbol] = useState("");
  // Feed-aggressiveness slider: held locally while dragging (the input
  // stays responsive), committed to the server on release.
  const [boostDraft, setBoostDraft] = useState<number | null>(null);
  // Diversifier slider, same drag-then-commit pattern.
  const [diversifierDraft, setDiversifierDraft] = useState<number | null>(null);
  // Hovering a stock's ticker in the Stocks panel opens the Simulation
  // Lab preview (ideal swings + arm swing trade) as a floating modal.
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

  useEffect(() => {
    setSimPinned(false);
    setSimSymbol(null);
  }, [accountId]);

  const run = useCallback(
    async (action: () => Promise<void>) => {
      try {
        onError(null);
        await action();
      } catch (e) {
        onError((e as Error).message);
      }
    },
    [onError]
  );

  useEffect(() => {
    run(async () => setSettings(await authedFetch(`/api/accounts/${accountId}/settings`)));
  }, [accountId, authedFetch, run]);

  if (!settings) return null;

  const save = (patch: Settings) =>
    run(async () => {
      setSettings(await authedFetch(`/api/accounts/${accountId}/settings`, { method: "PUT", body: JSON.stringify(patch) }));
      setDraft({});
      setBoostDraft(null);
      setDiversifierDraft(null);
    });

  const symbolAction = (action: "open-symbol" | "close-symbol" | "sell", value: string) =>
    run(async () => {
      await authedFetch(`/api/accounts/${accountId}/${action}`, { method: "POST", body: JSON.stringify({ symbol: value }) });
      setSymbol("");
    });

  // Toggles flip OPTIMISTICALLY: the checkbox moves the instant you
  // click it and the save syncs in the background (reverted on error)
  // -- waiting on the round trip made the switches feel dead when the
  // worker was busy.
  const toggle = (key: "enabled" | "auto_discover" | "hyper_trade", label: string) => (
    <label className="switch">
      <input
        type="checkbox"
        role="switch"
        checked={settings[key] === true}
        onChange={(e) => {
          const next = e.target.checked;
          setSettings({ ...settings, [key]: next });
          run(async () => {
            try {
              await authedFetch(`/api/accounts/${accountId}/settings`, {
                method: "PUT",
                body: JSON.stringify({ [key]: next }),
              });
            } catch (err) {
              setSettings((s) => ({ ...(s ?? {}), [key]: !next }) as Settings); // revert on failure
              throw err;
            }
          });
        }}
      />
      {label}
    </label>
  );

  const refreshCullList = () =>
    run(async () => {
      await authedFetch(`/api/accounts/${accountId}/refresh-cull-list`, { method: "POST" });
    });

  const panicClose = () =>
    run(async () => {
      const ok = window.confirm(
        "PANIC CLOSE\n\n" +
          "- Cancel ALL orders\n" +
          "- Sell ALL positions at market\n" +
          "- Clear your buy/sell prices\n" +
          "- Turn automatic trading OFF\n\n" +
          "Continue?"
      );
      if (!ok) return;
      await authedFetch(`/api/accounts/${accountId}/panic-close`, { method: "POST" });
      setSettings(await authedFetch(`/api/accounts/${accountId}/settings`)); // trading now shows OFF
    });

  return (
    <>
      {snapshot?.killSwitch && <div className="notice">Daily loss limit reached: no new buys until tomorrow.</div>}
      {snapshot?.mirrorWarning && <div className="notice bad">{snapshot.mirrorWarning}</div>}

      <div className="panic-bar">
        <button className="btn panic" disabled={!snapshot} onClick={panicClose}>
          ⚠ PANIC — Close All
        </button>
        <span className="hint">
          Cancels every order, sells every position at market, and turns automatic trading off for this account.
        </span>
      </div>

      <div className="panic-bar">
        <button className="btn" disabled={!snapshot} onClick={refreshCullList}>
          ♻ Refresh cull list
        </button>
        <span className="hint">
          Clears the badie ledger (every ticker instantly tradeable again) and forces a fresh discovery sweep on the next tick.
        </span>
      </div>

      <section className="card">
        <div className="card-head">
          <h3>Trading settings</h3>
          <div className="row">
            {toggle("enabled", "Automatic trading")}
            {toggle("auto_discover", "Find stocks automatically")}
            {toggle("hyper_trade", "Hyper trade (buy every low, sell every spike)")}
            <button
              type="button"
              className={`btn${snapshot?.training ? " primary" : " quiet"}`}
              disabled={!snapshot}
              title="Replay the previous trading days start to finish -- buy at each spike down, sell at each spike up -- to train the GA"
              onClick={() =>
                run(async () => {
                  await authedFetch(`/api/accounts/${accountId}/training`, {
                    method: "POST",
                    body: JSON.stringify({ enabled: !snapshot?.training }),
                  });
                })
              }
            >
              {snapshot?.training ? "Training… (click to stop)" : "Start training"}
            </button>
          </div>
        </div>
        {!settings.enabled && (
          <p className="hint">Automatic trading is off: the bot places no orders and does not sell shares you already hold.</p>
        )}
        <div className="slider-row">
          <label htmlFor="discovery-boost">
            Feed aggressiveness: <b>{boostDraft ?? Number(settings.discovery_boost ?? 1)}×</b>
          </label>
          <input
            id="discovery-boost"
            type="range"
            min={1}
            max={5}
            step={0.5}
            value={boostDraft ?? Number(settings.discovery_boost ?? 1)}
            onChange={(e) => setBoostDraft(Number(e.target.value))}
            onPointerUp={() => boostDraft !== null && save({ discovery_boost: boostDraft })}
            onKeyUp={() => boostDraft !== null && save({ discovery_boost: boostDraft })}
            onTouchEnd={() => boostDraft !== null && save({ discovery_boost: boostDraft })}
          />
          <span className="hint">
            How aggressively the feed reader adds new tickers. 1× = normal, 5× = five times the trending
            candidates, scans, and position slots the algorithm can bid on, with discovery cycles ~5× as
            frequent. Applies while automatic trading and Find stocks are on.
          </span>
        </div>
        <div className="slider-row">
          <label htmlFor="diversifier-boost">
            Stock diversifier: <b>{(diversifierDraft ?? Number(settings.diversifier_boost ?? 1)) <= 1 ? "OFF" : `${diversifierDraft ?? Number(settings.diversifier_boost ?? 1)}×`}</b>
          </label>
          <input
            id="diversifier-boost"
            type="range"
            min={1}
            max={5}
            step={0.5}
            value={diversifierDraft ?? Number(settings.diversifier_boost ?? 1)}
            onChange={(e) => setDiversifierDraft(Number(e.target.value))}
            onPointerUp={() => diversifierDraft !== null && save({ diversifier_boost: diversifierDraft })}
            onKeyUp={() => diversifierDraft !== null && save({ diversifier_boost: diversifierDraft })}
            onTouchEnd={() => diversifierDraft !== null && save({ diversifier_boost: diversifierDraft })}
          />
          <span className="hint">
            Aggressive diversification: grades every remaining trending stock by its day range (low to high
            over the day, plus the 5-minute span) and opens the widest-ranging ones -- stocks the normal
            sentiment gate would have skipped. They then trade under the exact same strategy rules as
            everything else. 1× = off.
          </span>
        </div>
        <div className="settings-grid">
          {NUMBER_SETTINGS.map(([key, label]) => (
            <label key={key} className="field">
              {label}
              <input
                type="number"
                step="any"
                value={draft[key] ?? String(settings[key])}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={() => draft[key] !== undefined && save({ [key]: Number(draft[key]) })}
              />
            </label>
          ))}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h3>Stocks</h3>
          {simSymbol && snapshot?.openSymbols.includes(simSymbol) && (
            <SimulationLab
              key={simSymbol}
              symbol={simSymbol}
              accountId={accountId}
              authedFetch={authedFetch}
              onError={onError}
              onArm={(d) => armSwing(simSymbol, d.buyPrice, d.sellPrice, d.dollars)}
              onMouseEnter={keepSimOpen}
              onClose={() => {
                setSimSymbol(null);
                setSimPinned(false);
              }}
              onPin={(s) => {
                setSimPinned(true);
                setSymbol(s);
                symbolAction("open-symbol", s);
              }}
            />
          )}
          {snapshot && (
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (symbol.trim()) symbolAction("open-symbol", symbol);
              }}
            >
              <input aria-label="Stock symbol" placeholder="Symbol, e.g. AAPL" value={symbol} onChange={(e) => setSymbol(e.target.value)} />
              <button type="submit" className="btn primary">
                Add stock
              </button>
            </form>
          )}
        </div>
        {!snapshot && <p className="hint">Press Start to add stocks and set your own buy and sell prices.</p>}
        {snapshot && snapshot.openSymbols.length === 0 && (
          <p className="hint">No stocks yet. Add one above, or turn on automatic trading and finding stocks.</p>
        )}
        {snapshot && snapshot.openSymbols.length > 0 && (
          <>
            <div className="scroll">
              <div className="stocks">
                <div className="stock-row head">
                  <span>Stock</span>
                  <span>Price</span>
                  <span>Day Low</span>
                  <span>Day High</span>
                  <span>Shares</span>
                  <span>Buy at ($)</span>
                  <span>Sell at ($)</span>
                  <span>Buy amount ($)</span>
                  <span />
                </div>
                {snapshot.openSymbols.map((s) => (
                  <SymbolRow
                    key={s}
                    symbol={s}
                    price={snapshot.lastPrices[s]}
                    dayLow={snapshot.symbols?.[s]?.dayLow}
                    dayHigh={snapshot.symbols?.[s]?.dayHigh}
                    shares={snapshot.positions[s]?.shares ?? 0}
                    closed={snapshot.closedMarkets.includes(s)}
                    override={snapshot.overrides[s]}
                    onSet={(prices) =>
                      run(async () => {
                        await authedFetch(`/api/accounts/${accountId}/override`, { method: "PUT", body: JSON.stringify({ symbol: s, ...prices }) });
                      })
                    }
                    onSell={() => symbolAction("sell", s)}
                    onRemove={() => symbolAction("close-symbol", s)}
                    onHover={hoverSim}
                  />
                ))}
              </div>
            </div>
            <p className="hint">
              Your own prices replace the automatic strategy for that stock, including its automatic exits, and repeat until you
              clear them. They work even with automatic trading off.
            </p>
          </>
        )}
      </section>
    </>
  );
}

type Prices = { buyPrice: number | null; sellPrice: number | null; dollars: number | null };

// Price, holding and the user's own buy/sell prices for one stock.
function SymbolRow({
  symbol,
  price,
  dayLow,
  dayHigh,
  shares,
  closed,
  override,
  onSet,
  onSell,
  onRemove,
  onHover,
}: {
  symbol: string;
  price: number | undefined;
  dayLow?: number;
  dayHigh?: number;
  shares: number;
  closed: boolean;
  override: AccountSnapshot["overrides"][string] | undefined;
  onSet: (prices: Prices) => void;
  onSell: () => void;
  onRemove: () => void;
  /** hovering the ticker opens the Simulation Lab preview */
  onHover?: (symbol: string | null) => void;
}) {
  const [buy, setBuy] = useState(String(override?.buy_price ?? ""));
  const [sell, setSell] = useState(String(override?.sell_price ?? ""));
  const [dollars, setDollars] = useState(String(override?.dollars || ""));
  const value = (v: string) => (v.trim() === "" ? null : Number(v));
  const field = (label: string, v: string, set: (v: string) => void) => (
    <input aria-label={`${symbol} ${label}`} type="number" step="any" min="0" placeholder="-" value={v} onChange={(e) => set(e.target.value)} />
  );

  return (
    <form
      className="stock-row"
      onSubmit={(e) => {
        e.preventDefault();
        onSet({ buyPrice: value(buy), sellPrice: value(sell), dollars: value(dollars) });
      }}
    >
      <strong className="stock-name" onMouseEnter={() => onHover?.(symbol)} onMouseLeave={() => onHover?.(null)}>
        {symbol}
        {override && <small className="up">your prices</small>}
        {closed && <small style={{ color: "var(--warn)" }}>market closed</small>}
      </strong>
      <span>{price === undefined ? "-" : `$${price.toFixed(2)}`}</span>
      <span>{!dayLow ? "-" : `$${dayLow.toFixed(2)}`}</span>
      <span>{!dayHigh ? "-" : `$${dayHigh.toFixed(2)}`}</span>
      <span>{shares}</span>
      {field("buy at", buy, setBuy)}
      {field("sell at", sell, setSell)}
      {field("buy amount", dollars, setDollars)}
      <span className="stock-actions">
        <button type="submit" className="btn primary">
          Set
        </button>
        <button
          type="button"
          className="btn"
          disabled={!override}
          onClick={() => {
            setBuy("");
            setSell("");
            setDollars("");
            onSet({ buyPrice: null, sellPrice: null, dollars: null });
          }}
        >
          Clear
        </button>
        <button type="button" className="btn danger" disabled={shares <= 0 || closed} onClick={onSell}>
          Sell now
        </button>
        <button type="button" className="btn quiet" disabled={shares > 0} aria-label={`Stop watching ${symbol}`} title={`Stop watching ${symbol}`} onClick={onRemove}>
          ✕
        </button>
      </span>
    </form>
  );
}

// Alpaca API keys (paper + live). They are sent once and never shown again.
function CredentialSection({
  title,
  hint,
  saved,
  isPaper,
  onSave,
  onRemove,
}: {
  title: string;
  hint?: string;
  saved: boolean;
  isPaper: boolean;
  onSave: (apiKey: string, apiSecret: string, isPaper: boolean) => Promise<void>;
  onRemove: (kind: "paper" | "live") => Promise<void>;
}) {
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const kind = isPaper ? "paper" : "live";

  return (
    <div className="cred-section">
      <div className="card-head">
        <div>
          <h3>{title}</h3>
          {hint && <p className="hint">{hint}</p>}
        </div>
        <span className={`pill ${saved ? "on" : ""}`}>{saved ? "saved" : "not set"}</span>
      </div>
      <form
        className="row"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave(apiKey.trim(), apiSecret.trim(), isPaper);
          setApiKey("");
          setApiSecret("");
        }}
      >
        <label className="field">
          API key
          <input type="password" autoComplete="off" required value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        </label>
        <label className="field">
          API secret
          <input type="password" autoComplete="off" required value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} />
        </label>
        <button type="submit" className={isPaper ? "btn primary" : "btn warn"}>
          Save
        </button>
        {saved && (
          <button type="button" className="btn danger" onClick={() => onRemove(kind)}>
            Remove
          </button>
        )}
      </form>
    </div>
  );
}

export function AlpacaKeys({ authedFetch, onError }: { authedFetch: AuthedFetch; onError: (message: string | null) => void }) {
  const [status, setStatus] = useState<{ hasPaper: boolean; hasLive: boolean } | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await authedFetch("/api/credentials/alpaca/status"));
    } catch (e) {
      onError((e as Error).message);
    }
  }, [authedFetch, onError]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function save(apiKey: string, apiSecret: string, isPaper: boolean) {
    try {
      onError(null);
      await authedFetch("/api/credentials/alpaca", {
        method: "PUT",
        body: JSON.stringify({ apiKey, apiSecret, isPaper }),
      });
      await refresh();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function remove(kind: "paper" | "live") {
    try {
      onError(null);
      await authedFetch(`/api/credentials/alpaca/${kind}`, { method: "DELETE" });
      await refresh();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  return (
    <section className="card">
      <CredentialSection
        title="Alpaca paper keys"
        hint="Used for Alpaca paper trading and live quote display."
        saved={status?.hasPaper === true}
        isPaper={true}
        onSave={save}
        onRemove={remove}
      />
      <hr className="cred-divider" />
      <CredentialSection
        title="Alpaca live keys (real money)"
        hint="Used when you click Go live on an Alpaca paper account or run an Alpaca live account."
        saved={status?.hasLive === true}
        isPaper={false}
        onSave={save}
        onRemove={remove}
      />
    </section>
  );
}
