// My Nature Lab (Louisville) -- https://www.mynaturelab.org/special-events, a Wix site.
// Two jobs, both pure so tests don't need fetch:
// 1. parseMyNatureLab: dated special events ("Halloween Party!" heading, then
//    "October 31, 2026 | 10 am - 4 pm"), plus the Story Time state: the site banner
//    ("Story Time Paused Until 2027") and the "Sundays & Fridays, 9-10 AM" line.
// 2. storyTimeFlags: compares that state with the two standing weekly Story Time rows
//    in `events` (source_id = this source). Story Time has no per-date listings, so the
//    rows are hand-kept; this only flags when the site and the rows disagree (paused on
//    the site but still showing, back on the site but still blocked out, or new days/time).
// Paused from Oct 2026 until the Dec 2026 fix: the old runner fetched the page, found its
// regex didn't match, and the row sat disabled. The admin's Run button then showed
// "HTTP 200" because a disabled source returns no result at all.

import { parseTimeRange } from "./erie-kids-club.js";

export const MNL_URL = "https://www.mynaturelab.org/special-events";
const STORY_URL = "https://www.mynaturelab.org/story-time";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DATED_LINE_RE = /^\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})\b(.*)$/i;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const BASE = { source: "My Nature Lab", city: "Louisville", category: "museum", age_min: 0, age_max: 18 };

function pad(n) { return String(n).padStart(2, "0"); }
function hhmm(mins) { return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`; }
function label(mins) {
  const h = Math.floor(mins / 60), m = mins % 60;
  return `${((h + 11) % 12) + 1}:${pad(m)}`;
}
function displayRange(s, e) {
  const sm = s >= 720 ? "PM" : "AM", em = e >= 720 ? "PM" : "AM";
  return sm === em ? `${label(s)} – ${label(e)} ${em}` : `${label(s)} ${sm} – ${label(e)} ${em}`;
}
function addDays(iso, n) { return new Date(new Date(`${iso}T12:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10); }
function dow(iso) { return DAY_NAMES[new Date(`${iso}T12:00:00Z`).getUTCDay()]; }

export function pageLines(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    // Break at block tags (open and close), not inline ones: Wix splits one line into several <span>s.
    .replace(/<\/?(p|div|h[1-6]|li|ul|section|header|footer|nav|main)\b[^>]*>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&nbsp;|&#160;/g, " ")
    .replace(/&ndash;|&#8211;/g, "–").replace(/&mdash;|&#8212;/g, "—")
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

export function parseMyNatureLab(html, { today, horizonDays = 90, url = MNL_URL } = {}) {
  const lines = pageLines(html);
  const text = lines.join("\n");
  const end = addDays(today, horizonDays);

  // Story Time state.
  const pauseM = text.match(/Story\s*Time\s+(?:is\s+)?paused(?:\s+until\s+([A-Za-z]+\s+\d{1,2},?\s+\d{4}|[A-Za-z]+\s+\d{4}|\d{4}))?/i);
  const storyIdx = lines.findIndex((l) => /^(free\s+)?story\s*time$/i.test(l));
  let storyDays = null, storyTime = null;
  if (storyIdx >= 0) {
    for (const l of lines.slice(storyIdx + 1, storyIdx + 4)) {
      // Plural day names only ("Sundays & Fridays"), so the open-hours lines ("Friday 10 AM to 5 PM") never match.
      const days = [...l.matchAll(/\b(Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)days\b/gi)]
        .map((m) => DAY_NAMES.find((d) => d.toLowerCase().startsWith(m[1].toLowerCase())));
      const tr = parseTimeRange(l);
      if (days.length && tr) { storyDays = [...new Set(days)].sort(); storyTime = tr; break; }
    }
  }
  const storyTimeState = {
    paused: Boolean(pauseM),
    pausedUntil: pauseM && pauseM[1] ? pauseM[1].trim() : null,
    days: storyDays,
    start_time: storyTime ? hhmm(storyTime.start) : null,
    display_time: storyTime ? displayRange(storyTime.start, storyTime.end) : null
  };

  // Dated special events: the heading line directly above a "Month D, YYYY | time" line.
  const events = [];
  lines.forEach((l, i) => {
    const m = l.match(DATED_LINE_RE);
    if (!m || i === 0) return;
    const title = lines[i - 1];
    if (!title || title.length > 80 || DATED_LINE_RE.test(title) || /^(learn more|register|click here|book now)$/i.test(title)) return;
    const mi = MONTHS.indexOf(m[1].toLowerCase());
    const date = `${m[3]}-${pad(mi + 1)}-${pad(parseInt(m[2], 10))}`;
    if (date < today || date > end) return;
    const tr = parseTimeRange(m[4]);
    if (!tr) return; // no time on the page: leave it for a human rather than guess
    const details = (lines[i + 1] && !DATED_LINE_RE.test(lines[i + 1]) && lines[i + 1].length < 300) ? lines[i + 1] : "";
    const free = /\bfree\b/i.test(`${title} ${details}`);
    const detailNote = /stay tuned/i.test(details) ? "" : details;
    events.push({
      ...BASE,
      title,
      cost: free ? "free" : "paid",
      recurrence: "dated",
      event_date: date,
      day_of_week: dow(date),
      start_time: hhmm(tr.start),
      display_time: displayRange(tr.start, tr.end),
      duration_minutes: tr.end - tr.start,
      note: [detailNote, free ? "" : "Price not listed on the page."].filter(Boolean).join(" ").slice(0, 250) || null,
      source_url: url
    });
  });
  return { storyTime: storyTimeState, events };
}

function excludedOn(row, iso) {
  if (!row.excluded_ranges) return false;
  try {
    return JSON.parse(row.excluded_ranges).some(([from, to]) => iso >= from && iso <= to);
  } catch (e) {
    return false;
  }
}

// rows: the standing weekly Story Time rows ({ day_of_week, start_time, excluded_ranges }).
// Returns at most one review item. recurrence 'irregular' so approving one by mistake never shows publicly.
export function storyTimeFlags(state, rows, { today }) {
  const flag = (title, note) => [{
    ...BASE, title, cost: "free", recurrence: "irregular", day_of_week: "Sunday", start_time: "09:00",
    display_time: "Check the Story Time rows", note, source_url: STORY_URL
  }];
  const weekly = (rows || []).filter((r) => /story\s*time/i.test(r.title || "Story Time"));
  if (!weekly.length) {
    if (state.paused) return [];
    return flag("My Nature Lab Story Time rows are missing",
      `The site lists Story Time${state.days ? ` on ${state.days.join(" & ")}` : ""}${state.display_time ? `, ${state.display_time}` : ""}, but no weekly Story Time rows are linked to this source.`);
  }
  // Next two weeks: is each row blocked out (excluded_ranges) on all of its dates?
  const soon = [...Array(14).keys()].map((n) => addDays(today, n));
  const blocked = weekly.every((r) => soon.filter((d) => dow(d) === r.day_of_week).every((d) => excludedOn(r, d)));
  if (state.paused && !blocked) {
    return flag("My Nature Lab Story Time is paused but still showing",
      `The site says "Story Time paused${state.pausedUntil ? ` until ${state.pausedUntil}` : ""}", but the weekly Story Time rows still show in the next two weeks. Extend their excluded_ranges.`);
  }
  if (!state.paused && blocked) {
    return flag("My Nature Lab Story Time may be back",
      `The site no longer says Story Time is paused, but the weekly Story Time rows are blocked out for the next two weeks. Check ${STORY_URL} and shorten their excluded_ranges.`);
  }
  if (!state.paused) {
    if (!state.days || !state.start_time) {
      return flag("My Nature Lab Story Time schedule not found",
        `The page no longer shows a "Sundays & Fridays, 9-10 AM" style line under Free Story Time. Check ${STORY_URL}.`);
    }
    const rowDays = [...new Set(weekly.map((r) => r.day_of_week))].sort();
    const sameDays = rowDays.join(",") === state.days.join(",");
    const sameTime = weekly.every((r) => r.start_time === state.start_time);
    if (!sameDays || !sameTime) {
      return flag("My Nature Lab Story Time schedule changed",
        `The site says ${state.days.join(" & ")}, ${state.display_time}. Playroute has ${rowDays.join(" & ")} at ${[...new Set(weekly.map((r) => r.start_time))].join(", ")}. Update the weekly Story Time rows.`);
    }
  }
  return [];
}
