import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import pg from "pg";
import { createApp } from "./app.js";

interface FakeAccount {
  id: string;
  user_id: string;
  name: string;
  strategy_variant: "paper_mirror" | "live_mirror" | "yahoo_only";
  cash: number;
  starting_cash: number;
}

class FeatureFakePool {
  users: Array<{ id: string; email: string; password_hash: string; created_at: Date }> = [];
  credentials: Array<{ user_id: string; is_paper: boolean; api_key_encrypted: string; api_secret_encrypted: string }> =
    [];
  accounts: FakeAccount[] = [];
  equityHistory: Array<{ account_id: string; ts: number; equity: number; realized_pnl: number }> = [];
  accountStates = new Map<string, unknown>();
  riskStates = new Map<string, { today_pnl: number; today_day_marker: number; kill_switch_active: boolean }>();
  private nextId = 1;

  async connect() {
    return {
      query: (sql: string, params: unknown[] = []) => this.query(sql, params),
      release: () => {},
    };
  }

  async query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> {
    const s = sql.replace(/\s+/g, " ").trim();

    if (s === "BEGIN" || s === "COMMIT" || s === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (s.startsWith("INSERT INTO users")) {
      const [email, password_hash] = params as [string, string];
      const row = { id: `user-${this.nextId++}`, email, password_hash, created_at: new Date() };
      this.users.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (s.startsWith("SELECT id, email, password_hash, created_at FROM users WHERE email")) {
      const [email] = params as [string];
      const row = this.users.find((u) => u.email === email);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("SELECT id, email, password_hash, created_at FROM users WHERE id")) {
      const [id] = params as [string];
      const row = this.users.find((u) => u.id === id);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("INSERT INTO alpaca_credentials")) {
      const [user_id, is_paper, api_key_encrypted, api_secret_encrypted] = params as [string, boolean, string, string];
      const idx = this.credentials.findIndex((c) => c.user_id === user_id && c.is_paper === is_paper);
      const row = { user_id, is_paper, api_key_encrypted, api_secret_encrypted };
      if (idx >= 0) this.credentials[idx] = row;
      else this.credentials.push(row);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("SELECT api_key_encrypted, api_secret_encrypted FROM alpaca_credentials")) {
      const [user_id, is_paper] = params as [string, boolean];
      const row = this.credentials.find((c) => c.user_id === user_id && c.is_paper === is_paper);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("SELECT 1 FROM alpaca_credentials")) {
      const [user_id, is_paper] = params as [string, boolean];
      const found = this.credentials.some((c) => c.user_id === user_id && c.is_paper === is_paper);
      return { rows: found ? [{}] : [], rowCount: found ? 1 : 0 };
    }
    if (s.startsWith("INSERT INTO accounts")) {
      const [user_id, name, strategy_variant, cash] = params as [
        string,
        string,
        FakeAccount["strategy_variant"],
        number,
      ];
      const row: FakeAccount = {
        id: `acct-${this.nextId++}`,
        user_id,
        name,
        strategy_variant,
        cash,
        starting_cash: cash,
      };
      this.accounts.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (s.startsWith("INSERT INTO strategy_settings")) {
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("SELECT id, user_id, name, strategy_variant, cash, starting_cash FROM accounts WHERE user_id")) {
      const [user_id] = params as [string];
      const rows = this.accounts.filter((a) => a.user_id === user_id);
      return { rows, rowCount: rows.length };
    }
    if (s.startsWith("SELECT id, user_id, name, strategy_variant, cash, starting_cash FROM accounts WHERE id")) {
      const [id] = params as [string];
      const row = this.accounts.find((a) => a.id === id);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("SELECT state FROM account_state WHERE account_id")) {
      const [id] = params as [string];
      const state = this.accountStates.get(id);
      return { rows: state ? [{ state }] : [], rowCount: state ? 1 : 0 };
    }
    if (s.startsWith("INSERT INTO account_state")) {
      const [id, json] = params as [string, string];
      this.accountStates.set(id, JSON.parse(json));
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("UPDATE accounts SET strategy_variant = 'live_mirror'")) {
      const [id, liveCash] = params as [string, number];
      const acct = this.accounts.find((a) => a.id === id);
      if (!acct) return { rows: [], rowCount: 0 };
      acct.strategy_variant = "live_mirror";
      acct.cash = liveCash;
      acct.starting_cash = liveCash;
      return { rows: [acct], rowCount: 1 };
    }
    if (s.startsWith("DELETE FROM equity_history WHERE account_id")) {
      const [id] = params as [string];
      this.equityHistory = this.equityHistory.filter((e) => e.account_id !== id);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("UPDATE risk_state SET today_pnl = 0")) {
      const [id] = params as [string];
      this.riskStates.set(id, { today_pnl: 0, today_day_marker: -1, kill_switch_active: false });
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("FROM accounts a JOIN users u ON u.id = a.user_id")) {
      const rows = this.accounts
        .filter((a) => a.strategy_variant === "paper_mirror" || a.strategy_variant === "yahoo_only")
        .map((a) => {
          const user = this.users.find((u) => u.id === a.user_id)!;
          const samples = this.equityHistory
            .filter((e) => e.account_id === a.id)
            .sort((x, y) => y.ts - x.ts);
          const latest = samples[0] ?? null;
          return {
            account_id: a.id,
            user_id: a.user_id,
            email: user.email,
            account_name: a.name,
            strategy_variant: a.strategy_variant,
            cash: a.cash,
            starting_cash: a.starting_cash,
            latest_equity: latest ? latest.equity : null,
            latest_realized_pnl: latest ? latest.realized_pnl : null,
            saved_state: this.accountStates.get(a.id) ?? null,
          };
        });
      return { rows, rowCount: rows.length };
    }
    throw new Error(`FeatureFakePool: unhandled query: ${s}`);
  }
}

describe("go-live and leaderboard routes", () => {
  let pool: FeatureFakePool;
  let liveBalance = 2450.75;

  beforeEach(() => {
    pool = new FeatureFakePool();
    liveBalance = 2450.75;
  });

  function makeApp(allowLiveTrading = true) {
    return createApp(pool as unknown as pg.Pool, {
      jwtSecret: "test-secret",
      masterEncryptionKey: "test-master-encryption-key-long-enough",
      workerScriptPath: "/nonexistent/accountWorker.js",
      allowLiveTrading,
      fetchLiveAccount: async () => ({ accountNumber: "LIVE-999", cash: liveBalance }),
    });
  }

  it("reports allowLiveTrading capability", async () => {
    const app = makeApp(true);
    const reg = await request(app).post("/api/auth/register").send({ email: "cap@example.com", password: "password123" });
    const res = await request(app).get("/api/accounts/capabilities").set("Authorization", `Bearer ${reg.body.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ allowLiveTrading: true });
  });

  it("switches a paper_mirror account to live_mirror using Alpaca cash while keeping strategy state", async () => {
    const app = makeApp(true);
    const reg = await request(app).post("/api/auth/register").send({ email: "live@example.com", password: "password123" });
    const token = reg.body.token;

    const created = await request(app)
      .post("/api/accounts")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "My Paper Bot", variant: "paper_mirror", startingCash: 10000 });
    expect(created.status).toBe(201);
    const accountId = created.body.id;

    // Seed saved state with GA tuner, openSymbols, overrides, and paper positions.
    pool.accountStates.set(accountId, {
      account: {
        name: "My Paper Bot",
        cash: 8500,
        starting_cash: 10000,
        positions: { AAPL: { shares: 10, avg_price: 150 } },
        orders: [{ id: "o1", symbol: "AAPL" }],
        alerts: [],
        realized_pnl: 320,
        total_bought: 1500,
        total_sold: 0,
        total_fills: 1,
      },
      openSymbols: ["AAPL", "NVDA"],
      trades: { AAPL: { openTradeTs: 1000, openTradePeak: 160, lastTradeTs: 900, pnl: 50 } },
      lastPrices: { AAPL: 155 },
      risk: { todayPnl: -25, todayDayMarker: 10, killSwitchActive: false },
      tuner: { generation: 7, population: [], trainFitness: [], validationFitness: [], tradeCount: 12, bestIdx: 2, tradesSinceEvolve: 1 },
      pendingMirrors: [{ id: "m1", symbol: "AAPL", side: "BUY", shares: 10 }],
      mirrorWarning: "old paper warning",
      overrides: { NVDA: { buy_price: 120, sell_price: 135, dollars: 500 } },
    });
    pool.equityHistory.push({ account_id: accountId, ts: 1000, equity: 10320, realized_pnl: 320 });

    // Fails before live keys are saved
    const noKeys = await request(app)
      .post(`/api/accounts/${accountId}/go-live`)
      .set("Authorization", `Bearer ${token}`);
    expect(noKeys.status).toBe(400);

    // Save live keys
    await request(app)
      .put("/api/credentials/alpaca")
      .set("Authorization", `Bearer ${token}`)
      .send({ apiKey: "LIVEKEY", apiSecret: "LIVESECRET", isPaper: false });

    // Zero cash on Alpaca is rejected
    liveBalance = 0;
    const noCash = await request(app)
      .post(`/api/accounts/${accountId}/go-live`)
      .set("Authorization", `Bearer ${token}`);
    expect(noCash.status).toBe(400);

    // Real cash switches variant & resets funds while keeping GA/symbols/overrides
    liveBalance = 2450.75;
    const goLive = await request(app)
      .post(`/api/accounts/${accountId}/go-live`)
      .set("Authorization", `Bearer ${token}`);
    expect(goLive.status).toBe(200);
    expect(goLive.body.liveCash).toBe(2450.75);
    expect(goLive.body.accountNumber).toBe("LIVE-999");
    expect(goLive.body.account.strategyVariant).toBe("live_mirror");
    expect(goLive.body.account.startingCash).toBe(2450.75);
    expect(pool.equityHistory.length).toBe(0);

    const saved = pool.accountStates.get(accountId) as Record<string, any>;
    expect(saved.account.cash).toBe(2450.75);
    expect(saved.account.positions).toEqual({});
    expect(saved.account.orders).toEqual([]);
    expect(saved.openSymbols).toEqual(["AAPL", "NVDA"]);
    expect(saved.tuner.generation).toBe(7);
    expect(saved.overrides).toEqual({ NVDA: { buy_price: 120, sell_price: 135, dollars: 500 } });
  });

  it("ranks users by paper-trading profit and excludes live_mirror accounts", async () => {
    const app = makeApp(true);
    const alice = await request(app).post("/api/auth/register").send({ email: "alice@example.com", password: "password123" });
    const bob = await request(app).post("/api/auth/register").send({ email: "bob@example.com", password: "password123" });

    const alicePaper = await request(app)
      .post("/api/accounts")
      .set("Authorization", `Bearer ${alice.body.token}`)
      .send({ name: "Alice Sim", variant: "yahoo_only", startingCash: 10000 });
    const bobPaper = await request(app)
      .post("/api/accounts")
      .set("Authorization", `Bearer ${bob.body.token}`)
      .send({ name: "Bob Paper", variant: "paper_mirror", startingCash: 10000 });

    // Give Bob a live_mirror account with huge profit that MUST be excluded
    await request(app)
      .put("/api/credentials/alpaca")
      .set("Authorization", `Bearer ${bob.body.token}`)
      .send({ apiKey: "LK", apiSecret: "LS", isPaper: false });
    const bobLive = await request(app)
      .post("/api/accounts")
      .set("Authorization", `Bearer ${bob.body.token}`)
      .send({ name: "Bob Live", variant: "live_mirror", startingCash: 5000 });

    pool.equityHistory.push({ account_id: alicePaper.body.id, ts: 100, equity: 11250, realized_pnl: 900 });
    pool.equityHistory.push({ account_id: bobPaper.body.id, ts: 100, equity: 10400, realized_pnl: 400 });
    pool.equityHistory.push({ account_id: bobLive.body.id, ts: 100, equity: 99999, realized_pnl: 94999 });

    const res = await request(app).get("/api/leaderboard").set("Authorization", `Bearer ${bob.body.token}`);
    expect(res.status).toBe(200);
    expect(res.body.entries).toHaveLength(2);
    expect(res.body.entries[0]).toMatchObject({
      rank: 1,
      traderName: "al***",
      isYou: false,
      profit: 1250,
      topAccountName: "Alice Sim",
    });
    expect(res.body.entries[1]).toMatchObject({
      rank: 2,
      traderName: "bo***",
      isYou: true,
      profit: 400,
      topAccountName: "Bob Paper",
    });
  });
});
