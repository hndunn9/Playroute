-- Playroute Plus: accounts, sessions, email sign-in codes, memberships, Stripe events.
-- Additive (new tables only). Run BEFORE merging the Plus PR: the preview routes
-- (?ff_plus=1) read and write these tables as soon as the code deploys.
-- Applied to playroute-db on 2026-12-13 before the PR was opened.

CREATE TABLE IF NOT EXISTS plus_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  stripe_customer_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_plus_users_customer ON plus_users(stripe_customer_id);

-- token_hash = sha256 of the cookie value; the raw token is never stored.
CREATE TABLE IF NOT EXISTS plus_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  renewed_at TEXT,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_plus_sessions_user ON plus_sessions(user_id);

CREATE TABLE IF NOT EXISTS plus_login_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  magic_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_plus_codes_email ON plus_login_codes(email, created_at);
CREATE INDEX IF NOT EXISTS idx_plus_codes_magic ON plus_login_codes(magic_hash);

-- source: stripe | stripe_test | mock. Test and mock rows only count in a
-- ?ff_plus preview or for PLUS_TEST_EMAILS (see entitlementActive in src/plus.js).
CREATE TABLE IF NOT EXISTS plus_entitlements (
  user_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL,
  source TEXT NOT NULL,
  current_period_end TEXT,
  stripe_subscription_id TEXT,
  stripe_event_created INTEGER,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plus_stripe_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  created INTEGER,
  received_at TEXT NOT NULL
);
