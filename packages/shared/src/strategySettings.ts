// Ported directly from c++trader/src/autotrader_bot.h's public config
// fields (the ones persisted per-user in strategy_settings). Every
// default value here matches the C++ field's in-class default exactly
// -- see autotrader_bot.h for the full reasoning behind each knob.
export interface StrategySettings {
  enabled: boolean;
  // Hyper-trade mode (web-port addition): buy at market on each spike
  // low and rest a sell for the next spike high immediately -- no
  // minimum hold between pairs, quarter-length cooldowns. Trades the
  // same gates; only the pace changes. Default off.
  hyper_trade: boolean;
  trade_dollars: number;
  take_profit_pct: number;
  max_positions: number;
  cooldown_sec: number;
  research_sec: number;
  auto_discover: boolean;
  discover_sec: number;
  discover_min_sentiment: number;
  discover_volatile_sec: number;
  discover_min_volatility_pct: number;
  discover_min_rise_pct: number;
  // Web-port addition: feed-reader aggressiveness multiplier. 1 = the
  // C++ behavior untouched; up to 5 = roughly five times as many
  // trending candidates pulled, scanned, checked against news, and
  // allowed as concurrent positions for the algorithm to bid on (and
  // discovery cycles run ~5x as often). See effectiveMaxPositions().
  discovery_boost: number;
  // Web-port addition: aggressive stock diversifier. 1 = off (only the
  // sentiment/volatility gates decide what gets watched). Above 1, the
  // feed's remaining candidates are graded by their day range
  // (high-low span) and the widest-ranging ones are opened to be
  // traded by the SAME strategy rules -- no sentiment gate, everything
  // else identical. See maybeDiversify().
  diversifier_boost: number;
  swing_window_sec: number;
  aggressiveness: number;
  profit_lock_dollars: number;
  aged_profit_take_dollars: number;
  downtrend_sell_rise_pct: number;
  min_loss_exit_age_sec: number;
  panic_loss_pct: number;
  panic_loss_dollars: number;
  fast_drop_dollars: number;
  fast_drop_window_sec: number;
  // Hard stop loss in dollars PER SHARE: a position whose unrealized
  // P&L reaches -stop_loss_dollars is sold at market immediately,
  // ignoring minimum-hold and green-only rules. 0 disables it.
  stop_loss_dollars: number;
  /** Cull a ticker from tradeability when its lifetime trading loss reaches this many dollars. 0 = off. */
  cull_stock_loss_dollars: number;
  trend_reversal_dollars: number;
  trend_reversal_pct: number;
  trend_reversal_arm_dollars: number;
}

export function defaultStrategySettings(): StrategySettings {
  return {
    enabled: false,
    hyper_trade: false,
    trade_dollars: 1000.0,
    take_profit_pct: 3.0,
    max_positions: 5,
    cooldown_sec: 30.0,
    research_sec: 90.0,
    auto_discover: true,
    discover_sec: 120.0,
    discover_min_sentiment: 2,
    discover_volatile_sec: 360.0,
    discover_min_volatility_pct: 3.0,
    discover_min_rise_pct: 2.0,
    discovery_boost: 1.0,
    diversifier_boost: 1.0,
    swing_window_sec: 300.0,
    aggressiveness: 0.3,
    profit_lock_dollars: 0.5, // sell a position once its profit reaches this
    aged_profit_take_dollars: 3.0,
    downtrend_sell_rise_pct: 1.0,
    min_loss_exit_age_sec: 300.0,
    panic_loss_pct: -5.0,
    panic_loss_dollars: -50.0,
    fast_drop_dollars: 5.0,
    fast_drop_window_sec: 20.0,
    stop_loss_dollars: 5.0,
    cull_stock_loss_dollars: 15.0, // hard stop: sell at market at -$5/share; 0 = off
    trend_reversal_dollars: 5.0,
    trend_reversal_pct: 1.0,
    trend_reversal_arm_dollars: 1.0,
  };
}

// Ported from AccountRiskConfig in c++trader/src/risk/AccountRiskManager.h.
export interface AccountRiskConfig {
  max_daily_loss_dollars: number; // kill switch: halt new entries once crossed
  max_symbol_exposure_pct: number; // max % of equity in any one symbol
  max_trades_per_window: number; // rate limit
  trade_rate_window_sec: number;
  duplicate_order_window_sec: number; // suppress identical same-symbol/side orders this close together
}

export function defaultAccountRiskConfig(): AccountRiskConfig {
  return {
    max_daily_loss_dollars: -500.0,
    max_symbol_exposure_pct: 50.0,
    max_trades_per_window: 10,
    trade_rate_window_sec: 60.0,
    duplicate_order_window_sec: 2.0,
  };
}

// Ported from GeneticTuner's Genome in c++trader/src/strategies/GeneticTuner.h.
export interface Genome {
  buffer_pct: number; // [0.0005, 0.0025]
  cooldown_sec: number; // [3, 45]
  momentum_guard_pct: number; // [0.03, 0.40]
}

export const GENOME_BOUNDS = {
  buffer_pct: { min: 0.0005, max: 0.0025 },
  cooldown_sec: { min: 3, max: 45 },
  momentum_guard_pct: { min: 0.03, max: 0.4 },
} as const;

// Allowed range for each numeric setting a user can change over the API.
const SETTINGS_RANGES: Record<string, [number, number]> = {
  trade_dollars: [1, 1_000_000],
  take_profit_pct: [0.1, 100],
  max_positions: [1, 50],
  cooldown_sec: [0, 86400],
  research_sec: [30, 86400],
  discover_sec: [30, 86400],
  discover_min_sentiment: [-10, 100],
  discover_volatile_sec: [30, 86400],
  discover_min_volatility_pct: [0, 100],
  discover_min_rise_pct: [0, 100],
  discovery_boost: [1, 5],
  diversifier_boost: [1, 5],
  swing_window_sec: [60, 3600],
  aggressiveness: [0, 1],
  profit_lock_dollars: [0.01, 1_000_000],
  aged_profit_take_dollars: [0.01, 1_000_000],
  downtrend_sell_rise_pct: [0, 100],
  min_loss_exit_age_sec: [0, 86400],
  panic_loss_pct: [-100, -0.1],
  panic_loss_dollars: [-1_000_000, -0.01],
  fast_drop_dollars: [0.01, 1_000_000],
  stop_loss_dollars: [0, 1_000_000], // 0 disables the hard stop
  cull_stock_loss_dollars: [0, 1_000_000], // 0 disables the historical-loss cull
  fast_drop_window_sec: [1, 3600],
  trend_reversal_dollars: [0.01, 1_000_000],
  trend_reversal_pct: [0.01, 100],
  trend_reversal_arm_dollars: [0, 1_000_000],
};
const INTEGER_SETTINGS = new Set(["max_positions", "discover_min_sentiment"]);

// The feed-reader boost also widens the position cap, otherwise extra
// discovered tickers would be watched but never bid on. Base setting
// is the user's per-trade plan; the boost is how much more the whole
// funnel is allowed to run.
export function effectiveMaxPositions(settings: Pick<StrategySettings, "max_positions" | "discovery_boost">): number {
  return Math.ceil(settings.max_positions * (settings.discovery_boost || 1));
}

// Returns an error message, or null if every key in `patch` is a known
// setting with an acceptable value.
export function validateSettingsPatch(patch: unknown): string | null {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) return "settings must be an object";
  const entries = Object.entries(patch);
  if (entries.length === 0) return "no settings given";
  for (const [key, value] of entries) {
    if (key === "enabled" || key === "auto_discover" || key === "hyper_trade") {
      if (typeof value !== "boolean") return `${key} must be true or false`;
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(SETTINGS_RANGES, key)) return `unknown setting: ${key}`;
    const [min, max] = SETTINGS_RANGES[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      return `${key} must be a number from ${min} to ${max}`;
    }
    if (INTEGER_SETTINGS.has(key) && !Number.isInteger(value)) return `${key} must be a whole number`;
  }
  return null;
}
