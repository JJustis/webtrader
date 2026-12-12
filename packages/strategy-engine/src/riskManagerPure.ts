// Ported from c++trader/src/risk/RiskManager.h (the free-function,
// stateless risk checks -- distinct from AccountRiskManager, which is
// the stateful account-wide policy layer). These are pure predicates
// used directly inside evaluate()/buyLow().

export function hasSufficientCash(cost: number, committed: number, cash: number): boolean {
  return cost + committed <= cash;
}

export function hasPositionCapacity(openCount: number, maxPositions: number): boolean {
  return openCount < maxPositions;
}

export function isPanicLoss(
  pct: number,
  unrealizedDollars: number,
  panicLossPct: number,
  panicLossDollars: number
): boolean {
  return pct <= panicLossPct || unrealizedDollars <= panicLossDollars;
}
