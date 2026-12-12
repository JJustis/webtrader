-- The profit target now starts at $0.50. Accounts still on the old $5
-- default move to it; any other value was chosen by someone and stays.
ALTER TABLE strategy_settings ALTER COLUMN profit_lock_dollars SET DEFAULT 0.5;
UPDATE strategy_settings SET profit_lock_dollars = 0.5 WHERE profit_lock_dollars = 5.0;
