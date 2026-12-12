-- Everything a running account needs to resume after a restart (cash,
-- positions, orders, risk and tuner state), saved as one document so it
-- can never be half-updated.
CREATE TABLE account_state (
    account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    state JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
