// src/pipeline.js
//
// Single registry-driven scraping + validation + pending-queue pipeline.
// Every automated source funnels through ingestCandidate() into
// pending_events. Nothing reaches the live `events` table except a human
// approval (handleApprovePending in index.js), which re-runs validation
// server-side before publishing — so an emailed approve-link tap can't push
// a broken event live even if it looked fine when it was first queued.
//
// Replaces: INGEST_REVIEW_MODE (retired), publishEvent/queuePendingEvent
// (folded into ingestCandidate), and the split between /api/scrape-now and
// /api/pending-scan-now (folded into runSources()).

const VALID_CATEGORIES = ["library", "rec", "museum", "outdoor", "community", "farmers_market"];
const VALID_COSTS = ["free", "paid"];
const VALID_RECURRENCE_PREFIXES = ["dated", "weekly", "irregular", "monthly-"];

// Builds a dedup key that stays STABLE across repeated scans of the same
// underlying recurring program.
//
// Real bug this fixes (found 2026-07-14): the old per-source dedup keys were
// built from that scan's scraped URL path. Some library calendar platforms
// (confirmed with Lyons and, almost certainly, Westminster — same "Library
// Market"-family software) mint a NEW distinct URL for every date instance
// of a recurring program rather than one stable URL per series. That meant
// a weekly "Storytime" got queued as a brand-new "pending" item every single
// week it was rescanned — so approving or rejecting one week's copy never
// stuck, since next week's rescan created a fresh duplicate under a new key.
//
// The fix: key on title+city+day (or title+city+date for one-off events)
// instead of anything scraped from the page itself. This is exactly what
// stays constant across rescans of "the same" program.
function buildStableDedupKey(sourceKey, ev) {
  const norm = (s) => String(s || "").toLowerCase().trim().replace(/\s+/g, "-");
  // Real gap found 2026-07-14: title+city+day alone isn't a unique enough
  // identity — generic titles like "Storytime" legitimately recur at
  // several different times/locations under the exact same name. Without
  // start_time and location in the key, two genuinely distinct sessions
  // would collide and one would silently vanish via ON CONFLICT DO NOTHING.
  const time = norm(ev.start_time) || "?";
  const location = norm(ev.source) || "?";
  if (ev.recurrence === "dated" && ev.event_date) {
    return `${sourceKey}:${norm(ev.title)}:${norm(ev.city)}:${ev.event_date}:${time}:${location}`;
  }
  return `${sourceKey}:${norm(ev.title)}:${norm(ev.city)}:${norm(ev.day_of_week) || "?"}:${time}:${location}`;
}

// Validates one candidate event against the real `events` table constraints
// plus a handful of "does this look trustworthy" heuristics. Returns
// { severity: 'error'|'warn'|'clean', issues: [{level, reason}] }.
//
// 'error' issues mean the row would either violate a DB constraint or is
// missing information a person genuinely needs to fill in — these BLOCK
// one-tap approval in the admin panel until fixed. 'warn' issues are shown
// but stay approvable, since they're judgment calls, not hard blockers.
function validateCandidate(ev, sourceRow) {
  const issues = [];
  const err = (reason) => issues.push({ level: "error", reason });
  const warn = (reason) => issues.push({ level: "warn", reason });

  // Required fields, mirroring the events table's NOT NULL columns.
  const required = ["title", "city", "category", "cost", "start_time", "display_time", "recurrence", "source_url", "day_of_week"];
  for (const field of required) {
    if (ev[field] === undefined || ev[field] === null || ev[field] === "") {
      err(`Missing required field: ${field}`);
    }
  }

  // Recurrence / day-of-week / event_date must agree with each other.
  // Real gap found 2026-07-14: day_of_week is NOT NULL on the real `events`
  // table for every row, including dated ones (used for display, e.g.
  // "Saturday, July 11") — a WOW Museum candidate with day_of_week left
  // unset made it all the way through validation and only failed at the
  // database itself when approved. Moved day_of_week into the universally-
  // required list above so this is now caught the moment a candidate is
  // queued, not silently deferred to approval time.
  const recurrence = ev.recurrence || "";
  const isDated = recurrence === "dated";
  if (isDated && !ev.event_date) err(`recurrence is "dated" but event_date is missing`);
  if (ev.event_date && !isDated) err(`event_date is set but recurrence is "${recurrence || "(empty)"}", not "dated"`);
  if (recurrence && !VALID_RECURRENCE_PREFIXES.some((p) => recurrence === p || recurrence.startsWith(p))) {
    warn(`recurrence "${recurrence}" doesn't match a known pattern`);
  }

  // Enum validity — these have real CHECK constraints in the DB, so a bad
  // value here isn't just sloppy data, it will fail the actual insert.
  if (ev.category && !VALID_CATEGORIES.includes(ev.category)) {
    err(`category "${ev.category}" isn't one of: ${VALID_CATEGORIES.join(", ")}`);
  }
  if (ev.cost && !VALID_COSTS.includes(ev.cost)) {
    err(`cost "${ev.cost}" isn't one of: ${VALID_COSTS.join(", ")}`);
  }

  // Time confidence.
  if (ev.display_time === "Check listing for time" || ev.display_time === "See source for time") {
    err("display_time is a placeholder — no real time was parsed from the source");
  }
  if (ev._assumedTime) {
    warn(`start_time (${ev.start_time}) is a hardcoded fallback, not parsed from the source — confirm before trusting`);
  }

  // Date sanity, dated events only.
  if (isDated && ev.event_date) {
    const d = new Date(`${ev.event_date}T12:00:00Z`);
    if (isNaN(d.getTime())) {
      err(`event_date "${ev.event_date}" isn't a valid date`);
    } else {
      const daysOut = (d - new Date()) / 86400000;
      if (daysOut < -1) warn(`event_date (${ev.event_date}) is in the past`);
      if (daysOut > 120) warn(`event_date (${ev.event_date}) is more than 120 days out — confirm this wasn't a parsing error`);
    }
  }
  if (ev.season_start && !/^\d{2}-\d{2}$/.test(ev.season_start)) warn("season_start isn't in MM-DD format");
  if (ev.season_end && !/^\d{2}-\d{2}$/.test(ev.season_end)) warn("season_end isn't in MM-DD format");

  // Age sanity.
  if (typeof ev.age_min === "number" && typeof ev.age_max === "number" && ev.age_min > ev.age_max) {
    err(`age_min (${ev.age_min}) is greater than age_max (${ev.age_max})`);
  }
  if (ev._ageGuessed) {
    warn(`age range (${ev.age_min}\u2013${ev.age_max}) is a fallback guess, not parsed from real text`);
  }

  // Source-level confidence — a source flagged 'review' means its parsing
  // hasn't been fully verified against real pages yet, regardless of how
  // clean any individual item looks.
  if (sourceRow && sourceRow.confidence === "review") {
    warn(`source "${sourceRow.platform || sourceRow.city}" is flagged review-confidence \u2014 parsing not yet fully verified`);
  }
  if (sourceRow && sourceRow.confidence === "mixed") {
    warn(`source "${sourceRow.platform || sourceRow.city}" mixes confident and best-effort parsing \u2014 double check this one`);
  }

  const severity = issues.some((i) => i.level === "error") ? "error" : issues.length ? "warn" : "clean";
  return { severity, issues };
}

// Duplicate-risk check against the live `events` table — separate from the
// dedup_key mechanism (which prevents re-queuing the same pending candidate
// repeatedly). This catches the case where something was already approved
// under a slightly different dedup_key history, or manually entered by hand.
async function checkDuplicateRisk(env, ev, sourceRow = null) {
  // Real gap found 2026-07-14: title+city alone is far too loose — a
  // generic recurring title (e.g. "Storytime") legitimately has many
  // distinct real sessions at different days/times/locations under the
  // exact same city+title. Matching only on title+city meant a genuinely
  // new session would get silently treated as "already exists" and never
  // even reach the review queue. Now matches on the same identity that
  // actually determines "is this the same real-world event slot": title,
  // city, day-or-date, start_time, and source (location).
  const isDated = ev.recurrence === "dated" && ev.event_date;
  const conditions = ["title = ?", "city = ?", "start_time = ?"];
  const binds = [ev.title, ev.city, ev.start_time];
  if (isDated) {
    conditions.push("event_date = ?");
    binds.push(ev.event_date);
  } else if (ev.day_of_week) {
    conditions.push("day_of_week = ?");
    binds.push(ev.day_of_week);
  }
  if (ev.source) {
    conditions.push("source = ?");
    binds.push(ev.source);
  }
  const row = await env.DB.prepare(
    `SELECT 1 FROM events WHERE ${conditions.join(" AND ")} LIMIT 1`
  ).bind(...binds).first();
  if (row) return { isDuplicate: true };

  // Fourth gap found 2026-10-01: Boulder's live storytimes were entered by
  // hand or from the library's iCal feed with a different source string than
  // the LibCal scraper uses, so the exact match above (which includes source)
  // missed them and ~40 duplicates reached the queue. A dated slot with the
  // same title (case-insensitive), city, date and start time is the same
  // session no matter which source string it carries.
  if (isDated) {
    const anySource = await env.DB.prepare(
      `SELECT 1 FROM events WHERE lower(title) = lower(?) AND city = ? AND event_date = ? AND start_time = ? LIMIT 1`
    ).bind(ev.title, ev.city, ev.event_date, ev.start_time).first();
    if (anySource) return { isDuplicate: true };
  }

  // Fifth gap found 2026-11-21: the same session at the same place, date and
  // time under a reworded or date-suffixed title ("Boulder Phil Storytime" vs
  // "Boulder Phil Story Time- Special Nutcracker Storytime...", "Bilingual
  // Storytime (11/23/2026)") was approved twice.
  if (isDated) {
    const { results: slotRows } = await env.DB.prepare(
      `SELECT title, source, source_id FROM events WHERE city = ? AND event_date = ? AND start_time = ?`
    ).bind(ev.city, ev.event_date, ev.start_time).all();
    if (sameSlotDuplicate(slotRows, ev)) return { isDuplicate: true };
  }

  // Recurring coverage with loose titles (see coveredByRecurring).
  if (isDated) {
    const { results: recurringRows } = await env.DB.prepare(
      `SELECT title, source, source_id, recurrence, day_of_week, season_start, season_end, excluded_ranges
         FROM events WHERE city = ? AND start_time = ? AND (recurrence = 'weekly' OR recurrence LIKE 'monthly-%')`
    ).bind(ev.city, ev.start_time).all();
    if (coveredByRecurring(recurringRows, ev, sourceRow)) return { isDuplicate: true };
  }

  // Third gap found 2026-09-25: a DATED candidate that falls on a slot a
  // live WEEKLY row already covers (same title, city, weekday, start time)
  // is a duplicate -- e.g. Lafayette's iCal feed lists every Tuesday's
  // "Baby Storytime" as its own dated occurrence, while the site already
  // shows it as one weekly event. The exact match above never compared
  // dated vs. weekly, and the location string also differed slightly
  // ("Meeting Room" vs "Meeting Room, Lafayette Library"), so every week
  // got queued again. Location is deliberately NOT compared here: title +
  // city + weekday + time is already specific enough, and room names drift.
  // Respects season_start/season_end (MM-DD) on the weekly row if set.
  if (isDated && ev.day_of_week) {
    const mmdd = String(ev.event_date).slice(5);
    const weekly = await env.DB.prepare(
      `SELECT 1 FROM events
        WHERE recurrence = 'weekly' AND title = ? AND city = ? AND day_of_week = ? AND start_time = ?
          AND (season_start IS NULL OR season_end IS NULL
               OR (season_start <= season_end AND ? BETWEEN season_start AND season_end)
               OR (season_start > season_end AND (? >= season_start OR ? <= season_end)))
        LIMIT 1`
    ).bind(ev.title, ev.city, ev.day_of_week, ev.start_time, mmdd, mmdd, mmdd).first();
    if (weekly) return { isDuplicate: true };
  }

  // Second gap found 2026-07-17: the exact-time match above is correct for
  // telling genuinely different sessions apart, but it has a side effect --
  // if a source's reported time for the SAME real date changes (schedule
  // change, or us correcting a past scraper bug like the 6-hour timezone
  // issue), the new time doesn't match the old row and sails through as a
  // clean "new" candidate, creating an invisible duplicate once approved
  // (this exact thing happened to "Erie Tales for Tots Storytime"). Flag
  // it as a warning instead of silently missing it, without fully blocking
  // approval -- it might be a legitimate schedule change, not a bug.
  if (isDated) {
    const sameDayDifferentTime = await env.DB.prepare(
      `SELECT start_time FROM events WHERE title = ? AND city = ? AND event_date = ? LIMIT 1`
    ).bind(ev.title, ev.city, ev.event_date).first();
    if (sameDayDifferentTime) {
      return { isDuplicate: false, possibleTimeConflict: sameDayDifferentTime.start_time };
    }
  }
  return { isDuplicate: false };
}


// ---------------------------------------------------------------------------
// BULK PRELOAD (2026-10-01). checkDuplicateRisk costs 2-4 D1 queries per
// candidate, plus one INSERT each. A source with ~250 candidates (Boulder on
// Communico) blew through the Free plan's 1,000-subrequest cap mid-run, so
// the run died without recording itself. runSources now loads, once:
//   - every dedup_key already seen for this source (pending/approved/rejected),
//     so already-known candidates skip the INSERT entirely, and
//   - a live-events index for the candidates' cities,
// and checks duplicates in memory with the same rules as checkDuplicateRisk.
// ---------------------------------------------------------------------------
async function preloadIngestIndex(env, sourceRow, candidates) {
  const cities = [...new Set((candidates || []).map((c) => c.city).filter(Boolean))];
  const existingKeys = new Set();
  if (sourceRow && sourceRow.id) {
    const { results } = await env.DB.prepare(
      `SELECT dedup_key FROM pending_events WHERE source_id = ? AND dedup_key IS NOT NULL`
    ).bind(sourceRow.id).all();
    for (const r of results || []) existingKeys.add(r.dedup_key);
  }
  if (!cities.length) return { existingKeys, live: null };
  const { results: rows } = await env.DB.prepare(
    `SELECT title, city, event_date, start_time, day_of_week, recurrence, source, source_id, season_start, season_end, excluded_ranges
       FROM events WHERE city IN (${cities.map(() => "?").join(",")})
        AND (recurrence = 'weekly' OR event_date IS NULL OR event_date >= date('now', '-1 day'))`
  ).bind(...cities).all();
  const live = { exact: new Set(), datedAny: new Set(), datedSlot: new Map(), weekly: new Map(), sameDay: new Map(), recurring: new Map() };
  for (const e of rows || []) {
    if (e.recurrence === "weekly" || String(e.recurrence || "").startsWith("monthly-")) {
      const rk = [e.city, e.start_time].join("|");
      if (!live.recurring.has(rk)) live.recurring.set(rk, []);
      live.recurring.get(rk).push(e);
    }
    const lt = String(e.title || "").toLowerCase();
    live.exact.add([e.title, e.city, e.start_time, e.recurrence === "dated" ? e.event_date : e.day_of_week, e.source].join("|"));
    if (e.event_date) {
      live.datedAny.add([lt, e.city, e.event_date, e.start_time].join("|"));
      const sk = [e.city, e.event_date, e.start_time].join("|");
      if (!live.datedSlot.has(sk)) live.datedSlot.set(sk, []);
      live.datedSlot.get(sk).push(e);
      const dk = [e.title, e.city, e.event_date].join("|");
      if (!live.sameDay.has(dk)) live.sameDay.set(dk, e.start_time);
    }
    if (e.recurrence === "weekly") {
      const wk = [e.title, e.city, e.day_of_week, e.start_time].join("|");
      if (!live.weekly.has(wk)) live.weekly.set(wk, []);
      live.weekly.get(wk).push(e);
    }
  }
  return { existingKeys, live };
}

function inSeason(mmdd, start, end) {
  if (!start || !end) return true;
  return start <= end ? (mmdd >= start && mmdd <= end) : (mmdd >= start || mmdd <= end);
}

// ---------------------------------------------------------------------------
// RECURRING-COVERAGE DUPLICATES (2026-10-02). A scraper often lists each date
// of a program that's already live as ONE recurring row -- weekly, or
// "monthly-first-tuesday" -- often under a slightly different title ("Family
// Flow (Family Yoga)" vs "Family Yoga", "The Village Talks" vs "The Village
// Talks: Maternal Mental Health..."). Three such pairs reached the site for
// Raising Parents. A dated candidate is a duplicate when a live recurring row
// covers that date AND has the same city, start time and source, AND the
// titles loosely match (one normalized title contains the other).
// ---------------------------------------------------------------------------
const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function looseTitleMatch(a, b) {
  const na = titleKey(a), nb = titleKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  return short.length >= 6 && (` ${long} `).includes(` ${short} `);
}

function sameSource(row, ev, sourceRow) {
  if (row.source_id && sourceRow && sourceRow.id) return row.source_id === sourceRow.id;
  const norm = (x) => String(x || "").toLowerCase().split(/[—–,(-]/)[0].trim();
  return !!row.source && norm(row.source) === norm(ev.source);
}

// Does a live weekly / monthly-<ordinal>-<weekday> row occur on dateStr?
function recurringCoversDate(row, dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (isNaN(d.getTime())) return false;
  const weekday = WEEKDAYS[d.getUTCDay()];
  const mmdd = dateStr.slice(5);
  if (row.excluded_ranges) {
    try {
      for (const [from, to] of JSON.parse(row.excluded_ranges)) if (dateStr >= from && dateStr <= to) return false;
    } catch (e) { /* malformed ranges: ignore */ }
  }
  if (row.recurrence === "weekly") {
    if (String(row.day_of_week || "").toLowerCase() !== weekday) return false;
    const start = row.season_start, end = row.season_end;
    if (start && end) return start <= end ? (mmdd >= start && mmdd <= end) : (mmdd >= start || mmdd <= end);
    if (start) return mmdd >= start;
    return true;
  }
  const m = String(row.recurrence || "").match(/^monthly-(first|second|third|fourth|fifth|last)-(\w+)$/);
  if (!m || m[2] !== weekday) return false;
  const dom = d.getUTCDate();
  if (m[1] === "last") {
    const daysInMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return dom + 7 > daysInMonth;
  }
  return Math.ceil(dom / 7) === ORDINALS[m[1]];
}

function coveredByRecurring(rows, ev, sourceRow) {
  return (rows || []).some((r) => looseTitleMatch(r.title, ev.title) && sameSource(r, ev, sourceRow) && recurringCoversDate(r, ev.event_date));
}

// A live dated row already holds this session: same city, date and start time
// (the caller's query/index), the same location string, and loosely the same
// title. Location is the full source string, not source_id: one library
// source covers several branches, and "Storytime" at Meadows and at NoBo at
// the same hour are two events.
function sameLocation(a, b) {
  const norm = (x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim();
  return !!norm(a) && norm(a) === norm(b);
}
function sameSlotDuplicate(rows, ev) {
  return (rows || []).some((r) => sameLocation(r.source, ev.source) && sameSlotTitle(r.title, ev.title));
}

// Same rules as checkDuplicateRisk, answered from the preloaded index.
function checkDuplicateRiskIndexed(live, ev, sourceRow = null) {
  const isDated = ev.recurrence === "dated" && ev.event_date;
  const slot = isDated ? ev.event_date : ev.day_of_week;
  if (ev.source && live.exact.has([ev.title, ev.city, ev.start_time, slot, ev.source].join("|"))) return { isDuplicate: true };
  if (isDated && live.datedAny.has([String(ev.title || "").toLowerCase(), ev.city, ev.event_date, ev.start_time].join("|"))) return { isDuplicate: true };
  if (isDated && sameSlotDuplicate((live.datedSlot && live.datedSlot.get([ev.city, ev.event_date, ev.start_time].join("|"))) || [], ev)) return { isDuplicate: true };
  if (isDated && coveredByRecurring(live.recurring.get([ev.city, ev.start_time].join("|")), ev, sourceRow)) return { isDuplicate: true };
  if (isDated && ev.day_of_week) {
    const weekly = live.weekly.get([ev.title, ev.city, ev.day_of_week, ev.start_time].join("|")) || [];
    const mmdd = String(ev.event_date).slice(5);
    if (weekly.some((w) => inSeason(mmdd, w.season_start, w.season_end))) return { isDuplicate: true };
  }
  if (isDated) {
    const t = live.sameDay.get([ev.title, ev.city, ev.event_date].join("|"));
    if (t) return { isDuplicate: false, possibleTimeConflict: t };
  }
  return { isDuplicate: false };
}

// ---------------------------------------------------------------------------
// REVIEW FEEDBACK LOOP (2026-09-25)
//
// Every approve/reject in the review queue is a label on "what good looks
// like". Before this, a rejection only stopped that one exact item (its
// dedup_key) from coming back -- next week's date of the same unwanted
// program was queued again, and nothing recorded WHY it was rejected.
//
// Now:
//  1. Rejections carry a reason (REJECT_REASONS). Item-level reasons
//     ("not for kids", "not relevant") describe the PROGRAM; scraper-level
//     reasons ("wrong details", "broken link") describe a SCRAPER BUG and
//     roll up into per-source quality stats instead of hiding the item.
//  2. Explicit rules: rejecting with "skip this program in future" writes a
//     review_rules row; matching candidates from that source are dropped.
//  3. Learned rules: a program from a source rejected >= 2 times for an
//     item-level reason with zero approvals is dropped automatically.
//  4. Everything else that has history gets an info note ("you approved
//     6 of 6 past ...") so the queue shows what you've decided before.
// Nothing here ever auto-PUBLISHES -- learning only removes noise or adds
// context. Approval stays a human decision.
// ---------------------------------------------------------------------------
const REJECT_REASONS = {
  not_for_kids: { label: "Not for kids / wrong ages", itemLevel: true },
  not_relevant: { label: "Not relevant / not a real event", itemLevel: true },
  duplicate: { label: "Duplicate of something already live", itemLevel: false },
  wrong_details: { label: "Wrong date, time, or place", itemLevel: false },
  bad_link: { label: "Broken or wrong link", itemLevel: false },
  other: { label: "Other", itemLevel: false }
};
const ITEM_LEVEL_REASONS = Object.keys(REJECT_REASONS).filter((k) => REJECT_REASONS[k].itemLevel);
const LEARNED_SKIP_MIN_REJECTIONS = 2;

// Normalized program identity, stable across dates/rooms: lowercase,
// punctuation stripped, whitespace collapsed.
function titleKey(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Loads everything applyReviewHistory needs for ONE source in two queries,
// so a 271-event run doesn't add 500+ database calls (the Free plan caps
// Cloudflare-service subrequests at 1,000 per invocation).
async function loadReviewContext(env, sourceRow) {
  if (!sourceRow || !sourceRow.id) return null;
  const [{ results: rules }, { results: hist }] = await Promise.all([
    env.DB.prepare(
      `SELECT id, title_key, action FROM review_rules WHERE action IN ('skip', 'skip_contains') AND (source_id = ? OR source_id IS NULL)`
    ).bind(sourceRow.id).all(),
    env.DB.prepare(
      `SELECT title, status, reject_reason, decided_at FROM pending_events
        WHERE source_id = ? AND change_type IS NULL AND status IN ('approved','rejected')
        ORDER BY decided_at`
    ).bind(sourceRow.id).all()
  ]);
  const rulesByKey = new Map((rules || []).filter((r) => r.action === "skip").map((r) => [r.title_key, r.id]));
  // skip_contains: drop any title whose normalized key CONTAINS the rule's
  // key, so "kids caf" also catches "Kids Café at Brighton".
  const containsRules = (rules || []).filter((r) => r.action === "skip_contains" && r.title_key);
  const histByKey = new Map();
  for (const r of hist || []) {
    const k = titleKey(r.title);
    if (!histByKey.has(k)) histByKey.set(k, []);
    histByKey.get(k).push(r);
  }
  return { rulesByKey, containsRules, histByKey, ruleHits: new Map() };
}

// Records rule hits gathered during a run (one query per rule that fired).
async function flushRuleHits(env, ctx) {
  if (!ctx || !ctx.ruleHits) return;
  for (const [id, n] of ctx.ruleHits) {
    await env.DB.prepare(
      `UPDATE review_rules SET hits = hits + ?, last_hit_at = CURRENT_TIMESTAMP WHERE id = ?`
    ).bind(n, id).run();
  }
}

// Returns { skip: true, why } or { skip: false, note } for one candidate.
function applyReviewHistory(ctx, ev) {
  if (!ctx || !ctx.rulesByKey || !ev.title) return { skip: false };
  const key = titleKey(ev.title);

  const contains = (ctx.containsRules || []).find((r) => key.includes(r.title_key));
  const ruleId = ctx.rulesByKey.get(key) || (contains && contains.id);
  if (ruleId) {
    ctx.ruleHits.set(ruleId, (ctx.ruleHits.get(ruleId) || 0) + 1);
    return { skip: true, why: "rule" };
  }

  const hist = ctx.histByKey.get(key) || [];
  if (!hist.length) return { skip: false };

  const approved = hist.filter((r) => r.status === "approved").length;
  const rejected = hist.filter((r) => r.status === "rejected");
  // Only decisions AFTER the most recent approval count, so changing your
  // mind (approved once, then rejected it twice) still teaches the skip.
  // hist is ordered by decided_at.
  let lastApproval = -1;
  hist.forEach((r, i) => { if (r.status === "approved") lastApproval = i; });
  const itemLevelRejects = hist.slice(lastApproval + 1)
    .filter((r) => r.status === "rejected" && ITEM_LEVEL_REASONS.includes(r.reject_reason)).length;
  if (itemLevelRejects >= LEARNED_SKIP_MIN_REJECTIONS) {
    return { skip: true, why: "learned" };
  }

  const reasonCounts = {};
  for (const r of rejected) {
    const k = r.reject_reason || "no reason given";
    reasonCounts[k] = (reasonCounts[k] || 0) + 1;
  }
  const reasonText = Object.entries(reasonCounts)
    .map(([k, n]) => `${REJECT_REASONS[k] ? REJECT_REASONS[k].label.toLowerCase() : k} \u00d7${n}`)
    .join(", ");
  const note = rejected.length
    ? `History: you approved ${approved} and rejected ${rejected.length} past "${ev.title}" from this source${reasonText ? ` (${reasonText})` : ""}.`
    : `History: you approved all ${approved} past "${ev.title}" from this source.`;
  return { skip: false, note };
}

// ---------------------------------------------------------------------------
// CONTENT FILTERS (2026-10-01), built from the review history: of ~300
// rejections, most were teen/tween programs, adult talks tagged with a
// default 0-18 age range, placeholder titles, and registration-only
// "buddies" series. Anything matching is dropped before it reaches the
// queue. An explicit kid/family signal in the title always wins over the
// adult-topic list, and ages 9+ stay only when the title says family/all ages.
// Measured on past decisions: ages 9+ were approved 4 times, rejected 86.
// ---------------------------------------------------------------------------
const KID_SIGNAL_RE = /\b(kids?|child|children|famil(y|ies)|toddlers?|bab(y|ies)|preschool(ers)?|story ?time|storytime|tots?|little ones?|caregivers?|parents?|all ages)\b/i;
const FAMILY_SIGNAL_RE = /\b(famil(y|ies)|all ages|caregivers?|parents? (and|&) (kids?|child))\b/i;
const TEEN_TITLE_RE = /\b(teens?|tweens?|grades? (6|7|8|9|1[0-2])|middle school|high school)\b/i;
const PLACEHOLDER_TITLE_RE = /\b(draft|tbd|tba|test event|test class|delete immediately)\b|(^|[\s:])\?+\s*$|^[^A-Za-z0-9]*$/i;
// Not open to the public, or not for kids even with a kid word in the title
// (school outreach visits, class visits, prenatal programs for parents).
// "Off-site Program: X Visits Mesa Preschool" (Boulder) = staff visiting a school, rejected 5x in Nov-Dec 2026.
const NOT_PUBLIC_KIDS_RE = /\b(outreach|school visit|class visit|kinder class|prenatal|off-?site program)\b/i;
// 2026-11-21: library staff mark cancellations in the title in more ways than
// a leading "Canceled:" ("Closed cancelled Storytime at Meadows"), so match
// the word anywhere, plus a leading "Closed".
const CANCELLED_TITLE_RE = /\b(cancel+ed|cancell?ation|postponed)\b|^\s*closed\b/i;

// Description wording that means this session won't happen. Kept narrow on
// purpose: "may be cancelled for weather" is not a cancellation.
const CANCELLED_DESC_RE = /\b(this (event|program|class|session|storytime) (has been|is|was) cancel+ed|has been cancel+ed|is cancel+ed|no (additional|further|more) sessions will)\b/i;

// True when a candidate's own fields say it's cancelled. `values` is every
// other field the source gave (a status field like <Status>Canceled</Status>
// counts when its whole value is the word).
function looksCancelled(title, description = "", values = []) {
  if (CANCELLED_TITLE_RE.test(String(title || ""))) return true;
  if (CANCELLED_DESC_RE.test(String(description || ""))) return true;
  return (values || []).some((v) => /^\s*(cancel+ed|postponed)\s*$/i.test(String(v || "")));
}

// Some calendars (Longmont's search results) append the date and sometimes
// the time to the title: "Bilingual Storytime (11/23/2026)", "All Ages Stay &
// Play Monday (11/23/2026 10:30 am)". Each variant got its own dedup_key and
// slipped past the exact-title live check, so the same session was approved
// two or three times.
function stripDateSuffix(title) {
  return String(title || "").replace(/\s*\(\s*\d{1,2}\/\d{1,2}\/\d{2,4}(?:\s+\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)?\s*\)\s*$/i, "").trim();
}

// Title key for "is this the same session in the same slot": date suffix off,
// "story time" == "storytime", punctuation ignored.
function slotTitleKey(title) {
  return stripDateSuffix(title).toLowerCase().replace(/\bstory\s+time\b/g, "storytime").replace(/[^a-z0-9]+/g, " ").trim();
}
function sameSlotTitle(a, b) {
  const na = slotTitleKey(a), nb = slotTitleKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  return short.length >= 6 && (` ${long} `).includes(` ${short} `);
}
const REGISTRATION_SERIES_RE = /\bbuddies\b.*\bregister\b|[-–—:]\s*register\s*$/i;
const ADULT_TOPIC_RE = /\b(tech tuesday|orientation|book group|board meeting|genealogy|virtual training|book club|brew(ing|ery)|pints?|wine|beer|cocktails?|an evening with|lecture|ballots?|voters?|elections?|seed swap|tea of the month|grow your business|small business|resumes?|job search|medicare|retirement|estate planning|taxes|happy hour|cpr|author talk|labor and birth|childbirth)\b/i;
// Added 2026-12 from rejected review items: a group or business name used as the
// event title is a room booking or a performance, not a kids' program (Broomfield:
// "JB Music LLC", "Robert Smith Memorial Service", "Broomfield Symphony Orchestra",
// "Prospect Ridge Academy - Band Event"; Anythink Nature Library: "Clayton Partnership
// School", "The Logan School", "Primrose Reunion"). Same rule as above: a kid/family
// word in the title wins. A title ending in "after school"/"home school" etc. is a
// real program, so those are excluded.
const ORG_BOOKING_RE = /\b(llc|memorial service|celebration of life|symphony orchestra|community players|reunion)\b|(?<!\b(?:after|home|sunday|summer) )\b(school|academy)\s*$|\bacademy\b.*\b(band|concert|recital) event\b/i;

// Added 2026-11 from the golden set (evals/golden/pipeline-golden.json):
// civic meetings, open/office hours, adult hobby groups and services that
// library feeds tag with a default all-ages range. Same rule as above: any
// kid/family word in the title wins, so "Kids Chess Club" still gets through.
const ADULT_PROGRAM_RE = /\b(meetings?|commission|helpline|open hours|office hours|master gardeners?|genealog\w*|memory caf[eé]|lobby only|choir|embroidery|macram[eé]|cross ?stitch|crochet|knitting|sew(ing)?|textiles?|outerwear|yo ?yo club|baseball club|birding|meditation|thrift|water treatment|reception|friends of the library|discussion group|chess night|board game night|tabletop|dungeons|d ?& ?d|magic the gathering|your dog|(early )?childhood screening)\b|^hold for\b|^closing\b/i;
// Scraper parse failures: a whole card's text (description, age group,
// program type, "View Details") landed in the title field.
const GARBLED_TITLE_RE = /\b(description:|view details|age group:|program type:|location:\s)/i;
const MAX_TITLE_LENGTH = 140;

function decodeEntities(str) {
  if (!str || !/&(#\d+|#x[0-9a-f]+|[a-z]+);/i.test(str)) return str;
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…" };
  return String(str)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m);
}

// Owner, 2026-12-11: titles only in Spanish can't be judged in review, so scrapers
// shouldn't queue them. Bilingual titles ("Kids Game / Los niños juegan", "Bilingual
// Storytime en español/English") stay: the English half is readable. A title counts
// as Spanish-only when it has Spanish function/program words and no English word
// from the list below. Words that are also English ("me", "no", "sin", "para" is not) are left out.
const SPANISH_WORDS = new Set(("el la los las un una unos unas de del al en y con para por que es son su sus nuestro nuestra hora horas " +
  "cuento cuentos cuentacuentos taller talleres clase clases niño niños niña niñas bebé bebés bebes familia familias juego juegos juegan jugar " +
  "abierto abierta biblioteca otoño invierno primavera verano español sensorial bienestar diseña arte manualidades música musica lectura " +
  "gratis gratuito gratuita miércoles jueves martes lunes viernes sábado domingo padres mamás mamas papás celebremos año nuevo mediodía " +
  "quédense creativos creativas fiesta aprende aprender ven únete acompáñanos").split(" "));
const ENGLISH_WORDS = new Set(("the and with for at of to in on an kids kid story storytime time class classes family families baby babies toddler toddlers " +
  "club group play playtime open party craft crafts art music day night free drop-in bilingual english spanish game games reading read school summer winter " +
  "fall spring holiday celebration celebrate library program event workshop session fun learn join come bounce rhyme rhymes").split(" "));
function languageCounts(text) {
  let es = 0, en = 0;
  for (const w of String(text || "").toLowerCase().match(/[a-záéíóúñü]+/g) || []) {
    if (SPANISH_WORDS.has(w)) es++;
    else if (ENGLISH_WORDS.has(w)) en++;
  }
  return { es, en };
}
function isSpanishOnlyTitle(title) {
  const { es, en } = languageCounts(title);
  if (en > 0) return false;
  return es >= 2 || (es >= 1 && /[ñ¿¡]/.test(title));
}
// A longer description needs a clear majority of Spanish words before it counts.
function isSpanishOnlyText(text) {
  const { es, en } = languageCounts(text);
  return es >= 6 && en * 4 < es;
}

// Returns a short reason string if the candidate should be dropped, else null.
function contentFilter(ev) {
  const title = String(ev.title || "");
  if (PLACEHOLDER_TITLE_RE.test(title)) return "placeholder-title";
  if (looksCancelled(title, ev.note)) return "cancelled";
  if (title.length > MAX_TITLE_LENGTH || GARBLED_TITLE_RE.test(title)) return "garbled-title";
  if (isSpanishOnlyTitle(title) || (ev.note && languageCounts(title).en === 0 && isSpanishOnlyText(ev.note))) return "spanish-only";
  // Next year's template copied onto this year's date ("Yoga en español 2027"
  // on an Oct 2026 event, "2027 Crafternoon: ?").
  const years = title.match(/\b20\d{2}\b/g);
  if (years && ev.event_date && years.some((y) => +y > +String(ev.event_date).slice(0, 4))) return "placeholder-title";
  if (NOT_PUBLIC_KIDS_RE.test(title)) return "not-public-or-not-kids";
  if (REGISTRATION_SERIES_RE.test(title)) return "registration-series";
  const familySignal = FAMILY_SIGNAL_RE.test(title);
  if (!familySignal && typeof ev.age_min === "number" && ev.age_min >= 9) return "teen-tween-ages";
  if (!familySignal && TEEN_TITLE_RE.test(title)) return "teen-tween-title";
  if (!KID_SIGNAL_RE.test(title) && ADULT_TOPIC_RE.test(title)) return "adult-topic";
  if (!KID_SIGNAL_RE.test(title) && ADULT_PROGRAM_RE.test(title)) return "adult-program";
  if (!KID_SIGNAL_RE.test(title) && ORG_BOOKING_RE.test(title)) return "org-booking";
  return null;
}

// normalize -> validate -> dedupe -> insert into pending_events.
// sourceRow is the scrape_sources row this candidate came from (or null for
// ad-hoc/external ingest via /api/ingest).
async function ingestCandidate(env, sourceRow, ev, reviewCtx = null) {
  const sourceKey = (sourceRow && sourceRow.source_key) || "unknown";
  ev.title = decodeEntities(ev.title);
  if (ev.note) ev.note = decodeEntities(ev.note);

  const filtered = contentFilter(ev);
  if (filtered) return { queued: false, reason: "filtered", filter: filtered };

  const history = applyReviewHistory(reviewCtx, ev);
  if (history.skip) {
    return { queued: false, reason: history.why === "rule" ? "skipped-by-rule" : "skipped-learned" };
  }

  const dedupKey = ev.dedup_key || buildStableDedupKey(sourceKey, ev);
  if (reviewCtx && reviewCtx.existingKeys && reviewCtx.existingKeys.has(dedupKey)) {
    return { queued: false, reason: "already-seen" };
  }

  const dupCheck = reviewCtx && reviewCtx.live
    ? checkDuplicateRiskIndexed(reviewCtx.live, ev, sourceRow)
    : await checkDuplicateRisk(env, ev, sourceRow);
  if (dupCheck.isDuplicate) {
    return { queued: false, reason: "duplicate-in-events" };
  }

  const { severity, issues } = validateCandidate(ev, sourceRow);
  if (dupCheck.possibleTimeConflict) {
    issues.push({
      level: "warn",
      reason: `Same title/city/date already exists in events at a different time (${dupCheck.possibleTimeConflict}) -- could be a legitimate schedule change, or a leftover from a since-corrected scrape. Worth checking before approving.`
    });
  }
  if (history.note) issues.push({ level: "info", reason: history.note });
  // "info" notes are context, not problems -- they don't change severity.
  const finalSeverity = issues.some((i) => i.level === "error") ? "error" : issues.some((i) => i.level === "warn") ? "warn" : "clean";

  // Error-severity candidates are never actually queued -- 2026-09 fix.
  // "error" here always means something a human CAN'T just accept or
  // reject as-is (a required field is missing, an enum value is invalid,
  // display_time is a literal placeholder) -- it needs manual data entry
  // first regardless, so queuing it just adds clutter to sort through.
  // "warn" is left queued on purpose: for a regular scraper (unlike the
  // LLM discovery pipeline, which drops both) a warn is typically a real,
  // actionable signal about a source a human already vetted -- e.g. a
  // schedule-conflict flag worth a second look -- not the scraper being
  // unsure whether something exists at all.
  if (finalSeverity === "error") {
    return { queued: false, reason: "blocked-by-validation", severity: finalSeverity, issues };
  }

  const token = crypto.randomUUID();

  const res = await env.DB.prepare(
    `INSERT INTO pending_events
      (title, source, city, category, cost, age_min, age_max, day_of_week,
       event_date, start_time, display_time, recurrence, note, source_url,
       raw_excerpt, dedup_key, approval_token, severity, validation_notes, source_id,
       season_start, season_end)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dedup_key) DO NOTHING`
  ).bind(
    ev.title, ev.source ?? null, ev.city ?? null, ev.category ?? null, ev.cost ?? null,
    ev.age_min ?? null, ev.age_max ?? null, ev.day_of_week ?? null, ev.event_date ?? null,
    ev.start_time ?? null, ev.display_time ?? null, ev.recurrence ?? null, ev.note ?? null,
    ev.source_url ?? null, ev.note ?? null, dedupKey, token, finalSeverity,
    JSON.stringify(issues), sourceRow ? sourceRow.id : null,
    ev.season_start ?? null, ev.season_end ?? null
  ).run();

  // A second candidate with the same dedup key in one run (or a row another run just wrote)
  // hits ON CONFLICT and inserts nothing. Report it as already-seen so run counts still add up.
  if (!(res.meta.changes > 0)) return { queued: false, reason: "already-seen" };
  if (reviewCtx && reviewCtx.existingKeys) reviewCtx.existingKeys.add(dedupKey);
  return { queued: true, severity: finalSeverity, issues };
}

// Run-summary buckets. Every candidate lands in exactly one, so found always equals their sum
// (a reason nobody mapped yet goes to "other" instead of vanishing from the admin's Run summary).
const RUN_BUCKETS = ["queued", "skippedDuplicate", "alreadySeen", "skippedByReview", "blockedInvalid", "filtered", "other"];
const REASON_BUCKET = {
  "duplicate-in-events": "skippedDuplicate",
  "already-seen": "alreadySeen",
  "blocked-by-validation": "blockedInvalid",
  "skipped-by-rule": "skippedByReview",
  "skipped-learned": "skippedByReview",
  "filtered": "filtered"
};
function emptyRunCounts() {
  const c = { warnings: 0, filteredBy: {} };
  for (const b of RUN_BUCKETS) c[b] = 0;
  return c;
}
function tallyIngestResult(counts, result) {
  if (result && result.queued) {
    counts.queued++;
    if (result.severity === "warn") counts.warnings++;
    return counts;
  }
  const bucket = (result && REASON_BUCKET[result.reason]) || "other";
  counts[bucket]++;
  if (bucket === "filtered" && result.filter) counts.filteredBy[result.filter] = (counts.filteredBy[result.filter] || 0) + 1;
  return counts;
}

// Registered by index.js: sourceKey -> async fn(env, sourceRow) -> array of
// raw candidate events (in the same shape ingestCandidate expects).
// Kept here as an empty object that index.js populates, so pipeline.js
// doesn't need to import every individual scraper function directly —
// avoids a circular-import mess between the two files.
const SOURCE_RUNNERS = {};

// Runs every enabled, mode='auto' source matching `cadence` (or all of them
// if cadence is omitted — that's what the admin panel's single button
// does). Every result funnels through ingestCandidate; nothing here ever
// writes to `events` directly. Stamps last_run_at/last_status/last_error/
// last_found on scrape_sources for each source it touches.
// my_nature_lab: a quiet month (no special events, Story Time matches the rows) is normal; its runner throws on a redesign.
const QUIET_OK_SOURCES = new Set(["nedtogo", "downtown_longmont", "fit4mom_nmd", "erie_kids_club", "my_nature_lab"]);

// Sources whose runner only emits dated events. Their weekly classes are
// hand-entered rows linked to the same source_id, so a feed that never lists
// them can't say they were cancelled. FIT4MOM NMD's Stroller Strides / Strides
// 360 rows were flagged "Possibly cancelled" after every monthly run (Dec 2026),
// and a dated "...Stroller Strides + Playgroup" listing could falsely match a weekly row.
// My Nature Lab's Story Time rows are hand-kept too; its Story Time review item (day Sunday) once matched
// the Sunday row and left Friday flagged "Possibly cancelled" (2026-12-20).
// Erie Kid's Club's scraper reads only the special events page, which never lists the hand-entered weekly
// Open Play rows, so all 7 were flagged every week (Dec 13 and Dec 20, 2026).
const DATED_ONLY_VERIFY_SOURCES = new Set(["fit4mom_nmd", "my_nature_lab", "erie_kids_club"]);
// True when source verification should judge this linked live event against the feed.
function verifiableLinkedEvent(sourceKey, ev, horizon) {
  if (DATED_ONLY_VERIFY_SOURCES.has(sourceKey) && ev.recurrence !== "dated") return false;
  return ev.recurrence !== "dated" || !horizon || ev.event_date <= horizon;
}

async function runSources(env, { cadence = null, sourceKey = null } = {}) {
  // sourceKey: run exactly one source -- used by the per-source fan-out
  // (runSourcesFannedOut in index.js), where each source gets its own
  // Worker invocation and therefore its own subrequest budget.
  const where = sourceKey
    ? `WHERE mode = 'auto' AND enabled = 1 AND source_key = ?`
    : cadence
      ? `WHERE mode = 'auto' AND enabled = 1 AND cadence = ?`
      : `WHERE mode = 'auto' AND enabled = 1`;
  const binds = sourceKey ? [sourceKey] : cadence ? [cadence] : [];
  const { results: sources } = await env.DB.prepare(
    `SELECT * FROM scrape_sources ${where}`
  ).bind(...binds).all();

  const summary = [];
  if (sourceKey && sources.length === 0) {
    // A Run on a paused or manual source used to come back empty, and the admin showed "HTTP 200".
    const row = await env.DB.prepare(`SELECT mode, enabled FROM scrape_sources WHERE source_key = ?`).bind(sourceKey).first();
    const why = !row ? "no scrape_sources row with this key"
      : row.enabled !== 1 ? "source is paused (enabled = 0), so it doesn't run; re-enable it in scrape_sources"
      : `source mode is '${row.mode}', not 'auto'`;
    summary.push({ source: sourceKey, status: "error", error: `Not run: ${why}` });
    return summary;
  }
  for (const source of sources) {
    const runner = SOURCE_RUNNERS[source.source_key];
    if (!runner) {
      summary.push({ source: source.source_key || source.platform, status: "error", error: "no_runner_registered" });
      continue;
    }
    try {
      const candidates = await runner(env, source);
      // An automatic source that finds nothing two runs in a row is almost
      // always a broken scraper, not a quiet calendar (five sources sat at
      // "ok, 0 found" for weeks in 2026). Surface it as an error in admin.
      // Community calendars that are mostly adult events can legitimately have
      // no kids' events for weeks; their runners throw on real breakage instead.
      if (candidates.length === 0 && source.last_found === 0 && !QUIET_OK_SOURCES.has(source.source_key)) {
        throw new Error("Found 0 events two runs in a row -- the site or its layout may have changed.");
      }
      const reviewCtx = (await loadReviewContext(env, source)) || {};
      Object.assign(reviewCtx, await preloadIngestIndex(env, source, candidates));
      const counts = emptyRunCounts();
      for (const ev of candidates) {
        tallyIngestResult(counts, await ingestCandidate(env, source, ev, reviewCtx));
      }
      await flushRuleHits(env, reviewCtx);
      await env.DB.prepare(
        `UPDATE scrape_sources SET last_run_at = CURRENT_TIMESTAMP, last_run_status = 'ok', last_error = NULL, last_found = ? WHERE id = ?`
      ).bind(candidates.length, source.id).run();
      summary.push({ source: source.source_key, status: "ok", found: candidates.length, ...counts });
    } catch (e) {
      await env.DB.prepare(
        `UPDATE scrape_sources SET last_run_at = CURRENT_TIMESTAMP, last_run_status = 'error', last_error = ? WHERE id = ?`
      ).bind(String(e), source.id).run();
      summary.push({ source: source.source_key, status: "error", error: String(e) });
    }
  }
  return summary;
}

export { RUN_BUCKETS, emptyRunCounts, tallyIngestResult, verifiableLinkedEvent, REJECT_REASONS, looseTitleMatch, looksCancelled, stripDateSuffix, sameSlotTitle, sameSlotDuplicate, recurringCoversDate, coveredByRecurring, preloadIngestIndex, checkDuplicateRiskIndexed, titleKey, contentFilter, decodeEntities, loadReviewContext, applyReviewHistory, validateCandidate, buildStableDedupKey, checkDuplicateRisk, ingestCandidate, runSources, SOURCE_RUNNERS, VALID_CATEGORIES, VALID_COSTS };
