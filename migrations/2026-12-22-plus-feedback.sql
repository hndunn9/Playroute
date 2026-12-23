-- Run BEFORE merging (new table, additive): answers from the Plus notice.
CREATE TABLE IF NOT EXISTS plus_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  choice TEXT,
  message TEXT,
  email TEXT,
  source TEXT NOT NULL DEFAULT 'app',
  ip_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_plus_feedback_created ON plus_feedback(created_at);
CREATE INDEX IF NOT EXISTS idx_plus_feedback_ip ON plus_feedback(ip_hash, created_at);
