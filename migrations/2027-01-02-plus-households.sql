-- Playroute Plus households: one $20/year membership shared by up to 3 people
-- (the payer included), plus a sign-in log used for the 3-devices-per-person
-- limit and the admin "heavy sign-in churn" flag. New tables only.
--
-- Safe to merge BEFORE running: while PLUS_HOUSEHOLDS_PUBLIC (src/plus-household.js)
-- is false, live pages never read these tables, and the admin renewals list
-- skips the household column with a note. Run it before trying the ?ff_plus=1
-- preview or flipping the flag, because both read and write these tables.

-- One row per invite. A row becomes a member when the invited address signs in
-- (the invite's one-time link, or an emailed code). removed_at ends it, for an
-- invite cancelled, a member removed by the payer, or a member who left.
-- invite_token_hash = sha256 of the emailed link's token; the token is never stored.
CREATE TABLE IF NOT EXISTS plus_household_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id INTEGER NOT NULL,
  email TEXT NOT NULL,
  member_user_id INTEGER,
  invited_at TEXT NOT NULL,
  invite_expires_at TEXT,
  invite_token_hash TEXT,
  sent_count INTEGER NOT NULL DEFAULT 1,
  last_sent_at TEXT,
  joined_at TEXT,
  removed_at TEXT,
  removed_by TEXT -- owner | member
);
CREATE INDEX IF NOT EXISTS idx_household_owner ON plus_household_members(owner_user_id, invited_at);
CREATE INDEX IF NOT EXISTS idx_household_email ON plus_household_members(email);
CREATE INDEX IF NOT EXISTS idx_household_member ON plus_household_members(member_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_household_token ON plus_household_members(invite_token_hash) WHERE invite_token_hash IS NOT NULL;
-- A person can be in one household at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_household_one_active ON plus_household_members(member_user_id) WHERE member_user_id IS NOT NULL AND removed_at IS NULL;

-- One row per new sign-in (code, link, invite or paid checkout).
-- signed_out_devices = older sign-ins ended to keep the person at 3 devices.
-- Rows older than 90 days are purged at the person's next sign-in.
CREATE TABLE IF NOT EXISTS plus_signins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  signed_out_devices INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_plus_signins_user ON plus_signins(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_plus_signins_created ON plus_signins(created_at);
