-- Weekly discovery (Claude). ALREADY RUN against playroute-db on 2026-12-16,
-- BEFORE the PR that adds the admin card (CLAUDE.md: new scrape_sources rows go in first).
-- Kept here as the record. Every statement is safe to re-run.
--
-- 1) The source row the weekly Claude Duet run tags its candidates with (id 86 in prod).
INSERT INTO scrape_sources (city, platform, base_url, adapter_type, notes, mode, method, cadence, confidence, auto_publish, enabled, source_key)
SELECT 'Multi-city', 'Weekly discovery (Claude)', 'https://claude.ai', 'manual',
 'Weekly Claude Duet run (Sunday evening MT). Finds new family events with web search and inserts ONLY into pending_events (source_id = this row, dedup_key prefix llm_discovery_weekly:). Each run writes one job_runs row (job_name llm_discovery_weekly). Guide: /mnt/project-files/playroute/discovery-guide.md. Replaces the paid EventDiscoveryWorkflow LLM step.',
 'manual', 'claude_duet', 'weekly', 'review', 0, 1, 'llm_discovery_weekly'
WHERE NOT EXISTS (SELECT 1 FROM scrape_sources WHERE source_key = 'llm_discovery_weekly');

-- 2) Guard: a live event tagged with this source can only be written by the
-- approval path (handleApprovePending -> upsertEvent copies the pending row's
-- dedup_key into events.libcal_event_id). A direct INSERT fails. 86 = the row above.
CREATE TRIGGER IF NOT EXISTS trg_events_weekly_discovery_via_review
BEFORE INSERT ON events
WHEN NEW.source_id = 86
 AND NOT EXISTS (SELECT 1 FROM pending_events p WHERE p.dedup_key = NEW.libcal_event_id AND p.source_id = 86)
BEGIN
  SELECT RAISE(ABORT, 'Weekly discovery (Claude) events go live only by approval in the admin Review tab. Insert into pending_events instead.');
END;
CREATE TRIGGER IF NOT EXISTS trg_events_weekly_discovery_via_review_upd
BEFORE UPDATE OF source_id ON events
WHEN NEW.source_id = 86 AND (OLD.source_id IS NULL OR OLD.source_id != 86)
 AND NOT EXISTS (SELECT 1 FROM pending_events p WHERE p.dedup_key = NEW.libcal_event_id AND p.source_id = 86)
BEGIN
  SELECT RAISE(ABORT, 'Weekly discovery (Claude) events go live only by approval in the admin Review tab.');
END;
