-- Per-ticker historical-loss cull: when a ticker's lifetime realized
-- trading loss reaches this many dollars, it is dropped from
-- tradeability (the bot will not pick it again). 0 = off.
ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS cull_stock_loss_dollars DOUBLE PRECISION NOT NULL DEFAULT 15.0;
