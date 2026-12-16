-- Past-event archive (admin site, Dec 2026). RUN BEFORE MERGING the PR that adds
-- archivePastEvents(): it's additive, and the new code reads events_archive (share-link
-- fallback, source freshness), so the table has to exist when the code deploys.
-- Nothing moves until the code runs (daily cron, or admin > Pipeline > "Archive now").
--
-- Same columns as `events` plus archived_at, without the CHECK / unique constraints:
-- these rows are history and never go back through ingest or approval.
CREATE TABLE IF NOT EXISTS events_archive (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT,
  city TEXT,
  category TEXT,
  cost TEXT,
  age_min REAL,
  age_max REAL,
  day_of_week TEXT,
  start_time TEXT,
  display_time TEXT,
  recurrence TEXT,
  note TEXT,
  source_url TEXT,
  verified INTEGER,
  last_scraped_at TEXT,
  created_at TEXT,
  libcal_event_id TEXT,
  event_date TEXT,
  season_start TEXT,
  season_end TEXT,
  is_special INTEGER,
  special_reason TEXT,
  duration_minutes INTEGER,
  source_id INTEGER,
  excluded_ranges TEXT,
  partner_id TEXT,
  promo_type TEXT,
  archived_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_events_archive_source_created ON events_archive(source_id, created_at);
CREATE INDEX IF NOT EXISTS idx_events_archive_date ON events_archive(event_date);
