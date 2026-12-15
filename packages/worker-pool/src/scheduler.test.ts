import { describe, it, expect, afterEach } from "vitest";
import { Scheduler } from "./scheduler.js";
import { defaultStrategySettings } from "@cpptrader/shared";
import { fileURLToPath } from "node:url";

// Real worker_thread integration test -- spawns the actual compiled
// accountWorker.js, sends real messages through the real protocol, and
// verifies a full init -> ready -> tick -> snapshot round trip. The
// worker's own YahooMarketData will make REAL network calls to Yahoo
// Finance (no mocking across the worker_thread boundary is practical
// here, since the worker has its own V8 instance/module graph) --
// this test is deliberately scoped to verify the PLUMBING works
// (messages flow, snapshots arrive, shutdown is clean), not to assert
// specific trading decisions (those are already exhaustively covered
// by strategy-engine's own unit tests against fixtures).
const WORKER_PATH = fileURLToPath(new URL("../dist/accountWorker.js", import.meta.url));

describe("Scheduler + AccountWorker integration", () => {
  let scheduler: Scheduler;

  afterEach(async () => {
    if (scheduler) await scheduler.stopAll();
  });

  it("starts an account worker and reaches ready state", async () => {
    scheduler = new Scheduler(WORKER_PATH);
    await scheduler.startAccount({
      accountId: "acct-1",
      variant: "yahoo_only",
      startingCash: 10000,
      settings: { ...defaultStrategySettings(), enabled: false }, // disabled -- no real trading decisions during this plumbing test
      mirrorCredentials: null,
      displayCredentials: null,
      manualOverrides: new Map(),
      openSymbols: [],
    });

    expect(scheduler.isRunning("acct-1")).toBe(true);
    expect(scheduler.runningAccountIds()).toEqual(["acct-1"]);
  }, 15000);

  it("ticking produces a snapshot with the expected starting cash", async () => {
    scheduler = new Scheduler(WORKER_PATH);
    await scheduler.startAccount({
      accountId: "acct-2",
      variant: "yahoo_only",
      startingCash: 5000,
      settings: { ...defaultStrategySettings(), enabled: false },
      mirrorCredentials: null,
      displayCredentials: null,
      manualOverrides: new Map(),
      openSymbols: [], // no symbols -- tick should still complete and snapshot cleanly
    });

    scheduler.tick("acct-2", Date.now() / 1000);
    await new Promise((r) => setTimeout(r, 500)); // let the async tick handler finish

    const snapshot = scheduler.getSnapshot("acct-2");
    expect(snapshot).not.toBeNull();
    expect(snapshot!.cash).toBe(5000);
    expect(snapshot!.realizedPnl).toBe(0);
    expect(snapshot!.orders).toEqual([]);
  }, 15000);

  it("two accounts run as fully independent workers (different starting cash each)", async () => {
    scheduler = new Scheduler(WORKER_PATH);
    await Promise.all([
      scheduler.startAccount({
        accountId: "acct-a",
        variant: "paper_mirror",
        startingCash: 1000,
        settings: { ...defaultStrategySettings(), enabled: false },
        mirrorCredentials: null,
        displayCredentials: null,
        manualOverrides: new Map(),
        openSymbols: [],
      }),
      scheduler.startAccount({
        accountId: "acct-b",
        variant: "live_mirror",
        startingCash: 2000,
        settings: { ...defaultStrategySettings(), enabled: false },
        mirrorCredentials: null,
        displayCredentials: null,
        manualOverrides: new Map(),
        openSymbols: [],
      }),
    ]);

    scheduler.tickAll(Date.now() / 1000);
    await new Promise((r) => setTimeout(r, 500));

    const snapA = scheduler.getSnapshot("acct-a");
    const snapB = scheduler.getSnapshot("acct-b");
    expect(snapA!.cash).toBe(1000);
    expect(snapB!.cash).toBe(2000);
  }, 15000);

  it("openSymbol (the Add-stock path) shows the symbol on the next snapshot", async () => {
    scheduler = new Scheduler(WORKER_PATH);
    await scheduler.startAccount({
      accountId: "acct-add",
      variant: "yahoo_only",
      startingCash: 10000,
      settings: { ...defaultStrategySettings(), enabled: false },
      mirrorCredentials: null,
      displayCredentials: null,
      manualOverrides: new Map(),
      openSymbols: [],
    });

    scheduler.openSymbol("acct-add", "AAPL"); // the exact call the /open-symbol route makes
    // Wait for the worker to process it and emit a fresh snapshot.
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 200));
      if (scheduler.getSnapshot("acct-add")?.openSymbols.includes("AAPL")) break;
    }
    expect(scheduler.getSnapshot("acct-add")?.openSymbols).toContain("AAPL");
  }, 15000);

  it("stopAccount cleanly removes the account from the running set", async () => {
    scheduler = new Scheduler(WORKER_PATH);
    await scheduler.startAccount({
      accountId: "acct-stop",
      variant: "yahoo_only",
      startingCash: 10000,
      settings: { ...defaultStrategySettings(), enabled: false },
      mirrorCredentials: null,
      displayCredentials: null,
      manualOverrides: new Map(),
      openSymbols: [],
    });
    expect(scheduler.isRunning("acct-stop")).toBe(true);

    await scheduler.stopAccount("acct-stop");
    expect(scheduler.isRunning("acct-stop")).toBe(false);
    expect(scheduler.runningAccountIds()).toEqual([]);
  }, 15000);

  it("refuses to start an account that's already running", async () => {
    scheduler = new Scheduler(WORKER_PATH);
    await scheduler.startAccount({
      accountId: "acct-dup",
      variant: "yahoo_only",
      startingCash: 10000,
      settings: { ...defaultStrategySettings(), enabled: false },
      mirrorCredentials: null,
      displayCredentials: null,
      manualOverrides: new Map(),
      openSymbols: [],
    });

    await expect(
      scheduler.startAccount({
        accountId: "acct-dup",
        variant: "yahoo_only",
        startingCash: 10000,
        settings: { ...defaultStrategySettings(), enabled: false },
        mirrorCredentials: null,
        displayCredentials: null,
        manualOverrides: new Map(),
        openSymbols: [],
      })
    ).rejects.toThrow(/already running/);
  }, 15000);
});
