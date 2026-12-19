import { Router, Response } from "express";
import { AccountRepository } from "../db/accountRepository.js";
import { UserRepository } from "../db/userRepository.js";
import { requireAuth, AuthedRequest } from "../middleware/requireAuth.js";
import { asyncRoute } from "../middleware/errors.js";
import type { Scheduler } from "@cpptrader/worker-pool";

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

function maskTraderName(email: string): string {
  const local = (email.split("@")[0] ?? "trader").trim();
  if (local.length <= 2) return `${local[0] ?? "t"}***`;
  return `${local.slice(0, 2)}***`;
}

function computeEquity(
  cash: number,
  positions: Record<string, { shares: number; avgPrice?: number; avg_price?: number }>,
  lastPrices: Record<string, number>
): number {
  let total = cash;
  for (const [symbol, pos] of Object.entries(positions)) {
    const avg = pos.avgPrice ?? pos.avg_price ?? 0;
    const price = lastPrices[symbol] ?? avg;
    total += pos.shares * price;
  }
  return total;
}

/**
 * Ranks users by total profit across their paper-trading accounts
 * (`paper_mirror` and `yahoo_only`), excluding live real-money accounts.
 */
export function createLeaderboardRoutes(
  accounts: AccountRepository,
  scheduler: Scheduler,
  jwtSecret: string,
  users?: UserRepository
): Router {
  const router = Router();
  router.use(requireAuth(jwtSecret, users ? (id) => users.findById(id).then((u) => u !== null) : undefined));

  router.get(
    "/",
    asyncRoute<AuthedRequest>(async (req, res: Response) => {
      const rows = await accounts.listPaperAccountsForLeaderboard();
      const byUser = new Map<
        string,
        {
          email: string;
          paperAccounts: number;
          startingCash: number;
          equity: number;
          realizedPnl: number;
          topAccountName: string;
          topAccountProfit: number;
        }
      >();

      for (const row of rows) {
        const liveSnapshot = scheduler.isRunning(row.accountId) ? scheduler.getSnapshot(row.accountId) : null;
        let equity = row.cash;
        let realizedPnl = 0;

        if (liveSnapshot) {
          equity = computeEquity(liveSnapshot.cash, liveSnapshot.positions, liveSnapshot.lastPrices);
          realizedPnl = liveSnapshot.realizedPnl;
        } else if (row.latestEquity !== null) {
          equity = row.latestEquity;
          realizedPnl = row.latestRealizedPnl ?? 0;
        } else if (row.savedState?.account) {
          equity = computeEquity(
            row.savedState.account.cash,
            row.savedState.account.positions,
            row.savedState.lastPrices ?? {}
          );
          realizedPnl = row.savedState.account.realized_pnl ?? 0;
        }

        const accountProfit = equity - row.startingCash;
        const existing = byUser.get(row.userId);
        if (!existing) {
          byUser.set(row.userId, {
            email: row.email,
            paperAccounts: 1,
            startingCash: row.startingCash,
            equity,
            realizedPnl,
            topAccountName: row.accountName,
            topAccountProfit: accountProfit,
          });
        } else {
          existing.paperAccounts += 1;
          existing.startingCash += row.startingCash;
          existing.equity += equity;
          existing.realizedPnl += realizedPnl;
          if (accountProfit > existing.topAccountProfit) {
            existing.topAccountProfit = accountProfit;
            existing.topAccountName = row.accountName;
          }
        }
      }

      const unsorted = Array.from(byUser.entries()).map(([userId, agg]) => {
        const profit = agg.equity - agg.startingCash;
        const returnPct = agg.startingCash > 0 ? (profit / agg.startingCash) * 100 : 0;
        return {
          userId,
          traderName: maskTraderName(agg.email),
          isYou: userId === req.userId,
          paperAccounts: agg.paperAccounts,
          topAccountName: agg.topAccountName,
          startingCash: agg.startingCash,
          equity: agg.equity,
          realizedPnl: agg.realizedPnl,
          profit,
          returnPct,
        };
      });

      unsorted.sort((a, b) => b.profit - a.profit || b.returnPct - a.returnPct);

      const entries: LeaderboardEntry[] = unsorted.map(({ userId: _userId, ...rest }, idx) => ({
        rank: idx + 1,
        ...rest,
      }));

      res.json({ entries });
    })
  );

  return router;
}
