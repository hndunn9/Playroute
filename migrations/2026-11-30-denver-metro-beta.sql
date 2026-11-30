-- Denver metro beta. Run BEFORE the denver-metro-beta PR is merged (CLAUDE.md:
-- new scrape_sources rows go in first so the Run button is there on deploy).
-- 1) jcpl_arvada now keeps every JCPL branch, each under its own city.
UPDATE scrape_sources
SET city = 'Multi-city',
    platform = 'Jefferson County Public Library (BiblioCommons, every branch)',
    base_url = 'https://jeffcolibrary.bibliocommons.com/v2/events',
    notes = 'Gateway API, all branches (Arvada, Lakewood, Golden, Wheat Ridge, Littleton, Evergreen, Conifer, Edgewater). source_key kept as jcpl_arvada. Unplaced branch codes are logged as [jcpl] warnings.'
WHERE source_key = 'jcpl_arvada';
-- 2) Denver Public Library (LibCal list, all public calendars). Review-only.
INSERT INTO scrape_sources (city, platform, base_url, adapter_type, notes, mode, method, cadence, confidence, auto_publish, enabled, source_key)
VALUES ('Denver', 'Denver Public Library (LibCal)', 'https://denverlibrary.libcal.com/calendar', 'scraper',
 'LibCal /ajax/calendar/list?c=-1 (calendar id not confirmed). Every branch is city Denver, branch in source. All results go to review.',
 'auto', 'libcal_json', 'weekly-b', 'review', 0, 1, 'denver_library');
