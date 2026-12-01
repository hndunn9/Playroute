// Pure helpers for Denver Public Library's LibCal calendar
// (denverlibrary.libcal.com). Network code stays in index.js; these take one
// LibCal list item (same shape as HPLD's /ajax/calendar/list) so node tests
// can run on fixtures. Added 2026-11 for the Denver metro beta.
import { cleanEventDescription, decodeEntities } from "./event-text.js";
import { libcalClock } from "./hpld-sources.js";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Towns added by the Denver metro beta (JCPL-wide + Denver Public Library).
// The app's Area filter, the town-less SEO pages and the newsletter treat
// these separately. Keep in sync with DENVER_METRO_BETA in public/index.html.
export const DENVER_METRO_BETA_CITIES = new Set(["Denver", "Lakewood", "Golden", "Wheat Ridge", "Littleton", "Evergreen", "Conifer", "Edgewater", "Kittredge"]);

// FEATURE FLAG (Dec 2026). While DENVER_METRO_PUBLIC is false, no visitor
// sees anything in a Denver-metro beta town: /api/events, /api/playgrounds
// and /api/hikes drop those rows, the /<town>/today pages 404, and the
// sitemap and llms.txt leave the towns out. The app's Area row and the
// new-areas announcement only appear when beta rows come back, so they stay
// hidden too. Preview without flipping it: add ?ff_denver=1 to the app URL
// (or to /api/events, /denver/today, ...). The newsletter and the town-less
// day pages stay Boulder-area either way. Scrapers, the review queue and
// admin are not gated, so beta events can be reviewed and approved ahead of
// launch. Launched 2026-12-01 (PR #119, holiday-lights season).
export const DENVER_METRO_PUBLIC = true;
export function denverMetroVisible(url) {
  if (DENVER_METRO_PUBLIC) return true;
  try { return !!url && url.searchParams.get("ff_denver") === "1"; } catch (e) { return false; }
}
// Rows for the public site: everything when visible, else no beta towns.
export function gateDenverMetro(rows, visible) {
  return visible ? rows : rows.filter((r) => !DENVER_METRO_BETA_CITIES.has(r.city));
}

export const DPL_LIBCAL_BASE = "https://denverlibrary.libcal.com";
// c=-1 is every public calendar on the site, so this works without knowing
// DPL's calendar id.
export const DPL_LIBCAL_LIST = `${DPL_LIBCAL_BASE}/ajax/calendar/list?c=-1&date=0000-00-00&perpage=100&audience=&cats=&camps=&inc=0`;
// date=0000-00-00 lists only about the next ten days (checked 2026-11-30:
// 305 events, Nov 30 to Dec 9). date=YYYY-MM-DD lists that one day (about
// 40 events, so one page of 100), which is how the runner reaches the rest
// of the horizon.
export function dplDayListUrl(date) {
  return DPL_LIBCAL_LIST.replace("date=0000-00-00", `date=${date}`);
}
// Every YYYY-MM-DD from `from` to `to`, both included.
export function dplDays(from, to) {
  const out = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return out;
  for (let d = new Date(`${from}T12:00:00Z`); out.length < 400; d = new Date(d.getTime() + 864e5)) {
    const s = d.toISOString().slice(0, 10);
    if (s > to) break;
    out.push(s);
  }
  return out;
}

const KID_TITLE_RE = /\b(kids?|child|children|famil(y|ies)|toddlers?|bab(y|ies)|preschool|story ?time|storytime|tots?|little|pajama|lego|sensory|play(time|group|date)?|puppet|stay & play|music & movement|sing|rhyme)\b/i;
const SKIP_TITLE_RE = /school visit|class visit|hiset|tutoring|esl|english conversation|citizenship|tax help|book club|book group|teen|tween|adults? only|\b18\+|21\+/i;

// One audience label -> [min, max] years, or "family" / null.
// Labels seen on DPL listings: "Birth - 14 months", "15 months - 2 years",
// "2-3 years", "Adults & kids together". Months become whole years.
export function dplAudienceRange(label) {
  const s = String(label || "").toLowerCase().replace(/–|—/g, "-");
  if (!s) return null;
  if (/all ages|famil|kids together|caregivers? (and|&) (kids|children)/.test(s)) return "family";
  if (/teen|tween|adult|senior/.test(s) && !/kid|child|bab|toddler/.test(s)) return null;
  if (/bab(y|ies)|infant/.test(s) && !/\d/.test(s)) return [0, 1];
  if (/toddler/.test(s) && !/\d/.test(s)) return [1, 3];
  if (/preschool/.test(s) && !/\d/.test(s)) return [3, 5];
  if (/(children|kids|elementary)/.test(s) && !/\d/.test(s)) return [5, 11];
  const birth = /birth|newborn/.test(s);
  const parts = [...s.matchAll(/(\d+)\s*(?:-\s*(\d+))?\s*(months?|mos?|years?|yrs?)?/g)];
  if (!parts.length && !birth) return null;
  const toYears = (n, unit) => (/^mo/.test(unit || "") ? Math.floor(n / 12) : n);
  // The unit on the last number usually covers a bare first one ("2-3 years").
  const nums = [];
  for (const p of parts) {
    const unit = p[3] || parts[parts.length - 1][3] || "years";
    nums.push(toYears(+p[1], unit));
    if (p[2]) nums.push(toYears(+p[2], unit));
  }
  if (birth) nums.unshift(0);
  if (!nums.length) return null;
  const lo = Math.min(...nums), hi = Math.max(...nums);
  if (/\+/.test(s) && nums.length === 1) return lo < 9 ? [lo, 12] : null;
  return [lo, hi];
}

// Audiences -> { age_min, age_max, familyOnly } for young kids, else null.
export function dplAges(audiences) {
  let min = 99, max = -1, family = false;
  for (const a of audiences || []) {
    const r = dplAudienceRange(a && (a.name || a));
    if (r === "family") { family = true; continue; }
    if (!r || r[0] >= 9) continue;
    min = Math.min(min, r[0]);
    max = Math.max(max, Math.min(r[1], 12));
  }
  if (max >= 0) return { age_min: min, age_max: max, familyOnly: false };
  return family ? { age_min: 0, age_max: 12, familyOnly: true } : null;
}

// The branch name. LibCal puts the building in `campus` and the room in
// `location` (Mead taught us that); fall back to location when campus is blank.
export function dplBranch(ev) {
  const campus = decodeEntities(String(ev.campus || "")).trim();
  const loc = decodeEntities(String(ev.location || "")).trim();
  const name = campus || loc;
  if (!name || /virtual|online|zoom|offsite|off-site/i.test(name)) return null;
  return { branch: campus || loc, room: campus && loc && loc !== campus ? loc : "" };
}

function truncate(text, maxLen = 300) {
  const s = (text || "").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (end > maxLen * 0.6) return cut.slice(0, end + 1).trim();
  const sp = cut.lastIndexOf(" ");
  return (sp > maxLen * 0.6 ? cut.slice(0, sp) : cut).trim() + "…";
}

// One LibCal list item -> Playroute candidate, or null.
export function mapDenverEvent(ev, { today, horizon }) {
  const date = String(ev.startdt || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || date > horizon) return null;
  if (ev.all_day) return null;
  const title = decodeEntities(String(ev.title || "")).replace(/\s+/g, " ").trim();
  if (!title || /cancel+ed|postponed/i.test(title) || SKIP_TITLE_RE.test(title)) return null;
  const place = dplBranch(ev);
  if (!place) return null;
  const ages = dplAges(ev.audiences);
  if (!ages) return null;
  if (ages.familyOnly && !KID_TITLE_RE.test(title)) return null;
  const start = libcalClock(ev.startdt), end = libcalClock(ev.enddt);
  if (!start) return null;
  const desc = cleanEventDescription(ev.description || ev.shortdesc || "", { title });
  return {
    title,
    source: `Denver Public Library — ${place.branch}`,
    city: "Denver",
    category: "library",
    cost: "free",
    age_min: ages.age_min,
    age_max: ages.age_max,
    day_of_week: DAY_NAMES[new Date(`${date}T12:00:00Z`).getUTCDay()],
    start_time: start.hhmm,
    display_time: end ? `${start.label} – ${end.label}` : start.label,
    recurrence: "dated",
    event_date: date,
    note: desc ? truncate(desc, 300) : null,
    source_url: ev.url || `${DPL_LIBCAL_BASE}/calendar`
  };
}
