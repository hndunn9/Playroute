-- Playroute Plus renewal notices + auto-renew state.
-- Additive (new columns and a new table the code reads and writes). Run BEFORE merging
-- the PR that adds renewal notices. Applied to playroute-db on 2026-12-13.

ALTER TABLE plus_entitlements ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plus_entitlements ADD COLUMN renewal_amount_cents INTEGER;
CREATE INDEX IF NOT EXISTS idx_plus_entitlements_period_end ON plus_entitlements(current_period_end);

-- One row per notice per renewal period. kind: annual_notice (25-40 days out,
-- required in Colorado) | reminder_7. cancel_token_hash backs the one-step
-- "turn off auto-renewal" link in the email (valid until period_end).
CREATE TABLE IF NOT EXISTS plus_renewal_notices (
  user_id INTEGER NOT NULL,
  period_end TEXT NOT NULL,
  kind TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  days_left INTEGER,
  late INTEGER NOT NULL DEFAULT 0,
  cancel_token_hash TEXT,
  PRIMARY KEY (user_id, period_end, kind)
);
CREATE INDEX IF NOT EXISTS idx_plus_notices_token ON plus_renewal_notices(cancel_token_hash);
