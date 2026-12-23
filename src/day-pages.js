// Pure logic for the crawlable day pages (/today, /tomorrow, /this-weekend and
// /<town>/<same>; handleSeoDayPage in index.js). Kept out of index.js so it can
// be unit tested: callers pass in getOccurrence and the day-window helper.

// Days of dated events the page query loads, so a page with nothing left can
// roll forward without a second query. Covers Sunday -> next Sunday.
export const DAY_PAGE_HORIZON = 8;
const MAX_ROLL = 7;

// Events with an occurrence in [from, end). getOccurrence keeps an event that is
// still running at `from`, so in-progress events stay listed until they end.
export function eventsBetween(rows, from, end, getOccurrence) {
  const out = [];
  for (const ev of rows) {
    const occ = getOccurrence(ev, from);
    if (occ && occ < end) out.push({ ...ev, occ });
  }
  return out.sort((a, b) => a.occ - b.occ || String(a.title).localeCompare(String(b.title)));
}

// What a page shows: its own window if anything is left in it, otherwise the
// next day that has something (tomorrow, usually). On a Sunday, a finished
// weekend rolls to next weekend. rolled is null when the page shows its own window.
//   win        { offset, days, label, start, end, ... } for this page
//   dayWindow  (offset, days) => { offset, days, start, end, startStr, lastStr }
export function pickDayPage({ rows, kind, win, now, dow, dayWindow, getOccurrence }) {
  const from = new Date(Math.max(now.getTime(), win.start.getTime()));
  const list = eventsBetween(rows, from, win.end, getOccurrence);
  if (list.length) return { win, list, rolled: null };

  const wrappedUp = eventsBetween(rows, win.start, win.end, getOccurrence).length > 0;
  const next = [];
  if (kind === "this-weekend") {
    if (dow === 0) next.push([6, 2]);
  } else {
    for (let i = 1; i <= MAX_ROLL; i++) next.push([win.offset + i, 1]);
  }
  for (const [offset, days] of next) {
    if (offset > DAY_PAGE_HORIZON - 1) break;
    const w = dayWindow(offset, days);
    const l = eventsBetween(rows, w.start, w.end, getOccurrence);
    if (!l.length) continue;
    const label = kind === "this-weekend" ? "next weekend" : offset === 1 ? "tomorrow" : null;
    return { win: { ...w, label }, list: l, rolled: { wrappedUp, from: win.label } };
  }
  return { win, list: [], rolled: null };
}

export function rollNotice(rolled, where, toText) {
  if (!rolled) return "";
  const period = rolled.from === "this weekend" ? "This weekend" : rolled.from === "tomorrow" ? "Tomorrow" : "Today";
  return rolled.wrappedUp
    ? `${period}’s events in ${where} have wrapped up. Here’s ${toText}.`
    : `Nothing is listed in ${where} ${rolled.from}. Here’s ${toText}.`;
}

// Splits one day's list into the parts of the day parents plan around.
// mtHour: (Date) => 0-23 in Mountain Time.
export function dayParts(list, now, mtHour) {
  const parts = [["Happening now", []], ["Morning", []], ["Afternoon", []], ["Evening", []]];
  for (const ev of list) {
    if (ev.occ <= now) parts[0][1].push(ev);
    else {
      const h = mtHour(ev.occ);
      parts[h < 12 ? 1 : h < 17 ? 2 : 3][1].push(ev);
    }
  }
  return parts.filter(([, evs]) => evs.length).map(([name, evs]) => ({ name, evs }));
}

export function countByCity(events) {
  const n = new Map();
  for (const ev of events) if (ev.city) n.set(ev.city, (n.get(ev.city) || 0) + 1);
  return n;
}
