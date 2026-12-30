import pg from "pg";
import { StrategySettings, defaultStrategySettings, newAccount } from "@cpptrader/shared";
import type { EngineState } from "@cpptrader/worker-pool";

export type StrategyVariant = "paper_mirror" | "live_mirror" | "yahoo_only";

export interface AccountRecord {
  id: string;
  userId: string;
  name: string;
  strategyVariant: StrategyVariant;
  cash: number;
  startingCash: number;
}

export interface PaperLeaderboardAccountRow {
  accountId: string;
  userId: string;
  email: string;
  accountName: string;
  strategyVariant: "paper_mirror" | "yahoo_only";
  cash: number;
  startingCash: number;
  latestEquity: number | null;
  latestRealizedPnl: number | null;
  savedState: EngineState | null;
}

export class AccountRepository {
  constructor(private pool: pg.Pool) {}

  async create(userId: string, name: string, variant: StrategyVariant, startingCash: number): Promise<AccountRecord> {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      name: string;
      strategy_variant: StrategyVariant;
      cash: number;
      starting_cash: number;
    }>(
      `INSERT INTO accounts (user_id, name, strategy_variant, cash, starting_cash)
       VALUES ($1, $2, $3, $4, $4)
       RETURNING id, user_id, name, strategy_variant, cash, starting_cash`,
      [userId, name, variant, startingCash]
    );
    const row = result.rows[0];
    const account: AccountRecord = {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      strategyVariant: row.strategy_variant,
      cash: row.cash,
      startingCash: row.starting_cash,
    };
    // Seed default strategy settings for this new account. The column
    // list is built FROM defaultStrategySettings()'s own keys so the
    // two can never drift apart again -- a hand-written column list
    // fell behind as settings were added (stop_loss_dollars,
    // hyper_trade) and the mismatched parameter count made every
    // account creation fail to seed its settings row silently (reads
    // then returned defaults and saves updated nothing).
    const defaults = defaultStrategySettings();
    const settingKeys = Object.keys(defaults) as Array<keyof StrategySettings>;
    const cols = ["account_id", ...settingKeys];
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
    await this.pool.query(
      `INSERT INTO strategy_settings (${cols.join(", ")}) VALUES (${placeholders})`,
      [account.id, ...settingKeys.map((k) => defaults[k])]
    );
    return account;
  }

  async listForUser(userId: string): Promise<AccountRecord[]> {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      name: string;
      strategy_variant: StrategyVariant;
      cash: number;
      starting_cash: number;
    }>("SELECT id, user_id, name, strategy_variant, cash, starting_cash FROM accounts WHERE user_id = $1", [userId]);
    return result.rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      name: row.name,
      strategyVariant: row.strategy_variant,
      cash: row.cash,
      startingCash: row.starting_cash,
    }));
  }

  // Persists one Profit Timeline sample -- called from the Scheduler's
  // onEquitySample callback (see accountRoutes.ts), at most once per
  // ~30s per account (the worker's own EQUITY_SAMPLE_INTERVAL_SEC),
  // matching the desktop app's UiApp::sampleEquity() cadence exactly.
  async insertEquitySample(accountId: string, ts: number, equity: number, realizedPnl: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO equity_history (account_id, ts, equity, realized_pnl) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, ts) DO NOTHING`,
      [accountId, ts, equity, realizedPnl]
    );
  }

  // The newest samples, oldest first. 3000 samples is about a day.
  async getEquityHistory(accountId: string, limit = 3000): Promise<Array<{ ts: number; equity: number; realizedPnl: number }>> {
    const result = await this.pool.query<{ ts: number; equity: number; realized_pnl: number }>(
      "SELECT ts, equity, realized_pnl FROM equity_history WHERE account_id = $1 ORDER BY ts DESC LIMIT $2",
      [accountId, limit]
    );
    return result.rows.map((r) => ({ ts: r.ts, equity: r.equity, realizedPnl: r.realized_pnl })).reverse();
  }

  async getById(accountId: string): Promise<AccountRecord | null> {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      name: string;
      strategy_variant: StrategyVariant;
      cash: number;
      starting_cash: number;
    }>("SELECT id, user_id, name, strategy_variant, cash, starting_cash FROM accounts WHERE id = $1", [accountId]);
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      strategyVariant: row.strategy_variant,
      cash: row.cash,
      startingCash: row.starting_cash,
    };
  }

  async getState(accountId: string): Promise<EngineState | null> {
    const result = await this.pool.query<{ state: EngineState }>("SELECT state FROM account_state WHERE account_id = $1", [
      accountId,
    ]);
    return result.rows[0]?.state ?? null;
  }

  async saveState(accountId: string, state: EngineState): Promise<void> {
    await this.pool.query(
      `INSERT INTO account_state (account_id, state) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET state = $2, updated_at = now()`,
      [accountId, JSON.stringify(state)]
    );
  }

  // DEPOSIT for a stopped account: adds cash and raises the P&L
  // baseline by the same amount (a deposit is not profit). The running
  // path goes through the worker instead (Scheduler.deposit).
  async deposit(accountId: string, amount: number): Promise<void> {
    await this.pool.query(
      "UPDATE accounts SET cash = cash + $2, starting_cash = starting_cash + $2 WHERE id = $1",
      [accountId, amount]
    );
  }

  // Removes the account and everything belonging to it (positions,
  // orders, equity history, settings, GA/risk state, saved state --
  // all FK ON DELETE CASCADE off accounts).
  async deleteAccount(accountId: string): Promise<void> {
    await this.pool.query("DELETE FROM accounts WHERE id = $1", [accountId]);
  }

  async updateSettings(accountId: string, patch: Partial<StrategySettings>): Promise<void> {
    // Column names come from the known settings only, never from the request.
    const columns = Object.keys(defaultStrategySettings()).filter((k) => k in patch) as Array<keyof StrategySettings>;
    if (columns.length === 0) return;
    await this.pool.query(
      `UPDATE strategy_settings SET ${columns.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE account_id = $1`,
      [accountId, ...columns.map((c) => patch[c])]
    );
  }

  async getSettings(accountId: string): Promise<StrategySettings> {
    // Seed-on-read: an account whose settings row is missing (created
    // before a settings column existed, or a failed seed INSERT) gets
    // defaults written now -- otherwise every UPDATE matches no rows
    // and every save silently vanishes while reads snap back to
    // defaults, which reads as 'settings won't change / toggles turn
    // themselves off'.
    const seed = await this.pool.query(
      `INSERT INTO strategy_settings (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING`,
      [accountId]
    );
    if (seed.rowCount && seed.rowCount > 0) {
      await this.pool.query(
        `UPDATE strategy_settings SET ${
          Object.entries(defaultStrategySettings())
            .filter(([k]) => k !== "enabled")
            .map(([k, v]) => `${k} = ${typeof v === "boolean" ? v : Number(v)}`)
            .join(", ")
        } WHERE account_id = $1`,
        [accountId]
      );
    }
    const result = await this.pool.query(
      `SELECT enabled, trade_dollars, take_profit_pct, max_positions, cooldown_sec, research_sec, auto_discover,
        discover_sec, discover_min_sentiment, discover_volatile_sec, discover_min_volatility_pct,
        discover_min_rise_pct, discovery_boost, diversifier_boost, swing_window_sec, aggressiveness, profit_lock_dollars, aged_profit_take_dollars,
        downtrend_sell_rise_pct, min_loss_exit_age_sec, panic_loss_pct, panic_loss_dollars, fast_drop_dollars,
        fast_drop_window_sec, trend_reversal_dollars, trend_reversal_pct, trend_reversal_arm_dollars, stop_loss_dollars,
        hyper_trade, cull_stock_loss_dollars
       FROM strategy_settings WHERE account_id = $1`,
      [accountId]
    );
    if (result.rows.length === 0) return defaultStrategySettings();
    return result.rows[0] as StrategySettings;
  }

  /**
   * Switches a paper_mirror account to live_mirror using the user's real Alpaca cash balance,
   * resetting funds/positions/orders/equity history while preserving strategy settings, GA state,
   * watched symbols, and manual price overrides.
   */
  async switchToLive(
    accountId: string,
    liveCash: number,
    savedState: EngineState | null
  ): Promise<{ account: AccountRecord; nextState: EngineState | null }> {
    let nextState: EngineState | null = null;
    if (savedState) {
      const resetTrades: EngineState["trades"] = {};
      for (const [symbol, trade] of Object.entries(savedState.trades ?? {})) {
        resetTrades[symbol] = {
          openTradeTs: null,
          openTradePeak: 0,
          lastTradeTs: trade.lastTradeTs,
          pnl: 0,
        };
      }
      nextState = {
        ...savedState,
        account: newAccount(savedState.account?.name ?? "default", liveCash),
        trades: resetTrades,
        pendingMirrors: [],
        mirrorWarning: null,
        risk: { todayPnl: 0, todayDayMarker: -1, killSwitchActive: false },
      };
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query<{
        id: string;
        user_id: string;
        name: string;
        strategy_variant: StrategyVariant;
        cash: number;
        starting_cash: number;
      }>(
        `UPDATE accounts
         SET strategy_variant = 'live_mirror', cash = $2, starting_cash = $2
         WHERE id = $1
         RETURNING id, user_id, name, strategy_variant, cash, starting_cash`,
        [accountId, liveCash]
      );
      if (updated.rows.length === 0) {
        throw new Error(`Account ${accountId} not found`);
      }
      await client.query("DELETE FROM equity_history WHERE account_id = $1", [accountId]);
      await client.query(
        "UPDATE risk_state SET today_pnl = 0, today_day_marker = -1, kill_switch_active = false WHERE account_id = $1",
        [accountId]
      );
      if (nextState) {
        await client.query(
          `INSERT INTO account_state (account_id, state) VALUES ($1, $2)
           ON CONFLICT (account_id) DO UPDATE SET state = $2, updated_at = now()`,
          [accountId, JSON.stringify(nextState)]
        );
      }
      await client.query("COMMIT");
      const row = updated.rows[0];
      return {
        account: {
          id: row.id,
          userId: row.user_id,
          name: row.name,
          strategyVariant: row.strategy_variant,
          cash: row.cash,
          startingCash: row.starting_cash,
        },
        nextState,
      };
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }

  /** Returns all paper-trading accounts joined with owner email and latest equity for the leaderboard. */
  async listPaperAccountsForLeaderboard(): Promise<PaperLeaderboardAccountRow[]> {
    const result = await this.pool.query<{
      account_id: string;
      user_id: string;
      email: string;
      account_name: string;
      strategy_variant: "paper_mirror" | "yahoo_only";
      cash: number;
      starting_cash: number;
      latest_equity: number | null;
      latest_realized_pnl: number | null;
      saved_state: EngineState | null;
    }>(
      `SELECT
         a.id AS account_id,
         a.user_id,
         u.email,
         a.name AS account_name,
         a.strategy_variant,
         a.cash,
         a.starting_cash,
         eh.equity AS latest_equity,
         eh.realized_pnl AS latest_realized_pnl,
         s.state AS saved_state
       FROM accounts a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN LATERAL (
         SELECT equity, realized_pnl
         FROM equity_history
         WHERE account_id = a.id
         ORDER BY ts DESC
         LIMIT 1
       ) eh ON true
       LEFT JOIN account_state s ON s.account_id = a.id
       WHERE a.strategy_variant IN ('paper_mirror', 'yahoo_only')`
    );
    return result.rows.map((r) => ({
      accountId: r.account_id,
      userId: r.user_id,
      email: r.email,
      accountName: r.account_name,
      strategyVariant: r.strategy_variant,
      cash: r.cash,
      startingCash: r.starting_cash,
      latestEquity: r.latest_equity,
      latestRealizedPnl: r.latest_realized_pnl,
      savedState: r.saved_state,
    }));
  }
}
