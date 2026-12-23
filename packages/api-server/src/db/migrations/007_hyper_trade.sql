-- Hyper-trade mode: buy at market on each spike low, rest the next
-- spike's sell immediately, quarter-length cooldowns.
ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS hyper_trade BOOLEAN NOT NULL DEFAULT FALSE;
