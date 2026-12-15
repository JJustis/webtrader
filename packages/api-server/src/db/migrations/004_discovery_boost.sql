-- Feed-reader aggressiveness multiplier (web-port addition): 1 = the
-- C++ discovery behavior untouched, up to 5 = ~5x the trending
-- candidates pulled/scanned per cycle, ~5x faster discovery cycles,
-- and ~5x the concurrent position slots for the algorithm to bid on.
ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS discovery_boost DOUBLE PRECISION NOT NULL DEFAULT 1;
