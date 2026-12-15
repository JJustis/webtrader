-- Aggressive stock diversifier (web-port addition): 1 = off (only the
-- sentiment/volatility discovery gates decide what gets watched);
-- above 1, remaining feed candidates are graded by their day range and
-- the widest-ranging ones are opened to be traded by the same
-- strategy rules, bypassing only the discovery sentiment gate.
ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS diversifier_boost DOUBLE PRECISION NOT NULL DEFAULT 1;
