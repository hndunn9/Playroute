-- Holiday checker (src/holidays.js). New table only, so it runs BEFORE the merge.
-- One row per listing per holiday: two separate checks, the owner's say, and
-- whether the checker itself hid the listing that day.
CREATE TABLE IF NOT EXISTS holiday_checks (
  event_id INTEGER NOT NULL,
  holiday_date TEXT NOT NULL,
  pass1 TEXT CHECK (pass1 IN ('running','closed','unknown')),
  pass1_url TEXT, pass1_note TEXT, pass1_at TEXT,
  pass2 TEXT CHECK (pass2 IN ('running','closed','unknown')),
  pass2_url TEXT, pass2_note TEXT, pass2_at TEXT,
  owner TEXT CHECK (owner IN ('running','closed')),
  hidden INTEGER NOT NULL DEFAULT 0,
  hidden_reason TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (event_id, holiday_date)
);
CREATE INDEX IF NOT EXISTS idx_holiday_checks_date ON holiday_checks(holiday_date);
