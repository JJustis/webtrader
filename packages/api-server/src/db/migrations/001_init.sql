-- Initial schema for the multi-user web trading platform.
-- Mirrors PersistenceStore.cpp's JSON schema (see the plan doc's
-- "Database schema" section) plus multi-user normalization: every
-- per-account table is keyed off accounts.id, and accounts are owned
-- by users.id, so one user can run multiple independent strategy
-- accounts (e.g. a paper-mirror account AND a live-mirror account
-- AND a Yahoo-only account, matching the three strategy variants).

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Alpaca credentials are encrypted at rest (envelope-encrypted via the
-- app's own KMS-backed key, never plaintext in the column) -- see
-- credentials.ts. is_paper distinguishes a user's paper vs live key
-- pair; Alpaca issues genuinely separate credentials per account type,
-- so a user may have zero, one, or both rows.
CREATE TABLE alpaca_credentials (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_paper BOOLEAN NOT NULL,
    api_key_encrypted TEXT NOT NULL,
    api_secret_encrypted TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, is_paper)
);

-- One row per independently-running strategy instance a user owns.
-- strategy_variant distinguishes the three fill/price models:
--   'paper_mirror' -- LocalBroker decides fills off Yahoo prices,
--                     mirrors each real fill onto the user's Alpaca
--                     PAPER account (PaperTrader3's model).
--   'live_mirror'  -- same, but mirrors onto Alpaca LIVE (real money,
--                     PaperTrader4's model) -- gated behind a later
--                     phase per the plan, not enabled at signup.
--   'yahoo_only'   -- LocalBroker decides fills off Yahoo prices with
--                     NO Alpaca mirroring at all -- pure paper trading
--                     for when Alpaca's market data/trading API is
--                     closed/unavailable (the user's explicit Dec 2026
--                     request). Still shows the real Alpaca price
--                     alongside the live Yahoo price for comparison
--                     when credentials are configured, same as the
--                     desktop app's "Alpaca Live" column -- that's a
--                     read-only quote fetch, independent of whether
--                     this variant mirrors any fills.
CREATE TYPE strategy_variant AS ENUM ('paper_mirror', 'live_mirror', 'yahoo_only');

CREATE TABLE accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    strategy_variant strategy_variant NOT NULL,
    cash DOUBLE PRECISION NOT NULL,
    starting_cash DOUBLE PRECISION NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, name)
);

CREATE TABLE positions (
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    shares INTEGER NOT NULL DEFAULT 0,
    avg_price DOUBLE PRECISION NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, symbol)
);

CREATE TYPE order_side AS ENUM ('BUY', 'SELL');
CREATE TYPE order_status AS ENUM
    ('OPEN', 'FILLED', 'CANCELLED', 'REJECTED', 'PENDING_PARENT', 'SUBMITTING', 'EXPIRED');

-- Mirrors models.h's Order struct field-for-field.
CREATE TABLE orders (
    id TEXT PRIMARY KEY,
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    side order_side NOT NULL,
    shares INTEGER NOT NULL,
    limit_price DOUBLE PRECISION NOT NULL DEFAULT 0,
    created_ts DOUBLE PRECISION NOT NULL,
    status order_status NOT NULL DEFAULT 'OPEN',
    filled_price DOUBLE PRECISION NOT NULL DEFAULT 0,
    filled_ts DOUBLE PRECISION NOT NULL DEFAULT 0,
    pnl DOUBLE PRECISION NOT NULL DEFAULT 0,
    parent_id TEXT,
    child_id TEXT,
    note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_orders_account_symbol ON orders(account_id, symbol);
CREATE INDEX idx_orders_account_status ON orders(account_id, status);

CREATE TABLE manual_overrides (
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    symbol TEXT NOT NULL,
    buy_price DOUBLE PRECISION,
    sell_price DOUBLE PRECISION,
    dollars DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (account_id, symbol)
);

-- Time series for the dashboard's Profit Timeline chart -- mirrors
-- UiApp's EquitySamplePoint, sampled every 30s per the desktop app's
-- cadence (see sampleEquity()).
CREATE TABLE equity_history (
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    ts DOUBLE PRECISION NOT NULL,
    equity DOUBLE PRECISION NOT NULL,
    realized_pnl DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (account_id, ts)
);

-- Mirrors StrategySettings exactly (see @cpptrader/shared) -- every
-- field the C++ AutoTraderBot exposes as a tunable, including the
-- five fields (aged_profit_take_dollars, downtrend_sell_rise_pct,
-- discover_volatile_sec, discover_min_volatility_pct,
-- discover_min_rise_pct) that were a confirmed gap in the C++ app's
-- own PersistenceStore -- included here from day one.
CREATE TABLE strategy_settings (
    account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT false,
    trade_dollars DOUBLE PRECISION NOT NULL DEFAULT 1000.0,
    take_profit_pct DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    max_positions INTEGER NOT NULL DEFAULT 5,
    cooldown_sec DOUBLE PRECISION NOT NULL DEFAULT 30.0,
    research_sec DOUBLE PRECISION NOT NULL DEFAULT 90.0,
    auto_discover BOOLEAN NOT NULL DEFAULT true,
    discover_sec DOUBLE PRECISION NOT NULL DEFAULT 120.0,
    discover_min_sentiment INTEGER NOT NULL DEFAULT 2,
    discover_volatile_sec DOUBLE PRECISION NOT NULL DEFAULT 360.0,
    discover_min_volatility_pct DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    discover_min_rise_pct DOUBLE PRECISION NOT NULL DEFAULT 2.0,
    swing_window_sec DOUBLE PRECISION NOT NULL DEFAULT 300.0,
    aggressiveness DOUBLE PRECISION NOT NULL DEFAULT 0.3,
    profit_lock_dollars DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    aged_profit_take_dollars DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    downtrend_sell_rise_pct DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    min_loss_exit_age_sec DOUBLE PRECISION NOT NULL DEFAULT 300.0,
    panic_loss_pct DOUBLE PRECISION NOT NULL DEFAULT -5.0,
    panic_loss_dollars DOUBLE PRECISION NOT NULL DEFAULT -50.0,
    fast_drop_dollars DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    fast_drop_window_sec DOUBLE PRECISION NOT NULL DEFAULT 20.0,
    trend_reversal_dollars DOUBLE PRECISION NOT NULL DEFAULT 5.0,
    trend_reversal_pct DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    trend_reversal_arm_dollars DOUBLE PRECISION NOT NULL DEFAULT 1.0
);

-- Per-user GA genome state -- see GeneticTuner.ts's header comment for
-- why this cannot be shared across users (it evolves on that specific
-- user's own realized trade P&L sequence).
CREATE TABLE ga_state (
    account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    population JSONB NOT NULL,
    train_fitness JSONB NOT NULL,
    validation_fitness JSONB NOT NULL,
    trade_count INTEGER NOT NULL DEFAULT 0,
    best_idx INTEGER NOT NULL DEFAULT 0,
    trades_since_evolve INTEGER NOT NULL DEFAULT 0,
    generation INTEGER NOT NULL DEFAULT 0
);

-- Account-wide risk policy state -- a real improvement over the C++
-- app, which deliberately does NOT persist this (see
-- AccountRiskManager.h's header comment: "daily loss limits reset with
-- the trading day, not the app's lifetime"). Persisting it here means
-- a worker restart mid-day doesn't silently reset a tripped kill
-- switch, which the C++ app's in-memory-only design can't guarantee.
CREATE TABLE risk_state (
    account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    today_pnl DOUBLE PRECISION NOT NULL DEFAULT 0,
    today_day_marker INTEGER NOT NULL DEFAULT -1,
    kill_switch_active BOOLEAN NOT NULL DEFAULT false
);

-- SHARED across all users, keyed by symbol only -- not per-account.
-- Sentiment is purely a function of public news headlines (see
-- sentiment.ts), not of any individual user's trading, so there is no
-- reason to duplicate this computation/storage per user the way
-- ga_state and risk_state must be kept separate.
CREATE TABLE sentiment_cache (
    symbol TEXT PRIMARY KEY,
    score INTEGER NOT NULL DEFAULT 0,
    headline TEXT NOT NULL DEFAULT '',
    seen_headlines JSONB NOT NULL DEFAULT '[]',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
