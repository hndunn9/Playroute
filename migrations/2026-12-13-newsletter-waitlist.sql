-- Denver metro newsletter waitlist. ALREADY RUN against D1 on 2026-12-13, BEFORE the PR merged:
-- /api/subscribe {waitlist:"denver"} writes here, so the table must exist when the code deploys.
-- Kept apart from `subscribers` on purpose: the weekly send reads subscribers WHERE active = 1,
-- and the email is Boulder-area only.
CREATE TABLE IF NOT EXISTS newsletter_waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  region TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(email, region)
);
