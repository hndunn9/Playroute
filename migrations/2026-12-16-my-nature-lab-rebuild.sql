-- My Nature Lab rebuild (src/my-nature-lab.js). Run AFTER the PR is merged and deployed.
-- (Step 1 is harmless before the merge and was already applied on 2026-12-16.)

-- 1. Link the hand-kept rows to the source, so the runner can compare Story Time with them
--    and the freshness view counts them.
UPDATE events SET source_id = 31 WHERE id IN (1604, 1605, 1609) AND source = 'My Nature Lab';

-- 2. Re-enable the source (paused since 2026-10-01) and check it weekly instead of monthly,
--    so a Story Time pause or restart shows up within a week.
UPDATE scrape_sources
   SET enabled = 1,
       cadence = 'weekly-c',
       last_found = NULL,
       notes = 'Rebuilt 2026-12-16 (src/my-nature-lab.js): queues dated special events from /special-events (next 90 days) and flags when the site''s Story Time state (paused banner, days, time) disagrees with the weekly Story Time rows (source_id 31). Was disabled 2026-10-01 after the old parser made garbled titles.'
 WHERE id = 31 AND source_key = 'my_nature_lab';
