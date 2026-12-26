// Holiday checker (owner, 2026-12-25): no listing shows on a holiday unless someone
// checked that it's running. A regular weekly class is the usual mistake: it keeps
// showing on Christmas because nobody told it not to.
//
// Two separate checks per listing go into D1 `holiday_checks` (by the "Playroute
// holiday check" scheduled task; the owner can overrule in admin > Pipeline). The
// daily cron then applies decide() below. Hiding = adding that one date to the
// event's excluded_ranges, which the app, day pages and newsletter already obey.
import { recurringCoversDate } from "./pipeline.js";

export const LOOKAHEAD_DAYS = 21;
export const HIDE_AT_DAYS = 2; // still unconfirmed this close to the day = hidden

const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return iso(utc(y, m, d + n));
}
export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}
function nthWeekday(y, m, dow, n) {
  const first = utc(y, m, 1).getUTCDay();
  return iso(utc(y, m, 1 + ((dow - first + 7) % 7) + (n - 1) * 7));
}
function lastWeekday(y, m, dow) {
  const last = utc(y, m + 1, 0);
  return iso(utc(y, m, last.getUTCDate() - ((last.getUTCDay() - dow + 7) % 7)));
}
function easter(y) { // Gregorian computus
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451), x = h + l - 7 * m + 114;
  return iso(utc(y, Math.floor(x / 31), (x % 31) + 1));
}

// Federal and Colorado state holidays, the weekday they're observed when they land
// on a weekend, and the unofficial days when venues here close or cut hours.
// `major`: most places close, so every unconfirmed recurring listing is hidden.
// Otherwise only libraries (public buildings) are; the rest are flagged.
export function holidaysFor(year) {
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  const list = [
    { date: `${year}-01-01`, name: "New Year's Day", major: true, fixed: true },
    { date: nthWeekday(year, 1, 1, 3), name: "Martin Luther King Jr. Day" },
    { date: nthWeekday(year, 2, 1, 3), name: "Presidents Day" },
    { date: easter(year), name: "Easter Sunday", major: true },
    { date: lastWeekday(year, 5, 1), name: "Memorial Day", major: true },
    { date: `${year}-06-19`, name: "Juneteenth", fixed: true },
    { date: `${year}-07-04`, name: "Independence Day", major: true, fixed: true },
    { date: nthWeekday(year, 9, 1, 1), name: "Labor Day", major: true },
    { date: nthWeekday(year, 10, 1, 1), name: "Frances Xavier Cabrini Day" },
    { date: nthWeekday(year, 10, 1, 2), name: "Indigenous Peoples' Day / Columbus Day" },
    { date: `${year}-11-11`, name: "Veterans Day", fixed: true },
    { date: thanksgiving, name: "Thanksgiving", major: true },
    { date: addDays(thanksgiving, 1), name: "Day after Thanksgiving" },
    { date: `${year}-12-24`, name: "Christmas Eve", major: true },
    { date: `${year}-12-25`, name: "Christmas Day", major: true, fixed: true },
    { date: `${year}-12-31`, name: "New Year's Eve", major: true }
  ];
  const taken = new Set(list.map((h) => h.date));
  for (const h of list.filter((x) => x.fixed)) {
    const dow = new Date(`${h.date}T12:00:00Z`).getUTCDay();
    const observed = dow === 6 ? addDays(h.date, -1) : dow === 0 ? addDays(h.date, 1) : null;
    if (observed && observed.startsWith(String(year)) && !taken.has(observed)) {
      list.push({ date: observed, name: `${h.name} (observed)` });
      taken.add(observed);
    }
  }
  return list.map(({ date, name, major }) => ({ date, name, major: !!major })).sort((a, b) => a.date.localeCompare(b.date));
}

export function upcomingHolidays(today, days = LOOKAHEAD_DAYS) {
  const y = Number(today.slice(0, 4)), end = addDays(today, days);
  return [...holidaysFor(y), ...holidaysFor(y + 1)].filter((h) => h.date >= today && h.date <= end);
}

// What happens to one listing on one holiday. `state` is what admin shows.
export function decide(ev, check, holiday, daysLeft) {
  const c = check || {};
  if (c.owner === "running") return { state: "confirmed", hide: false, reason: "Confirmed by you" };
  if (c.owner === "closed") return { state: "closed", hide: true, reason: "Marked closed by you" };
  // One "closed" outweighs any "running".
  if (c.pass1 === "closed" || c.pass2 === "closed") return { state: "closed", hide: true, reason: "Venue says closed or not running" };
  if (c.pass1 === "running" && c.pass2 === "running") return { state: "confirmed", hide: false, reason: "Checked twice" };
  // A dated listing was posted for this very day: flag it, never hide it on a hunch.
  const recurring = ev.recurrence !== "dated";
  if (recurring && daysLeft <= HIDE_AT_DAYS && (holiday.major || ev.category === "library")) {
    return { state: "unconfirmed", hide: true, reason: "Not confirmed twice in time" };
  }
  return { state: "needs_check", hide: false, reason: c.pass1 === "running" || c.pass2 === "running" ? "Checked once" : "Not confirmed yet" };
}

function ranges(ev) {
  try { const r = JSON.parse(ev.excluded_ranges || "[]"); return Array.isArray(r) ? r : []; } catch (e) { return null; }
}
// Adds or removes exactly [date, date]. Returns null when nothing should change.
export function withDateHidden(ev, date, hide) {
  const r = ranges(ev);
  if (!r) return null; // unreadable: leave it for a person
  const has = r.some(([a, b]) => a === date && b === date);
  if (hide === has) return null;
  const next = hide ? [...r, [date, date]] : r.filter(([a, b]) => !(a === date && b === date));
  return { value: next.length ? JSON.stringify(next) : null };
}

const EVENT_COLS = "id, title, source, city, category, recurrence, day_of_week, event_date, display_time, season_start, season_end, excluded_ranges, source_url";

function runsOn(ev, date) {
  if (ev.recurrence === "dated") {
    return ev.event_date === date && !(ranges(ev) || []).some(([a, b]) => date >= a && date <= b);
  }
  return recurringCoversDate(ev, date);
}

// Every listing that would show on the holiday, plus the ones this checker hid.
// Loads events once for all the holidays asked about.
export async function holidayListings(env, holidays) {
  if (!holidays.length) return [];
  const marks = holidays.map(() => "?").join(",");
  const dates = holidays.map((h) => h.date);
  const { results: events } = await env.DB.prepare(
    `SELECT ${EVENT_COLS} FROM events WHERE (recurrence != 'dated' AND recurrence != 'irregular') OR (recurrence = 'dated' AND event_date IN (${marks}))`
  ).bind(...dates).all();
  const { results: checks } = await env.DB.prepare(`SELECT * FROM holiday_checks WHERE holiday_date IN (${marks})`).bind(...dates).all();
  const byKey = new Map(checks.map((c) => [`${c.event_id}|${c.holiday_date}`, c]));
  return holidays.map((h) => ({
    ...h,
    items: events.map((ev) => ({ ev, check: byKey.get(`${ev.id}|${h.date}`) || null }))
      .filter(({ ev, check }) => runsOn(ev, h.date) || (check && check.hidden))
  }));
}

// Something already hidden comes back only once it's confirmed (or the owner undoes it),
// so a listing hidden early doesn't reappear while it still "needs a check".
async function applyOne(env, ev, check, holiday, daysLeft, { undo = false } = {}) {
  const d = decide(ev, check, holiday, daysLeft);
  const wasHidden = !!(check && check.hidden);
  if (d.hide === wasHidden) return null;
  if (wasHidden && d.state !== "confirmed" && !undo) return null;
  const change = withDateHidden(ev, holiday.date, d.hide);
  if (change) {
    await env.DB.prepare(`UPDATE events SET excluded_ranges = ? WHERE id = ?`).bind(change.value, ev.id).run();
    ev.excluded_ranges = change.value; // a listing can fall on two holidays in one run
  }
  await env.DB.prepare(
    `INSERT INTO holiday_checks (event_id, holiday_date, hidden, hidden_reason) VALUES (?, ?, ?, ?)
     ON CONFLICT(event_id, holiday_date) DO UPDATE SET hidden = excluded.hidden, hidden_reason = excluded.hidden_reason, updated_at = CURRENT_TIMESTAMP`
  ).bind(ev.id, holiday.date, d.hide ? 1 : 0, d.hide ? d.reason : null).run();
  return { id: ev.id, title: ev.title, date: holiday.date, hidden: d.hide, reason: d.reason };
}

// Daily cron. Does nothing (no reads) unless a holiday is within LOOKAHEAD_DAYS.
export async function runHolidayGuard(env, today) {
  const holidays = upcomingHolidays(today);
  if (!holidays.length) return { holidays: 0, changes: [] };
  const changes = [];
  for (const h of await holidayListings(env, holidays)) {
    for (const { ev, check } of h.items) {
      const c = await applyOne(env, ev, check, h, daysBetween(today, h.date));
      if (c) changes.push(c);
    }
  }
  if (changes.length) {
    await env.DB.prepare(`INSERT INTO job_runs (job_name, status, details) VALUES ('holiday_guard', 'success', ?)`)
      .bind(JSON.stringify({ hidden: changes.filter((c) => c.hidden).length, shown: changes.filter((c) => !c.hidden).length, changes: changes.slice(0, 60) })).run();
  }
  return { holidays: holidays.length, changes };
}

// Admin card.
export async function holidayReport(env, today) {
  const groups = await holidayListings(env, upcomingHolidays(today));
  return {
    today, hide_at_days: HIDE_AT_DAYS,
    calendar: [...holidaysFor(Number(today.slice(0, 4))), ...holidaysFor(Number(today.slice(0, 4)) + 1)].filter((h) => h.date >= today).slice(0, 20),
    holidays: groups.map((h) => {
      const daysLeft = daysBetween(today, h.date);
      return {
        date: h.date, name: h.name, major: h.major, days_left: daysLeft,
        items: h.items.map(({ ev, check }) => {
          const d = decide(ev, check, h, daysLeft), c = check || {};
          return {
            id: ev.id, title: ev.title, source: ev.source, city: ev.city, time: ev.display_time, dated: ev.recurrence === "dated",
            url: ev.source_url, state: d.state, reason: d.reason, hidden: !!c.hidden, owner: c.owner || null,
            checks: [[c.pass1, c.pass1_url, c.pass1_note, c.pass1_at], [c.pass2, c.pass2_url, c.pass2_note, c.pass2_at]]
              .filter((p) => p[0]).map(([result, url, note, at]) => ({ result, url, note, at }))
          };
        })
      };
    })
  };
}

// Owner's Running / Closed / Undo buttons. Takes effect right away.
export async function markHoliday(env, today, body) {
  const id = Number(body && body.event_id), date = String((body && body.date) || ""), status = body && body.status;
  const holiday = upcomingHolidays(today).find((h) => h.date === date);
  if (!Number.isInteger(id) || !holiday || !["running", "closed", "clear"].includes(status)) throw new Error("Need an event, an upcoming holiday and running, closed or clear.");
  const ev = await env.DB.prepare(`SELECT ${EVENT_COLS} FROM events WHERE id = ?`).bind(id).first();
  if (!ev) throw new Error("That listing no longer exists.");
  await env.DB.prepare(
    `INSERT INTO holiday_checks (event_id, holiday_date, owner) VALUES (?, ?, ?)
     ON CONFLICT(event_id, holiday_date) DO UPDATE SET owner = excluded.owner, updated_at = CURRENT_TIMESTAMP`
  ).bind(id, date, status === "clear" ? null : status).run();
  const check = await env.DB.prepare(`SELECT * FROM holiday_checks WHERE event_id = ? AND holiday_date = ?`).bind(id, date).first();
  const change = await applyOne(env, ev, check, holiday, daysBetween(today, date), { undo: true });
  return { ok: true, change };
}
