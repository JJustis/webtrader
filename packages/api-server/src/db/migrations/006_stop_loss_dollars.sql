-- Configurable hard stop loss, in dollars PER SHARE. A position whose
-- unrealized P&L reaches -stop_loss_dollars is sold at market
-- immediately, ignoring minimum-hold and green-only rules.
-- 0 disables the hard stop entirely. Default 5.0 = the original
-- hard-coded behavior.
ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS stop_loss_dollars DOUBLE PRECISION NOT NULL DEFAULT 5.0;
