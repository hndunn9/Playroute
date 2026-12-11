// Erie Kid's Club special events (https://www.eriekidsclub.com/special-events).
// The page is a hand-edited list: a title line, a "December 21, 22 & 23 • Ages 3–9."
// line (or "December 9 or 15 • 9:30–11 a.m."), optional "Session 1 | 10 am - 12 pm"
// lines, then a "$21 per child • $11 for members" line. There are no per-event URLs,
// so every candidate links back to the page. Pure functions so tests don't need fetch.

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = "(January|February|March|April|May|June|July|August|September|October|November|December)";
// "December 9 or 15", "December 21, 22 & 23", "December 31"
const DATE_LINE_RE = new RegExp(`^\\s*${MONTH_RE}\\s+(\\d{1,2}(?:\\s*(?:,|or|&|and)\\s*\\d{1,2})*)`, "i");
const TIME_RANGE_RE = /(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?\s*(?:–|—|-|to)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i;
const PRICE_RE = /\$\s?(\d+(?:\.\d{2})?)/g;

function pad(n) { return String(n).padStart(2, "0"); }

export function parseTimeRange(s) {
  const m = String(s || "").match(TIME_RANGE_RE);
  if (!m) return null;
  const endMer = m[6].toLowerCase();
  const to24 = (h, mer) => (h % 12) + (mer === "p" ? 12 : 0);
  let sh = parseInt(m[1], 10), sm = parseInt(m[2] || "0", 10);
  let eh = parseInt(m[4], 10), em = parseInt(m[5] || "0", 10);
  const end24 = to24(eh, endMer) * 60 + em;
  let startMer = m[3] ? m[3].toLowerCase() : endMer;
  let start24 = to24(sh, startMer) * 60 + sm;
  // "11-12:30 pm" means 11 am: if the borrowed meridiem puts the start after the end, flip it.
  if (!m[3] && start24 >= end24) {
    startMer = startMer === "p" ? "a" : "p";
    start24 = to24(sh, startMer) * 60 + sm;
  }
  if (start24 >= end24) return null;
  return { start: start24, end: end24 };
}

function clock(mins) {
  const h = Math.floor(mins / 60), mi = mins % 60;
  return { hhmm: `${pad(h)}:${pad(mi)}`, label: `${((h + 11) % 12) + 1}${mi ? ":" + pad(mi) : ""}` };
}

function displayRange(startMin, endMin) {
  const s = clock(startMin), e = clock(endMin);
  const sMer = startMin >= 720 ? "PM" : "AM", eMer = endMin >= 720 ? "PM" : "AM";
  return sMer === eMer ? `${s.label} – ${e.label} ${eMer}` : `${s.label} ${sMer} – ${e.label} ${eMer}`;
}

function pageLines(html) {
  const withBreaks = String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|section|tr)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;|&rsquo;|&#8217;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&ndash;|&#8211;/g, "–").replace(/&bull;|&#8226;/g, "•");
  return withBreaks.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function expandDates(monthName, dayList, today) {
  const mi = MONTHS.indexOf(monthName.toLowerCase());
  const days = (dayList.match(/\d{1,2}/g) || []).map(Number);
  const todayYear = parseInt(today.slice(0, 4), 10);
  return days.map((d) => {
    let y = todayYear;
    let iso = `${y}-${pad(mi + 1)}-${pad(d)}`;
    // No year on the page: a date more than ~60 days in the past means next year.
    if ((new Date(`${today}T12:00:00Z`) - new Date(`${iso}T12:00:00Z`)) / 86400000 > 60) {
      y += 1; iso = `${y}-${pad(mi + 1)}-${pad(d)}`;
    }
    return iso;
  });
}

function dow(iso) {
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date(`${iso}T12:00:00Z`).getUTCDay()];
}

export function parseEriekidsClub(html, { today, horizonDays = 60, url = "https://www.eriekidsclub.com/special-events" } = {}) {
  const lines = pageLines(html);
  const end = new Date(new Date(`${today}T12:00:00Z`).getTime() + horizonDays * 864e5).toISOString().slice(0, 10);
  const starts = [];
  lines.forEach((l, i) => { if (i > 0 && l.length < 140 && DATE_LINE_RE.test(l)) starts.push(i); });
  const out = [];
  starts.forEach((si, k) => {
    const block = lines.slice(si, k + 1 < starts.length ? starts[k + 1] - 1 : lines.length);
    const title = lines[si - 1];
    const dm = block[0].match(DATE_LINE_RE);
    if (!dm || !title || title.length > 80 || /\$|register|\d{1,2}\s*(am|pm)/i.test(title)) return;
    const dates = expandDates(dm[1], dm[2], today).filter((d) => d >= today && d <= end);
    if (!dates.length) return;
    const text = block.join("\n");
    const ageM = text.match(/Ages?\s*(\d{1,2})\s*(?:–|-|to)\s*(\d{1,2})/i);
    const age_min = ageM ? parseInt(ageM[1], 10) : 0;
    const age_max = ageM ? parseInt(ageM[2], 10) : 9;
    // Session lines ("Session 1 | 10 am - 12 pm", "Stay all day | 10 am - 2:15 pm") or the time on the date line.
    const sessions = [];
    for (const l of block.slice(1, 12)) {
      if (/^\s*[-•]?\s*(session\s*\d|stay all day)/i.test(l)) {
        const tr = parseTimeRange(l);
        if (tr) sessions.push({ label: l.replace(/^[-•\s]+/, "").split(/[|]/)[0].trim(), ...tr });
      }
    }
    const headerTime = parseTimeRange(block[0]);
    const prices = [...text.matchAll(PRICE_RE)].map((m) => m[1]);
    const priceNote = prices.length ? ` Prices on the page: ${[...new Set(prices)].map((p) => "$" + p).join(", ")} (lower price for members).` : "";
    const base = { source: "Erie Kid's Club", city: "Erie", category: "rec", cost: "paid", age_min, age_max, recurrence: "dated", source_url: url };
    const allDay = sessions.find((s) => /all day/i.test(s.label));
    const rows = [];
    if (allDay) {
      rows.push({ start: Math.min(...sessions.map((s) => s.start)), end: Math.max(...sessions.map((s) => s.end)),
        note: `Drop-off camp with morning, afternoon, or all-day sessions (${sessions.filter((s) => s !== allDay).map((s) => displayRange(s.start, s.end)).join(" and ")}).` });
    } else if (sessions.length) {
      sessions.forEach((s) => rows.push({ start: s.start, end: s.end, note: `${s.label}.` }));
    } else if (headerTime) {
      rows.push({ start: headerTime.start, end: headerTime.end, note: "" });
    }
    for (const d of dates) {
      for (const r of rows) {
        out.push({ ...base, title, event_date: d, day_of_week: dow(d), start_time: clock(r.start).hhmm, display_time: displayRange(r.start, r.end),
          duration_minutes: r.end - r.start, note: `${r.note}${priceNote} Registration required.`.trim() });
      }
    }
  });
  return out;
}
