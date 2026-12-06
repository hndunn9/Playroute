// FIT4MOM North Metro Denver (nmdenver.fit4mom.com/events), runs monthly.
// The site is built on SpaceCraft and every event on it links to its Glofox
// booking page: .../classes-week-view/<classId>/book?book_from=<epoch>. The
// epoch is local midnight of the event's day (Dec 9 2026 = 1796799600), so the
// DATE comes from the link, not from page text (the page has no year). The
// title, time and place come from the text around each link.
//
// Not every event is for kids (moms' nights, volunteer shifts, adult workouts,
// month-long challenges), so a title must look like a kids' or stroller event
// and not like one of those. Pure functions so node tests can run them on
// fixtures; network code is in index.js.
import { decodeEntities } from "./event-text.js";

export const FIT4MOM_URL = "https://nmdenver.fit4mom.com/events";

const GLOFOX_LINK_RE = /href="([^"]*glofox\.com\/portal\/[^"]*\/classes-[a-z-]+\/([0-9a-f]{24})\/book\?book_from=(\d{9,11})[^"]*)"/gi;
const HEADING_RE = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

const KEEP_TITLE_RE = /\b(?:playgroup|stroller|strides|field trip|walk club|community walk|tutu|kids?|famil(?:y|ies)|craft|storytime|story time)\b/i;
const SKIP_TITLE_RE = /\b(?:moms?'?s? night out|volunteer|book club|body (?:ignite|boost)|mocktails?|challenge|swap|carrier fit|ugly sweater|lunch date)\b/i;

// Where an event happens, from the words around its link. First match wins.
const PLACES = [
  { re: /coplex|colorado elite sports|1776 boxelder/i, city: "Louisville", source: "FIT4MOM North Metro Denver — COPLEX, 1776 Boxelder St", place: "COplex" },
  { re: /trainstation|train station|500 front/i, city: "Louisville", source: "FIT4MOM North Metro Denver — The TrainStation", place: "The TrainStation" },
  { re: /orchard town center|the orchard|orchard pkwy|playa bowls/i, city: "Westminster", source: "FIT4MOM North Metro Denver — The Orchard Town Center", place: "The Orchard Town Center" },
  { re: /flatiron|kataluma/i, city: "Broomfield", source: "FIT4MOM North Metro Denver — FlatIron Crossing (Kataluma Chai)", place: "FlatIron Crossing" },
  { re: /anthem community park/i, city: "Broomfield", source: "FIT4MOM North Metro Denver — Anthem Community Park", place: "Anthem Community Park" },
  { re: /whitetail park/i, city: "Lafayette", source: "FIT4MOM North Metro Denver — Whitetail Park", place: "Whitetail Park" },
  { re: /east simpson|lafayette/i, city: "Lafayette", source: "FIT4MOM North Metro Denver", place: "Lafayette" }
];

function lines(htmlFragment) {
  return decodeEntities(String(htmlFragment).replace(/<[^>]+>/g, "\n"))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l));
}

// Glofox's book_from is local midnight in Mountain time.
export function glofoxDate(epochSeconds) {
  return new Date(Number(epochSeconds) * 1000).toLocaleDateString("en-CA", { timeZone: "America/Denver" });
}

// "Playgroup: Winter Hat Craft" reads better as "Winter Hat Craft Playgroup",
// and the site's own typos ("Ginger Bread") shouldn't make a second row for an
// event we already hold.
export function fit4momTitle(raw) {
  let t = decodeEntities(String(raw)).replace(/\s+/g, " ").trim();
  t = t.replace(/ginger bread/gi, "Gingerbread");
  const m = t.match(/^playgroup:\s*(.+)$/i);
  if (m) t = `${m[1].trim()} Playgroup`;
  return t;
}

function hasDateMention(text, date) {
  const [, mm, dd] = date.split("-").map(Number);
  const mon = MONTH_NAMES[mm - 1];
  const re = new RegExp(`\\b(?:${mon}|${mon.slice(0, 3)})\\.?\\s*0?${dd}\\b|\\b0?${mm}/0?${dd}\\b`, "i");
  return re.test(text);
}

// One entry per booking link: { date, url, title, text } where text is the
// block of page text belonging to it. The text normally sits before its
// "Sign up" link, but if the page puts the link first, the block whose text
// names the link's own date is used instead.
export function parseFit4momBlocks(html) {
  const doc = String(html).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const links = [];
  let m;
  GLOFOX_LINK_RE.lastIndex = 0;
  while ((m = GLOFOX_LINK_RE.exec(doc)) !== null) {
    links.push({ index: m.index, end: GLOFOX_LINK_RE.lastIndex, url: m[1].replace(/&amp;/g, "&"), classId: m[2], date: glofoxDate(m[3]) });
  }
  const seen = new Set();
  const blocks = [];
  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    const key = `${l.classId}|${l.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const prevEnd = i > 0 ? links[i - 1].end : Math.max(0, l.index - 2500);
    const nextStart = i + 1 < links.length ? links[i + 1].index : Math.min(doc.length, l.end + 2500);
    const before = doc.slice(Math.max(prevEnd, l.index - 2500), l.index).replace(/<[^<]*$/, "");
    const after = doc.slice(l.end, nextStart).replace(/<[^<]*$/, "").replace(/^[^<]*>/, "");
    const pick = (frag) => {
      const hs = [...frag.matchAll(HEADING_RE)];
      return hs.length ? { h: hs[hs.length - 1], frag } : null;
    };
    let chosen = null;
    const b = pick(before);
    const a = (() => { const hs = [...after.matchAll(HEADING_RE)]; return hs.length ? { h: hs[0], frag: after } : null; })();
    if (b && hasDateMention(lines(before).join(" "), l.date)) chosen = { which: "before", ...b };
    else if (a && hasDateMention(lines(after).join(" "), l.date)) chosen = { which: "after", ...a };
    else if (b) chosen = { which: "before", ...b };
    else if (a) chosen = { which: "after", ...a };
    if (!chosen) { blocks.push({ date: l.date, url: l.url, title: "", text: "" }); continue; }
    const title = lines(chosen.h[1]).join(" ");
    const tail = chosen.frag.slice(chosen.h.index + chosen.h[0].length);
    const text = lines(chosen.which === "before" ? tail : `${chosen.frag.slice(0, chosen.h.index)} ${tail}`).join("\n");
    blocks.push({ date: l.date, url: l.url, title, text });
  }
  return blocks;
}

function clock(h, mi, ap) {
  let hh = Number(h) % 12;
  if (/^p/i.test(ap)) hh += 12;
  const m = mi || "00";
  return { hhmm: `${String(hh).padStart(2, "0")}:${m}`, label: `${((hh + 11) % 12) + 1}:${m} ${hh >= 12 ? "PM" : "AM"}` };
}

const TIME_RE = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?:\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?)?/i;

// block -> candidate row, or { drop: reason }.
export function mapFit4momEvent(block, today) {
  const drop = (reason) => ({ drop: reason });
  if (!block.title) return drop("structure");
  if (block.date < today) return drop("past");
  const title = fit4momTitle(block.title);
  if (SKIP_TITLE_RE.test(title) || !KEEP_TITLE_RE.test(title)) return drop("not-kids");
  const place = PLACES.find((p) => p.re.test(`${title}\n${block.text}`));
  if (!place) return drop("location");

  const tm = block.text.match(TIME_RE);
  const follows = /\b(?:follows|after)\b[^.\n]*\b(?:stroller strides|strides 360|class|workout)\b/i.test(`${title} ${block.text}`) || /\bplaygroup\b/i.test(title);
  let start, end = null;
  if (tm && !/^(?:follows|after)/i.test(tm[0])) {
    start = clock(tm[1], tm[2], tm[3]);
    if (tm[4]) end = clock(tm[4], tm[5], tm[6]);
  } else if (follows) {
    // The class runs 9:30-10:30; the playgroup starts when it ends. The page
    // says "follows Stroller Strides" without a clock time.
    start = clock(10, "30", "a");
  } else {
    return drop("time");
  }
  if (start.hhmm >= "17:00") return drop("evening");

  const isPlay = /playgroup|craft|tutu|storytime|story time/i.test(title);
  const isStroller = /stroller strides/i.test(title);
  let age_min = 0, age_max = 5;
  if (/tutu/i.test(title)) age_max = 12;
  else if (isStroller && !/playgroup/i.test(title)) age_max = 3;

  const free = /\bfree\b/i.test(`${title} ${block.text}`) && !/free for members|free with membership/i.test(block.text);
  let note;
  if (/walk/i.test(title)) note = `Community walk with the FIT4MOM group at ${place.place}. Sign up on the FIT4MOM schedule.`;
  else if (/field trip/i.test(title)) note = `FIT4MOM group outing at ${place.place}. Sign up on the FIT4MOM schedule.`;
  else if (isPlay && !isStroller) note = `Playgroup for little ones with FIT4MOM at ${place.place}, after class. Sign up on the FIT4MOM schedule.`;
  else note = `Total-body workout for moms with little ones along, at ${place.place}. Sign up on the FIT4MOM schedule.`;

  return {
    title,
    source: place.source,
    city: place.city,
    category: isPlay ? "community" : "rec",
    cost: free ? "free" : "paid",
    age_min,
    age_max,
    event_date: block.date,
    day_of_week: DAY_NAMES[new Date(`${block.date}T12:00:00Z`).getUTCDay()],
    start_time: start.hhmm,
    display_time: end && end.hhmm > start.hhmm ? `${start.label} – ${end.label}` : start.label,
    recurrence: "dated",
    note,
    source_url: FIT4MOM_URL
  };
}
