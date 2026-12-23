-- Run BEFORE merging the PR (additive): the sign-in email endpoint now limits
-- how many codes one connection can request, not just one address.
-- ip_hash is a one-way hash that changes daily; rows are purged after 2 days.
ALTER TABLE plus_login_codes ADD COLUMN ip_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_plus_codes_ip ON plus_login_codes(ip_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_plus_codes_created ON plus_login_codes(created_at);
