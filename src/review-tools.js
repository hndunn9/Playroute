// Admin Review helpers (Dec 2026): edit a queued item before approving it, add an
// event by hand into the Review queue, flag likely duplicates on each Review card,
// and the column math for archiving past events. Kept free of D1 so the tests can
// run them directly; src/index.js does the queries.
import { looseTitleMatch, recurringCoversDate, titleKey, VALID_CATEGORIES, VALID_COSTS } from "./pipeline.js";

// Fields the admin may change on a pending row. dedup_key, approval_token, status,
// source_id and change_type are never editable (approval and dedup depend on them).
export const PENDING_EDIT_FIELDS = [
  "title", "source", "city", "category", "cost", "age_min", "age_max", "recurrence",
  "event_date", "day_of_week", "start_time", "display_time", "season_start", "season_end",
  "note", "source_url"
];

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function weekdayFor(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ""))) return null;
  const d = new Date(`${dateStr}T12:00:00Z`);
  return isNaN(d.getTime()) ? null : WEEKDAY_NAMES[d.getUTCDay()];
}

// "9:30" / "09:30" / "9:30 AM" / "7pm" -> "HH:MM" (24h). Returns null when unreadable.
export function normalizeStartTime(v) {
  const s = String(v || "").trim().toLowerCase();
  if (!s) return null;
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3] ? m[3][0] : null;
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "p" && h !== 12) h += 12;
    if (ap === "a" && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

// "17:00" -> "5:00 PM"
export function displayTimeFor(start) {
  const m = String(start || "").match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
}

// Cleans an edit/add body into column values. Only keys present in `body` are
// returned (so an edit leaves untouched fields alone). Throws an Error with a
// plain-English message for values the database would reject or misread.
// `base` is the current row (for edits) so a new event_date can refresh day_of_week.
export function normalizePendingEdit(body, base = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body || {}, k);
  for (const k of PENDING_EDIT_FIELDS) {
    if (!has(k)) continue;
    let v = body[k];
    if (typeof v === "string") v = v.trim();
    if (v === "" || v === undefined) v = null;
    out[k] = v;
  }
  for (const k of ["age_min", "age_max"]) {
    if (out[k] == null) continue;
    const n = Number(out[k]);
    if (!Number.isFinite(n) || n < 0 || n > 99) throw new Error(`${k === "age_min" ? "Youngest age" : "Oldest age"} must be a number of years (decimals like 1.5 are fine).`);
    out[k] = n;
  }
  const merged = { ...base, ...out };
  if (merged.age_min != null && merged.age_max != null && Number(merged.age_min) > Number(merged.age_max)) {
    throw new Error("Youngest age is higher than oldest age.");
  }
  if (out.start_time != null) {
    const t = normalizeStartTime(out.start_time);
    if (!t) throw new Error(`Start time "${out.start_time}" isn't a time (try 10:00 or 10:00 AM).`);
    out.start_time = t;
  }
  if (out.event_date != null && !weekdayFor(out.event_date)) {
    throw new Error(`Date "${out.event_date}" isn't a valid YYYY-MM-DD date.`);
  }
  for (const k of ["season_start", "season_end"]) {
    if (out[k] != null && !/^\d{2}-\d{2}$/.test(out[k])) throw new Error(`Season dates are MM-DD only (like 06-01), not "${out[k]}".`);
  }
  if (out.category != null && !VALID_CATEGORIES.includes(out.category)) throw new Error(`Category must be one of: ${VALID_CATEGORIES.join(", ")}.`);
  if (out.cost != null && !VALID_COSTS.includes(out.cost)) throw new Error(`Cost must be one of: ${VALID_COSTS.join(", ")}.`);
  if (out.source_url != null && !/^https?:\/\//i.test(out.source_url)) throw new Error("Link must start with http:// or https://.");
  // A one-time event's weekday always follows its date, so it can't drift.
  const rec = merged.recurrence;
  if (rec === "dated" && merged.event_date && (has("event_date") || has("recurrence") || !merged.day_of_week)) {
    out.day_of_week = weekdayFor(merged.event_date);
  }
  // A recurring series has no single date.
  if (rec && rec !== "dated" && has("recurrence") && merged.event_date) out.event_date = null;
  // Fill a blank display time from the start time (the admin can still type a range).
  if (out.start_time && !merged.display_time && !has("display_time")) out.display_time = displayTimeFor(out.start_time);
  if (has("display_time") && out.display_time == null && merged.start_time) out.display_time = displayTimeFor(merged.start_time);
  return out;
}

// --- Duplicate hints on Review cards ----------------------------------------
// Matches a pending item against live events and against the rest of the queue:
// same city, loosely the same title, and the same day (same date, or a live
// weekly/monthly series that runs that date, or two series on the same weekday).
// Per CLAUDE.md a duplicate only counts at the same location, so both must name
// the same location (`source`, compared without case or punctuation); the same
// storytime at two library branches or rooms is never flagged.
//   level "likely": same day, same location, same start time -> one-tap reject
//   level "check":  same day and location, different time (a schedule change or
//                   a second session)
function normSource(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function isDated(r) {
  return r.recurrence === "dated" && !!r.event_date;
}
function sameDayMatch(p, r) {
  if (isDated(p) && isDated(r)) return p.event_date === r.event_date;
  if (isDated(p)) return recurringCoversDate(r, p.event_date);
  if (isDated(r)) return false; // a pending series isn't a copy of one live date
  return !!p.day_of_week && String(p.day_of_week).toLowerCase() === String(r.day_of_week || "").toLowerCase();
}
function hintFor(p, r, kind) {
  if (!p.city || String(p.city).toLowerCase() !== String(r.city || "").toLowerCase()) return null;
  if (!looseTitleMatch(p.title, r.title)) return null;
  if (!sameDayMatch(p, r)) return null;
  const sameTime = !!p.start_time && p.start_time === r.start_time;
  const sameSource = !!normSource(p.source) && normSource(p.source) === normSource(r.source);
  if (!sameSource) return null;
  return {
    kind, // "live" | "pending"
    level: sameTime ? "likely" : "check",
    id: r.id,
    title: r.title,
    source: r.source || null,
    when: isDated(r) ? r.event_date : (r.recurrence || r.day_of_week || null),
    day_of_week: r.day_of_week || null,
    start_time: r.start_time || null,
    display_time: r.display_time || null,
    same_time: sameTime
  };
}
function pendingGroupKey(x) {
  return [x.source_id || "", x.source || "", titleKey(x.title), x.start_time || ""].join("|");
}

// Returns Map(pendingId -> hints[]), at most 3 hints per item, "likely" first.
export function findDuplicateHints(pending, live, otherPending = pending) {
  const out = new Map();
  const add = (id, h) => {
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(h);
  };
  const items = (pending || []).filter((p) => !p.change_type);
  for (const p of items) {
    for (const r of live || []) {
      if (r.recurrence === "irregular") continue;
      const h = hintFor(p, r, "live");
      if (h) add(p.id, h);
    }
    for (const q of otherPending || []) {
      if (q.id === p.id || q.change_type) continue;
      // Dates of one program from one scraper are one card already, not duplicates.
      if (pendingGroupKey(q) === pendingGroupKey(p) && (q.event_date || "") !== (p.event_date || "")) continue;
      const h = hintFor(p, q, "pending");
      if (h) add(p.id, h);
    }
  }
  for (const [id, hints] of out) {
    hints.sort((a, b) => (a.level === b.level ? (a.kind === b.kind ? 0 : a.kind === "live" ? -1 : 1) : a.level === "likely" ? -1 : 1));
    out.set(id, hints.slice(0, 3));
  }
  return out;
}

// The live rows to compare a set of pending items against: their cities, either
// recurring or dated inside the pending items' date span.
export function duplicateScope(pending) {
  const items = (pending || []).filter((p) => !p.change_type && p.city);
  const cities = [...new Set(items.map((p) => p.city))];
  const dates = items.map((p) => p.event_date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""))).sort();
  return { cities, minDate: dates[0] || null, maxDate: dates[dates.length - 1] || null };
}

// --- Archiving past events --------------------------------------------------
// One-time events whose date is more than this many days gone move from `events`
// to `events_archive`. The app and newsletter only read from yesterday onward,
// so this changes nothing families see; it keeps every row for history.
export const ARCHIVE_AFTER_DAYS = 30;
export const ARCHIVE_BATCH = 400;

// Columns to copy: every column the two tables share, in `events` order, so a
// column added to `events` later never breaks the move (it's just not archived
// until it's added to `events_archive` too).
export function archiveColumns(eventCols, archiveCols) {
  const have = new Set(archiveCols || []);
  return (eventCols || []).filter((c) => have.has(c) && c !== "archived_at");
}
