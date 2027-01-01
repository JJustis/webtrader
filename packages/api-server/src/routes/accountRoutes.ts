import { Router, Response } from "express";
import { validateSettingsPatch } from "@cpptrader/shared";
import { AlpacaAdapter } from "@cpptrader/broker-adapter";
import { AccountRecord, AccountRepository } from "../db/accountRepository.js";
import { CredentialRepository } from "../db/credentialRepository.js";
import { UserRepository } from "../db/userRepository.js";
import { requireAuth, AuthedRequest } from "../middleware/requireAuth.js";
import { asyncRoute } from "../middleware/errors.js";
import type { EngineState, Scheduler } from "@cpptrader/worker-pool";

export type LiveAccountFetcher = (creds: {
  apiKey: string;
  apiSecret: string;
}) => Promise<{ accountNumber: string; cash: number }>;

const defaultFetchLiveAccount: LiveAccountFetcher = async (creds) => {
  const adapter = new AlpacaAdapter({ apiKey: creds.apiKey, apiSecret: creds.apiSecret, isPaper: false });
  return adapter.fetchAccount();
};

const SYMBOL_PATTERN = /^[A-Z]{1,6}([.-][A-Z]{1,3})?$/;
const MIN_STARTING_CASH = 100;
const MAX_STARTING_CASH = 1_000_000_000;
const LIVE_DISABLED = "live trading is disabled on this server";

export function createAccountRoutes(
  accounts: AccountRepository,
  credentials: CredentialRepository,
  scheduler: Scheduler,
  jwtSecret: string,
  allowLiveTrading: boolean,
  fetchLiveAccount: LiveAccountFetcher = defaultFetchLiveAccount,
  users?: UserRepository
): { router: Router; flushWrites: () => Promise<void> } {
  const router = Router();
  router.use(requireAuth(jwtSecret, users ? (id) => users.findById(id).then((u) => u !== null) : undefined));

  // State writes for one account run one after another, newest last.
  const writes = new Map<string, Promise<void>>();
  const saveState = (accountId: string, state: EngineState): void => {
    const next = (writes.get(accountId) ?? Promise.resolve())
      .then(() => accounts.saveState(accountId, state))
      .catch((e) => console.error(`failed to save state for account ${accountId}:`, e));
    writes.set(accountId, next);
  };

  // Every /:id route goes through here, so one user can never touch another's account.
  const owned = (handler: (account: AccountRecord, req: AuthedRequest, res: Response) => Promise<unknown>) =>
    asyncRoute<AuthedRequest>(async (req, res) => {
      const account = await accounts.getById(req.params.id);
      if (!account || account.userId !== req.userId) return res.status(404).json({ error: "account not found" });
      return handler(account, req, res);
    });

  router.post(
    "/",
    asyncRoute<AuthedRequest>(async (req, res) => {
      const { name, variant, startingCash } = req.body ?? {};
      if (typeof name !== "string" || !name.trim() || name.trim().length > 60) {
        return res.status(400).json({ error: "name must be 1 to 60 characters" });
      }
      if (typeof startingCash !== "number" || !(startingCash >= MIN_STARTING_CASH && startingCash <= MAX_STARTING_CASH)) {
        return res.status(400).json({ error: `startingCash must be from ${MIN_STARTING_CASH} to ${MAX_STARTING_CASH}` });
      }
      if (variant !== "paper_mirror" && variant !== "live_mirror" && variant !== "yahoo_only") {
        return res.status(400).json({ error: "variant must be paper_mirror, live_mirror, or yahoo_only" });
      }
      if (variant === "live_mirror") {
        if (!allowLiveTrading) return res.status(403).json({ error: LIVE_DISABLED });
        if (!(await credentials.has(req.userId!, false))) {
          return res.status(400).json({ error: "live_mirror requires Alpaca LIVE credentials to be configured first" });
        }
      }
      res.status(201).json(await accounts.create(req.userId!, name.trim(), variant, startingCash));
    })
  );

  router.get(
    "/capabilities",
    (_req, res) => {
      res.json({ allowLiveTrading });
    }
  );

  router.get(
    "/",
    asyncRoute<AuthedRequest>(async (req, res) => {
      const list = await accounts.listForUser(req.userId!);
      res.json(list.map((a) => ({ ...a, isRunning: scheduler.isRunning(a.id) })));
    })
  );

  // Deposit: add cash to a running account (simulating a real funding
  // transfer). Works whether the account is running or stopped; when
  // running, the worker applies it and the new cash appears on the
  // next snapshot.
  router.post(
    "/:id/deposit",
    owned(async (account, req, res) => {
      const amount = req.body?.amount;
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > MAX_STARTING_CASH) {
        return res.status(400).json({ error: `amount must be a number from 0.01 to ${MAX_STARTING_CASH}` });
      }
      if (scheduler.isRunning(account.id)) {
        scheduler.deposit(account.id, amount);
        await writes.get(account.id);
        res.status(204).send();
      } else {
        await accounts.deposit(account.id, amount);
        res.status(204).send();
      }
    })
  );

  // Delete the account (removes joshuapaper-style test accounts from
  // the dropdown). Refuses while the account is running -- stop it
  // first, so no worker can write a stale state back after deletion.
  router.delete(
    "/:id",
    owned(async (account, _req, res) => {
      if (scheduler.isRunning(account.id)) {
        return res.status(409).json({ error: "stop the account before deleting it" });
      }
      await writes.get(account.id);
      await accounts.deleteAccount(account.id);
      res.status(204).send();
    })
  );

  router.post(
    "/:id/go-live",
    owned(async (account, req, res) => {
      if (!allowLiveTrading) return res.status(403).json({ error: LIVE_DISABLED });
      if (account.strategyVariant !== "paper_mirror") {
        return res.status(400).json({ error: "only Alpaca paper accounts can switch to live trading" });
      }
      const liveCreds = await credentials.get(req.userId!, false);
      if (!liveCreds) {
        return res.status(400).json({ error: "add your Alpaca live keys first (via Alpaca keys)" });
      }

      let liveAccount: { accountNumber: string; cash: number };
      try {
        liveAccount = await fetchLiveAccount({ apiKey: liveCreds.apiKey, apiSecret: liveCreds.apiSecret });
      } catch (e) {
        return res.status(502).json({ error: `could not query Alpaca live account: ${(e as Error).message}` });
      }
      if (!Number.isFinite(liveAccount.cash) || liveAccount.cash <= 0) {
        return res.status(400).json({ error: "your Alpaca live account has no positive cash balance available" });
      }

      const wasRunning = scheduler.isRunning(account.id);
      if (wasRunning) await scheduler.stopAccount(account.id);
      await writes.get(account.id);

      const savedState = await accounts.getState(account.id);
      const { account: updated, nextState } = await accounts.switchToLive(account.id, liveAccount.cash, savedState);

      if (wasRunning) {
        const settings = await accounts.getSettings(account.id);
        await scheduler.startAccount({
          accountId: updated.id,
          variant: updated.strategyVariant,
          startingCash: updated.startingCash,
          settings,
          mirrorCredentials: liveCreds,
          displayCredentials: liveCreds,
          manualOverrides: new Map(Object.entries(nextState?.overrides ?? {})),
          openSymbols: nextState?.openSymbols ?? [],
          savedState: nextState,
          onState: (state) => saveState(updated.id, state),
          onEquitySample: (sample) => {
            accounts.insertEquitySample(updated.id, sample.ts, sample.equity, sample.realizedPnl).catch((e) => {
              console.error(`failed to persist equity sample for account ${updated.id}:`, e);
            });
          },
        });
      }

      res.json({
        account: updated,
        isRunning: scheduler.isRunning(updated.id),
        liveCash: liveAccount.cash,
        accountNumber: liveAccount.accountNumber,
      });
    })
  );

  router.post(
    "/:id/start",
    owned(async (account, req, res) => {
      if (account.strategyVariant === "live_mirror" && !allowLiveTrading) {
        return res.status(403).json({ error: LIVE_DISABLED });
      }
      const mirrorCredentials =
        account.strategyVariant === "yahoo_only"
          ? null
          : await credentials.get(req.userId!, account.strategyVariant === "paper_mirror");
      if (account.strategyVariant !== "yahoo_only" && !mirrorCredentials) {
        return res.status(400).json({ error: "add the matching Alpaca keys before starting this account" });
      }
      // Used only for the "Alpaca Live" comparison column.
      const displayCredentials =
        mirrorCredentials ?? (await credentials.get(req.userId!, true)) ?? (await credentials.get(req.userId!, false));

      await writes.get(account.id);
      const settings = await accounts.getSettings(account.id);
      const savedState = await accounts.getState(account.id);
      // Checked after the last await, so two quick clicks cannot both start it.
      if (scheduler.isRunning(account.id)) return res.status(409).json({ error: "account is already running" });

      await scheduler.startAccount({
        accountId: account.id,
        variant: account.strategyVariant,
        startingCash: account.startingCash,
        settings,
        mirrorCredentials,
        displayCredentials,
        manualOverrides: new Map(),
        openSymbols: [],
        savedState,
        onState: (state) => saveState(account.id, state),
        onEquitySample: (sample) => {
          accounts.insertEquitySample(account.id, sample.ts, sample.equity, sample.realizedPnl).catch((e) => {
            console.error(`failed to persist equity sample for account ${account.id}:`, e);
          });
        },
      });
      res.status(204).send();
    })
  );

  router.post(
    "/:id/stop",
    owned(async (account, _req, res) => {
      await scheduler.stopAccount(account.id);
      await writes.get(account.id);
      res.status(204).send();
    })
  );

  router.get(
    "/:id/settings",
    owned(async (account, _req, res) => {
      res.json(await accounts.getSettings(account.id));
    })
  );

  router.put(
    "/:id/settings",
    owned(async (account, req, res) => {
      const problem = validateSettingsPatch(req.body);
      if (problem) return res.status(400).json({ error: problem });
      await accounts.updateSettings(account.id, req.body);
      const settings = await accounts.getSettings(account.id);
      scheduler.updateSettings(account.id, settings);
      res.json(settings);
    })
  );

  router.get(
    "/:id/snapshot",
    owned(async (account, _req, res) => {
      const snapshot = scheduler.getSnapshot(account.id);
      if (!scheduler.isRunning(account.id) || !snapshot) return res.json({ running: false, snapshot: null });
      res.json({
        running: true,
        snapshot: {
          accountId: account.id,
          name: account.name,
          strategyVariant: account.strategyVariant,
          ...snapshot,
          equityHistory: await accounts.getEquityHistory(account.id),
          logs: scheduler.getLogs(account.id),
        },
      });
    })
  );

  for (const action of ["open-symbol", "close-symbol", "sell"] as const) {
    router.post(
      `/:id/${action}`,
      owned(async (account, req, res) => {
        const raw = req.body?.symbol;
        const symbol = typeof raw === "string" ? raw.trim().toUpperCase() : "";
        if (!SYMBOL_PATTERN.test(symbol)) return res.status(400).json({ error: "enter a stock symbol such as AAPL" });
        if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
        if (action === "open-symbol") scheduler.openSymbol(account.id, symbol);
        else if (action === "close-symbol") scheduler.closeSymbol(account.id, symbol);
        else scheduler.sellNow(account.id, symbol);
        res.status(204).send();
      })
    );
  }

  // The user's own buy/sell prices for one symbol. Both empty clears them.
  router.put(
    "/:id/override",
    owned(async (account, req, res) => {
      const raw = req.body?.symbol;
      const symbol = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (!SYMBOL_PATTERN.test(symbol)) return res.status(400).json({ error: "enter a stock symbol such as AAPL" });
      const { buyPrice = null, sellPrice = null, dollars = null } = req.body;
      const isPrice = (v: unknown) => v === null || (typeof v === "number" && v > 0 && v <= 1_000_000);
      if (!isPrice(buyPrice) || !isPrice(sellPrice)) {
        return res.status(400).json({ error: "prices must be above 0" });
      }
      if (buyPrice !== null && !(typeof dollars === "number" && dollars >= buyPrice && dollars <= MAX_STARTING_CASH)) {
        return res.status(400).json({ error: "to buy, give a dollar amount that covers at least one share" });
      }
      if (buyPrice !== null && sellPrice !== null && sellPrice <= buyPrice) {
        return res.status(400).json({ error: "the sell price must be above the buy price" });
      }
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      scheduler.setOverride(
        account.id,
        symbol,
        buyPrice === null && sellPrice === null
          ? null
          : { buy_price: buyPrice ?? undefined, sell_price: sellPrice ?? undefined, dollars: buyPrice === null ? 0 : dollars }
      );
      res.status(204).send();
    })
  );

  // Lazy per-symbol history/news for the stock tabs.
  router.get(
    "/:id/market/:symbol/:kind",
    owned(async (account, req, res) => {
      const symbol = req.params.symbol.toUpperCase();
      const kind = req.params.kind;
      if (!SYMBOL_PATTERN.test(symbol)) return res.status(400).json({ error: "invalid symbol" });
      if (kind !== "1d" && kind !== "1w" && kind !== "20w" && kind !== "1y" && kind !== "all" && kind !== "news") {
        return res.status(400).json({ error: "kind must be 1d, 1w, 20w, 1y, all, or news" });
      }
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      try {
        res.json(await scheduler.requestMarketDetail(account.id, symbol, kind));
      } catch (e) {
        res.status(502).json({ error: (e as Error).message });
      }
    })
  );

  // Swing-backtest simulation for the Simulation Lab: the ideal buy/
  // sell points of the previous trends and the maximum profit the
  // window could have produced.
  router.get(
    "/:id/backtest/:symbol",
    owned(async (account, req, res) => {
      const symbol = req.params.symbol.toUpperCase();
      const kind = req.query.kind === "20w" ? "20w" : req.query.kind === "24h" ? "24h" : "1w";
      if (!SYMBOL_PATTERN.test(symbol)) return res.status(400).json({ error: "invalid symbol" });
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      try {
        const data = await scheduler.requestBacktest(account.id, symbol, kind);
        if (!data.ok) return res.status(502).json({ error: data.error ?? "backtest failed" });
        res.json({
          symbol,
          kind,
          maxProfit: data.maxProfit ?? 0,
          maxProfitPct: data.maxProfitPct ?? 0,
          legs: data.legs ?? [],
          bars: data.bars ?? [],
          swingAvg: data.swingAvg ?? null,
        });
      } catch (e) {
        res.status(502).json({ error: (e as Error).message });
      }
    })
  );

  // Manual limit order from a stock tab.
  router.post(
    "/:id/order",
    owned(async (account, req, res) => {
      const raw = req.body?.symbol;
      const symbol = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (!SYMBOL_PATTERN.test(symbol)) return res.status(400).json({ error: "enter a stock symbol such as AAPL" });
      const { side, shares, limitPrice } = req.body ?? {};
      if (side !== "BUY" && side !== "SELL") return res.status(400).json({ error: "side must be BUY or SELL" });
      if (!Number.isInteger(shares) || shares < 1 || shares > 100_000) {
        return res.status(400).json({ error: "shares must be a whole number from 1 to 100000" });
      }
      if (typeof limitPrice !== "number" || !(limitPrice > 0) || limitPrice > 1_000_000) {
        return res.status(400).json({ error: "limit price must be above 0" });
      }
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      scheduler.submitOrder(account.id, symbol, side, shares, limitPrice);
      res.status(204).send();
    })
  );

  // The panic button: cancel ALL orders, sell ALL positions at market,
  // clear the user's prices, and turn automatic trading off for this
  // account. The frontend asks for confirmation before calling this.
  router.post(
    "/:id/panic-close",
    owned(async (account, _req, res) => {
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      scheduler.panicClose(account.id);
      res.status(204).send();
    })
  );

  // The Refresh cull list button: clear the badie ledger and cull
  // memory (same as the daily reset) and force a fresh discovery sweep
  // on the next tick, so the watchlist repopulates immediately.
  router.post(
    "/:id/refresh-cull-list",
    owned(async (account, _req, res) => {
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      scheduler.refreshCullList(account.id);
      res.status(204).send();
    })
  );

  router.post(
    "/:id/reset-tuner",
    owned(async (account, _req, res) => {
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      scheduler.resetTuner(account.id);
      res.status(204).send();
    })
  );

  // GA training mode toggle (Start training): the autotrader replays
  // the previous trading days' full data as spike-down buys and
  // spike-up sells and evolves its GA on every replayed day.
  router.post(
    "/:id/training",
    owned(async (account, req, res) => {
      if (!scheduler.isRunning(account.id)) return res.status(409).json({ error: "start the account first" });
      const enabled = req.body?.enabled === true;
      try {
        scheduler.setTraining(account.id, enabled);
      } catch (e) {
        return res.status(502).json({ error: (e as Error).message });
      }
      res.status(204).send();
    })
  );

  return { router, flushWrites: async () => void (await Promise.all(writes.values())) };
}
