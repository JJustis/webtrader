import { useEffect, useState, useCallback } from "react";
import { LoginForm } from "./components/LoginForm";
import { Dashboard, Summary } from "./components/Dashboard";
import { AccountControls, AlpacaKeys } from "./components/AccountControls";
import { SymbolTab } from "./components/SymbolTab";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Leaderboard } from "./components/Leaderboard";
import { AccountSnapshot } from "./types";

const API_BASE = import.meta.env.VITE_API_BASE ?? window.location.pathname.replace(/\/[^/]*$/, "");
const TOKEN_KEY = "cpptrader_token";

interface AccountSummary {
  id: string;
  name: string;
  strategyVariant: "paper_mirror" | "live_mirror" | "yahoo_only";
  startingCash: number;
  isRunning: boolean;
}

export function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_KEY));
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<AccountSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "dashboard" or a stock symbol -- the web version of the desktop
  // client's wrapped tab row.
  const [activeTab, setActiveTab] = useState<string>("dashboard");
  const [newSymbol, setNewSymbol] = useState("");

  const authedFetch = useCallback(
    async (path: string, options: RequestInit = {}) => {
      const resp = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...options.headers },
      });
      if (resp.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        setToken(null);
        throw new Error("session expired, please log in again");
      }
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({ error: resp.statusText }));
        throw new Error(body.error ?? "request failed");
      }
      return resp.status === 204 ? undefined : resp.json();
    },
    [token]
  );

  const refreshAccounts = useCallback(async () => {
    if (!token) return;
    try {
      const list = await authedFetch("/api/accounts");
      setAccounts(list);
      if (!selectedId && list.length > 0) setSelectedId(list[0].id);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token, authedFetch, selectedId]);

  useEffect(() => {
    refreshAccounts();
  }, [refreshAccounts]);

  const selected = accounts.find((a) => a.id === selectedId);
  const selectedRunning = selected?.isRunning ?? false;
  const [panel, setPanel] = useState<"new" | "keys" | "leaderboard" | null>(null);
  const [allowLiveTrading, setAllowLiveTrading] = useState(false);
  const [goingLive, setGoingLive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    authedFetch("/api/accounts/capabilities")
      .then((cap) => setAllowLiveTrading(cap?.allowLiveTrading === true))
      .catch(() => {});
  }, [token, authedFetch]);

  // Never show one account's figures under another's name.
  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setActiveTab("dashboard");
  }, [selectedId, token]);

  // If the tab's stock was removed (or the account stopped), fall back
  // to the dashboard rather than rendering a dead tab.
  useEffect(() => {
    if (activeTab === "dashboard") return;
    if (!snapshot || !snapshot.openSymbols.includes(activeTab)) setActiveTab("dashboard");
  }, [activeTab, snapshot]);

  // Poll this account's snapshot every 3s while selected -- matches
  // the desktop app's remote-broker poll cadence (see UiApp.cpp's
  // pollRemoteBrokerInBackground()'s 3s interval for a remote broker).
  useEffect(() => {
    if (!token || !selectedId) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const result = await authedFetch(`/api/accounts/${selectedId}/snapshot`);
        if (cancelled) return;
        setSnapshot(result.snapshot);
        if (!result.running && selectedRunning) refreshAccounts();
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    };
    poll();
    const interval = setInterval(poll, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [token, selectedId, authedFetch, selectedRunning, refreshAccounts]);

  function handleAuthenticated(newToken: string) {
    localStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
  }

  async function createAccount(name: string, variant: AccountSummary["strategyVariant"], startingCash: number) {
    try {
      setError(null);
      const created = await authedFetch("/api/accounts", { method: "POST", body: JSON.stringify({ name, variant, startingCash }) });
      await refreshAccounts();
      setSelectedId(created.id);
      setPanel(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function startAccount(id: string) {
    try {
      await authedFetch(`/api/accounts/${id}/start`, { method: "POST" });
      await refreshAccounts();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function stopAccount(id: string) {
    try {
      await authedFetch(`/api/accounts/${id}/stop`, { method: "POST" });
      setSnapshot(null);
      await refreshAccounts();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function deposit(account: AccountSummary) {
    const input = window.prompt(
      `Deposit cash into "${account.name}"\n\nAmount to add (this raises the P&L baseline by the same amount, so a deposit is never counted as profit):`,
      "1000"
    );
    if (input === null) return;
    const amount = Number(input);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Deposit must be a positive number.");
      return;
    }
    try {
      await authedFetch(`/api/accounts/${account.id}/deposit`, { method: "POST", body: JSON.stringify({ amount }) });
      setNotice(`Deposited $${amount.toLocaleString("en-US")} into "${account.name}".`);
      await refreshAccounts();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function deleteAccount(account: AccountSummary) {
    const confirmed = window.confirm(
      `Delete account "${account.name}"?\n\nThis permanently removes the account and its entire history (positions, orders, profit timeline, settings). This cannot be undone.`
    );
    if (!confirmed) return;
    try {
      await authedFetch(`/api/accounts/${account.id}`, { method: "DELETE" });
      if (selectedId === account.id) {
        setSelectedId(null);
        setSnapshot(null);
      }
      await refreshAccounts();
      setNotice(`Deleted account "${account.name}".`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function goLive(account: AccountSummary) {
    const confirmed = window.confirm(
      `Switch "${account.name}" from Alpaca paper to LIVE real-money trading?\n\n` +
        `This will query your Alpaca live account cash balance and reset this account's funds and positions to that real balance while keeping your strategy settings and tuner intact.`
    );
    if (!confirmed) return;
    setGoingLive(true);
    setError(null);
    setNotice(null);
    try {
      const result = await authedFetch(`/api/accounts/${account.id}/go-live`, { method: "POST" });
      setSnapshot(null);
      await refreshAccounts();
      setNotice(
        `Switched "${account.name}" to Alpaca live (real money) with $${Number(result.liveCash).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} cash (${result.accountNumber}).`
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGoingLive(false);
    }
  }

  async function closeSymbol(symbol: string) {
    if (!selectedId) return;
    try {
      await authedFetch(`/api/accounts/${selectedId}/close-symbol`, {
        method: "POST",
        body: JSON.stringify({ symbol }),
      });
      if (activeTab === symbol) setActiveTab("dashboard");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function addSymbol() {
    if (!selectedId || !newSymbol.trim()) return;
    try {
      await authedFetch(`/api/accounts/${selectedId}/open-symbol`, {
        method: "POST",
        body: JSON.stringify({ symbol: newSymbol.trim().toUpperCase() }),
      });
      setNewSymbol("");
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function logOut() {
    localStorage.removeItem(TOKEN_KEY);
    setAccounts([]);
    setSelectedId(null);
    setPanel(null);
    setToken(null);
  }

  if (!token) {
    return <LoginForm onAuthenticated={handleAuthenticated} />;
  }

  const toggle = (name: "new" | "keys" | "leaderboard") => setPanel(panel === name ? null : name);

  return (
    <>
      <header className="topbar">
        <span className="brand">C++ Trader</span>
        {accounts.length > 0 && (
          <>
            <select aria-label="Account" value={selectedId ?? ""} onChange={(e) => setSelectedId(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {VARIANT_NAMES[a.strategyVariant]}
                </option>
              ))}
            </select>
            <span className={`pill ${selectedRunning ? "on" : ""}`}>{selectedRunning ? "● Running" : "Stopped"}</span>
            {selected &&
              (selectedRunning ? (
                <button className="btn danger" onClick={() => stopAccount(selected.id)}>
                  Stop
                </button>
              ) : (
                <button className="btn go" onClick={() => startAccount(selected.id)}>
                  Start
                </button>
              ))}
            {selected && selected.strategyVariant === "paper_mirror" && (
              <button className="btn" onClick={() => deposit(selected)}>
                Deposit
              </button>
            )}
            {selected && selected.strategyVariant === "paper_mirror" && (
              <button
                className="btn warn"
                disabled={goingLive}
                title="Query your Alpaca live balance and switch this account to real money while keeping your strategy"
                onClick={() => goLive(selected)}
              >
                {goingLive ? "Going live..." : "Go live"}
              </button>
            )}
            {selected && !selectedRunning && (
              <button
                className="btn danger"
                title="Permanently delete this account and its history"
                onClick={() => deleteAccount(selected)}
              >
                Delete
              </button>
            )}
          </>
        )}
        <span className="spacer" />
        <button className="btn" aria-expanded={panel === "new"} onClick={() => toggle("new")}>
          + New account
        </button>
        <button className="btn" aria-expanded={panel === "keys"} onClick={() => toggle("keys")}>
          Alpaca keys
        </button>
        <button className="btn" aria-expanded={panel === "leaderboard"} onClick={() => toggle("leaderboard")}>
          Leaderboard
        </button>
        <button className="btn quiet" onClick={logOut}>
          Log out
        </button>
      </header>

      <main className="page">
        {notice && (
          <div className="notice ok" role="status">
            {notice}
            <button className="btn quiet" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
        {error && (
          <div className="notice bad" role="alert">
            {error}
            <button className="btn quiet" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
        {(panel === "new" || accounts.length === 0) && <NewAccount allowLiveTrading={allowLiveTrading} onCreate={createAccount} />}
        {panel === "keys" && <AlpacaKeys authedFetch={authedFetch} onError={setError} />}
        {panel === "leaderboard" && <Leaderboard authedFetch={authedFetch} onError={setError} />}
        {selectedId && snapshot && (
          <div className="tabbar" role="tablist" aria-label="Account views">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "dashboard"}
              className={`tab ${activeTab === "dashboard" ? "active" : ""}`}
              onClick={() => setActiveTab("dashboard")}
            >
              Dashboard
            </button>
            {snapshot.openSymbols.map((s) => {
              const held = (snapshot.positions[s]?.shares ?? 0) > 0;
              return (
                <span key={s} className={`tab ${activeTab === s ? "active" : ""}`}>
                  <button type="button" role="tab" aria-selected={activeTab === s} onClick={() => setActiveTab(s)}>
                    {s}
                  </button>
                  <button
                    type="button"
                    className="tab-x"
                    disabled={held}
                    title={held ? `Cannot remove ${s} while holding shares` : `Stop watching ${s}`}
                    aria-label={`Stop watching ${s}`}
                    onClick={() => closeSymbol(s)}
                  >
                    ×
                  </button>
                </span>
              );
            })}
            <form
              className="tab-add"
              onSubmit={(e) => {
                e.preventDefault();
                addSymbol();
              }}
            >
              <input
                aria-label="Add stock symbol"
                placeholder="Add stock…"
                maxLength={10}
                value={newSymbol}
                onChange={(e) => setNewSymbol(e.target.value)}
              />
              <button type="submit" className="btn" disabled={!newSymbol.trim()}>
                +
              </button>
            </form>
          </div>
        )}
        {snapshot && activeTab !== "dashboard" && (
          <ErrorBoundary label={`Stock tab ${activeTab}`} key={`eb-${selectedId}:${activeTab}`}>
            <SymbolTab
              key={`${selectedId}:${activeTab}`}
              accountId={selectedId!}
              symbol={activeTab}
              snapshot={snapshot}
              authedFetch={authedFetch}
              onError={setError}
            />
          </ErrorBoundary>
        )}
        {(activeTab === "dashboard" || !snapshot) && (
          <>
            {snapshot && (
              <ErrorBoundary label="Account summary">
                <Summary snapshot={snapshot} startingCash={selected?.startingCash} />
              </ErrorBoundary>
            )}
            {selected && !selectedRunning && (
              <div className="card">
                <p className="hint">This account is stopped. Press Start to see its prices, positions and charts.</p>
              </div>
            )}
            {selectedId && (
              <ErrorBoundary label="Account controls">
                <AccountControls key={selectedId} accountId={selectedId} snapshot={snapshot} authedFetch={authedFetch} onError={setError} />
              </ErrorBoundary>
            )}
            {snapshot && (
              <ErrorBoundary label="Dashboard" key={`eb-dash-${selectedId}`}>
                <Dashboard
                  snapshot={snapshot}
                  onSelectSymbol={setActiveTab}
                  authedFetch={authedFetch}
                  onError={setError}
                  accountId={selectedId!}
                />
              </ErrorBoundary>
            )}
          </>
        )}
      </main>
    </>
  );
}

const VARIANT_NAMES: Record<AccountSummary["strategyVariant"], string> = {
  paper_mirror: "Alpaca paper",
  live_mirror: "Alpaca live",
  yahoo_only: "Simulation only",
};

function NewAccount({
  allowLiveTrading,
  onCreate,
}: {
  allowLiveTrading: boolean;
  onCreate: (name: string, variant: AccountSummary["strategyVariant"], startingCash: number) => void;
}) {
  const [name, setName] = useState("");
  const [variant, setVariant] = useState<AccountSummary["strategyVariant"]>("yahoo_only");
  const [startingCash, setStartingCash] = useState(10000);

  return (
    <section className="card">
      <div className="card-head">
        <h3>New account</h3>
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onCreate(name, variant, startingCash);
        }}
      >
        <label className="field">
          Name
          <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          Type
          <select value={variant} onChange={(e) => setVariant(e.target.value as AccountSummary["strategyVariant"])}>
            <option value="yahoo_only">Simulation only (trains the GA, no Alpaca)</option>
            <option value="paper_mirror">Copy to Alpaca paper (needs keys)</option>
            <option value="live_mirror" disabled={!allowLiveTrading}>
              {allowLiveTrading ? "Alpaca live (real money)" : "Alpaca live, real money (disabled)"}
            </option>
          </select>
        </label>
        <label className="field">
          Starting cash ($)
          <input type="number" min={100} value={startingCash} onChange={(e) => setStartingCash(Number(e.target.value))} />
        </label>
        <button type="submit" className="btn primary">
          Create account
        </button>
      </form>
    </section>
  );
}
