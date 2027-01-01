import { Account, Bar, ManualOverrideEntry, NewsItem, Order, OrderSide, StrategySettings } from "@cpptrader/shared";
import {
  AccountRiskManager,
  AccountRiskState,
  DiscoveryDeps,
  EvaluateDeps,
  GeneticTuner,
  GeneticTunerState,
  LocalBroker,
  MarketDataPort,
  SymbolState,
  cachedSwingSnapshot,
  evaluate,
  handleManualOverride,
  maybeDiscover,
  maybeDiscoverVolatile,
  maybeDiversify,
  maybeRefreshWeeklyTrend,
  newSymbolState,
  replayDayTrades,
  scoreHeadlines,
  CULL_DEEP_DROP_PCT,
  CULL_EVERY_SEC,
  CULL_MAX_PER_CYCLE,
  CULL_MIN_WATCHLIST,
  type CullCandidate,
  type ReplayResult,
} from "@cpptrader/strategy-engine";
import { AlpacaAdapter, AlpacaNoSharesError } from "@cpptrader/broker-adapter";
import {
  levelRepeatBonus,
  levelRepeatStats,
  idealSwingTrades,
  simulateSwingLegs,
  swingAverageStats,
  trendSentimentScore,
  MARKET_OPEN_WAIT_SEC,
  SPIKE_RECENT_WINDOW_SEC,
  type SwingAverageStats,
} from "@cpptrader/strategy-engine";
import type { BacktestLeg } from "./protocol.js";
import type { MarketDetailKind, SymbolViewMessage } from "./protocol.js";

export type StrategyVariant = "paper_mirror" | "live_mirror" | "yahoo_only";

// A quote whose last real trade is older than this means the market is
// closed (or the symbol is not trading): no orders are placed or filled.
export const MARKET_CLOSED_AFTER_SEC = 180;
// Culling waits for ONE HOUR of no prints (not the 3-minute trading
// halt): a stock that has not traded for an hour is dead weight; a
// stock quiet for a few minutes is just paused (premarket, halt).
export const CULL_MARKET_CLOSED_SEC = 3600;
// Watchlist cap. Hundreds are supportible because the worker ticks
// money-on-the-line symbols every cycle and rotates the rest (see
// accountWorker's tick case) -- watching a symbol costs almost nothing
// between its rotated refreshes.
export const MAX_WATCHED_SYMBOLS = 1000;

interface PendingMirror {
  id: string;
  symbol: string;
  side: OrderSide;
  shares: number;
}

// A mirror submission that hit AlpacaNoSharesError -- Alpaca could not
// see the shares yet (the mirrored BUY was still filling). Queued for
// automatic retry with backoff instead of flagging the mirror broken,
// so this transient race never pauses trading on its own.
interface MirrorRetry {
  symbol: string;
  side: OrderSide;
  shares: number;
  firstAttemptTs: number; // ms, Date.now() clock
  lastAttemptTs: number;
  attempts: number;
}

// Everything needed to resume an account after a restart. Plain JSON.
export interface EngineState {
  account: Account;
  openSymbols: string[];
  trades: Record<string, { openTradeTs: number | null; openTradePeak: number; lastTradeTs: number; lastExitPrice?: number; pnl: number }>;
  lastPrices: Record<string, number>;
  risk: AccountRiskState;
  tuner: GeneticTunerState;
  pendingMirrors: PendingMirror[];
  mirrorWarning: string | null;
  mirrorRetries?: MirrorRetry[]; // optional so older saved states load as-is
  // Symbols the user added by hand ("Add stock") -- they outrank
  // discovery picks when the watchlist is full.
  userSymbols?: string[];
  overrides?: Record<string, ManualOverrideEntry>; // the user's own prices per symbol
  training?: boolean; // GA training mode (Start training toggle)
  /** Lifetime realized P&L per ticker from closed trades (the badie
   *  ledger) -- survives restarts so a money-loser stays banned. */
  lifetimePnl?: Record<string, number>;
  /** Tickers Alpaca rejected as nonexistent -- survives restarts. */
  untradeableSymbols?: string[];
  /** Day (UTC) the daily reset last ran -- drives the daily cull reset. */
  cullResetDay?: number;
}

export interface AccountEngineConfig {
  variant: StrategyVariant;
  startingCash: number;
  settings: StrategySettings;
  market: MarketDataPort;
  // Only set for paper_mirror/live_mirror. null means nothing is mirrored.
  mirrorAdapter: AlpacaAdapter | null;
  // Read-only quote source for the "Alpaca Live" display column.
  displayQuoteAdapter: AlpacaAdapter | null;
  manualOverrides: Map<string, ManualOverrideEntry>;
  savedState?: EngineState | null;
  log: (msg: string) => void;
}

// One instance per account, running inside that account's worker thread.
// Owns the local broker, tuner, risk manager and per-symbol state.
export class AccountEngine {
  readonly broker: LocalBroker;
  readonly tuner = new GeneticTuner();
  readonly risk = new AccountRiskManager();
  private symbolStates = new Map<string, SymbolState>();
  private openSymbols = new Set<string>();
  private processStartTs = Date.now() / 1000;
  private alpacaLiveQuotes = new Map<string, number>();
  private alpacaQuoteRefreshTs = new Map<string, number>(); // per-symbol throttle for the display-only Alpaca quote
  private lastPrices = new Map<string, number>();
  private lastQuotes = new Map<string, { price: number; change: number; pct: number; dayLow: number; dayHigh: number; fetchedAt: number; marketTs: number }>();
  private closedMarkets = new Set<string>();
  /** When each watched symbol was opened -- gives discovery picks a
   *  grace hour before the inactivity cull may touch them. */
  private openedTs = new Map<string, number>();
  /** Tickers Alpaca rejected as nonexistent (FX pairs etc.) -- never mirrored, never locally traded. */
  private untradeableSymbols = new Set<string>();
  private tradePnl = new Map<string, number>(); // realized P&L of the position currently open
  /** Lifetime realized P&L per ticker (closed trades only). A ticker that has cost the account $15+ total is culled -- a badie gets no re-trades. */
  private lifetimePnl = new Map<string, number>();
  private pendingMirrors: PendingMirror[] = [];
  private mirrorRetries: MirrorRetry[] = [];
  private inFlightMirrors = new Set<Promise<void>>();
  private mirrorWarningText: string | null = null;
  // How long a queued mirror retry keeps trying before declaring the
  // mirror genuinely broken (which pauses buys until trading is
  // toggled off and on).
  private static readonly MIRROR_RETRY_GIVE_UP_MS = 10 * 60_000;
  private lastMirrorReconcileTs = 0; // while paused, books are reconciled against Alpaca at most once a minute
  private lastDiscoverTs = 0;
  private lastVolatileDiscoverTs = 0;
  private userSymbols = new Set<string>();
  private lastLogByKey = new Map<string, string>();
  private lastEquitySampleTs = 0;
  private flatTrendBarsCache = new Map<string, { bars: Bar[]; fetchedTs: number }>();
  private levelBarsCache = new Map<string, { bars: Bar[]; fetchedTs: number }>();
  private lastSimTrainTs = new Map<string, number>();
  // When the current market session opened (first traded tick after a
  // closed stretch). Drives the 20-minute market-open warmup.
  private sessionStartTs = 0;
  private lastSpikeStatsTs = new Map<string, number>();
  private spikeStatsCache = new Map<string, SwingAverageStats | null>();
  // GA training mode (the Start training toggle): replays the FULL
  // previous trading days of 1-minute bars, performing the trades at
  // each spike down (buy) and spike up (sell), and evolves the GA on
  // every replayed day.
  private training = false;
  private lastTrainingRunTs = new Map<string, number>();

  setTraining(on: boolean): void {
    if (this.training === on) return;
    this.training = on;
    this.config.log(on ? "GA training ON -- replaying the previous trading days at every spike" : "GA training OFF");
  }

  isTraining(): boolean {
    return this.training;
  }

  // One training pass per symbol every 15 minutes: fetch a full week
  // of 1-minute bars, split it into trading days, and replay EVERY
  // day start to finish -- buy at each spike down, sell at each spike
  // up -- for every genome in the GA population. One generation per
  // replayed day, so a single pass evolves the GA five generations on
  // a week of real trading data.
  private async trainingTick(symbol: string, nowTs: number): Promise<void> {
    const last = this.lastTrainingRunTs.get(symbol) ?? 0;
    if (nowTs - last < 900.0) return;
    this.lastTrainingRunTs.set(symbol, nowTs);
    try {
      const bars = await this.config.market.historyBars(symbol, "5d", "1m");
      if (bars.length < 60) return;
      // Split into trading days by UTC day boundary.
      const days = new Map<number, Bar[]>();
      for (const b of bars) {
        const day = Math.floor(b.t / 86400);
        const list = days.get(day);
        if (list) list.push(b);
        else days.set(day, [b]);
      }
      const sorted = [...days.values()].sort((a, b) => a[0].t - b[0].t); // oldest first
      const genomes = this.tuner.populationView();
      const tradeDollars = this.config.settings.trade_dollars;
      for (const dayBars of sorted) {
        if (dayBars.length < 60) continue;
        const captures: number[] = [];
        let best: ReplayResult | null = null;
        for (const g of genomes) {
          const r = replayDayTrades(dayBars, g, tradeDollars);
          captures.push(r.capture);
          if (!best || r.totalPnl > best.totalPnl) best = r;
        }
        this.tuner.trainOnDay(captures);
        const day = new Date(dayBars[0].t * 1000).toISOString().slice(0, 10);
        if (best && best.trades.length > 0) {
          this.logOnChange(
            symbol,
            `training ${day}: ${best.trades.length} spike trades replayed (${best.trades[0].shares} shares each), +$${best.totalPnl.toFixed(2)} best replay, ${(best.capture * 100).toFixed(0)}% captured -- GA generation ${this.tuner.generationNumber()}`
          );
        }
      }
    } catch {
      // History hiccups just skip this pass.
    }
  }

  // Seconds left in the market-open warmup: the account watches the
  // tape for MARKET_OPEN_WAIT_SEC after open before its first
  // automatic buys. 0 once the wait is over.
  private buyWarmupRemainingSec(symbol: string, nowTs: number): number {
    if (this.sessionStartTs <= 0) return 0; // never saw a fresh open (e.g. started mid-session)
    const elapsed = nowTs - this.sessionStartTs;
    if (elapsed >= MARKET_OPEN_WAIT_SEC) return 0;
    // No wait is demanded once 30 minutes of TODAY's history exists --
    // on the provider's clock (cached bars) or our own tape, whichever
    // proves it first. The history, not the stopwatch, is what the
    // warmup was waiting for.
    const bars = this.levelBarsCache.get(symbol)?.bars ?? [];
    const dayStart = Math.floor(nowTs / 86400) * 86400;
    const sessionBars = bars.filter((b) => b.t >= dayStart && b.t <= nowTs);
    if (sessionBars.length > 0 && sessionBars[sessionBars.length - 1].t - sessionBars[0].t >= 1800.0) return 0;
    const state = this.symbolStates.get(symbol);
    const tape = state?.priceHistory ?? [];
    if (tape.length > 0 && nowTs - tape[0][0] >= 1800.0) return 0;
    return MARKET_OPEN_WAIT_SEC - elapsed;
  }

  // Spike-swing expectation for the proportion gate, recomputed at
  // most once a minute per symbol from the previous day's cached bars
  // and the symbol's live tick tape. The recent side uses the last 25
  // minutes once the market has been open 30+ minutes; before that it
  // uses the whole session so far (the window grows with the session
  // until it caps at 25 minutes).
  private spikeAvgFor(symbol: string, nowTs: number): SwingAverageStats | null {
    const last = this.lastSpikeStatsTs.get(symbol) ?? 0;
    if (nowTs - last >= 60.0 || !this.spikeStatsCache.has(symbol)) {
      this.lastSpikeStatsTs.set(symbol, nowTs);
      const bars = this.levelBarsCache.get(symbol)?.bars ?? [];
      const state = this.symbolStates.get(symbol);
      const ticks = state ? state.priceHistory : [];
      const sessionElapsed = this.sessionStartTs > 0 ? nowTs - this.sessionStartTs : Infinity;
      const window = Math.min(SPIKE_RECENT_WINDOW_SEC, sessionElapsed);
      // The day's own swing history (open -> now) weighted most;
      // yesterday's swings back it up while today is young.
      const dayStart = Math.floor(nowTs / 86400) * 86400;
      const dayBars = bars.filter((b) => b.t >= dayStart);
      const prevDayBars = bars.filter((b) => b.t < dayStart && b.t >= dayStart - 2 * 86400);
      this.spikeStatsCache.set(symbol, bars.length > 0 ? swingAverageStats(dayBars, prevDayBars, ticks, nowTs, window) : null);
      // Day-swing sentiment: the higher the average swing the stock
      // has made today (open -> now), the better it grades.
      const stats = this.spikeStatsCache.get(symbol);
      if (stats && state) state.sentiment.daySwing = Math.min(5.0, stats.dayAvgPct) * 0.5;
    }
    return this.spikeStatsCache.get(symbol) ?? null;
  }
  private static readonly EQUITY_SAMPLE_INTERVAL_SEC = 30.0;

  constructor(private config: AccountEngineConfig) {
    const mirror = config.mirrorAdapter;
    const mirrorFill = mirror
      ? (symbol: string, side: OrderSide, shares: number) => {
          const sent = this.sendMirror(mirror, symbol, side, shares)
            .catch((e) => {
              const msg = (e as Error).message ?? "";
              // Alpaca HTTP 422 code 42210000: the asset does not exist
              // on Alpaca (FX pairs, odd OTC tickers). This is PERMANENT
              // -- the mirror can never work for this ticker. Ban it
              // (fake-stock blacklist) and close it through the culling
              // pattern instead of pausing ALL buys for a problem that
              // only this symbol has: that pause-and-correct cycle once
              // ran 46 times in a day and ate the account.
              if (msg.includes("42210000") || msg.includes('not found"') || msg.includes('asset \\"')) {
                this.untradeableSymbols.add(symbol);
                this.closeSymbol(symbol);
                this.config.log(`FAKE STOCK: ${symbol} does not exist on Alpaca (${msg.split("{")[1]?.slice(0, 60) ?? "422"}) -- blacklisted, watchlist slot freed`);
                return;
              }
              this.flagMirror(`${side} ${shares} ${symbol} was not accepted by Alpaca: ${msg}`);
            })
            .finally(() => this.inFlightMirrors.delete(sent));
          this.inFlightMirrors.add(sent);
        }
      : undefined;
    this.broker = new LocalBroker(config.startingCash, mirrorFill);
    this.broker.buyGate = (symbol, shares, price) => this.refusalReason(symbol, shares, price);
    this.broker.onFill = (order) => this.handleFill(order);
    if (config.savedState) this.restore(config.savedState);
    if (!config.settings.enabled) this.broker.cancelAll();
  }

  get account(): Account {
    return this.broker.account;
  }

  get mirrorWarning(): string | null {
    return this.mirrorWarningText;
  }

  private restore(state: EngineState): void {
    this.broker.account = state.account;
    for (const symbol of state.openSymbols) this.openSymbol(symbol);
    for (const [symbol, trade] of Object.entries(state.trades)) {
      const s = this.symbolStates.get(symbol);
      if (!s) continue;
      s.openTradeTs = trade.openTradeTs;
      s.openTradePeak = trade.openTradePeak;
      s.lastTradeTs = trade.lastTradeTs;
      s.lastExitPrice = trade.lastExitPrice ?? 0;
      if (trade.pnl) this.tradePnl.set(symbol, trade.pnl);
    }
    this.lastPrices = new Map(Object.entries(state.lastPrices));
    this.risk.restore(state.risk);
    this.tuner.restore(state.tuner);
    this.pendingMirrors = state.pendingMirrors;
    this.mirrorRetries = state.mirrorRetries ?? [];
    this.mirrorWarningText = state.mirrorWarning;
    for (const [symbol, o] of Object.entries(state.overrides ?? {})) this.config.manualOverrides.set(symbol, o);
    for (const s of state.userSymbols ?? []) this.userSymbols.add(s);
    // The badie ledger and fake-stock blacklist survive restarts: a
    // money-loser stays banned, a non-existent Alpaca asset stays out.
    this.lifetimePnl = new Map(Object.entries(state.lifetimePnl ?? {}));
    this.untradeableSymbols = new Set(state.untradeableSymbols ?? []);
    this.training = state.training ?? false;
  }

  exportState(): EngineState {
    this.broker.trimOrders();
    const trades: EngineState["trades"] = {};
    for (const symbol of this.openSymbols) {
      const s = this.symbolStates.get(symbol)!;
      trades[symbol] = {
        openTradeTs: s.openTradeTs,
        openTradePeak: s.openTradePeak,
        lastTradeTs: s.lastTradeTs,
        lastExitPrice: s.lastExitPrice ?? 0,
        pnl: this.tradePnl.get(symbol) ?? 0,
      };
    }
    return {
      account: this.broker.account,
      openSymbols: this.listOpenSymbols(),
      trades,
      lastPrices: Object.fromEntries(this.lastPrices),
      risk: this.risk.exportState(),
      tuner: this.tuner.exportState(),
      pendingMirrors: this.pendingMirrors,
      mirrorRetries: this.mirrorRetries,
      mirrorWarning: this.mirrorWarningText,
      userSymbols: Array.from(this.userSymbols),
      lifetimePnl: Object.fromEntries(this.lifetimePnl),
      untradeableSymbols: Array.from(this.untradeableSymbols),
      cullResetDay: this.cullResetDay,
      overrides: this.listOverrides(),
      training: this.training,
    };
  }

  // Waits for orders still on their way to Alpaca, so they are not lost on stop.
  async flushMirrors(): Promise<void> {
    await Promise.all(this.inFlightMirrors);
  }

  private flagMirror(message: string): void {
    this.mirrorWarningText = `${message}. New buys are paused; trading resumes automatically once the local books match Alpaca.`;
    this.broker.cancelBuys();
    this.config.log(`MIRROR PROBLEM: ${message}`);
    this.lastMirrorReconcileTs = 0; // reconcile on the very next checkMirrors
  }

  private clearMirrorWarning(reason: string): void {
    if (!this.mirrorWarningText) return;
    this.mirrorWarningText = null;
    this.config.log(`MIRROR RECONCILED: ${reason} -- auto-resuming buys (no manual toggle needed)`);
  }

  // While the mirror warning is active, reconcile the local books
  // against Alpaca's ground truth every ~60s. Alpaca is the real
  // account: a local position claiming shares Alpaca does not hold is
  // a bookkeeping error (the mirrored order was rejected after the
  // local fill) and is corrected here -- position trimmed to what
  // Alpaca actually holds, cash refunded at the position's average
  // price. Once every local position is covered by real Alpaca
  // shares, the pause lifts by itself.
  private async reconcileMirror(): Promise<void> {
    const adapter = this.config.mirrorAdapter;
    if (!adapter) return;
    const now = Date.now();
    if (now - this.lastMirrorReconcileTs < 60_000) return;
    this.lastMirrorReconcileTs = now;
    const heldLocally = Object.entries(this.broker.account.positions).filter(([, p]) => p.shares > 0);
    for (const [symbol, pos] of heldLocally) {
      let held: number;
      try {
        held = await adapter.fetchRealHeldShares(symbol);
      } catch {
        return; // Alpaca unreachable -- stay paused, try again next cycle
      }
      if (held >= pos.shares) continue;
      // Local claims shares Alpaca never held: fix the books. Guard the
      // refund: a poisoned average price once refunded $NaN and turned
      // the whole cash balance NaN (deposits included).
      const removed = pos.shares - held;
      const refund = Number.isFinite(removed * pos.avg_price) ? removed * pos.avg_price : 0;
      pos.shares = held;
      if (pos.shares === 0) delete this.broker.account.positions[symbol];
      this.broker.account.cash += refund;
      this.config.log(
        `BOOKS CORRECTED: local had ${removed} extra ${symbol} that Alpaca never held -- position trimmed to ${held}, $${refund.toFixed(2)} refunded to cash (the mirrored order was rejected)`
      );
    }
    this.clearMirrorWarning("every local position is now covered by real Alpaca shares");
  }

  // Submits one mirrored fill. A SELL can race the mirrored BUY that funds
  // it: Alpaca may not see the position yet, which is a transient
  // "no shares" reply, not a broken mirror. That case is queued for
  // automatic retry (see retryPendingMirrors) instead of pausing
  // trading -- only a genuine Alpaca rejection or the retry window
  // expiring flags the mirror.
  private async sendMirror(mirror: AlpacaAdapter, symbol: string, side: OrderSide, shares: number): Promise<void> {
    try {
      const id = await mirror.submitMarket(symbol, side, shares);
      this.pendingMirrors.push({ id, symbol, side, shares });
      // A SELL accepted by Alpaca proves the link is healthy again: it
      // means Alpaca really held (and now released) those shares. Lift
      // the pause immediately; a BUY acceptance alone does not prove
      // the share counts agree, so that waits for reconcileMirror().
      if (side === "SELL") this.clearMirrorWarning("a mirrored SELL was accepted by Alpaca");
    } catch (e) {
      if (e instanceof AlpacaNoSharesError) {
        this.queueMirrorRetry(symbol, side, shares);
        return;
      }
      throw e;
    }
  }

  private queueMirrorRetry(symbol: string, side: OrderSide, shares: number): void {
    const now = Date.now();
    const existing = this.mirrorRetries.find((r) => r.symbol === symbol && r.side === side);
    if (existing) {
      existing.shares += shares; // total still owed to Alpaca; the adapter clamps to shares actually held
      existing.lastAttemptTs = now;
      return;
    }
    this.mirrorRetries.push({ symbol, side, shares, firstAttemptTs: now, lastAttemptTs: now, attempts: 0 });
    this.config.log(
      `${side} ${shares} ${symbol}: Alpaca does not see the shares yet (the mirrored BUY may still be filling) -- retrying the mirror automatically`
    );
  }

  // Retries queued mirror submissions with a growing backoff until
  // Alpaca can see the shares, or the give-up window elapses. Runs
  // every tick from checkMirrors.
  private async retryPendingMirrors(): Promise<void> {
    const adapter = this.config.mirrorAdapter;
    if (!adapter || this.mirrorRetries.length === 0) return;
    const now = Date.now();
    for (const r of [...this.mirrorRetries]) {
      const backoffMs = Math.min(60_000, 5_000 * 2 ** r.attempts);
      if (now - r.lastAttemptTs < backoffMs) continue;
      if (now - r.firstAttemptTs > AccountEngine.MIRROR_RETRY_GIVE_UP_MS) {
        this.mirrorRetries = this.mirrorRetries.filter((x) => x !== r);
        this.flagMirror(
          `SELL ${r.shares} ${r.symbol} never made it to Alpaca (no shares seen for ${Math.round(AccountEngine.MIRROR_RETRY_GIVE_UP_MS / 1000)}s)`
        );
        continue;
      }
      r.attempts++;
      r.lastAttemptTs = now;
      try {
        const id = await adapter.submitMarket(r.symbol, r.side, r.shares);
        this.pendingMirrors.push({ id, symbol: r.symbol, side: r.side, shares: r.shares });
        this.mirrorRetries = this.mirrorRetries.filter((x) => x !== r);
        if (r.side === "SELL") this.clearMirrorWarning("a retried mirrored SELL was accepted by Alpaca");
        this.config.log(
          `RECOVERED: ${r.side} ${r.shares} ${r.symbol} reached Alpaca after ${r.attempts} automatic ${r.attempts === 1 ? "retry" : "retries"}`
        );
      } catch (e) {
        if (e instanceof AlpacaNoSharesError) continue; // still waiting -- next tick
        this.mirrorRetries = this.mirrorRetries.filter((x) => x !== r);
        this.flagMirror(`${r.side} ${r.shares} ${r.symbol} was not accepted by Alpaca: ${(e as Error).message}`);
      }
    }
  }

  async checkMirrors(): Promise<void> {
    await this.retryPendingMirrors();
    if (this.mirrorWarningText) await this.reconcileMirror();
    const adapter = this.config.mirrorAdapter;
    if (!adapter) return;
    for (const m of [...this.pendingMirrors]) {
      let status: string;
      try {
        status = await adapter.fetchOrderStatus(m.id);
      } catch {
        continue; // try again next tick
      }
      if (!["filled", "rejected", "canceled", "expired"].includes(status)) continue;
      this.pendingMirrors = this.pendingMirrors.filter((p) => p.id !== m.id);
      if (status !== "filled") this.flagMirror(`${m.side} ${m.shares} ${m.symbol} ended as "${status}" on Alpaca`);
    }
  }

  private refusalReason(symbol: string, shares: number, price: number): string | null {
    if (this.mirrorWarningText) return "Alpaca does not match this account";
    if (this.risk.killSwitchActive()) return "daily loss limit reached";
    const held = this.broker.position(symbol).shares;
    if (this.risk.exceedsSymbolExposure(held * price, shares * price, this.equity())) {
      return "too large a share of the account for one symbol";
    }
    if (this.risk.isDuplicateOrder(symbol, "BUY", price)) return "duplicate order";
    if (!this.risk.allowTrade()) return "too many orders in the last minute";
    this.risk.recordOrderPlacement(symbol, "BUY", price);
    return null;
  }

  private handleFill(order: Order): void {
    this.config.log(`FILLED ${order.side} ${order.shares} ${order.symbol} @ $${order.filled_price.toFixed(2)}`);
    if (order.side !== "SELL") return;
    this.risk.recordRealizedPnl(order.pnl);
    const pnl = (this.tradePnl.get(order.symbol) ?? 0) + order.pnl;
    this.lifetimePnl.set(order.symbol, (this.lifetimePnl.get(order.symbol) ?? 0) + order.pnl);
    if (this.broker.position(order.symbol).shares === 0) {
      this.tuner.recordTrade(pnl);
      this.tradePnl.delete(order.symbol);
      const s = this.symbolStates.get(order.symbol);
      if (s) {
        s.openTradeTs = null;
        s.openTradePeak = 0;
        // Record the exit price for the re-buy rule: no buying back at
        // or above the price we just sold -- wait for the next drop.
        s.lastExitPrice = order.filled_price > 0 ? order.filled_price : s.lastExitPrice;
        // A profitable completed trade earns the ticker +1 sentiment:
        // it has paid this account before, so it grades higher. A loss
        // demotes it one point the other way -- bad payers trade less.
        // A stock already down (or flat-negative) over the past 24
        // hours that then loses MORE than $1.00 on a trade is docked
        // triple: fighting a falling day's trend and paying for the
        // privilege is the worst kind of trade.
        const dayTrendNegative = (s.sentiment.trend ?? 0) < 0;
        if (pnl > 0) s.sentiment.tradeWins = (s.sentiment.tradeWins ?? 0) + 1;
        else if (pnl < 0) s.sentiment.tradeLosses = (s.sentiment.tradeLosses ?? 0) - (dayTrendNegative && pnl <= -1.0 ? 3 : 1);
      }
    } else {
      this.tradePnl.set(order.symbol, pnl);
    }
    if (this.risk.killSwitchActive()) this.broker.cancelBuys();
  }

  // Cash plus positions at the last seen price (average cost until one is seen).
  equity(): number {
    const prices: Record<string, number> = {};
    for (const [symbol, pos] of Object.entries(this.broker.account.positions)) {
      prices[symbol] = this.lastPrices.get(symbol) ?? pos.avg_price;
    }
    return this.broker.equity(prices);
  }

  maybeSampleEquity(nowTs: number): { ts: number; equity: number; realizedPnl: number } | null {
    if (nowTs - this.lastEquitySampleTs < AccountEngine.EQUITY_SAMPLE_INTERVAL_SEC) return null;
    this.lastEquitySampleTs = nowTs;
    const equity = this.equity();
    // Never record a corrupt sample (NaN/Infinity would make the
    // frontend chart dive to zero until the next good sample).
    if (!Number.isFinite(equity)) return null;
    return { ts: nowTs, equity, realizedPnl: this.broker.account.realized_pnl };
  }

  openSymbol(symbol: string, byUser = false): void {
    // Banned tickers: Alpaca told us this asset does not exist on its
    // exchange (FX pairs, OTC odds and ends). It can never mirror, so
    // trading it locally would just manufacture fake positions. Only
    // the user can force one open.
    if (this.untradeableSymbols.has(symbol) && !byUser) {
      this.config.log(`not watching ${symbol}: Alpaca does not list this asset (fake-stock blacklist)`);
      return;
    }
    if (this.openSymbols.has(symbol)) {
      if (byUser) this.userSymbols.add(symbol);
      return;
    }
    if (this.openSymbols.size >= MAX_WATCHED_SYMBOLS) {
      if (!byUser) {
        this.config.log(`not watching ${symbol}: already watching ${MAX_WATCHED_SYMBOLS} symbols`);
        return;
      }
      // The user's own pick always wins over a discovery pick: evict
      // one watched symbol with no money or user intent behind it --
      // no shares held, no open orders, no user prices, not one the
      // user added themselves.
      const evict = [...this.openSymbols].find(
        (s) =>
          !this.userSymbols.has(s) &&
          !(this.broker.account.positions[s]?.shares > 0) &&
          !this.config.manualOverrides.has(s) &&
          !this.broker.account.orders.some((o) => o.symbol === s && (o.status === "OPEN" || o.status === "SUBMITTING"))
      );
      if (!evict) {
        this.config.log(`not watching ${symbol}: the watchlist is full of your own picks or active trades`);
        return;
      }
      this.config.log(`watchlist full -- making room for ${symbol}: dropped ${evict} (discovery pick, nothing held)`);
      this.closeSymbol(evict);
    }
    this.openSymbols.add(symbol);
    if (byUser) this.userSymbols.add(symbol);
    // openedTs is stamped on the symbol's first tick (tickSymbol), the
    // one place a trusted nowTs is always in scope.
    // Discovery may already have scored this symbol; keep that.
    if (!this.symbolStates.has(symbol)) this.symbolStates.set(symbol, newSymbolState());
  }

  listOverrides(): Record<string, ManualOverrideEntry> {
    return Object.fromEntries(this.config.manualOverrides);
  }

  // The user's own buy/sell prices for a symbol; null goes back to the
  // automatic strategy. Waiting orders are replaced either way.
  setOverride(symbol: string, override: ManualOverrideEntry | null): void {
    if (override) {
      this.openSymbol(symbol);
      if (!this.openSymbols.has(symbol)) return;
      this.config.manualOverrides.set(symbol, override);
    } else {
      this.config.manualOverrides.delete(symbol);
    }
    this.cancelOrders(symbol);
    this.lastLogByKey.delete(symbol);
    this.config.log(
      override
        ? `${symbol}: your prices set -- buy at ${override.buy_price ?? "-"}, sell at ${override.sell_price ?? "-"}`
        : `${symbol}: back to the automatic strategy`
    );
  }

  // Sells the whole position at the market price. Also drops the user's
  // prices for it, which would otherwise buy straight back in.
  sellNow(symbol: string, nowTs: number): void {
    const shares = this.broker.account.positions[symbol]?.shares ?? 0;
    if (shares <= 0) return this.config.log(`${symbol}: no shares to sell`);
    if (this.closedMarkets.has(symbol)) return this.config.log(`${symbol}: cannot sell now, the market is closed`);
    this.config.manualOverrides.delete(symbol);
    this.cancelOrders(symbol);
    this.broker.submitMarket(symbol, "SELL", shares, "sell now", nowTs);
    const state = this.symbolStates.get(symbol);
    if (state) state.lastTradeTs = nowTs;
    this.config.log(`${symbol}: selling ${shares} shares now`);
  }

  // PANIC: the big red button. Cancels EVERY order, sells EVERY
  // position at market, clears the user's per-symbol prices (they would
  // otherwise buy straight back in), and turns automatic trading off
  // so nothing re-enters. Turning trading back on is a deliberate
  // manual step afterwards.
  // DEPOSIT: adds new cash to the account (what a real run would get
  // from a funding transfer). The baseline starting_cash moves up by
  // the same amount, so profit percentages and the leaderboard (which
  // compare against the baseline) are not skewed by funding -- a
  // deposit is not profit. Total-bought/sold, realized P&L and all
  // order history stay untouched.
  deposit(amount: number): void {
    if (!(amount > 0)) return;
    // A NaN-poisoned balance ignores deposits (NaN + X = NaN): repair
    // it instead of swallowing the user's money.
    if (!Number.isFinite(this.broker.account.cash)) {
      this.config.log(`DEPOSIT: cash was ${this.broker.account.cash} (NaN-poisoned) -- repairing: new cash $${amount.toFixed(2)}`);
      this.broker.account.cash = amount;
    } else {
      this.broker.account.cash += amount;
    }
    if (!Number.isFinite(this.broker.account.starting_cash)) this.broker.account.starting_cash = 0;
    this.broker.account.starting_cash += amount;
    this.config.log(`DEPOSIT: $${amount.toFixed(2)} added -- cash $${this.broker.account.cash.toFixed(2)}, baseline raised to $${this.broker.account.starting_cash.toFixed(2)} (no P&L impact)`);
  }

  panicClose(nowTs: number): void {
    // Order matters: disabling trading first cancels every resting
    // order (including any the user's overrides would keep re-placing),
    // so the panic market sells below cannot be swept up by a later
    // cancelAll.
    this.updateSettings({ ...this.config.settings, enabled: false });
    const held = Object.entries(this.broker.account.positions)
      .filter(([, p]) => p.shares > 0)
      .map(([s]) => s);
    for (const s of held) this.sellNow(s, nowTs); // also drops that symbol's user prices
    for (const [s] of this.config.manualOverrides) {
      this.config.manualOverrides.delete(s);
      this.cancelOrders(s);
      this.lastLogByKey.delete(s);
    }
    this.config.log(`PANIC: all orders cancelled, ${held.length} position(s) sold at market, auto-trading OFF`);
  }

  private cancelOrders(symbol: string): void {
    for (const o of this.broker.account.orders) {
      if (o.symbol === symbol) this.broker.cancel(o.id);
    }
  }

  // Ticker culling: every 10 minutes, trim the lowest-ranked watched
  // stocks -- negative sentiment AND a 20-week downtrend AND a losing
  // week -- worst first, at most CULL_MAX_PER_CYCLE per pass, never
  // below CULL_MIN_WATCHLIST watched. Anything with money or user
  // intent on it (positions, resting orders, user-pinned symbols) is
  // immune. Discovery keeps the list full; culling keeps it clean.
  async cullTickers(nowTs: number): Promise<void> {
    if (nowTs - this.lastCullTs < CULL_EVERY_SEC) return;
    this.lastCullTs = nowTs;
    // Daily reset: once per UTC day the badie ledger and the batch-cull
    // memory clear, so every day starts with a fresh cull list. The
    // fake-stock blacklist is NOT cleared (Alpaca's answer is
    // permanent), and the user's pins are untouched. The batch cull
    // pattern and 10-minute cadence below are unchanged.
    const today = Math.floor(nowTs / 86400);
    if (this.cullResetDay !== today) {
      this.cullResetDay = today;
      this.lifetimePnl.clear();
      this.config.log(`CULL RESET: new day -- the badie ledger and cull history cleared, every ticker starts fresh`);
    }
    const watched = [...this.openSymbols];
    if (watched.length <= CULL_MIN_WATCHLIST) return;
    const candidates: CullCandidate[] = [];
    for (const symbol of watched) {
      // Immune: money or user intent on the line.
      if (this.isPrioritySymbol(symbol)) continue;
      const state = this.symbolStates.get(symbol);
      if (!state) continue;
      // Week % from the cached 5-day bars (no new network calls).
      const bars = this.levelBarsCache.get(symbol)?.bars ?? [];
      const closes = bars.map((b) => b.c).filter((c) => c > 0);
      const weekPct = closes.length >= 10 && closes[0] !== 0 ? ((closes[closes.length - 1] - closes[0]) / closes[0]) * 100.0 : 0.0;
      // The 20-week % was stored at trend-refresh time.
      const twentyWeekPct = state.weeklyTrendPct ?? 0;
      // Cull on EITHER test:
      //  - a 20-week drop of -10% or worse (e.g. TER), or
      //  - a down 20-week trend WITH a negative week
      const deepWeeklyDrop = twentyWeekPct <= -10.0;
      const downTrendWithLoss = state.weeklyTrend === "down" && weekPct < 0;
      if (deepWeeklyDrop || downTrendWithLoss) {
        candidates.push({
          symbol,
          sentiment: state.sentiment.score + (state.sentiment.bounce ?? 0) + (state.sentiment.trend ?? 0),
          weeklyTrend: state.weeklyTrend,
          weekPct,
          twentyWeekPct,
        });
      }
    }
    // Worst first: the deepest 20-week drop leads.
    candidates.sort((a, b) => a.twentyWeekPct - b.twentyWeekPct);
    const victims = candidates.slice(0, Math.min(CULL_MAX_PER_CYCLE, watched.length - CULL_MIN_WATCHLIST));
    for (const v of victims) {
      this.config.log(
        `CULL: closing ${v.symbol} -- 20wk ${v.twentyWeekPct >= 0 ? "+" : ""}${v.twentyWeekPct.toFixed(1)}%, week ${v.weekPct >= 0 ? "+" : ""}${v.weekPct.toFixed(1)}%, sentiment ${v.sentiment.toFixed(1)} (low-ranked watched stock)`
      );
      this.closeSymbol(v.symbol);
    }
  }

  private lastCullTs = 0;
  private cullResetDay = 0; // UTC day of the last daily cull reset

  // The Refresh cull list button: does on demand what the daily reset
  // does at midnight -- clears the badie ledger and cull memory so
  // every ticker is instantly tradeable again -- and forces discovery
  // to run a fresh sweep on the very next tick (lastDiscoverTs reset).
  refreshCullList(nowTs: number): void {
    this.lifetimePnl.clear();
    this.cullResetDay = Math.floor(nowTs / 86400); // don't double-clear at midnight
    this.lastDiscoverTs = 0;
    this.lastVolatileDiscoverTs = 0;
    this.config.log(`CULL LIST REFRESHED by user -- badie ledger cleared, discovery sweep queued for next tick`);
  }

  closeSymbol(symbol: string): void {
    if ((this.broker.account.positions[symbol]?.shares ?? 0) !== 0) {
      this.config.log(`cannot remove ${symbol} while holding shares of it`);
      return;
    }
    this.cancelOrders(symbol);
    this.config.manualOverrides.delete(symbol);
    this.openSymbols.delete(symbol);
    this.userSymbols.delete(symbol);
    this.symbolStates.delete(symbol);
    this.closedMarkets.delete(symbol);
    this.openedTs.delete(symbol);
    this.lastPrices.delete(symbol);
    this.lastQuotes.delete(symbol);
  }

  updateSettings(settings: StrategySettings): void {
    const wasEnabled = this.config.settings.enabled;
    this.config.settings = settings;
    if (!settings.enabled) this.broker.cancelAll();
    else if (!wasEnabled) this.mirrorWarningText = null;
    this.config.log(`settings updated -- trading ${settings.enabled ? "ON" : "OFF"}`);
  }

  listOpenSymbols(): string[] {
    return Array.from(this.openSymbols);
  }

  // True when this symbol needs a fresh quote EVERY tick cycle: money
  // or user intent is on the line (a held position, resting orders, or
  // the user's own buy/sell prices). Everything else in a large
  // watchlist rotates -- it only needs a refreshed quote every ~60s.
  isPrioritySymbol(symbol: string): boolean {
    if ((this.broker.account.positions[symbol]?.shares ?? 0) > 0) return true;
    if (
      this.broker.account.orders.some(
        (o) => o.symbol === symbol && (o.status === "OPEN" || o.status === "SUBMITTING" || o.status === "PENDING_PARENT")
      )
    )
      return true;
    if (this.config.manualOverrides.has(symbol)) return true;
    return false;
  }

  /** Per-ticker trading performance for the UI: open-trade P&L (live)
   *  and lifetime realized P&L from trading that ticker. */
  tradingPerformance(): Record<string, { openPnl: number; lifetime: number }> {
    const out: Record<string, { openPnl: number; lifetime: number }> = {};
    for (const symbol of this.openSymbols) {
      const pos = this.broker.account.positions[symbol];
      const last = this.lastPrices.get(symbol);
      const openPnl = pos && pos.shares > 0 && last !== undefined ? (last - pos.avg_price) * pos.shares : 0;
      const lifetime = this.lifetimePnl.get(symbol) ?? 0;
      if (pos || lifetime !== 0) out[symbol] = { openPnl, lifetime };
    }
    return out;
  }

  listClosedMarkets(): string[] {
    return Array.from(this.closedMarkets);
  }

  getAlpacaLiveQuote(symbol: string): number | undefined {
    return this.alpacaLiveQuotes.get(symbol);
  }

  getLastPrice(symbol: string): number | undefined {
    return this.lastPrices.get(symbol);
  }

  // Read-only per-symbol data for the stock tabs. Mirrors what the
  // desktop client shows on its per-symbol detail screen.
  symbolViews(nowTs: number): Record<string, SymbolViewMessage> {
    const genome = this.tuner.current();
    const gaState = this.tuner.exportState();
    const out: Record<string, SymbolViewMessage> = {};
    for (const symbol of this.openSymbols) {
      const state = this.symbolStates.get(symbol);
      if (!state) continue;
      const q = this.lastQuotes.get(symbol);
      const pos = this.broker.account.positions[symbol] ?? { shares: 0, avg_price: 0 };
      const snap = cachedSwingSnapshot(state, nowTs, this.config.settings.swing_window_sec);
      const cooldownSec = genome.cooldown_sec * (1.0 - 0.8 * this.config.settings.aggressiveness);
      out[symbol] = {
        lastPrice: q?.price ?? this.lastPrices.get(symbol) ?? 0,
        change: q?.change ?? 0,
        pct: q?.pct ?? 0,
        dayLow: q?.dayLow ?? 0,
        dayHigh: q?.dayHigh ?? 0,
        dataStale: q ? nowTs - q.fetchedAt > 90.0 : true,
        closedMarket: this.closedMarkets.has(symbol),
        swing: {
          low: snap.low,
          avg: snap.avg,
          high: snap.high,
          hasRange: snap.hasRange,
        },
        sentiment: { score: state.sentiment.score, headline: state.sentiment.headline },
        weeklyTrend: state.weeklyTrend,
        // Trimmed for the snapshot only: the live chart needs the last
        // ~5 minutes; with hundreds of watched symbols an untrimmed
        // history would bloat every 3s snapshot to multiple MB. The
        // engine state keeps its full history for the strategy.
        priceHistory: state.priceHistory.slice(-120).map(([ts, price]) => [ts, price]),
        holding: {
          shares: pos.shares,
          avgPrice: pos.avg_price,
          openTradeTs: state.openTradeTs,
          peak: state.openTradePeak,
        },
        lastTradeTs: state.lastTradeTs,
        cooldownSec,
        profitLockDollars: this.config.settings.profit_lock_dollars,
        tradingEnabled: this.config.settings.enabled,
        ga: {
          generation: gaState.generation,
          population: gaState.population.length,
          bufferPct: genome.buffer_pct * 100.0,
          cooldownSec: genome.cooldown_sec,
          momentumGuardPct: genome.momentum_guard_pct,
          validationPnl: this.tuner.currentValidationFitness(),
        },
        override: this.config.manualOverrides.get(symbol) ?? null,
      };
    }
    return out;
  }

  // Manual limit order from the stock tab.
  submitManualOrder(symbol: string, side: OrderSide, shares: number, limitPrice: number, nowTs: number): void {
    try {
      this.broker.submitLimit(symbol, side, shares, limitPrice, `manual (${side.toLowerCase()} limit)`, nowTs, false, true);
      this.config.log(`MANUAL ${side} ${shares} ${symbol} limit @ $${limitPrice.toFixed(2)}`);
    } catch (e) {
      this.config.log(`MANUAL ${side} failed ${symbol}: ${(e as Error).message}`);
    }
  }

  resetTuner(): void {
    this.tuner.reset();
    this.config.log("GA manually reset");
  }

  // Swing backtest for the Simulation Lab: replay previous trends and
  // report the ideal buy/sell points plus the maximum profit the
  // window could have produced. 24h = the current 24 hours of 5-minute
  // bars, 1w = 5 days, 20w = 20 weeks. Also returns the spike-swing
  // expectation (previous day vs last 25 minutes) when measurable.
  async runBacktest(
    symbol: string,
    kind: "1w" | "20w" | "24h"
  ): Promise<{
    maxProfit: number;
    maxProfitPct: number;
    legs: BacktestLeg[];
    bars: Bar[];
    swingAvg: SwingAverageStats | null;
  }> {
    let bars: Bar[];
    if (kind === "24h") {
      const cached = this.levelBarsCache.get(symbol);
      bars = cached && Date.now() / 1000 - cached.fetchedTs < 3600 ? cached.bars : await this.config.market.historyBars(symbol, "5d", "5m");
      this.levelBarsCache.set(symbol, { bars, fetchedTs: Date.now() / 1000 });
      const dayAgo = Date.now() / 1000 - 86400;
      const window = bars.filter((b) => b.t >= dayAgo);
      const result = idealSwingTrades(window);
      const state = this.symbolStates.get(symbol);
      const nowTs = Date.now() / 1000;
      const dayStart = Math.floor(nowTs / 86400) * 86400;
      const swingAvg = state
        ? swingAverageStats(bars.filter((b) => b.t >= dayStart), bars.filter((b) => b.t < dayStart), state.priceHistory, nowTs)
        : null;
      return { maxProfit: result.maxProfit, maxProfitPct: result.maxProfitPct, legs: result.legs, bars: window, swingAvg };
    }
    if (kind === "1w") {
      const cached = this.levelBarsCache.get(symbol);
      bars = cached && Date.now() / 1000 - cached.fetchedTs < 3600 ? cached.bars : await this.config.market.historyBars(symbol, "5d", "5m");
      this.levelBarsCache.set(symbol, { bars, fetchedTs: Date.now() / 1000 });
    } else {
      bars = await this.config.market.historyBars(symbol, "6mo", "1wk");
      bars = bars.slice(-20);
    }
    const result = idealSwingTrades(bars);
    return { maxProfit: result.maxProfit, maxProfitPct: result.maxProfitPct, legs: result.legs, bars, swingAvg: null };
  }

  // Lazy history/news for the stock tab sections.
  async fetchMarketDetail(symbol: string, kind: MarketDetailKind): Promise<{ bars?: Bar[]; news?: NewsItem[] }> {
    const market = this.config.market;
    if (kind === "news") return { news: await market.news(symbol, 10) };
    // Today's session as 5-minute bars -- an intraday companion to the
    // live chart's 5-minute window, with the same fill markers on top.
    if (kind === "1d") return { bars: await market.historyBars(symbol, "1d", "5m") };
    // Past week of sessions as 15-minute bars -- the diagnostic
    // preview's week chart on the dashboard.
    if (kind === "1w") return { bars: await market.historyBars(symbol, "5d", "15m") };
    if (kind === "20w") {
      const bars = await market.historyBars(symbol, "6mo", "1wk");
      return { bars: bars.slice(-20) };
    }
    if (kind === "1y") return { bars: await market.historyBars(symbol, "1y", "1d") };
    return { bars: await market.historyBars(symbol, "max", "1wk") };
  }

  // Throttled display-quote refresh: with hundreds of watched symbols
  // this runs constantly, and Alpaca's data API rate-limits hard. One
  // refresh per symbol per ~30s is plenty for a display-only quote.
  async refreshAlpacaLiveQuote(symbol: string): Promise<void> {
    if (!this.config.displayQuoteAdapter) return;
    const last = this.alpacaQuoteRefreshTs.get(symbol) ?? 0;
    if (this.lastPrices.has(symbol) && Date.now() / 1000 - last < 30) return;
    this.alpacaQuoteRefreshTs.set(symbol, Date.now() / 1000);
    try {
      const price = await this.config.displayQuoteAdapter.fetchQuote(symbol);
      if (price > 0) this.alpacaLiveQuotes.set(symbol, price);
    } catch {
      // Display only; keep the last known value.
    }
  }

  // Logs a message only when it differs from the previous one for this key,
  // so a condition that holds for hours does not flood the log.
  private logOnChange(key: string, message: string): void {
    const shape = message.replace(/[0-9.]+/g, "#");
    if (this.lastLogByKey.get(key) === shape) return;
    this.lastLogByKey.set(key, shape);
    this.config.log(`${key}: ${message}`);
  }

  /**
   * Fetches and stores just the quote for a symbol, nothing else.
   * The tick loop prefetches whole batches of these in parallel so
   * each tick costs a couple of seconds instead of 15-40s of
   * sequential fetches -- the scheduler drops ticks while the worker
   * is busy, and slow ticks mean every order decision (and every
   * position's live P&L) lags the market by that much again. The
   * cached market port dedups these with tickSymbol's own fetch.
   */
  async prefetchQuote(symbol: string, nowTs: number): Promise<void> {
    try {
      const quote = await this.config.market.quote(symbol, "1d", "1m", false);
      if (!(quote.price > 0)) return;
      this.lastPrices.set(symbol, quote.price);
      this.lastQuotes.set(symbol, {
        price: quote.price,
        change: quote.change,
        pct: quote.pct,
        dayLow: quote.day_low,
        dayHigh: quote.day_high,
        fetchedAt: quote.fetched_at,
        marketTs: quote.market_timestamp,
      });
    } catch {
      // tickSymbol will retry through the normal path and log it.
    }
  }

  // One tick for one symbol: fill resting orders at the new price, then decide.
  async tickSymbol(symbol: string, nowTs: number): Promise<boolean> {
    const state = this.symbolStates.get(symbol);
    if (!state) return false;

    let quote;
    try {
      quote = await this.config.market.quote(symbol, "1d", "1m", false);
    } catch (e) {
      this.logOnChange(symbol, `quote fetch failed: ${(e as Error).message}`);
      return false;
    }
    if (!(quote.price > 0)) return false;
    this.lastPrices.set(symbol, quote.price);
    this.lastQuotes.set(symbol, {
      price: quote.price,
      change: quote.change,
      pct: quote.pct,
      dayLow: quote.day_low,
      dayHigh: quote.day_high,
      fetchedAt: quote.fetched_at,
      marketTs: quote.market_timestamp,
    });

    // First time we tick this symbol: start its watchlist clock. That
    // clock is what gives a fresh discovery pick its grace hour.
    if (!this.openedTs.has(symbol)) this.openedTs.set(symbol, nowTs);

    if (nowTs - quote.market_timestamp > MARKET_CLOSED_AFTER_SEC) {
      this.closedMarkets.add(symbol);
      this.broker.process(symbol, 0, nowTs); // expires old orders, fills nothing
      // Cull only after ONE HOUR of silence: a few quiet minutes is a
      // pause (premarket, halt); an hour is dead weight. The trading
      // halt above stays at 3 minutes. User pins and money-on-the-line
      // symbols are immune. And a freshly discovered pick gets its full
      // hour in the watchlist first -- it was just added, so "no trades
      // in the last hour" says nothing about it yet.
      const watchedFor = nowTs - (this.openedTs.get(symbol) ?? 0);
      if (nowTs - quote.market_timestamp > CULL_MARKET_CLOSED_SEC && watchedFor > CULL_MARKET_CLOSED_SEC) {
        if (!this.userSymbols.has(symbol) && !this.isPrioritySymbol(symbol)) {
          this.config.log(`${symbol}: culled -- no trades for ${(CULL_MARKET_CLOSED_SEC / 3600).toFixed(0)} hour(s)`);
          this.closeSymbol(symbol);
          return false;
        }
      }
      this.logOnChange(symbol, "market closed or no recent trades -- waiting");
      return false;
    }
    // Fresh session open: a symbol just came back after a closed
    // stretch and the last open was seen long ago. This restarts the
    // market-open warmup clock.
    if (this.closedMarkets.has(symbol) && nowTs - this.sessionStartTs > 6 * 3600) {
      this.sessionStartTs = nowTs;
      this.logOnChange(symbol, `market open -- watching the tape ${Math.round(MARKET_OPEN_WAIT_SEC / 60)} minutes before first buys`);
    }
    this.closedMarkets.delete(symbol);
    const dataStale = nowTs - quote.fetched_at > 90.0;
    if (!dataStale) this.broker.process(symbol, quote.price, nowTs);
    // The user's own prices apply even when automatic trading is off.
    const override = this.config.manualOverrides.get(symbol);
    if (override) {
      if (dataStale) return false;
      handleManualOverride(this.broker, symbol, quote.price, this.broker.position(symbol), override, nowTs, (msg) =>
        this.logOnChange(symbol, msg)
      );
      return true;
    }
    // GA training mode runs regardless of the autotrading switch --
    // it is a paper replay, it never places live orders.
    if (this.training) {
      await this.trainingTick(symbol, nowTs);
    }
    if (!this.config.settings.enabled) return false;

    // Simulation-only accounts exist to train the GA: every 30s per
    // symbol, replay the FULL previous day of 1-minute bars and evolve
    // one generation against every possible buy/sell pair it contains.
    if (this.config.variant === "yahoo_only") {
      await this.simulationTrainingTick(symbol, nowTs);
    }

    const flatTrendBars = await this.getFlatTrendBarsIfDue(symbol, nowTs);
    await maybeRefreshWeeklyTrend(state, symbol, this.config.market, nowTs, this.config.log);
    // Deep wreck, reported now: -40% or worse over the 20 weeks means
    // dead money -- cull IMMEDIATELY (no 10-minute wait, no watchlist
    // floor), the moment the verbose trend report shows it.
    if ((state.weeklyTrendPct ?? 0) <= CULL_DEEP_DROP_PCT && !this.isPrioritySymbol(symbol)) {
      this.config.log(
        `${symbol} culled for profit losses over the 20 week period and week (${state.weeklyTrendPct?.toFixed(1)}% over the 20 weeks)`
      );
      this.closeSymbol(symbol);
      return false;
    }
    // A ticker that has cost the account $15+ across its closed trades
    // is a badie: culled so the bot never re-trades it (the user can
    // still pin it by hand). Deliberately NOT priority-immune --
    // repeated losses with money on the line are exactly the demotion.
    const cullAt = this.config.settings.cull_stock_loss_dollars;
    const lifetime = this.lifetimePnl.get(symbol) ?? 0;
    if (
      cullAt > 0 &&
      !this.userSymbols.has(symbol) &&
      lifetime <= -cullAt &&
      (this.broker.account.positions[symbol]?.shares ?? 0) === 0
    ) {
      this.config.log(`${symbol} culled: lifetime trading loss hit $${lifetime.toFixed(2)} (cull at -$${cullAt.toFixed(2)}) -- a badie gets no re-trades`);
      this.closeSymbol(symbol);
      return false;
    }
    // The last-4-hours rule: if the stock's own trading history over
    // its final 4 hours is trending DOWN, do not trade it. Measured
    // from the day's bars (open -> now): the first close vs the last
    // close inside the trailing 4-hour window. A stock sliding into
    // the close is not a trade, whatever the weekly chart says.
    const barsForTrend = this.levelBarsCache.get(symbol)?.bars ?? [];
    if (barsForTrend.length >= 2) {
      const windowStart = nowTs - 4 * 3600;
      const window = barsForTrend.filter((b) => b.t >= windowStart && b.t <= nowTs && b.c > 0);
      if (window.length >= 2) {
        const first = window[0].c;
        const lastC = window[window.length - 1].c;
        const fourHourPct = first > 0 ? ((lastC - first) / first) * 100.0 : 0.0;
        // Entries only: a position already held must still get its
        // exits evaluated (profit lock, stops, spike sells).
        if (fourHourPct < 0 && !this.userSymbols.has(symbol) && !this.isPrioritySymbol(symbol)) {
          this.logOnChange(symbol, `no trades: trend is down over the last 4 hours (${fourHourPct.toFixed(2)}%)`);
          return false;
        }
      }
    }
    await this.researchIfDue(state, symbol, nowTs);

    const deps: EvaluateDeps = {
      state,
      settings: this.config.settings,
      broker: this.broker,
      risk: this.risk,
      tuner: this.tuner,
      symbol,
      livePrice: quote.price,
      nowTs,
      dataStale,
      processStartTs: this.processStartTs,
      manualOverride: null,
      flatTrendBars,
      weeklyTrend: state.weeklyTrend,
      openPositionCount: this.openPositionCount(symbol),
      buyWarmupRemainingSec: this.buyWarmupRemainingSec(symbol, nowTs),
      spikeAvg: this.spikeAvgFor(symbol, nowTs),
      log: (msg) => this.logOnChange(symbol, msg),
    };
    return evaluate(deps);
  }

  private async researchIfDue(state: SymbolState, symbol: string, nowTs: number): Promise<void> {
    if (nowTs - state.lastResearchTs < this.config.settings.research_sec) return;
    state.lastResearchTs = nowTs;
    try {
      scoreHeadlines(state.sentiment, await this.config.market.news(symbol, 10));
    } catch {
      // News is optional; the score stays as it was.
    }
    await this.refreshLevelRepeats(state, symbol, nowTs);
  }

  // Re-learn the level-repeat sentiment bonus from the intraday
  // timeline roughly every hour (the 5-minute bar history is not
  // cheap). The bonus counts how many times the price reached the
  // previous day's low/high zone and the SAME trend repeated away from
  // it -- the more repeats, the more sentiment leans toward trading it.
  private async refreshLevelRepeats(state: SymbolState, symbol: string, nowTs: number): Promise<void> {
    const cached = this.levelBarsCache.get(symbol);
    // Keep the tape warm even on the hourly cache hit: a symbol opened
    // mid-session starts with a mature tape from the bars instead of
    // logging "not enough swing history" for many minutes.
    if (cached) backfillTapeFromBars(state, cached.bars, nowTs);
    if (cached && nowTs - cached.fetchedTs < 3600.0) return;
    try {
      // 5 days of 5-minute bars: today's extremes AND yesterday's
      // low/high both show up as repeatable levels.
      const bars = await this.config.market.historyBars(symbol, "5d", "5m");
      this.levelBarsCache.set(symbol, { bars, fetchedTs: nowTs });
      // Seed the live tape from the bars' session so swing stats are
      // warm immediately -- a freshly opened (or rotating-thin) symbol
      // would otherwise log "not enough swing history" for many
      // minutes while its own tape fills.
      backfillTapeFromBars(state, bars, nowTs);
      state.sentiment.bounce = levelRepeatBonus(levelRepeatStats(bars));
      state.sentiment.trend = trendSentimentScore(bars, state.weeklyTrend);
      await this.trainSwingCapture(symbol, nowTs);
    } catch {
      // History is optional; the bonus stays as it was.
    }
  }

  // Simulation-only account training: replay the previous day of
  // trading start to finish, find EVERY possible buy/sell pair in it,
  // score EVERY genome in the GA population against those pairs, and
  // evolve one generation. Runs per symbol every 30s, so the GA turns
  // over many generations per hour and learns to trade each down and
  // up -- lowball entries and highball exits that fill faster.
  private async simulationTrainingTick(symbol: string, nowTs: number): Promise<void> {
    const last = this.lastSimTrainTs.get(symbol) ?? 0;
    if (nowTs - last < 30.0) return;
    this.lastSimTrainTs.set(symbol, nowTs);
    try {
      // Two trading days of 1-minute bars: the newest day is today;
      // the bars before it are the previous day start to finish.
      const bars = await this.config.market.historyBars(symbol, "2d", "1m");
      if (bars.length < 60) return;
      const dayStart = Math.floor(bars[bars.length - 1].t / 86400) * 86400;
      const prevDay = bars.filter((b) => b.t < dayStart);
      if (prevDay.length < 60) return;
      const sim = idealSwingTrades(prevDay);
      if (sim.legs.length === 0) return;
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
      const captures = this.tuner.populationView().map((g) => avg(simulateSwingLegs(sim.legs, g).map((o) => o.capture)));
      this.tuner.trainOnDay(captures);
      this.logOnChange(
        symbol,
        `simulation training: ${sim.legs.length} possible buy/sell pairs replayed from the previous day, GA generation ${this.tuner.generationNumber()}`
      );
    } catch {
      // History hiccups just skip this pass.
    }
  }

  // Feeds the GA with EVERY possible buy/sell pair of the previous
  // day of trading -- not just the trades the account actually made.
  // Each ideal swing leg is replayed under the tuner's current genome
  // (buffer/cooldown/momentum guard) and its capture ratio becomes a
  // fitness sample, so the GA evolves toward genomes that catch wide
  // swings efficiently rather than penny-to-penny trends.
  private async trainSwingCapture(symbol: string, nowTs: number): Promise<void> {
    const bars = this.levelBarsCache.get(symbol)?.bars;
    if (!bars) return;
    const dayAgo = nowTs - 86400;
    const lastDay = idealSwingTrades(bars.filter((b) => b.t >= dayAgo));
    if (lastDay.legs.length === 0) return;
    const outcomes = simulateSwingLegs(lastDay.legs, this.tuner.current());
    for (const o of outcomes) this.tuner.recordSwingCapture(o.capture);
    if (outcomes.length > 0) {
      const avg = outcomes.reduce((n, o) => n + o.capture, 0) / outcomes.length;
      this.config.log(
        `GA swing training ${symbol}: ${outcomes.length} possible buy/sell pairs replayed, avg capture ${(avg * 100).toFixed(0)}%`
      );
    }
  }

  // Held positions plus symbols with a buy already waiting, so several
  // pending buys cannot overshoot max_positions.
  private openPositionCount(excluding?: string): number {
    const symbols = new Set<string>();
    for (const [symbol, pos] of Object.entries(this.broker.account.positions)) {
      if (pos.shares > 0) symbols.add(symbol);
    }
    for (const o of this.broker.account.orders) {
      if (o.side === "BUY" && (o.status === "OPEN" || o.status === "SUBMITTING")) symbols.add(o.symbol);
    }
    if (excluding) symbols.delete(excluding);
    return symbols.size;
  }

  private async getFlatTrendBarsIfDue(symbol: string, nowTs: number): Promise<Bar[] | null> {
    const cached = this.flatTrendBarsCache.get(symbol);
    if (cached && nowTs - cached.fetchedTs < 3600.0) return cached.bars;
    try {
      const bars = await this.config.market.historyBars(symbol, "5d", "1d");
      this.flatTrendBarsCache.set(symbol, { bars, fetchedTs: nowTs });
      return bars;
    } catch {
      return cached?.bars ?? null;
    }
  }

  private discoveryDeps(nowTs: number): DiscoveryDeps {
    return {
      settings: this.config.settings,
      market: this.config.market,
      symbolStates: this.symbolStates,
      openSymbols: () => new Set(this.openSymbols),
      openPositionCount: () => this.openPositionCount(),
      openSymbolCb: async (symbol) => {
        // Cheap client-side filter first: indices (^GSPC) and FX pairs
        // (JPY=X) are never tradable equities on Alpaca -- do not even
        // ask, and do not watch them.
        if (symbol.startsWith("^") || symbol.includes("=")) {
          this.config.log(`not watching ${symbol}: not a tradable Alpaca equity (index/FX)`);
          return;
        }
        // Then the authoritative check: no fake stock (JPY=X-style 422
        // surprise) enters the watchlist at all anymore. Blacklist the
        // fakes here too, so the answer is remembered.
        const mirror = this.config.mirrorAdapter;
        if (mirror) {
          const ok = await mirror.assetTradable(symbol);
          if (!ok) {
            this.untradeableSymbols.add(symbol);
            this.config.log(`FAKE STOCK: ${symbol} does not exist on Alpaca -- blacklisted before watching`);
            return;
          }
        }
        this.openSymbol(symbol);
      },
      nowTs,
      log: this.config.log,
    };
  }

  async runDiscovery(nowTs: number): Promise<void> {
    if (!this.config.settings.enabled || nowTs - this.lastDiscoverTs < this.config.settings.discover_sec / Math.max(1, this.config.settings.discovery_boost || 1)) return;
    this.lastDiscoverTs = nowTs;
    await maybeDiscover(this.discoveryDeps(nowTs));
    // The diversifier runs on the same cadence, fishing the widened
    // trending pool for wide-day-range candidates the sentiment gate
    // would have skipped.
    await maybeDiversify(this.discoveryDeps(nowTs));
  }

  async runDiscoveryVolatile(nowTs: number): Promise<void> {
    const s = this.config.settings;
    if (!s.enabled || nowTs - this.lastVolatileDiscoverTs < s.discover_volatile_sec / Math.max(1, s.discovery_boost || 1)) return;
    this.lastVolatileDiscoverTs = nowTs;
    await maybeDiscoverVolatile(this.discoveryDeps(nowTs));
  }
}

// Seeds a symbol's live tape from its cached 5-day/5-minute bars:
// the session's bars (today, UTC day) become priceHistory samples.
// This is what kills the "not enough swing history" dead zone -- a
// symbol opened mid-session starts with a mature tape instead of
// waiting many minutes of rotation to accumulate 5 samples.
function backfillTapeFromBars(state: SymbolState, bars: Bar[], nowTs: number): void {
  if (state.priceHistory.length >= 5) return; // tape already live
  const dayStart = Math.floor(nowTs / 86400) * 86400;
  const session = bars.filter((b) => b.t >= dayStart && b.t <= nowTs && b.c > 0);
  if (session.length < 5) return;
  for (const b of session) {
    state.priceHistory.push([b.t, b.c]);
  }
  state.priceHistory.sort((a, b) => a[0] - b[0]);
}
