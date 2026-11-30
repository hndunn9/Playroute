// Pure helpers for the Jefferson County Public Library (BiblioCommons) feed.
// Network code stays in index.js; these take parsed gateway JSON so node
// tests can run on fixtures.
//
// 2026-11 (Denver metro beta): the runner used to keep only Arvada Balsam
// (ARBA). The gateway already returns every branch in each page, so keeping
// all branches costs no extra requests. Each branch maps to its own city.
import { decodeEntities } from "./event-text.js";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Branch name -> Playroute city. Names come from the gateway's
// entities.locations when present; JCPL_BRANCH_FALLBACK covers the codes
// seen on the live feed (2026-11-30) in case that entity is missing.
const JCPL_CITY_BY_NAME = [
  [/standley lake|arvada/i, "Arvada"],
  [/belmar|lakewood/i, "Lakewood"],
  [/columbine|south county/i, "Littleton"],
  [/golden/i, "Golden"],
  [/wheat ridge/i, "Wheat Ridge"],
  [/evergreen/i, "Evergreen"],
  [/conifer/i, "Conifer"],
  [/edgewater/i, "Edgewater"],
  [/kittredge/i, "Kittredge"]
];
// Not a place families walk into.
const JCPL_SKIP_BRANCH_RE = /bookmobile|outreach|virtual|online|homebound/i;

export const JCPL_BRANCH_FALLBACK = {
  ARBA: "Arvada Balsam Temporary Library",
  SL: "Standley Lake Library",
  BL: "Belmar Library",
  LK: "Lakewood Library",
  CL: "Columbine Library"
};

export function jcplBranchName(code, locations) {
  const loc = locations && locations[code];
  const name = loc && (loc.name || loc.displayName);
  return decodeEntities(String(name || JCPL_BRANCH_FALLBACK[code] || "")).trim() || null;
}

// { name, city } for a branch code, or null when it's unknown or not a
// physical branch (bookmobile, virtual).
export function jcplBranch(code, locations) {
  if (!code) return null;
  const name = jcplBranchName(code, locations);
  if (!name || JCPL_SKIP_BRANCH_RE.test(name)) return null;
  const hit = JCPL_CITY_BY_NAME.find(([re]) => re.test(name));
  return hit ? { name, city: hit[1] } : null;
}

export function ageFromJcplAudiences(audienceTags) {
  const tags = audienceTags.map((t) => String(t || "").toLowerCase());
  let min = null, max = null;
  const widen = (lo, hi) => {
    if (min === null || lo < min) min = lo;
    if (max === null || hi > max) max = hi;
  };
  if (tags.includes("babies")) widen(0, 2);
  if (tags.includes("toddlers")) widen(1, 3);
  if (tags.includes("preschoolers")) widen(3, 5);
  if (min === null) return null; // no baby/toddler/preschooler tag -- not in scope
  return { age_min: min, age_max: max };
}

function clockLabel(hhmm) {
  let [h, m] = hhmm.split(":").map(Number);
  const ap = h >= 12 ? "pm" : "am";
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, "0")}${ap}`;
}

function stripHtml(html) {
  return decodeEntities(String(html || "").replace(/>/g, "> ").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function truncate(text, maxLen = 350) {
  const s = (text || "").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (end > maxLen * 0.6) return cut.slice(0, end + 1).trim();
  const sp = cut.lastIndexOf(" ");
  return (sp > maxLen * 0.6 ? cut.slice(0, sp) : cut).trim() + "…";
}

// Every page's entities merged: { events: [...], audienceNames: {id: name},
// locations: {code: {...}} }.
export function collectJcplPages(pages) {
  const events = [], audienceNames = {}, locations = {};
  for (const data of pages) {
    if (!data) continue;
    const ents = data.entities || {};
    for (const [id, a] of Object.entries(ents.eventAudiences || {})) audienceNames[id] = a.name;
    for (const [code, l] of Object.entries(ents.locations || {})) locations[code] = l;
    for (const ev of Object.values(ents.events || {})) events.push(ev);
  }
  return { events, audienceNames, locations };
}

// Gateway events -> Playroute candidates. Returns { out, stats } where stats
// counts events per branch code and codes that couldn't be placed, so the
// runner can report a feed or branch-name change instead of "ok, 0 found".
export function mapJcplEvents({ events, audienceNames, locations }, { today, horizon }) {
  const out = [], seen = new Set();
  const stats = { perBranch: {}, unmapped: {}, kept: 0 };
  for (const ev of events) {
    const def = ev.definition || {};
    const code = def.branchLocationId;
    if (!code) continue;
    stats.perBranch[code] = (stats.perBranch[code] || 0) + 1;
    const branch = jcplBranch(code, locations);
    if (!branch) {
      const name = jcplBranchName(code, locations);
      if (!name || !JCPL_SKIP_BRANCH_RE.test(name)) stats.unmapped[code] = name || "(no name)";
      continue;
    }
    if (def.isCancelled) continue;
    const date = String(def.start || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < today || date > horizon) continue;
    const ages = ageFromJcplAudiences((def.audienceIds || []).map((id) => audienceNames[id] || ""));
    if (!ages) continue;
    const startHHMM = String(def.start).slice(11, 16);
    if (!/^\d{2}:\d{2}$/.test(startHHMM)) continue;
    const endHHMM = String(def.end || "").slice(11, 16);
    const title = decodeEntities(String(def.title || "")).replace(/\s+/g, " ").trim();
    if (!title) continue;
    // Same program at two branches is two events, so the branch is in the key.
    const key = `${title}|${date}|${startHHMM}|${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const desc = stripHtml(def.description);
    out.push({
      title,
      source: `Jefferson County Public Library — ${branch.name}`,
      city: branch.city,
      category: "library",
      cost: "free",
      age_min: ages.age_min,
      age_max: ages.age_max,
      day_of_week: DAY_NAMES[new Date(`${date}T12:00:00Z`).getUTCDay()],
      start_time: startHHMM,
      display_time: /^\d{2}:\d{2}$/.test(endHHMM) ? `${clockLabel(startHHMM)}–${clockLabel(endHHMM)}` : clockLabel(startHHMM),
      recurrence: "dated",
      event_date: date,
      note: desc ? truncate(desc, 350) : null,
      source_url: `https://jeffcolibrary.bibliocommons.com/v2/events/${ev.id}`
    });
  }
  stats.kept = out.length;
  return { out, stats };
}
