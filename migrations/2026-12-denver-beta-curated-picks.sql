-- Denver metro beta: move the curated December picks (events_staging,
-- launch_group 'denver_beta_dec', 65 rows, all in beta towns) into events.
--
-- Run AFTER the feature-flag PR is deployed and BEFORE flipping
-- DENVER_METRO_PUBLIC. Every row is in a beta town, so the flag keeps them
-- off the public site until launch; the moment the flag turns on they show
-- with everything else. Preview them first with ?ff_denver=1.
--
-- Safe to re-run: skips any row already in events (title + city +
-- day_of_week + start_time, plus event_date for dated rows), and only
-- copies dated rows that haven't passed.
INSERT INTO events (title, source, city, category, cost, age_min, age_max, day_of_week, start_time, display_time,
                    recurrence, note, source_url, verified, event_date, season_start, season_end,
                    is_special, special_reason, duration_minutes, source_id, excluded_ranges)
SELECT s.title, s.source, s.city, s.category, s.cost, s.age_min, s.age_max, s.day_of_week, s.start_time, s.display_time,
       s.recurrence, s.note, s.source_url, s.verified, s.event_date, s.season_start, s.season_end,
       s.is_special, s.special_reason, s.duration_minutes, s.source_id, s.excluded_ranges
FROM events_staging s
WHERE s.launch_group = 'denver_beta_dec'
  AND (s.recurrence != 'dated' OR s.event_date >= date('now', '-6 hours'))
  AND NOT EXISTS (
    SELECT 1 FROM events e
    WHERE e.title = s.title AND e.city = s.city AND e.day_of_week = s.day_of_week AND e.start_time = s.start_time
      AND COALESCE(e.event_date, '') = COALESCE(s.event_date, '')
  );
