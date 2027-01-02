# CLAUDE.md — working on Playroute

Context for AI assistants (and future-me) working in this repo. Keep it current:
when a rule here turns out wrong, fix it in the same PR.

## How changes ship
- **Merging to `main` deploys.** The Worker (`test`) is connected to this repo
  and redeploys ~30s after a merge. Never ask for manual paste/upload deploys.
- **Every code change goes out as a PR** for the owner to merge. Don't hand over
  files or Quick Edit instructions.
- **Database changes are not in PRs.** Data edits run directly against D1
  (`playroute-db`, id `f5da3542-a8fa-449a-9827-37d1104dd940`). Put schema or
  `scrape_sources` changes that depend on new code in `migrations/` and run them
  after the PR is merged. **Exception: an additive column the new code reads or writes
  (e.g. `ALTER TABLE … ADD COLUMN`) runs BEFORE the merge**, or saves fail between deploy
  and migration. Say so in the migration's header.
- `wrangler.jsonc` is the source of truth for bindings. `keep_vars: true` keeps
  dashboard variables across deploys; prefer bindings over dashboard vars.
- Cron triggers are capped at **5** on this account (see `wrangler.jsonc`).
  Cloudflare weekdays are **1 = Sunday … 7 = Saturday** (not 0/7 = Sunday). Use `SUN`-style names;
  `* * 7` silently ran the "Sunday" newsletter and weekly scrapers on Saturday until 2026-10.

## D1 read budget
Workers Paid since 2026-10-02 (25B rows read/month included, then billed per million). On
the free tier the 5M/day cap took the whole site down; now overruns cost money instead, so
keep reads proportional to traffic:
- **No polling.** No `setInterval`/auto-refresh in the admin or the public site. Load data
  when a view opens; refresh on a button.
- **Cache read-heavy GETs.** New aggregate/report endpoints go in `EDGE_CACHE_TTLS`
  (`src/index.js`). `?fresh=1` bypasses. Don't cache endpoints that must reflect a write
  immediately (`/api/pending-events`, `/api/sources`: a new source must show its Run button right away).
- **New `scrape_sources` rows for a new runner go in BEFORE the merge** (a Run before deploy just says
  "no runner"; scheduled runs wait for their cadence), so the Run button is there as soon as the code ships.
- **Index what you filter on.** Any new `WHERE`/`JOIN` on a growing table (page_views,
  link_clicks, events, pending_events, search_queries) needs an index; add it to a migration.
  Existing ones: `migrations/2026-10-02-read-indexes.sql`.
- **No per-row queries in loops.** Batch-load once (see `preloadIngestIndex`) instead of a
  query per candidate or per pending item.
- **Ad-hoc analysis counts too.** Check `rows_read` in the D1 response meta. Avoid
  `LIKE '%…%'` joins across big tables (one such query read ~930k rows); filter by
  `source_id`/date first, `LIMIT` exploratory queries.
- If a change could plausibly add >100k reads/day, say so in the PR description.

## Before delivering code
- `node --check src/index.js` (and the other `src/*.js` you touched).
- `npm test` (unit tests in `tests/`).
- Decode fetched feeds with `responseText(res)` / `fetchTextWithFallback`, not `res.text()`:
  `res.text()` turns non-UTF-8 bytes into U+FFFD (Boulder's Communico export has some).
- For `public/*.html`: run a real HTML tag-matching parser (htmlparser2), a real
  CSS parser, and a syntax check on the inline `<script>`. Brace-counting isn't enough.
- **No bare hex colors in `public/index.html` CSS.** Use the Granite & Glacier tokens on `:root`
  (`--on-fill` for text on colored buttons, `--photo-bg` behind product photos, `--on-dark*` on dark
  plates, `--icon-*` for category icons, `--fall-*` for the fall theme). Add a token if one is missing.
- Support / affiliate / feedback blocks all use the `.sp-card` pattern (label, one line, outline pill).
- **Never overwrite the GA4 snippet** (`G-V212HC6MVZ`) in `public/index.html`.

## Event data rules (D1 `events`)
- **Check for duplicates first**, every time: same title (loosely) + city +
  date/day + start time. A duplicate only counts at the *same location* —
  the same program at two branches or rooms is two events.
- `category` must be one of `library, rec, museum, outdoor, community,
  farmers_market` (CHECK constraint). `cost` is `free` or `paid`.
- `recurrence`: `dated` (with `event_date` YYYY-MM-DD), `weekly`, or
  `monthly-<ordinal>-<weekday>` (e.g. `monthly-first-friday`). `irregular`
  never displays.
- `season_start` / `season_end` are **MM-DD only**, never YYYY-MM-DD.
  Wraparound ranges work.
- **`duration_minutes` decides when an event drops off the app** (missing = 60 min). Approval copies it, or works it out from
  `display_time` (`src/event-length.js`). Set it on any row you write to `events` directly. Until 2026-12-31 approval lost it, so
  long events vanished an hour after they started.
- Skip dates within a recurring series with `excluded_ranges`
  (JSON `[["YYYY-MM-DD","YYYY-MM-DD"], ...]`), **not** a note in the description.
- **Never type `\u` escapes in SQL strings.** D1 stores them literally. Use real
  UTF-8 characters (–, —, ’).
- Keep descriptions short (aim under ~250 chars). No holiday-break notes, no
  history, no guesses. Use only confirmed details from the source.
- Don't assume recurring vs one-time from a single posting. Confirm it.
- Cancelled or removed events are **deleted**, not marked.
- Set `source_id` to the matching `scrape_sources` row when one exists.
- Gyms and businesses: list drop-in events only, not membership programming.
- Athletic Adventures has a Frederick address but is always listed as **Erie**.
- **Past one-time events are archived, not deleted.** The daily cron (`archivePastEvents`) moves
  `recurrence='dated'` rows more than `ARCHIVE_AFTER_DAYS` (30) days past from `events` to `events_archive`
  (same columns + `archived_at`; copy and delete in one batch, 400 rows at a time). Weekly and monthly series
  never move. The app, newsletter, sitemap and coverage only read from yesterday on, so nothing families see
  changes. Old share pages (`loadShareEvent`) and source freshness `last_added` also read the archive. A new
  `events` column must be added to `events_archive` too, or the archive silently skips it
  (`archiveColumns` copies only shared columns). Admin > Pipeline > "Past events archive" shows counts and runs it.

## Holiday checker (`src/holidays.js`, Dec 2026)
- Owner: nothing should show on a public holiday unless it's confirmed twice. `holidaysFor(year)` computes federal + Colorado
  holidays (Cabrini Day included), their observed days, and Easter, the day after Thanksgiving, Christmas Eve and New Year's Eve.
- Checks live in D1 `holiday_checks` (one row per listing + holiday: `pass1`, `pass2`, `owner`, `hidden`). The "Playroute holiday
  check" scheduled task (Claude, Mondays) fills the two passes on different days and never writes `events`.
- The daily cron (`runHolidayGuard`) applies `decide()`: any "closed" hides; two "running" confirms; the owner's Running/Closed in
  admin > Pipeline > Holiday checker overrules both. From 2 days before, recurring listings still unconfirmed are hidden on `major`
  holidays (on smaller ones only category `library`). Dated events are flagged, never hidden without a "closed".
- Hiding adds exactly `["date","date"]` to `excluded_ranges`, and only for rows the checker marked `hidden=1` is it ever removed.
- Evidence must name the date or the holiday. A page that only shows regular weekly hours is `unknown`, not `running`.
- No reads unless a holiday is within 21 days. Deliberate limit: a listing on a holiday the venue renamed or moved still needs a person.

## Event discovery (LLM)
- **The paid `EventDiscoveryWorkflow` LLM step is switched off** (2026-12-16, API credits ran out). Code is kept;
  `DISCOVERY_WORKFLOW_ENABLED=1` (Worker var) turns it back on. `/api/run-discovery` returns 410 while it's off.
  It never had a cron; it only ran from the old admin button.
- Discovery now runs **weekly in Claude Duet**, as one part of the "Playroute weekly run" scheduled task (Fridays 5:21 PM MT, since
  2026-12-25; it also covers Louisville Yoga, Little Grove, Raising Parents and Warrior Playground, which used to be separate tasks or scrapers). It writes straight to D1, **only into `pending_events`**:
  `source_id` = the `llm_discovery_weekly` row (id 86), `dedup_key` prefix `llm_discovery_weekly:`, plus one
  `job_runs` row per run (`job_name` `llm_discovery_weekly`, details JSON: `started_at`, `cities`, `found`,
  `queued`, `duplicate`, `skipped`, `queued_ids`; found must equal the other three). It also stamps `last_run_at`
  on the per-city `llm_discovery_<city>` rows it covered (they drive the city rotation).
- Admin: Pipeline > "Weekly discovery (Claude)" (`/api/discovery-runs`) checks each run's counts against the review
  queue and that every live event from source 86 came from an approved Review item. Review cards from it carry a
  "Weekly discovery (Claude)" label (matched on the dedup_key prefix).
- D1 has no per-table permissions, so the guard is a trigger: `trg_events_weekly_discovery_via_review` refuses an
  `events` row with `source_id = 86` unless a pending row of that source has its `dedup_key` in `libcal_event_id`
  (what approval writes). See `migrations/2026-12-16-weekly-discovery-claude.sql`.

## Sources (`scrape_sources`)
- `mode='auto'` sources need a runner in `SOURCE_RUNNERS[source_key]`.
  `mode='manual'` sources are hand-entered and tracked for freshness via
  `MANUAL_SOURCE_KEYWORDS` (id → keyword matched against `events.source`).
  Register a manual source when a venue recurs.
- Weekly scrapers are split across `weekly-a/b/c` cadences (Sunday 18:00, 20:00,
  22:00 UTC) so each gets a fresh subrequest budget.
  Manual run: `POST /api/run-sources?source=<key>` or `?cadence=weekly-b`.
- Everything scraped goes to `pending_events` for review (`auto_publish=0`),
  except the trusted iCal/JSON feeds.
- **Boulder Public Library is on Communico** (since ~2026-09-28; the LibCal iCal feed and
  `/event/<id>` links are dead). `boulder_ical` runs `fetchBoulderCommunico` on the
  `api.communico.co/v2/boulderlibrary/events/export.xml?start=YYYY-MM-DD` export, capped at a
  35-day horizon (`BOULDER_HORIZON_DAYS`; the export can return months ahead, which once queued
  ~530 far-future items). Later windows are skipped once the horizon is covered. No per-event links exist, so `source_url` is the branch listing
  `calendar.boulderlibrary.org/events/?l=<Branch>`.
- Boulder library dedup keys include the room/source string. If the library
  renames a room, old and new rows can duplicate. Clean up by keeping the newer spelling.
- **Structured feeds worth checking first** when automating a manual source:
  WordPress The Events Calendar (`/wp-json/tribe/events/v1/events`, e.g. `museum_of_boulder`),
  Longmont city categories (reuse `fetchAndScanLongmontLibrary({ listUrl, category, kidOnly })`),
  Jackrabbit studios (`/jr3.0/Openings/OpeningsJson?OrgID=`, add to `JACKRABBIT_STUDIOS`; keep
  free/drop-in classes only), Communico libraries (`api.communico.co/v2/<org>/events/export.xml`).
  Queued items carry `season_start`/`season_end`, and approval copies them to `events`.
- **Longmont library** (`longmont_library`): after the plain category list (6 pages ≈ a week, the
  calendar is busy), it runs kid keyword searches (`LONGMONT_LIBRARY_KID_SEARCHES`: storytime, baby,
  toddler, craft, yoga…) on the library category, queuing the next 30 days. Searches run 6 at a
  time with a 10 s page timeout and 45 s total budget; run one after another they timed out the admin Run. Every-other-week series
  (Craft/Yoga Storytime) were being missed before. Add a term there if a kids series goes missing.
  The museum runner doesn't use searches.
  On the city's list pages each event's **title link comes before its date link**. The parser chunks
  from date link to date link, so it looks the title up by the event's own URL (`longmontTitlesByPath`)
  and cuts the description at the next day header ("Fri 16"). Taking the first title inside the chunk
  gave every card the NEXT event's title (Aug–Oct 2026; mislabeled history was cleared).
- **My Nature Lab** (`my_nature_lab`, weekly-c, `src/my-nature-lab.js`): queues dated special events from
  `/special-events` (heading line, then "October 31, 2026 | 10 am - 4 pm"). Story Time has no per-date listings, so its two
  weekly rows are hand-kept (`source_id` 31, paused via `excluded_ranges`); the runner raises one `irregular` review item when
  the site's "Story Time Paused Until …" banner or "Sundays & Fridays, 9-10 AM" line disagrees with those rows.
  The source was disabled 2026-10-01 to 2026-12-16. A Run on a disabled source now says "Not run: source is paused"
  (it used to show "❌ HTTP 200").
- **Rebuilt 2026-10** (each had sat at "ok, 0 found" for weeks):
  - Lyons, Westminster, Broomfield: shared Library Market parser (`fetchLibraryMarketBlocks`). Cards are split
    at date headers ("Oct 13 2026 Tue") or at title links (Broomfield's "Tuesday, October 13, 2026 at …" line
    follows the title); each card's link is matched by position. Westminster/Broomfield map to the same
    source strings as the hand-entered weekly rows so duplicates are caught.
  - Library Market renders some events twice (compact card + expanded copy). The compact one only says
    `This event is in the "Children & Families" group.`, so `parseLibraryMarketBlock` reads that as the age
    group, and `fetchLibraryMarketBlocks` merges branch/room/age/details from the second copy into the first.
    Westminster had silently kept 0 events since the rebuild because of this; its runner now drops past dates
    and throws with per-reason counts when it parses events but keeps none. Branch codes: CH, IR (Irving), IS.
  - Mead: LibCal JSON (`/ajax/calendar/list?c=8181`), filtered on `campus` = "Mead Public Library". The iCal
    LOCATION holds the room, not the branch.
  - WOW: site moved to WordPress (`/events/<slug>/<date>/`). Tries The Events Calendar REST API, falls back to
    calendar-page links + each event page. "Included with Museum Admission" = paid.
  - JCPL Arvada: BiblioCommons gateway API (ignores filters, so it pages everything 6 at a time and keeps ARBA).
  - Ned to Go (`nedtogo`, Nederland, added 2026-10-17): `/wp-json/wp/v2/event_listing` has no date meta, so
    only listings with a kid/family signal get their event page fetched for the "Oct-31-2026 (Sat) @ 10:00 AM"
    line. It's in `QUIET_OK_SOURCES` (pipeline.js): weeks with no kids' events are normal, so two zero runs
    don't error; it throws when the API is empty or no fetched page has a readable date.
  - Downtown Longmont (`downtown_longmont`, added 2026-11-23, `src/downtown-longmont.js`): server-rendered
    `/events/calendar?d=next30` (about 3 weeks shown), one `/do/<slug>` card per occurrence. Cards with a kid/family/holiday
    title word (bars and adult nights dropped, Longmont Museum/Library skipped as covered by their own runners) get their
    event page read once per title, two at a time (the site rate-limits bursts). Kept only when the Details text or title
    names kids/families/all ages/an age range and nothing says 21+ or 16+. In `QUIET_OK_SOURCES`.
  - FIT4MOM North Metro Denver (`fit4mom_nmd`, id 57, added 2026-12-05, `src/fit4mom.js`, **monthly**): the events page
    (SpaceCraft site) links every event to its Glofox booking page; the link's `book_from` epoch is local midnight of the
    event's day, so the date comes from it. Keeps kids/stroller/playgroup/walk titles, drops moms' nights, volunteer days,
    adult workouts and challenges. "Playgroup: X" becomes "X Playgroup" (matches hand-entered rows). A playgroup with no clock time
    ("follows Strides 360") starts 10:30. **Written without a raw copy of the page** (shell can't reach it; parser guesses
    heading + text + link): confirm on the first admin Run; an unreadable page throws with its text. Weekly classes (Stroller Strides
    Mon/Fri, Strides 360 Wed) are hand-entered rows, not scraped. In `QUIET_OK_SOURCES`. Source verification skips
    non-dated linked rows for it (`DATED_ONLY_VERIFY_SOURCES` in `pipeline.js`); before 2026-12-11 every monthly run
    queued "Possibly cancelled" flags for those weekly rows because the feed never lists them.
  - Erie Kid's Club (`erie_kids_club`, id 83, added 2026-12-11, `src/erie-kids-club.js`, **weekly-c**): the special events page is a
    hand-edited list (title line, "December 21, 22 & 23 • Ages 3–9." line, "Session 1 | 10 am - 12 pm" lines, price line), no per-event
    links, so every candidate links to the page. Parsed from line breaks in the HTML; "or" dates become one event each, and a
    camp with a "Stay all day" session becomes one row spanning the day. **Next 60 days only** (`EKC_HORIZON_DAYS`, owner). No year
    on the page: a month/day more than 60 days past rolls to next year. In `QUIET_OK_SOURCES`; the runner throws only when the page
    no longer looks like the events page. **Written from a summary of the page, not raw HTML**: confirm on the first admin Run.
    Weekly Open Play rows are hand-entered. Holiday Mini Camps Dec 21–23 were entered by hand (source_id 83) before the first run.
  - A Montessori Nest (Squarespace) was checked 2026-11-23 and not automated: no events collection, program dates sit in
    prose with no year, and robots.txt blocks `?format=json`.
  - Parsers throw `zeroFoundError` (with page text) when they parse nothing. `runSources` also marks any auto
    source that finds 0 two runs in a row as an error.
- **JS-rendered platforms** (WellnessLiving, Arketa, iClassPro) can't be read with
  `fetch()`. WellnessLiving's API needs a per-request signature, so use the
  Browser Run binding (`env.BROWSER`) via `browserRun()` and read the
  widget iframe (`runWellnessLivingStudio`).
  Workers Free allows **1 Browser Run request per 10 s** (429 otherwise).
  `browserRun()` spaces calls 11 s apart and retries a 429 once. Results are cached
  for 10 min so verification doesn't re-scrape.
  Each studio in `WELLNESSLIVING_STUDIOS` sets `familyOnly` (keyword filter on/off).
  **Little Grove** (`little_grove`, Erie) reads ONLY its Sawyer drop-in calendar (owner's call: not the website text). `direct: true`
  (no iframe), phone-size `viewport` (Sawyer's date-grouped list), `useExtractedAges` (Sawyer's "0 mo – 1 yrs"), each session
  queued as a dated item (start time only; Sawyer shows no end times). `horizonDays: 7`: only the next week is extracted/queued. `titleSuffixRe` strips Sawyer's "- MUST ALSO BOOK OPEN PLAY" from titles (owner: distracting) and adds it to the description instead.
  `promo` (owner, Dec 2026): every Little Grove description starts with "Use code PLAYROUTE for 10% off your visit (through
  Dec 31)." on sessions dated through `promo.until` (2026-12-31), so it stops on its own. Any studio can set `promo`.
  Slow Browser Run sources can set `gotoWait`/`gotoTimeoutMs`/`settleMs`/`extractTimeoutMs`/`deadlineMs`: the admin Run goes
  through Cloudflare's 100 s request limit, and past it the browser shows "Failed to fetch" with nothing logged.
  `/internal/run-source` skips verification when the run errored.
  A non-pager page that renders with no clock times gets ONE re-render with a doubled `settleMs` (if under 40 s into the
  run). Sawyer's widget HTML is only the page head until its JS loads; Little Grove failed "No session times rendered"
  on 2026-12-11 after working Dec 6. If it still fails after the retry, Sawyer may be blocking headless browsers.
  A run that drops every event throws with the drop reasons, so it never reports "ok, 0 found".
  Flow: `/scrape` finds the widget iframe, `/markdown` renders it (networkidle0 + 5 s wait;
  studios with `pageWeeks` instead inject `wlWeekPagerScript` to click through that many weeks
  in the same call and capture each, reporting problems on a `PAGER:` line; list widgets with numbered
  pages set `pageList` (max pages) and inject `wlListPagerScript` from `src/wl-pager.js`, which waits for a
  clock time, so it only works where list cards show times. WellnessLiving's 2026-12 redesign dropped times
  from list cards, so Louisville Community Yoga now reads its week-view `/schedule/` page instead. Week
  headings come in two forms ("Dec 13, 2026 - Dec 19, 2026" and "Dec 13 – 19, 2026"); `WL_WEEK_RANGE`
  in `src/wl-pager.js` must match both),
  then Claude (`WL_EXTRACT_MODEL`, needs `ANTHROPIC_API_KEY`) extracts sessions with today's
  date, because the widget's week headings omit the year. If the key is missing or the Claude
  call fails (e.g. low credit balance), it falls back to Cloudflare's model
  (`wlExtractWithCloudflareAI`, `env.AI` binding, else Browser Run `/json`), one week section per
  call; one call over all weeks returned a single session with no time. The reason is logged
  and included in any error. If no clock times render, the error quotes what the browser saw.
- **Broomfield library** (`compass.broomfield.org`, Library Market) started returning 403 to Worker fetches (seen 2026-11-29).
  `fetchLibraryMarketBlocks({ env })` now uses `fetchTextWithFallback`, and reads at most `LM_MAX_PAGES_VIA_BROWSER` (4) pages
  through Browser Run. Westminster and Lyons still use plain `fetch`; pass `env` if they get blocked too.
  The first run after that fix still showed "Failed to fetch" (the admin Run's 100 s limit, nothing logged): each browser
  page costs the 11 s gap plus a full page load. Now pages load to `domcontentloaded` only, pages after the first skip the
  blocked plain fetch, and no new browser page starts after `LM_BROWSER_BUDGET_MS` (55 s), so a slow run returns what it has.
  If it still fails with an error message, Browser Run itself is probably being blocked by the site.
- **Blocked feeds** (Nov 2026): Boulder Communico started returning 451 and the JCPL BiblioCommons gateway 403 to
  Worker fetches. Both now go through `fetchTextWithFallback(env, url, headers, label)`: browser-like headers first,
  then Browser Run `/content` on 401/403/429/451 (JSON is unwrapped from Chrome's `<pre>`). Through Browser Run JCPL
  reads at most `JCPL_MAX_PAGES_VIA_BROWSER` (8) pages, one at a time, so a blocked week covers the soonest events.
- **Warrior Playground** (`warrior_playground`, Dec 2026): the schedule moved to `warriorplayground.com/schedule-page`, a
  JS widget (Pike13/LeadConnector). It runs headless as a `WELLNESSLIVING_STUDIOS` entry: `frameRe` reads a matching iframe
  if there is one, `includeRe` keeps only public drop-ins (Open Gym/Play, Parents Night Out, Community/Challenge Night),
  `skipRe` drops members-only sessions ("free for members" on a public session is fine). 30-day horizon.
  `extractHint` tells the extractor to list only those drop-ins (the page lists every class), `maxTokens: 8000`.
- **Browser Run extraction returns a tool call** (`WL_SUBMIT_TOOL`, `tool_choice: auto` + instruction, same as the
  newsletter agent): the API hands back parsed JSON, so a quote in a session description can't break it (Warrior's
  first run, 2026-12-01, failed JSON.parse on a free-text reply). Text parsing is the fallback; a reply cut off at
  `max_tokens` now says so instead of a JSON error. Per-studio `extractHint` / `maxTokens` are optional.
- **Subrequest budget:** `runSources` preloads seen dedup keys and a live-events index once per
  run (`preloadIngestIndex`) and checks duplicates in memory, so a run costs ~1 D1 call per NEW
  item instead of ~5 per candidate. Verification only judges live events up to the feed's
  furthest date and skips flagging (reports an error) if >30% (and >10) would be flagged at once.
- **Review learning** (`pipeline.js`): before queuing, `contentFilter` drops placeholder titles
  (DRAFT/TBD), "…Buddies – Register" series, ages 9+ or teen/tween titles (unless the title says
  family/all ages), and adult topics without a kid signal. Titles are HTML-entity-decoded.
  Nov 2026 (golden set): `ADULT_PROGRAM_RE` drops civic meetings/commissions, open or office hours, adult hobby groups
  (embroidery, crochet, D&D, MTG, birding…), services (helpline, childhood screening), `Closing…`/`Hold for…` notices,
  and garbled titles (>140 chars or card text like `Description:`). Kid/family words still win.
  Dec 2026 (from rejected review items): `ORG_BOOKING_RE` drops group/business names used as titles (LLC, memorial
  service, symphony orchestra, community players, reunion, a title ending in "School"/"Academy" except after/home/
  Sunday/summer school); `off-site program` joins `NOT_PUBLIC_KIDS_RE`; test classes and "delete immediately" are
  placeholders; happy hour, CPR, author talk, labor-and-birth go to `ADULT_TOPIC_RE`. Bingo, symphony and
  plain "screening" were left out on purpose: live festival/concert/movie events use them.
  Spanish-only (owner, 2026-12-11: can't judge them in review): `contentFilter` drops a title that has Spanish words
  (`SPANISH_WORDS`) and no English word (`ENGLISH_WORDS`), needing 2+ Spanish words or 1 plus ñ/¿/¡; also a title with no
  English word whose description is mostly Spanish. Bilingual titles ("Kids Game / Los niños juegan") stay. If a real
  English title is dropped, add one of its words to `ENGLISH_WORDS`; to catch a missed Spanish one, add to `SPANISH_WORDS`.
  Also dropped (Oct 2026, from rejection history): placeholders ("?", "???", "test event"), titles naming a
  later year than the event's date ("Yoga en español 2027"), and not-public/not-kids programs
  (`NOT_PUBLIC_KIDS_RE`: outreach, school/class visits, kinder class, prenatal). Anythink needs a
  young-kid age tag (babies/toddlers/children/elementary/families); teens/tweens/adults alone are skipped.
  Dated items matching a live event's title (any case), city, date and time are duplicates
  regardless of source string. A dated item is also a duplicate when a live weekly or
  `monthly-<ordinal>-<weekday>` row covers that date with the same city, start time and source
  and a loosely matching title (`coveredByRecurring`; one normalized title contains the other,
  min 6 chars). `review_rules.action` is `skip` (exact title key) or
  `skip_contains` (key substring). Learned skips count only rejections after the latest approval.
  The admin review queue groups repeats (same `source_id`, location `source` string, title, start time) into one card, so each branch/room of one scraper (e.g. Denver library branches) gets its own card.
- **Golden set** (`evals/golden/pipeline-golden.json`, built 2026-11 from review decisions): one keep/drop case per
  source+title. `node evals/pipeline-golden-eval.js` runs the real `contentFilter` + `validateCandidate` on it and
  exits 1 if a case in `baseline.json` stops passing. Run it after touching either; `--misses` lists rejects that
  still reach review; `--update-baseline` after a fix. Approved items must stay at 100% kept. Add a row whenever
  you reject something for a content reason. It doesn't cover learned `review_rules` or runner-level filters.
- Verification flags "possibly cancelled" and "time changed". It skips sources
  that return 0 events and matches titles loosely (`sameEventTitle`). It prefers a fresh
  session at the same time (programs can run twice a day, e.g. TinkerTots 10:00 and 2:00),
  flags a time change only when there's exactly one fresh session for that slot, and
  approving a time change whose new slot already exists closes it as a false alarm.
- **LLM discovery** (`discovery-workflow.js`): Sonnet 5.5 with web_search (15) + web_fetch (10, 8k
  tokens/page). Gets today's date, the city's providers and its next-60-day event titles, so it can add new
  events from known providers. Missing ages default to 0–12 with a review warning. Its pre-queue check runs
  `validateCandidate` WITHOUT sourceRow (the source's `review` confidence would otherwise drop every item).
  Each run writes searches/tokens/est. cost into the source's `notes`.
- Communico dates come from `communicoEventDate`: DateString/Date, snapped to the row's
  Weekday if they disagree (Boulder rows were landing a day early).

## Product notes
- Coverage area: Boulder County towns plus Broomfield, Westminster, Arvada, Thornton
  and Mead. City filter is built from the data.
- **Denver metro beta** (Dec 2026): `jcpl_arvada` now keeps every JCPL branch (`src/jcpl-sources.js`, branch name ->
  city; unplaced codes log `[jcpl]` warnings) and `denver_library` reads Denver Public Library's LibCal list
  (`src/denver-sources.js`, `c=-1` = all calendars; audience labels like "15 months - 2 years" parsed to ages). LibCal's `date=0000-00-00` list only covers ~10 days, so the runner then reads each later day with
  `date=YYYY-MM-DD` (one request a day, capped by `DPL_MAX_FETCHES`). Mead uses the same list and has the same ~10-day limit.
  The new towns are listed in `DENVER_METRO_BETA_CITIES` (src/denver-sources.js) and `DENVER_METRO_BETA`
  (public/index.html); keep them in sync. The app's Area row (Boulder area / Denver metro · Beta / All) only
  shows once a Denver-metro town has events; new visitors start in the Boulder area; `?region=` sets it.
  Town-less SEO day pages and the newsletter stay Boulder-area only; `/<denver-town>/today` links back with `region=denver`.
  **Feature flag `DENVER_METRO_PUBLIC`** (src/denver-sources.js; **on since 2026-12-01**, PR #119): while off, /api/events,
  /api/playgrounds, /api/hikes drop beta-town rows, `/<beta-town>/...` day pages 404, and sitemap/llms.txt omit
  them, so the Area row and the one-time "now reaches the Denver metro" card (`initAreaAnnouncement`, seen key
  `pr_denverMetroAnnounceSeen`) never appear. `?ff_denver=1` previews everything on one page load (never sets the
  seen key). Scrapers, the review queue and admin are not gated. Launch = flip the one constant to true. The curated
  December picks (events_staging launch_group `denver_beta_dec`) go through the Review queue as pending_events
  (dedup `curated-dec26:...`); `migrations/2026-12-denver-beta-curated-picks.sql` is retired as a no-op, never rerun its old INSERT.
- **Admin sign-in** (Dec 2026, `src/admin-auth.js`): one password, the `ADMIN_TOKEN` Worker secret. `adminGate` runs first in
  `worker.fetch`, ahead of the edge cache. Everything under `/api/admin/` is gated, plus the paths in `ADMIN_PATHS`: **put a new
  admin endpoint under `/api/admin/` or add it to that list**. Sign-in sets an HttpOnly cookie (180 days); changing the secret
  signs every device out. No secret set = locked (503). Scripts can send `X-Admin-Token`. Approve/reject links in emails go to the
  sign-in screen first when signed out. Public pages read their numbers from `/api/public-stats`, not `/api/stats`.
- Admin: `public/admin.html`. Left-rail views (bottom tabs on phones):
  Today, Review, Pipeline, Growth, Experiments, Content, Digest. Today is built
  from existing endpoints; its Coverage runway ranks sources using the `priority`
  and `ease` fields `/api/source-freshness` adds (`enrichSourcesForTriage`).
  Keep every card's element ids when moving things: the loaders write into them.
  Pipeline opens with the "Source & city freshness" panel expanded (owner, 2026-12-05); the top summary strip
  (pending / errors / cities / quiet manual sources) and its city alert rows were removed. `/api/coverage-alerts`
  still feeds Today's signals.
- Admin Review (Dec 2026): each queued card has **Edit** (`POST /api/update-pending?token=`, re-runs
  `validateCandidate`, so a fixed ⛔ item becomes approvable; a grouped card edits all its dates but never the
  date fields). **"➕ Add an event by hand"** posts to `/api/add-pending`, which only ever inserts into
  `pending_events` (dedup `admin_manual:...`, card tag "Added by you"); it refuses an exact-looking duplicate with
  409 until "Add anyway". **Duplicate flags** come with `/api/pending-events` as `dup_hints`
  (`findDuplicateHints` in `src/review-tools.js`): same city, loose title, same day, same location. Same start time
  is "likely" (red, one-tap reject as duplicate), another time is "check" (amber). One batched query per load.
- Weekly stats are week-to-date (the visitor-hash salt rotates Monday midnight MT),
  so `/api/stats` compares against the same elapsed time last week, not the full week.
- A/B tests are 50/50 random splits, read at **80% confidence** (p < 0.20) with 80% power. These are directional reads.
- **"Recommended for you" is off for everyone** (test ended 2026-12-28, not significant; results under README "Past tests").
  `RECOMMENDED_TEST_WINNER` in public/index.html is `"control"`, so nobody is assigned or logged. `?ff_recommended=1` still previews it.
  Its admin card, endpoints and D1 `experiment_sessions` are kept as history.
- **Time-led event cards** are the only card layout (shipped to 100% 2026-12-01; the Oct 2026 A/B test is retired, results under README "Past tests"). `?ff_cards=control` still previews the old layout. The card test's beacons, `/api/card-experiment` and its admin card were removed; D1 `card_experiment_sessions` is kept as history and nothing writes to it.
- **Newsletter day picks** follow `src/digest-rules.js`: same title + venue on one day merges into one
  entry with all times; one entry per venue per day; each series once per week (later days become
  "also Thu, Fri"); a venue on at most 3 days. Thin days (<3 picks) relax the last two. Run
  `node src/newsletter-eval.js` after changing digest selection.
- **Newsletter approval flow** (`src/newsletter-agent.js` + index.js, Oct 2026): Thursday's daily cron has the agent
  (Claude, `NEWSLETTER_MODEL`) draft Sunday's issue into D1 `newsletter_drafts`: subject, intro, up to 3 "Don't miss
  these" picks and at most one A/B test (subject or intro). The owner approves in admin > Newsletter. **Sunday's cron
  sends only an approved draft; otherwise the week is skipped** (owner's decision) and she gets a skip notice. The
  day-by-day list still comes from digest-rules.js and is rebuilt fresh at send time. Each send is logged in
  `newsletter_sends` (Resend id + variant, no emails); `/api/resend-webhook` (Svix-signed, `RESEND_WEBHOOK_SECRET`)
  writes delivered/opened/clicked to `newsletter_events`. Judge tests on click rate, read at 80% like the app test.
  **A/B tests are paused** (owner, 2026-12-22; `NEWSLETTER_TESTS_PAUSED` in newsletter-agent.js): `newsletter_events` is still empty,
  so nothing could be read. While on, `validateAgentDraft` drops any version B. Fix the Resend webhook first, then flip it.
  The agent submits via the `submit_draft` tool with `tool_choice: auto` + an instruction: Sonnet 5.5 returns 400 for a forced
  `tool_choice` (`tool`/`any`). Text parsing (`parseAgentReply`) is the fallback.
  Run `node src/newsletter-agent-eval.js` after changing the helpers.
- **New Year's Eve section** (one-off, owner 2026-12-24, `src/nye-section.js`): hand-picked event ids shown above "Don't miss these" in issues built Dec 24–30, 2026 only.
  Times and towns come from the live rows; those events are left out of the rest of that email. Copy the pattern for another themed issue, or delete it after.
- **Newsletter offer slot** (the tan strip above the Ko-fi ask, `src/newsletter-offer.js`): the Best Day Ever Kids affiliate line, except through 2027-01-03 (`PLUS_SOON.until`, Mountain time), when it's the owner's "Coming soon: Playroute Plus" note. That issue leaves out the Plus notice strip, so readers never see two. It is built at send time, so it is not stored in `newsletter_drafts`; a template change must be merged before Sunday's send.
- **Weekly email card** (Dec 2026, `buildNlNudge` in public/index.html): a card under the first day's events with the
  email field already open ("Plan your week in 2 minutes" / "Send me Sunday"). Caps unchanged (once per visit, 4+ days
  apart, 3 showings max, gone for good after a dismiss or a sign-up; owner: stay gone after a dismiss). Not shown on visits
  from the newsletter, in searches, or when the new-area card shows. **Denver metro visitors get a waitlist version** (the email
  is Boulder-area only): `/api/subscribe` with `{waitlist:"denver"}` writes `newsletter_waitlist` (migration
  `2026-12-13-newsletter-waitlist.sql`, run before merge), never `subscribers`, so the Sunday send can't reach them. GA4:
  `newsletter_nudge` (shown/dismiss), `sign_up` (method newsletter_nudge), `newsletter_waitlist` (region denver).
- **Search** (`public/index.html`): `SEARCH_ALIASES` rewrites zip codes to towns and "north boulder" to "nobo". When a
  query matches nothing at all (ignoring filters), `correctSearch` swaps each unknown word for the closest word in the
  site's own titles/venues/cities (edit distance 1, or 2 for 7+ letters) and keeps it only if that finds results. The
  count line says "showing results for …". `/api/track-search` still logs what the visitor typed.
- **Crawlable day pages** (Nov 2026, `handleSeoDayPage` in src/index.js): `/today`, `/tomorrow`, `/this-weekend` and
  `/<city-slug>/<same>` are server-rendered HTML with schema.org Event JSON-LD, because the app renders in the browser
  and search engines / AI answer tools see an empty shell at `/`. One D1 query per render (all non-irregular events in
  the window), edge-cached 15 min (`SEO_PAGE_TTL`). `/sitemap.xml` and `/llms.txt` are generated from the city list
  (the old static copies in `public/` were removed; static assets win over the Worker). Links back carry
  `?src=today-page`, which the pageview beacon records as `source`.
  **Rollover** (Dec 2026, `src/day-pages.js`): a page whose events have all ended shows the next day that has any (up to 7 days;
  Sunday's finished weekend shows next weekend), with a line saying so. Same URL and canonical. The one query loads
  `DAY_PAGE_HORIZON` (8) days so this costs no extra read. One-day pages group by Happening now / Morning / Afternoon /
  Evening, town links carry counts, a town with fewer than 5 events also lists nearby ones, and a page with nothing at all is `noindex`.
- **Seasonal hero** (head script in `public/index.html`): `season-fall` (pumpkin + orange leaves) Sep 1–Oct 31;
  Nov adds `season-harvest` on top of it (wheat sprig, gold leaves, honey `--harvest-*` tokens); Dec is
  `season-winter` (frost, snowbank, snowfall, a sleigh that flies across once per load, Santa hat, `--winter-*` tokens)
  with a decorative countdown chip (`#winterChip`, text only): "N sleeps till Santa" through the 23rd, "Santa comes
  tonight!" on the 24th, "Happy holidays!" on the 25th (kept religion-neutral on purpose). **Dec 26–31 is plain winter** (owner): `season-winter-after`, set in the head script, keeps the frost and snow and hides the sleigh, Santa hat and chip.
  Reduced motion hides the sleigh and freezes snow. **Jan 1–3 is `season-newyear`**: a smiling sun rises once from behind the Flatirons (`.ny-sky`, an SVG in the photo's own
  1200x413 box; its clip path is the traced skyline, so re-trace it if `hero-flatirons.jpg` changes), a party hat on the logo and a "Day N of 365" chip.
  No theme Jan 4–Aug. Playroute left beta on 2026-12-31 (owner): no Beta label on the logo. "Denver metro beta" in code is only a flag name.
  Preview `?season=fall|harvest|winter|snow|newyear|off` (`snow` = plain winter).
- **Holiday filter + nudge** (Dec 2026, public/index.html): Nov 15–Dec 25 (`isHolidaySeason`, `?season=winter` previews), a
  "Holiday" filter row ("🎅 Santa & holiday fun") appears when any event matches `isHolidayEvent` = `wantsSnow` plus
  `HOLIDAY_EXTRA_RE` (parades, light shows). `#holidayNudge` is an `.area-announce.holiday-nudge.has-snow` card (same card
  snow) above the feed, with twinkling lights across the top and a sleigh that glides once along a snowbank lane UNDER the
  buttons (owner: not across the text, and keep the lane tight, 24px). Colors are `--holiday-*` tokens on `:root` (not
  `.season-winter`, which starts Dec 1). Reduced motion: lights stay lit, no sleigh; "Show holiday events" turns the filter on and sets When to Anytime. Dismissal is per year
  (`pr_holidayNudgeDismissed_<year>`). GA4: `holiday_nudge` (shown/show_events/later/close), `filter_change` type `holiday`.
- **Card icons** (`blazes` + `SMART_ICON_KEYWORDS` in public/index.html): title keywords pick seasonal art; the first match wins and
  filtering still uses `category`. `winter` (snowflake, `--icon-winter`) matches holiday markets/craft fairs/art fairs/gift
  fests/WinterFest, only for events dated Nov–Jan (`iconMonth`). `pumpkin` only shows Sep–Oct (owner: not in November).
  Cards whose icon is `winter` also get `.has-snow` (two CSS-only snow layers drifting behind the text, `cardSnowFall`;
  off under reduced motion). Owner picked this over a frosted-edge option (Nov 2026). `wantsSnow(ev)` also gives it to
  Nov–Jan titles matching `SNOW_TITLE_RE` (holiday, Christmas, winter, snow, Santa, nutcracker, St./Saint Nick, sleigh, Polar Express, gingerbread, frost, solstice, Noon Year, ornament, cocoa, tree lighting, parade of lights, latkes, ugly sweater…; widened 2026-11-25 after a full title scan) without changing their icon.
- **Home-screen icons** (Nov 2026): `public/apple-touch-icon.png` (180), `icon-192/512.png`, `icon-maskable-512.png` (Android masks;
  ground band full-bleed, art in the 80% safe zone), `favicon.ico/-16/-32.png` (no wordmark, unreadable that small),
  `manifest.webmanifest` (`short_name` Playroute, `start_url` `/?src=homescreen`). Art: "Flatirons at dusk" + Playfair wordmark.
  Linked from index.html, partners.html and the SEO day pages. Existing home-screen bookmarks keep the old tile until re-added.
- **Share preview cards** (Dec 2026, `src/share-card.js` + `src/og-render.js`): the app's Share button hands out
  `/e/<id>`. The Worker serves index.html there (via the `ASSETS` binding + HTMLRewriter) with the event's og:/twitter:
  tags, then a script right after `<meta charset>` rewrites the address to `/?event=<id>` so the existing deep link runs
  (no reload; crawlers don't run JS). `og:image` is `/og/e/<id>.png?v=<hash>`: a 1200x630 card drawn with satori + resvg
  (title, day/time/city, the app's icon for the event, ages + venue, FREE pill). Cached at the edge, then in R2
  `PHOTOS` under `og-cards/` keyed by content hash, so an edited event gets a new image URL. `/og/default.png` is the
  site card (index.html and the SEO day pages). Beta-town events redirect home while `DENVER_METRO_PUBLIC` is off.
  Colors and icons are copied from index.html (`COLORS`, `SHARE_ICONS`, icon keywords): keep them in sync. Bump
  `CARD_VERSION` after a layout change. **satori is pinned to 0.32.0**: 0.33+ uses harfbuzzjs, which can't load its
  wasm in Workers. Fonts are latin `.woff` files in `src/og-fonts/` (a `Data` rule in wrangler.jsonc); emoji are stripped.
  Preview a card locally with `npx wrangler dev` and open `/og/e/<id>.png`.
- The owner's goal metric is daily active users; Google Analytics is the source of truth.
- **Playroute's Picks** (paid partner placements) live in D1 `partner_previews`, managed in admin > Partners.
  A Pick runs only when approved by the partner (`/partners/preview/<token>`), marked paid, and within
  `go_live_date`..`ends_on`. It is **live since 2026-12-31 as a 1% pilot**: `PICKS_PUBLIC` (src/index.js, app API + newsletter)
  and `FEATURE_PICKS_ENABLED` (public/index.html). Flip both in one PR to launch. Previews work with the flag off:
  `/?ff_picks=<token>` (app) and `/partners/preview/<token>/newsletter`. Editing content after approval resets it to draft.
  Stats: D1 `pick_stats` (pick slug + MT day). The app sends one impression per visit when a card is ≥50% on screen
  and one click per tap (`/api/pick-event`, counted only while `PICKS_PUBLIC` is on and the Pick is live; previews never count).
  Newsletter clicks are matched by the Pick's `utm_campaign` in `newsletter_events.link`. Admin > Partners > Stats
  (`/api/admin/picks/stats`) reports the run window as stat tiles, including effective CPM and cost per click.
  Cost comes from `price_label` (`pickCostSoFar`): "$75/month" is prorated at price × days/30 over the run so
  far (capped at the run window); any other "$N" is a flat fee once started; no $ or no go-live date = no cost metrics.
  CPM (app) = cost ÷ app impressions × 1000; blended CPM also counts newsletter opens (inflated by Apple Mail privacy).
  GA4 also gets `partner_pick_impression` / `partner_pick_click`.
  `email_description` is optional newsletter-only text (blank = `description`); blank lines render as paragraph breaks (<br>).
  Placement: a Pick leads the feed until the browser has seen it once; on later visits it sits after the second day
  group (end of list if fewer days). Decided once at load (`picksLower`), localStorage `pr_pickSeenBefore_<pick_id>`.
  Previews always lead. GA4 impressions carry `placement: top|lower`.
  Optional background photo (`bg_url`, R2 `partner-photos/`, uploaded in admin > Partners and shrunk in the browser
  to 1400px JPEG first). App and partner page: photo under an 85% parchment wash (`--pick-wash`). Email: a 140px
  banner row across the top fading into white (a side panel squeezed text on phones). Only `/api/photos/` paths are
  accepted (`pickBgUrl`), since the URL lands in CSS `url()`.
  **Card format A/B test** (`pickcard` in EXPERIMENTS, localStorage `playroute-exp-pickcard`): `standard` (compact card, photo
  under a wash) vs `visual` (photo banner + `badge`, up to 3 `chips` from a comma list, `note` beside a solid button).
  Pinned to `standard` with no assignment until `FEATURE_PICKS_ENABLED`; end it with `PICKCARD_TEST_WINNER`.
  Preview `?ff_pickcard=visual|standard`. `pick_stats` is keyed (pick, day, arm); admin Stats shows CTR per format and
  GA4 Pick events carry `card_variant` (compare feed engagement by `experiment_impression` there). The partner page
  shows both formats. Its terms name **Playroute LLC** and say clicks and conversions aren't
  guaranteed. Don't add copy there that promises a fixed spot or format.
- **Playroute Plus** (Dec 2026, `src/plus.js`, **feature-flagged off**): free = today and tomorrow (`PLUS_FREE_DAYS` = 1 day past today, in src/plus.js and public/index.html; owner, 2026-12-22, was 7 days), Plus
  ($20/year) = the rest of the 90-day list. Launch = flip `PLUS_PUBLIC` (src/plus.js) and `FEATURE_PLUS_ENABLED`
  (public/index.html) in one PR, **which still locks nothing**: the `PLUS_ROLLOUT` Worker variable decides who (since 2026-12-31 it's set in wrangler.jsonc `vars`, so a dashboard edit lasts only until the next deploy; change it there)
  gets the limit (`plusRollout`). Unset/`off` = nobody and checkout closed (stop switch; members keep Plus); `1`–`100` = that % of
  NEW visitors (localStorage `pr_plusPilot`; anyone who used Playroute before is never limited); `all` = everyone. It stays off unless a
  live Stripe key, price and webhook secret are all set. In a pilot `/api/events` stays whole and the app trims it (`plusTrimToFree`);
  only `all` trims on the server. If `/api/plus/me` fails in a pilot, nobody is limited. In the app, `plusAvailable()` = Plus exists,
  `plusGateOn()` = this visitor is limited. Previews: `?ff_plus=free` (non-member view), `?ff_plus=plus` (member view, no sign-in),
  `?ff_plus=1` (real flow: emailed 6-digit code or one-tap link, test checkout at `/plus/mock-checkout` with no charge,
  test billing at `/plus/mock-billing`). Previews are ignored once `PLUS_PUBLIC` is on.
  Gate: `/api/events` stays one public edge-cached list; gated, it returns only the free window plus `X-Plus-Locked`
  (count) and `X-Plus-Locked-Areas` (count, first date and titles per area) headers, and keeps `?event=<id>` (shared links always open). Members get the rest
  from `/api/plus/events` (private, not cached). Never make `/api/events` vary by cookie: the edge cache would leak it.
  The day pages (`/this-weekend`, `/tomorrow`) and the Sunday email are not limited by Plus.
  Sign-in: HttpOnly `pr_sess` cookie, 400 days, renewed at most monthly (one write); D1 stores only sha256 hashes.
  Visitors without the cookie cost no extra reads. Codes: 15 min, 5 tries, 5 per email per hour. The magic link GET
  shows a button and signs in on POST (email scanners pre-open links).
  Memberships in `plus_entitlements.source`: `stripe` | `stripe_test` | `mock`. Mock and Stripe-test rows count only
  in a preview or for `PLUS_TEST_EMAILS`, so pre-launch test purchases never become free memberships.
  Real Stripe (when the LLC/EIN exist): secrets `STRIPE_SECRET_KEY` (sk_test_ first), `STRIPE_PRICE_ID`,
  `STRIPE_WEBHOOK_SECRET`; webhook URL `/api/stripe-webhook` (checkout.session.completed, customer.subscription.*).
  Webhook: the event id is stored only AFTER it's applied, and a failure returns 500 so Stripe retries. It reads the subscription's current
  state from Stripe, so event order doesn't matter. The success page also confirms directly with Stripe (`/api/plus/me?checkout=cs_…`), so
  a late webhook can't leave a payer locked out. Checkout reuses an open session and refuses when a live subscription exists; cards and wallets only.
  Previews use Stripe only with a test key. **Refunds:** a full refund of the current year's payment (`charge.refunded`, must be enabled on the Stripe webhook) cancels the
  subscription at Stripe and ends access (`endRefundedMembership`). Partial refunds, earlier years and Ko-fi payments (same Stripe account) are ignored.
  **Notice before everyone is limited** (owner, 2026-12-22: current families are limited too, with plenty of warning; `src/plus-notice.js`):
  set `PLUS_START_DATE` there and in public/index.html (a test checks they match). Until then: a dated card (again in the last week), a
  row in About, a "What's changing" sheet with feedback, and a strip in the Sunday email (`?plus=notice`). `PLUS_ROLLOUT=all` does nothing before the date;
  for 30 days after it (`grace`) the app trims and each earlier browser keeps everything until 14 days after it first saw the card
  (`pr_plusNotice`). Preview: `?ff_plus_notice=1`. Feedback: `/api/plus/feedback` -> D1 `plus_feedback`.
  Pilot groups (`limited` / `open` / `regular`) and first-time steps go to D1 `plus_funnel`, keyed by the pr_fs id. Read both in admin > Growth.
  **Free first week** (owner, 2026-12-22): every new visitor has everything for `PLUS_TRIAL_DAYS` (7), then the limit. No card, no sign-up; decided in the
  app (`plusDecide`), so live `/api/events` is never trimmed on the server (only previews are). Pilot return rates therefore count visits from day 8 on.
  **Pay first** (owner, 2026-12-22): email -> Stripe -> signed in on return, no code (`payFirst`, `adoptCheckout`, `claimCheckout`). The typed email is
  unverified, so an address with any billing or membership gets a code instead. The proof of purchase is the random `pr_claim` HttpOnly cookie;
  Stripe holds only its hash in `client_reference_id`. Never sign someone in from the email or the checkout id alone. A second payment for one address
  isn't applied: it raises a `plus_feedback` row with source `alert`. `/?plus=join` opens the join screen, `/?plus=signin` the sign-in one,
  `/?plus=account` manage/cancel (sign-in first if needed). The same place is always one tap from About (`initPlusAbout`): cancelling must stay easy to find.
  Admin > Growth > "Plus launch FAQ" (`PLUS_FAQ` in public/admin.html, a public file) holds replies for families: keep it true when Plus changes.
  Admin > Growth > "Plus checkouts" (`/api/admin/plus/checkouts`) lists who reached Stripe and who left without paying, one row per person, read live
  from Stripe's checkout sessions (no table). `plus_funnel`'s "checkout" step only counts browsers, once each.
  Sign-in codes: 5/hour per address, 20 per connection (`ip_hash`, daily-changing, purged after 2 days), 300 site-wide.
  Tests: `tests/plus-flow.test.js` runs the whole flow on real SQL (`tests/helpers/d1.js`) with a stand-in Stripe (`tests/helpers/stripe.js`).
  GA4: plus_gate_view, plus_sheet_open, plus_signup_start, plus_code_sent, plus_signed_in, plus_checkout_start,
  plus_purchase, plus_manage (each carries `plus_preview`). Tables: `migrations/2026-12-13-playroute-plus.sql`.
  **Owner emails** (`src/plus-owner-alerts.js`, Jan 2027): new member, renewal turned off, failed renewal, membership ended, full refund and
  `plus_feedback` alerts go to hello@playroute.co (forwards to the owner), once each. Runs after every Stripe webhook and in the daily cron (which retries failures). It compares
  saved memberships with what was sent (`plus_stripe_events` ids starting `owner:`), real purchases only. Partial refunds and disputes don't email.
  **Renewal notices** (Colorado C.R.S. 6-1-732: yearly auto-renewals need a notice 25–40 days before each renewal with
  date, price and an online cancel): the daily cron runs `runPlusRenewalNotices` and sends the notice once a renewal is
  38 days out (`NOTICE_WINDOW.sendAt`), plus a courtesy reminder at 7 days (`REMINDER_DAYS`, null to drop). Logged in
  `plus_renewal_notices` (one row per user/period/kind, so never twice); a failed send deletes its row so tomorrow
  retries; a notice sent inside 25 days is flagged late. The email's "Turn off auto-renewal" link (`/plus/cancel?t=`)
  works without sign-in until that period ends (sets Stripe `cancel_at_period_end`). Only `source='stripe'` rows,
  or `PLUS_TEST_EMAILS`, get emails, so nothing sends before launch. Renewal terms (`RENEWAL_TERMS`) show before purchase.
  Admin > Growth > "Plus memberships & renewals" (`/api/admin/plus/renewals`) lists upcoming renewals, notice status,
  and has Send due now / Send notice / "Renew in 30d (test)" (moves a test membership so the emails can be tried).
  It returns member emails, so its handler re-checks the admin sign-in. Columns/table: `migrations/2026-12-13-plus-renewal-notices.sql`.
  **Households** (Jan 2027, owner; `src/plus-household.js`, handlers in `src/plus.js`, **off until `PLUS_HOUSEHOLDS` = `on`** in
  wrangler.jsonc `vars`; previews always have it, but previews only exist while `PLUS_PUBLIC` is off). One membership covers up to
  3 people (`HOUSEHOLD_MAX`, payer included). Account sheet > "Your household": the payer types an email and taps Send invite; the
  email's "Join <payer>'s household" link (`/plus/join?t=`, GET shows a button, POST joins and signs in, works once, 7 days) or a
  code sign-in with that address joins. No card, no shared password. Pending invites can be resent (5 min apart, 5 max) or cancelled.
  Member access is read from the payer's `plus_entitlements` row (`plusAccess` = "own" | "household"; use it, not
  `entitlementActive`, for access), so renewal notices, owner alerts and refunds stay with the payer and a full refund ends it for all.
  Members can't open billing and can leave. Limits, none by IP or location: 2 seats; at most `PEOPLE_PER_YEAR` (4) different people
  joining in any 365 days (removing is never blocked, re-filling is; re-adding someone from this year is free); 3 signed-in devices
  per person (`DEVICES_PER_PERSON`; a new sign-in ends the oldest, logged in `plus_signins`). Someone with their own Plus or in another
  household gets one generic "can't be added" message. Admin > Growth > renewals shows "N of 3" per payer and flags (swap limit,
  12+ sign-ins or 4+ devices signed out in 30 days): flags only, the owner decides. The table turns into cards under 640px.
  Tables: `migrations/2027-01-02-plus-households.sql` (run before switching on; with the flag off nothing reads them).
  Migration ran on playroute-db 2027-01-02. Copy that mentions households: the Jan 3 "Coming soon" strip (`PLUS_SOON`), the Sunday
  notice strip and the "What's changing" sheet (future tense, always shown); the join pitch and welcome line only while
  `plusState.households` is true (it's what people buy now); two `PLUS_FAQ` replies.
  **Plus members join the Sunday email** (owner, 2026-12-14): `subscribeMemberToNewsletter` runs on `checkout.session.completed`
  and on a test-checkout purchase. `ON CONFLICT DO NOTHING`, so anyone who unsubscribed stays unsubscribed. Test/mock
  purchases count only for `PLUS_TEST_EMAILS`. The checkout step and /privacy say Plus includes the Sunday email.
- **Privacy policy and terms** (2026-12-14): static `public/privacy.html` and `public/terms.html` (served at /privacy and
  /terms), linked from the footer, the Plus checkout step and the Stripe customer portal. `/llms.txt` ends with "Rules for
  AI tools and automated access" pointing to both. Keep the three in sync when data practices change (new processor,
  new tracking, Plus terms). Contact is the owner's email on those pages; keep it out of src/index.js.
