import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { AvgProfitRates } from "./AvgProfitRates";

describe("AvgProfitRates", () => {
  it("shows '--' placeholders when fewer than 25% of each window has elapsed", () => {
    // Only 10 seconds of real history -- far less than 25% of even the
    // 60s window, so every rate should show as a placeholder rather
    // than a wildly extrapolated number (the bug confirmed live on the
    // desktop app: a one-time blip read as a multi-hundred-thousand-
    // dollar-per-minute "profit rate").
    const history = [
      { ts: 1000, equity: 10000, realizedPnl: 0 },
      { ts: 1010, equity: 10001, realizedPnl: 1 },
    ];
    render(<AvgProfitRates history={history} />);
    expect(screen.getByText("--/min")).toBeTruthy();
    expect(screen.getByText("--/hr")).toBeTruthy();
    expect(screen.getByText("--/day")).toBeTruthy();
  });

  it("computes a real /min rate once >= 25% of the 60s window has elapsed", () => {
    const history = [
      { ts: 1000, equity: 10000, realizedPnl: 0 },
      { ts: 1020, equity: 10006, realizedPnl: 6 }, // 20s elapsed (>= 15s = 25% of 60s), +$6 over 20s
    ];
    render(<AvgProfitRates history={history} />);
    // rate = 6 / 20 * 60 = 18.00
    expect(screen.getByText("+18.00/min")).toBeTruthy();
    // 60s/3600s windows still haven't elapsed enough
    expect(screen.getByText("--/hr")).toBeTruthy();
    expect(screen.getByText("--/day")).toBeTruthy();
  });

  it("shows a negative rate in red-equivalent text without a '+' prefix", () => {
    const history = [
      { ts: 1000, equity: 10000, realizedPnl: 0 },
      { ts: 1020, equity: 9994, realizedPnl: -6 },
    ];
    render(<AvgProfitRates history={history} />);
    expect(screen.getByText("-18.00/min")).toBeTruthy();
  });

  it("shows the gathering-data message with fewer than 2 samples", () => {
    render(<AvgProfitRates history={[{ ts: 1000, equity: 10000, realizedPnl: 0 }]} />);
    expect(screen.getByText("Avg profit rate: gathering data...")).toBeTruthy();
  });
});
