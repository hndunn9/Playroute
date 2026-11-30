-- RETIRED (Nov 30, 2026). Do not restore the old INSERT.
--
-- This used to copy the curated December picks (events_staging,
-- launch_group 'denver_beta_dec') straight into events. The picks now go
-- through the admin review queue instead (pending_events, dedup keys
-- 'curated-dec26:...'), so copying them into events would make every
-- approval a duplicate of a live row.
--
-- Left as a harmless no-op so a rerun changes nothing.
SELECT 1 WHERE 0;
