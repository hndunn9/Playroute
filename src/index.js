import { buildNyeSection, nyeSectionHtml, nyeSectionText } from "./nye-section.js";
import { parseEriekidsClub } from "./erie-kids-club.js";
import { MNL_URL, parseMyNatureLab, storyTimeFlags } from "./my-nature-lab.js";
import { validateCandidate, buildStableDedupKey, ingestCandidate, runSources, SOURCE_RUNNERS, REJECT_REASONS, titleKey, looksCancelled, stripDateSuffix, verifiableLinkedEvent } from "./pipeline.js";
import { normalizePendingEdit, findDuplicateHints, duplicateScope, archiveColumns, ARCHIVE_AFTER_DAYS, ARCHIVE_BATCH } from "./review-tools.js";
// Re-exported (not just defined in its own file) because wrangler.jsonc's
// workflows binding points at class_name "EventDiscoveryWorkflow", and
// Cloudflare resolves that against whatever this file (the `main` entry
// point) exports -- a class sitting in discovery-workflow.js alone,
// without this re-export, would be invisible to the platform.
export { EventDiscoveryWorkflow } from "./discovery-workflow.js";
import { isDuetSource, duetSourceStatus } from "./source-status.js";
import { discoveryWorkflowEnabled } from "./discovery-workflow.js";
import { WEEKLY_DISCOVERY_KEY, WEEKLY_DISCOVERY_JOB, WEEKLY_DISCOVERY_GUARD_TRIGGER, summarizeDiscoveryRun, auditDiscoveryRun } from "./discovery-rules.js";
import { SCRAPE_HORIZON_DAYS, scrapeWindow, inScrapeWindow, occurrenceWithinDays } from "./scrape-horizon.js";
import { cleanSourceForDisplay, selectDigestDays } from "./digest-rules.js";
import { responseText, repairReplacementChars } from "./text-decode.js";
import { wlListPagerScript, wlSections, WL_WEEK_RANGE } from "./wl-pager.js";
import { cleanEventDescription, mentionsFee, jrCleanTitle } from "./event-text.js";
import { parseSessionSlots, expandToSessions, isWideWindow, wideListingCoversSession } from "./session-slots.js";
import { museumKeep, museumNote, tribeTiming, mapBcParksEvent, BC_PARKS_API } from "./tribe-sources.js";
import { isMeadEvent, mapMeadEvent, isCarbonValleyEvent, mapCarbonValleyEvent, libcalClock } from "./hpld-sources.js";
import { collectJcplPages, mapJcplEvents } from "./jcpl-sources.js";
import { DPL_LIBCAL_BASE, DPL_LIBCAL_LIST, dplDayListUrl, dplDays, dplBranch, mapDenverEvent, DENVER_METRO_BETA_CITIES, DENVER_METRO_PUBLIC, denverMetroVisible, gateDenverMetro } from "./denver-sources.js";
import { FIT4MOM_URL, parseFit4momBlocks, mapFit4momEvent } from "./fit4mom.js";
import { DL_CALENDAR_URL, parseDlCards, dlCandidate, dlCleanTitle, parseDlDetail, mapDlEvent } from "./downtown-longmont.js";
import { SHARE_PATH_RE, SHARE_IMAGE_RE, DEFAULT_IMAGE_PATH, shareCardData, shareCardTree, defaultCardTree, cardHash, shareMeta } from "./share-card.js";
import { renderCardPng } from "./og-render.js";
import { eventMinutes } from "./event-length.js";
import { DAY_PAGE_HORIZON, pickDayPage, eventsBetween, rollNotice, dayParts, countByCity } from "./day-pages.js";
import { NEWSLETTER_TESTS_PAUSED } from "./newsletter-agent.js";
import { sendOwnerAlerts } from "./plus-owner-alerts.js";
import { handleAdminPlusCheckouts, PLUS_FREE_DAYS, plusLockedByArea, serverGates, plusMode, gateOn,splitFreeWindow, getPlusSession, entitlementActive, isTester, handlePlusMe, handlePlusLogin, handlePlusVerify, handlePlusMagic, handlePlusLogout, handlePlusCheckout, handleMockCheckout, handlePlusPortal, handleMockBilling, handleStripeWebhook, runPlusRenewalNotices, handlePlusCancelLink, handleAdminPlusRenewals } from "./plus.js";
import { digestPlusNoticeHtml, digestPlusNoticeText, handlePlusFeedback, handleAdminPlusFeedback, handlePlusStep, recordPlusStep } from "./plus-notice.js";
import { adminGate } from "./admin-auth.js";
import { runHolidayGuard, holidayReport, markHoliday } from "./holidays.js";
import { nextSendDate, mtDateStr, isThursdayMT, variantFor, summarizeResults, validateAgentDraft, buildAgentPrompt, parseAgentReply, verifyResendWebhook, RESEND_EVENT_TYPES } from "./newsletter-agent.js";

const DAY_INDEX = { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 };
const TZ = "America/Denver";

function toMountainDate(dateStr, hh, mm) {
  try {
    const ref = new Date(`${dateStr}T12:00:00Z`);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).formatToParts(ref);
    const p = Object.fromEntries(parts.filter((x) => x.type !== "literal").map((x) => [x.type, +x.value]));
    const utcOffsetMs = ref.getTime() - Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    return new Date(
      Date.UTC(+dateStr.slice(0, 4), +dateStr.slice(5, 7) - 1, +dateStr.slice(8, 10), hh, mm, 0) + utcOffsetMs
    );
  } catch {
    return new Date(Date.UTC(
      +dateStr.slice(0, 4),
      +dateStr.slice(5, 7) - 1,
      +dateStr.slice(8, 10),
      hh + 6,
      mm,
      0
    ));
  }
}

function toMountainDateStr(date) {
  return date.toLocaleDateString("en-US", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).replace(/(\d+)\/(\d+)\/(\d+)/, "$3-$1-$2");
}

function lastSundayOfMonth(year, month) {
  const d = new Date(Date.UTC(year, month + 1, 0));
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d;
}

// Generalized version: the Nth occurrence of a given weekday in a month
// (ordinal: "first"|"second"|"third"|"fourth"|"last"). Returns null if that
// ordinal doesn't exist in this particular month (e.g. a "fifth Tuesday").
const ORDINAL_WEEK_INDEX = { first: 0, second: 1, third: 2, fourth: 3 };
function nthWeekdayOfMonth(year, month, weekdayIdx, ordinal) {
  if (ordinal === "last") {
    const d = new Date(Date.UTC(year, month + 1, 0));
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - weekdayIdx + 7) % 7));
    return d;
  }
  const idx = ORDINAL_WEEK_INDEX[ordinal];
  if (idx === undefined) return null;
  const first = new Date(Date.UTC(year, month, 1));
  const firstMatchDay = 1 + ((weekdayIdx - first.getUTCDay() + 7) % 7);
  const targetDay = firstMatchDay + idx * 7;
  const result = new Date(Date.UTC(year, month, targetDay));
  return result.getUTCMonth() === month ? result : null;
}

function getNextMonthlyOrdinalWeekday(ordinal, weekdayIdx, startTime, now, durationMs = 0) {
  const [hh, mm] = startTime.split(":").map(Number);
  const nowMT = new Date(now.toLocaleString("en-US", { timeZone: TZ }));
  let year = nowMT.getFullYear(), month = nowMT.getMonth();
  let target = nthWeekdayOfMonth(year, month, weekdayIdx, ordinal);
  let candidate = target ? toMountainDate(target.toISOString().slice(0, 10), hh, mm) : null;
  if (!candidate || candidate.getTime() + durationMs < now.getTime()) {
    month++;
    if (month > 11) { month = 0; year++; }
    target = nthWeekdayOfMonth(year, month, weekdayIdx, ordinal);
    candidate = target ? toMountainDate(target.toISOString().slice(0, 10), hh, mm) : null;
  }
  return candidate;
}

function getNextMonthlyLastSunday(startTime, now, durationMs = 0) {
  const [hh, mm] = startTime.split(":").map(Number);
  const nowMT = new Date(now.toLocaleString("en-US", { timeZone: TZ }));
  let year = nowMT.getFullYear(), month = nowMT.getMonth();
  let sunday = lastSundayOfMonth(year, month);
  let candidate = toMountainDate(sunday.toISOString().slice(0, 10), hh, mm);
  if (candidate.getTime() + durationMs < now.getTime()) {
    month++;
    if (month > 11) {
      month = 0;
      year++;
    }
    sunday = lastSundayOfMonth(year, month);
    candidate = toMountainDate(sunday.toISOString().slice(0, 10), hh, mm);
  }
  return candidate;
}

function getNextWeeklyOccurrence(dayName, startTime, now, durationMs = 0) {
  const [hh, mm] = startTime.split(":").map(Number);
  const targetIdx = DAY_INDEX[dayName];
  if (targetIdx === undefined) return null;
  const nowDowMT = new Date(now.toLocaleString("en-US", { timeZone: TZ })).getDay();
  let diff = (targetIdx - nowDowMT + 7) % 7;
  const todayMT = toMountainDateStr(now);
  const todayMs = new Date(todayMT + "T12:00:00Z").getTime();
  const candidateDateStr = new Date(todayMs + diff * 864e5).toISOString().slice(0, 10);
  let candidate = toMountainDate(candidateDateStr, hh, mm);
  // Only roll to next week once the event has actually ENDED (start + duration),
  // not merely once its start time has passed — an in-progress event should
  // keep showing until it's actually over.
  if (diff === 0 && candidate.getTime() + durationMs < now.getTime()) {
    const nextDateStr = new Date(todayMs + 7 * 864e5).toISOString().slice(0, 10);
    candidate = toMountainDate(nextDateStr, hh, mm);
  }
  return candidate;
}

function getDatedOccurrence(eventDate, startTime) {
  if (!eventDate) return null;
  const [hh, mm] = (startTime || "00:00").split(":").map(Number);
  const result = toMountainDate(eventDate, hh, mm);
  return isNaN(result.getTime()) ? null : result;
}

function isInSeason(seasonStart, seasonEnd, date) {
  if (!seasonStart || !seasonEnd) return true;
  const dateMT = new Date(date.toLocaleString("en-US", { timeZone: TZ }));
  const dateMD = (dateMT.getMonth() + 1) * 100 + dateMT.getDate();
  const [sm, sd] = seasonStart.split("-").map(Number);
  const [em, ed] = seasonEnd.split("-").map(Number);
  const startMD = sm * 100 + sd, endMD = em * 100 + ed;
  if (startMD <= endMD) return dateMD >= startMD && dateMD <= endMD;
  return dateMD >= startMD || dateMD <= endMD;
}

// For one-off blackout windows on an otherwise-recurring event (e.g. a
// library's posted storytime breaks) -- distinct from season_start/end,
// which only expresses ONE continuous active window and can't represent
// several separate gaps within a single recurring series. Stored as a
// JSON array of [startDate, endDate] pairs (full YYYY-MM-DD, not MM-DD --
// unlike season_start/end these are specific to a given year's posted
// schedule, not a yearly-recurring rule, so they need refreshing when a
// venue posts next year's break dates). ev.excluded_ranges is expected to
// already be a parsed array (see getWeekAheadEvents/getOccurrence
// call sites, which JSON.parse it once per request rather than
// re-parsing per candidate inside this loop).
function isInBlackout(excludedRanges, date) {
  if (!excludedRanges || !excludedRanges.length) return false;
  const dateStr = toMountainDateStr(date);
  return excludedRanges.some(([start, end]) => start && end && dateStr >= start && dateStr <= end);
}

function getOccurrence(ev, now = new Date()) {
  let occ;
  const durationMs = (ev.duration_minutes || 60) * 60000;
  // Parsed once per event, not once per candidate-week inside the walk-
  // forward loop below. Malformed/missing JSON just means "no blackout
  // ranges" rather than throwing -- a bad value here shouldn't take the
  // whole event off the site.
  let excludedRanges = [];
  if (ev.excluded_ranges) {
    try { excludedRanges = JSON.parse(ev.excluded_ranges); } catch (e) { excludedRanges = []; }
  }
  if (ev.recurrence === "dated") {
    occ = getDatedOccurrence(ev.event_date, ev.start_time);
    if (!occ) return null;
    if (occ.getTime() + durationMs < now.getTime()) return null; // fully ended, not just started
    if (occ && !isInSeason(ev.season_start, ev.season_end, occ)) return null;
    if (occ && isInBlackout(excludedRanges, occ)) return null;
    return occ;
  } else if (ev.recurrence === "irregular") {
    return null;
  }

  // Weekly / monthly-last-sunday / monthly-{ordinal}-{weekday}: the
  // *immediate* next occurrence might fall outside a season_start/season_end
  // window (e.g. a program that moves venues partway through summer and
  // doesn't resume until several weeks from now). Rather than giving up
  // after one check, walk forward (capped at 60 candidates) until we find
  // one that's actually in season.
  const monthlyOrdinalMatch = /^monthly-(first|second|third|fourth)-(\w+)$/i.exec(ev.recurrence);
  const isMonthlyLastSunday = ev.recurrence === "monthly-last-sunday";
  const isWeeklyStyle = !isMonthlyLastSunday && !monthlyOrdinalMatch;

  let ordinal, weekdayIdx;
  if (monthlyOrdinalMatch) {
    ordinal = monthlyOrdinalMatch[1].toLowerCase();
    const dayName = monthlyOrdinalMatch[2][0].toUpperCase() + monthlyOrdinalMatch[2].slice(1).toLowerCase();
    weekdayIdx = DAY_INDEX[dayName];
  }

  let cursor = now;
  for (let i = 0; i < 60; i++) {
    if (isMonthlyLastSunday) {
      occ = getNextMonthlyLastSunday(ev.start_time, cursor, durationMs);
    } else if (monthlyOrdinalMatch && weekdayIdx !== undefined) {
      occ = getNextMonthlyOrdinalWeekday(ordinal, weekdayIdx, ev.start_time, cursor, durationMs);
    } else {
      occ = getNextWeeklyOccurrence(ev.day_of_week, ev.start_time, cursor, durationMs);
    }
    if (!occ) return null;
    if (isInSeason(ev.season_start, ev.season_end, occ) && !isInBlackout(excludedRanges, occ)) return occ;
    // Nudge past this occurrence's actual END (not just its start) so the
    // duration-aware helpers above correctly treat it as expired and roll
    // forward to the next cycle, rather than returning the same candidate
    // repeatedly until the iteration cap is exhausted.
    cursor = new Date(occ.getTime() + durationMs + 60000);
  }
  return null; // 60 candidates out and never in season — likely misconfigured data
}

function formatOccurrenceLabel(date) {
  if (!date) return null;
  const weekday = date.toLocaleDateString("en-US", { weekday: "long", timeZone: TZ });
  const md = date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ });
  return `${weekday} \u00B7 ${md}`;
}

function ageMatchesBucket(ev, bucketId) {
  if (!bucketId || bucketId === "all") return true;
  const [lo, hi] = bucketId.split("-").map(Number);
  return ev.age_max >= lo && ev.age_min <= hi;
}


function unfoldICal(text) {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
}

function unescapeICalText(s) {
  if (!s) return s;
  // Real bug found 2026-07-18: some source feeds (High Plains Library
  // District, Erie Chamber of Commerce, City of Louisville all confirmed)
  // encode punctuation like em/en dashes as literal `\u2014`/`\u2013`
  // sequences in the raw ICS text. That's not standard iCal TEXT escaping
  // (which only defines \n \, \; \\), so it was passing straight through
  // into title/source/display_time/note as literal backslash-u-XXXX
  // characters instead of the real glyph. Decode those first, before the
  // \\ -> \ unescape below would otherwise leave them looking like a
  // dangling escaped backslash + "uXXXX" text.
  return s
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

function parseICalDate(raw) {
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +s));
}

function parseICalLine(line) {
  const colonIdx = line.indexOf(":");
  if (colonIdx === -1) return null;
  const keyPart = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const key = keyPart.split(";")[0].trim().toUpperCase();
  return { key, value };
}

function parseICalFeed(icsText) {
  const unfolded = unfoldICal(icsText);
  const lines = unfolded.split("\n").map((l) => l.trim()).filter(Boolean);
  const events = [];
  let current = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      current = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (current) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    const parsed = parseICalLine(line);
    if (!parsed) continue;
    const { key, value } = parsed;
    if (key === "DTSTART") current.dtstart = parseICalDate(value);
    else if (key === "DTEND") current.dtend = parseICalDate(value);
    else if (key === "SUMMARY") current.summary = unescapeICalText(value);
    else if (key === "DESCRIPTION") current.description = unescapeICalText(value);
    else if (key === "LOCATION") current.location = unescapeICalText(value);
    else if (key === "CATEGORIES") current.categories = unescapeICalText(value);
    else if (key === "UID") current.uid = value;
    else if (key === "URL") current.url = value;
  }
  return events;
}

function isKidRelevant(ev) {
  const categories = (ev.categories || "").toLowerCase();
  const summary = (ev.summary || "").toLowerCase();
  if (categories.includes("storytime")) return true;
  if (summary.includes("family lego club")) return true;
  if (summary.includes("baby open play")) return true;
  return false;
}

// FIX (2026-07-14): the previous to24Hour()/formatDisplayTime() used raw
// date.getUTCHours() / timeZone:"UTC" — meaning every Boulder/Erie iCal
// event's stored time was the literal UTC clock time, not the Mountain
// Time it actually happens at. A real 10:30am MT event (exported as
// 16:30 UTC) was being stored and displayed as "16:30" / "4:30 PM" —
// exactly 6 hours later than reality during MDT. Same formatToParts-based
// technique as toMountainDate() above, which is already known-correct.
function to24Hour(date, timeZone = TZ) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hour: "2-digit", minute: "2-digit", hour12: false
  }).formatToParts(date);
  const p = Object.fromEntries(parts.filter((x) => x.type !== "literal").map((x) => [x.type, x.value]));
  const hh = String(Number(p.hour) % 24).padStart(2, "0"); // guards the rare "24:00" formatToParts quirk
  return `${hh}:${p.minute}`;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function formatDisplayTime(start, end, timeZone = TZ) {
  const fmt = (d) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
  return end ? `${fmt(start)} \u2013 ${fmt(end)}` : fmt(start);
}

function ageFromText(description) {
  const d = (description || "").toLowerCase();
  let m = d.match(/up to (\d+) months?/);
  if (m) return { age_min: 0, age_max: +m[1] / 12 };
  m = d.match(/birth\s*[-\u2013]\s*(\d+)\s*months?/);
  if (m) return { age_min: 0, age_max: +m[1] / 12 };
  m = d.match(/(\d+)\s*months?\s*to\s*(\d+)\s*years?/);
  if (m) return { age_min: +m[1] / 12, age_max: +m[2] };
  m = d.match(/(\d+)\s*[-\u2013]\s*(\d+)\s*months?/);
  if (m) return { age_min: +m[1] / 12, age_max: +m[2] / 12 };
  m = d.match(/ages?\s*(\d+)\s*[-\u2013]\s*(\d+)/);
  if (m) return { age_min: +m[1], age_max: +m[2] };
  return { age_min: 0, age_max: 5 };
}

// LibCal iCal feeds put a series "friendly URL" in the URL field (e.g.
// /calendar/main/BookBabiesAug-Nov2026) that 404s once the library retires
// it -- found 2026-09-25 on 45 Lafayette rows. The UID ("LibCal-<cal>-<id>")
// carries the real event id, and /event/<id> on the same host is LibCal's
// canonical per-occurrence page, so build the link from that instead.
function libcalEventUrl(ev) {
  const m = /^LibCal-\d+-(\d+)$/.exec(ev.uid || "");
  if (!m) return null;
  try {
    const host = new URL(ev.url || "").host;
    if (!/\.libcal\.com$|calendar\.boulderlibrary\.org$/.test(host)) return null;
    return `https://${host}/event/${m[1]}`;
  } catch { return null; }
}

function normalizeICalEvent(ev, city) {
  if (!ev.summary || !ev.dtstart) return null;
  const { age_min, age_max } = ageFromText(ev.description);
  // day_of_week and event_date must also be computed in Mountain Time, not
  // UTC — an event at, say, 11pm MT Tuesday is already Wednesday in UTC,
  // so using .getUTCDay()/.toISOString() directly would mislabel it.
  const mtDateStr = toMountainDateStr(ev.dtstart);
  const mtDayOfWeek = DAY_NAMES[new Date(`${mtDateStr}T12:00:00Z`).getUTCDay()];
  return {
    title: ev.summary,
    source: ev.location && ev.location.startsWith(`${city} Public Library`) ? ev.location : `${city} Public Library${ev.location ? " \u2014 " + ev.location : ""}`,
    city,
    category: "library",
    cost: "free",
    age_min,
    age_max,
    day_of_week: mtDayOfWeek,
    start_time: to24Hour(ev.dtstart),
    display_time: formatDisplayTime(ev.dtstart, ev.dtend),
    recurrence: "dated",
    event_date: mtDateStr,
    note: truncateAtBoundary((ev.description || "").replace(/<[^>]+>/g, ""), 300) || `Pulled from ${city} library's public iCal feed.`,
    source_url: libcalEventUrl(ev) || ev.url || "",
    verified: 1,
    libcal_event_id: ev.uid
  };
}

async function fetchAndNormalizeICalFeed(icalUrl, city, { daysAhead = 60, trustSourceFilter = false, locationRe = null } = {}) {
  const res = await fetch(icalUrl);
  if (!res.ok) throw new Error(`iCal fetch failed for ${city}: ${res.status}`);
  const icsText = await res.text();
  const rawEvents = parseICalFeed(icsText);
  const now = new Date();
  const cutoff = new Date(now.getTime() + daysAhead * 864e5);
  return rawEvents
    .filter((ev) => !locationRe || locationRe.test(ev.location || ""))
    .filter((ev) => trustSourceFilter || isKidRelevant(ev))
    .filter((ev) => !/^CANCEL/i.test(ev.summary || ""))
    .filter((ev) => ev.dtstart && ev.dtstart >= now && ev.dtstart <= cutoff)
    .map((ev) => normalizeICalEvent(ev, city))
    .filter(Boolean);
}

const ICAL_LIBRARIES = [
  {
    city: "Boulder",
    // DEAD since ~2026-09-28 (library moved to Communico); boulder_ical now
    // runs fetchBoulderCommunico instead. Kept for reference only.
    url: "https://calendar.boulderlibrary.org/ical_subscribe.php?src=p&cid=12892&aud=6405",
    // Confirmed this exact URL returns exactly the birth-5 programs
    // validated against the real PDF export, plus a few "Make & Create"
    // tagged events (Toddler Explorers, etc.) our own Storytime-category
    // filter would wrongly exclude — trust Boulder's own audience filter
    // instead of re-filtering.
    trustSourceFilter: true
  },
  {
    city: "Erie",
    url: "https://highplains.libcal.com/ical_subscribe.php?src=p&cid=8181&cam=4556",
    // No source-side age filter confirmed for Erie — this pulls
    // everything, so isKidRelevant needs to do the real filtering work.
    trustSourceFilter: false
  },
  {
    city: "Lafayette",
    url: "https://lafayettepubliclibrary.libcal.com/ical_subscribe.php?src=p&cid=10144&aud=1493",
    // Same platform (Springshare LibCal) and same URL structure as Boulder
    // above, cid/aud taken from the real calendar page
    // (lafayettepubliclibrary.libcal.com/calendar/main?cid=10144&audience=1493)
    // that Playroute's owner was manually copying events from -- built
    // 2026-09 to replace that manual process. UNCONFIRMED, 2026-09: could
    // not directly fetch/verify this exact URL (it's a JS-generated
    // download link, not a crawlable page, and search wouldn't surface it
    // to unlock a direct fetch). Very high confidence given the identical
    // platform/pattern already confirmed working for Boulder and Erie
    // above, but check the pending-review queue after the first live run
    // to confirm before trusting this fully -- if cid/aud turn out wrong,
    // this will either 404 or (more likely, given how LibCal degrades)
    // silently return an empty/generic calendar instead of Lafayette's.
    trustSourceFilter: true
  }
];

// ---------------------------------------------------------------------
// HTML calendar scraping — for sources with no iCal/JSON feed.
// Currently: WOW! Children's Museum (Firespring CMS calendar).
// ---------------------------------------------------------------------

function decodeHtmlEntities(s) {
  if (!s) return s;
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTags(s) {
  return (s || "").replace(/<[^>]+>/g, "");
}

// Every scraper that stores free-text descriptions (`note` field) must run
// long text through this instead of a bare .slice(0, N) -- a hard slice cuts
// mid-word/mid-sentence (this is exactly how ~256 events, e.g. "Toddler
// Explorers", ended up visibly cut off: multiple scrapers each had their own
// unbounded `.slice(0, 300)`). This backs off to the nearest sentence end
// within the last ~40% of the budget, else the nearest word boundary, and
// appends an ellipsis so a truncation is visibly a truncation rather than
// looking like a complete-but-abrupt sentence.
function truncateAtBoundary(text, maxLen = 300) {
  const s = (text || "").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const lastSentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  if (lastSentenceEnd > maxLen * 0.6) return cut.slice(0, lastSentenceEnd + 1).trim();
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > maxLen * 0.6 ? cut.slice(0, lastSpace) : cut).trim() + "\u2026";
}

// Rough age heuristic from WOW's known recurring program names — WOW's
// calendar page doesn't expose per-event age metadata, unlike LibCal's
// audience field, so this is inferred from the program title. Default
// range is broad since it's a general children's museum. Revisit if WOW
// adds new recurring programs not covered here.
function wowAgeFromTitle(title) {
  const t = (title || "").toLowerCase();
  if (t.includes("littlest learners")) return { age_min: 0, age_max: 2 };
  if (t.includes("storytime")) return { age_min: 0, age_max: 5 };
  if (t.includes("kindergarten")) return { age_min: 4, age_max: 6 };
  if (t.includes("steam to the max")) return { age_min: 5, age_max: 10 };
  if (t.includes("science spot")) return { age_min: 4, age_max: 9 };
  if (t.includes("garden program")) return { age_min: 2, age_max: 8 };
  if (t.includes("teknologies") || t.includes("camp")) return { age_min: 6, age_max: 12 };
  return { age_min: 0, age_max: 10 };
}

function to24HourFromLabel(label) {
  const m = label.match(/(\d{1,2}):(\d{2})\s*([ap])m/i);
  if (!m) return null;
  let [, h, min, ap] = m;
  h = +h;
  if (ap.toLowerCase() === "p" && h !== 12) h += 12;
  if (ap.toLowerCase() === "a" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${min}`;
}

// WOW! Children's Museum (Lafayette). 2026-10: the museum moved from its
// old Firespring calendar (links like /calendar.html/event/2026/10/29/...)
// to WordPress, with event pages at /events/<slug>/<YYYY-MM-DD>/, so the old
// parser matched nothing after Sept 1. That URL shape is The Events
// Calendar plugin, so read its REST API first; if that's blocked, fall
// back to the calendar page's event links and each event page.
// Sidebar/CTA strings repeated on every WOW page, stripped from descriptions.
const WOW_BOILERPLATE = [
  "The Museum is available for private playtime and private party rentals. Contact us for availability and options!",
  "Support the Museum by purchasing an annual family membership. Memberships include unlimited admission for a year and other great benefits!",
  "Make a donation!",
  "If the registration link is inactive, that means our event is at full capacity and we cannot accept new registrations."
];
const WOW_SITE = "https://wowchildrensmuseum.org";
const WOW_HORIZON_DAYS = 45;
const WOW_SOURCE = "Lafayette — WOW! Children's Museum";
const WOW_HEADERS = { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)" };

// Programs are "Included with Museum Admission" unless marked free.
function wowCost(text) {
  return /free admission|\bfree\b/i.test(text || "") ? "free" : "paid";
}

function wowCandidate({ title, date, startHHMM, displayTime, desc, url, costText }) {
  const ages = wowAgeFromTitle(title);
  return {
    title,
    source: WOW_SOURCE,
    city: "Lafayette",
    category: "museum",
    cost: wowCost(`${title} ${costText || ""}`),
    age_min: ages.age_min,
    age_max: ages.age_max,
    day_of_week: dayOfWeekFor(date),
    start_time: startHHMM,
    display_time: displayTime,
    recurrence: "dated",
    event_date: date,
    note: desc ? truncateAtBoundary(desc, 350) : null,
    source_url: url
  };
}

function wowCleanDesc(html) {
  let text = decodeHtmlEntities(stripTags(String(html || "").replace(/>/g, "> ")));
  for (const bp of WOW_BOILERPLATE) text = text.split(bp).join(" ");
  return text.replace(/\s+/g, " ").trim();
}

async function fetchWowFromTribeApi(today, end) {
  const out = [];
  let url = `${WOW_SITE}/wp-json/tribe/events/v1/events?per_page=50&start_date=${today}&end_date=${end}`;
  for (let page = 0; url && page < 4; page++) {
    let data;
    try {
      const res = await fetch(url, { headers: { ...WOW_HEADERS, Accept: "application/json" } });
      if (!res.ok) return page === 0 ? null : out;
      data = await res.json();
    } catch (e) {
      return page === 0 ? null : out;
    }
    for (const ev of data.events || []) {
      if (ev.all_day) continue;
      const date = String(ev.start_date || "").slice(0, 10);
      const start = libcalClock(ev.start_date), endT = libcalClock(ev.end_date);
      if (!date || !start) continue;
      const title = decodeHtmlEntities(stripTags(ev.title || "")).trim();
      out.push(wowCandidate({
        title, date, startHHMM: start.hhmm,
        displayTime: endT ? `${start.label} – ${endT.label}` : start.label,
        desc: wowCleanDesc(ev.excerpt || ev.description),
        url: ev.url || `${WOW_SITE}/news-events/calendar.html`,
        costText: `${ev.cost || ""} ${wowCleanDesc(ev.description)}`
      }));
    }
    url = data.next_rest_url || null;
  }
  return out;
}

const WOW_DETAIL_DATE_RE = /(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,\s+([A-Z][a-z]+)\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}:\d{2}\s*[ap]m)\s*[–-]\s*(\d{1,2}:\d{2}\s*[ap]m)/i;
const MONTHS_LONG = ["january","february","march","april","may","june","july","august","september","october","november","december"];

async function fetchWowDetail(url) {
  try {
    const res = await fetch(url, { headers: WOW_HEADERS, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const html = await res.text();
    const noScript = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
    const text = wowCleanDesc(noScript);
    const m = WOW_DETAIL_DATE_RE.exec(text);
    if (!m) return null;
    const mi = MONTHS_LONG.indexOf(m[1].toLowerCase());
    if (mi < 0) return null;
    const date = `${m[3]}-${String(mi + 1).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`;
    const h1 = noScript.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const t = noScript.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = decodeHtmlEntities(stripTags((h1 && h1[1]) || (t && t[1]) || ""))
      .replace(/\s*[-–|]\s*WOW! Children'?s Museum\s*$/i, "").trim();
    if (!title) return null;
    const startLabel = m[4].replace(/\s+/g, ""), endLabel = m[5].replace(/\s+/g, "");
    const after = text.slice(m.index + m[0].length).trim();
    return wowCandidate({
      title, date, startHHMM: to24HourFromLabel(startLabel),
      displayTime: `${startLabel} – ${endLabel}`,
      desc: after.slice(0, 600), url, costText: after.slice(0, 600)
    });
  } catch (e) {
    return null;
  }
}

async function fetchWowFromPages(today, end) {
  const res = await fetch(`${WOW_SITE}/news-events/calendar.html`, { headers: WOW_HEADERS });
  if (!res.ok) throw new Error(`WOW calendar fetch failed: ${res.status}`);
  const html = await res.text();
  const sample = decodeHtmlEntities(stripTags(html.replace(/<script[\s\S]*?<\/script>/gi, " "))).slice(0, 900);
  const urls = new Set();
  const linkRe = /href="((?:https?:\/\/(?:www\.)?wowchildrensmuseum\.org)?\/events\/[\w-]+\/(?:(\d{4}-\d{2}-\d{2})\/)?)"/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    if (m[2] && (m[2] < today || m[2] > end)) continue; // dated link outside the window
    urls.add(m[1].startsWith("http") ? m[1] : `${WOW_SITE}${m[1]}`);
  }
  if (urls.size === 0) throw zeroFoundError("WOW! Children's Museum (no /events/ links on the calendar page)", sample);
  const list = [...urls].slice(0, 40);
  const out = [];
  for (let i = 0; i < list.length; i += 6) {
    const batch = await Promise.all(list.slice(i, i + 6).map(fetchWowDetail));
    for (const ev of batch) if (ev && ev.event_date >= today && ev.event_date <= end) out.push(ev);
  }
  return out;
}

async function fetchAndNormalizeWowCalendar() {
  const today = toMountainDateStr(new Date());
  const end = toMountainDateStr(new Date(Date.now() + WOW_HORIZON_DAYS * 864e5));
  const fromApi = await fetchWowFromTribeApi(today, end);
  const events = fromApi && fromApi.length ? fromApi : await fetchWowFromPages(today, end);
  const seen = new Set();
  return events.filter((ev) => {
    const k = `${ev.title}|${ev.event_date}|${ev.start_time}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

SOURCE_RUNNERS.wow_museum = async () => fetchAndNormalizeWowCalendar();

// Erie Kid's Club special events (Dec 2026, src/erie-kids-club.js): one page, no per-event links.
// Weekly, next 60 days only (owner). Zero events throws with the page text so a redesign is visible.
const EKC_URL = "https://www.eriekidsclub.com/special-events";
const EKC_HORIZON_DAYS = 60;
SOURCE_RUNNERS.erie_kids_club = async (env) => {
  const { text } = await fetchTextWithFallback(env, EKC_URL, {}, "Erie Kid's Club");
  const events = parseEriekidsClub(text, { today: toMountainDateStr(new Date()), horizonDays: EKC_HORIZON_DAYS, url: EKC_URL });
  if (events.length === 0) {
    // Between seasons the page may list nothing in range; only a page that no longer looks like the events page is an error.
    const plain = stripHtmlToText(text);
    if (!/special events/i.test(plain) || !/register/i.test(plain)) throw zeroFoundError("Erie Kid's Club", plain.slice(0, 900));
  }
  return events;
};

// --- Westminster Public Library scraper (pending-review only) ---
// Source: https://westminsterco.librarycalendar.com
//
// Different platform than Boulder/Erie (Ruby-based iCalendar generation,
// confirmed via a manual .ics export showing PRODID:iCalendar-Ruby) and no
// confirmed iCal subscribe endpoint, so this scrapes the public HTML
// directly — plain fetch(), no browser rendering, since detail pages here
// are server-rendered (confirmed by reading real page text).
//
// UNVERIFIED, on purpose: exact date/time markup and whether specific ages
// ever appear in free text vs. only broad audience tags. Rather than guess
// and risk silently inserting wrong dates/times into the live events table,
// everything found here lands in pending_events for you to review and
// approve/reject via the existing email flow — same as the Mead "needs
// review" path. Once you've approved a few and are confident the parsing
// is solid, this is a reasonable candidate to promote to auto-add later.
// Westminster Public Library -- Library Market list page, parsed by the
// shared parseLibraryMarketBlock (see the Lyons section).
const WESTMINSTER_LIBRARY_LIST_URL = "https://westminsterco.librarycalendar.com/events/upcoming";
const WESTMINSTER_LIBRARY_BASE_URL = "https://westminsterco.librarycalendar.com";
// Same source strings as the hand-entered weekly rows, so the duplicate
// check (which compares source) recognizes the same program.
const WESTMINSTER_BRANCH_SOURCES = {
  "college hill": "Westminster Public Library — College Hill, 3705 W 112th Ave",
  "irving street": "Westminster Public Library — Irving Street, 7392 Irving St"
};

function ageFromWestminsterGroups(ageGroupText, details) {
  const g = (ageGroupText || "").toLowerCase();
  const kid = /child|famil|babies|toddler|preschool|birth|all ages/.test(g);
  if (!kid) return null; // Adults / Teens only -- not Playroute content
  // Descriptions usually state the real range, e.g. "AGES: 0–2".
  const m = (details || "").match(/\bAGES?:?\s*(\d{1,2})\s*(?:[–-]|to)\s*(\d{1,2})/i);
  if (m) return { age_min: +m[1], age_max: +m[2] };
  return { age_min: 0, age_max: 12 };
}

async function fetchAndScanWestminsterLibrary() {
  const { blocks, sample } = await fetchLibraryMarketBlocks(WESTMINSTER_LIBRARY_LIST_URL, { maxPages: 6 });
  if (blocks.length === 0) throw zeroFoundError("Westminster library", sample);
  const today = toMountainDateStr(new Date());
  const needsReview = [];
  const dropped = { past: 0, cancelled: 0, notKids: 0 };
  for (const parsed of blocks) {
    if (parsed.eventDate < today) { dropped.past++; continue; }
    if (parsed.cancelled || parsed.notSponsored) { dropped.cancelled++; continue; }
    const ages = ageFromWestminsterGroups(parsed.ageGroup, parsed.details);
    if (!ages) { dropped.notKids++; continue; }
    const branchKey = (parsed.branch || "").toLowerCase().replace(/\s+library$/, "").trim();
    // Titles carry a branch code suffix ("Book Babies Storytime-CH",
    // "Cuéntame Cuentos Spanish Storytime - IR").
    const title = parsed.title.replace(/\s*[-–]\s*(CH|IR|IS)\s*$/i, "").trim();
    needsReview.push({
      title,
      source: WESTMINSTER_BRANCH_SOURCES[branchKey] || `Westminster Public Library${parsed.branch ? " — " + parsed.branch : ""}`,
      city: "Westminster",
      category: "library",
      cost: "free",
      age_min: ages.age_min,
      age_max: ages.age_max,
      day_of_week: dayOfWeekFor(parsed.eventDate),
      start_time: to24HourFromLabel(parsed.startLabel),
      display_time: `${parsed.startLabel}–${parsed.endLabel}`,
      recurrence: "dated",
      event_date: parsed.eventDate,
      note: parsed.details || null,
      source_url: `${WESTMINSTER_LIBRARY_BASE_URL}${parsed.href}`
    });
  }
  // Parsed events but kept none: say why instead of the generic "found 0".
  if (needsReview.length === 0) {
    throw new Error(`Westminster library: parsed ${blocks.length} events, kept 0 (past ${dropped.past}, cancelled/not sponsored ${dropped.cancelled}, not kids ${dropped.notKids}). Sample: ${(sample || "").slice(0, 600)}`);
  }
  return needsReview;
}
SOURCE_RUNNERS.westminster_library = async () => fetchAndScanWestminsterLibrary();

// --- Lyons Regional Library scraper (list-page only, weekly) ---------------
// Source: https://lyons.librarycalendar.com/events/upcoming -- same "Library
// Market" vendor platform as Westminster above (see the dedup-key comment
// in pipeline.js re: this vendor minting a new URL per date instance of a
// recurring program). Deliberately does NOT fetch individual /event/<slug>
// detail pages the way the Westminster scraper does: confirmed by testing a
// real fetch that this site's robots.txt disallows automated access to
// /event/ paths specifically, even though /events/upcoming itself is
// allowed. Conveniently, the upcoming-events list page already renders each
// event's full detail inline (branch, room, age group, program type,
// description), so a single list-page fetch covers everything -- no detail
// page fetch needed, and no robots.txt violation either.
//
// UNVERIFIED like the Westminster scraper: regexes below are built from
// visible page text (via search-engine snippets), not a confirmed live
// render of the raw HTML tag structure -- this vendor's markup wasn't
// directly inspectable. confidence is set to 'review' in scrape_sources on
// purpose: treat every queued item as needing a look before approving,
// same as Westminster.
const LYONS_LIBRARY_LIST_URL = "https://lyons.librarycalendar.com/events/upcoming";
const LYONS_LIBRARY_BASE_URL = "https://lyons.librarycalendar.com";

// Non-library-sponsored meeting-room bookings (town commissions, blood
// drives) show up in the same feed as real library programs, each flagged
// inline with this literal text -- filtered out since they're not family
// activity content.
const LYONS_NOT_SPONSORED_RE = /This is not a library sponsored event\./i;

function ageFromLyonsGroups(ageGroupText) {
  const g = (ageGroupText || "").toLowerCase();
  const groups = g.split(",").map((s) => s.trim()).filter(Boolean);
  if (groups.length === 0 || groups.every((x) => x === "adults")) return null; // adults-only -- not Playroute content
  let min = null, max = null;
  const widen = (lo, hi) => {
    if (min === null || lo < min) min = lo;
    if (max === null || hi > max) max = hi;
  };
  if (groups.includes("babies")) widen(0, 2);
  if (groups.includes("children")) widen(3, 8);
  if (groups.includes("tweens")) widen(8, 12);
  if (groups.includes("teens")) widen(12, 18);
  if (min === null) return null; // nothing recognized
  return { age_min: min, age_max: max };
}

// ---------------------------------------------------------------------
// Library Market "LibraryCalendar" list pages (Lyons, Westminster,
// Broomfield). Each event card's text reads:
//   'Feb 24 2026 Tue Baby Storytime 10:30am–11:00am ... Library Branch:
//    <branch> Room: <room> Age Group: Babies Program Type: Storytime
//    Event Details: <description>'
// (Broomfield labels the branch "Location:"). One shared parser so a fix
// lands everywhere. Pages with ?page=N (Drupal, 0-based) until a page adds
// nothing new. 2026-10: Westminster's old per-site parser looked for a
// "·"-separated audience line that doesn't exist, so it dropped every
// event as adults-only and never queued anything.
const LM_TIME = String.raw`(\d{1,2}:\d{2}\s*[ap]m)\s*[–-]\s*(\d{1,2}:\d{2}\s*[ap]m)`;
// Lyons/Westminster cards: "Oct 13 2026 Tue Book Babies Storytime 9:30am - 10:00am ..."
const LM_HEADER_RE = /([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{4})\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/g;
const LM_SHORT_RE = new RegExp(String.raw`^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{4})\s+\w{3}\s+(.+?)\s+` + LM_TIME, "i");
// Broomfield cards: "Family Storytime Tuesday, October 13, 2026 at 9:30am - 10:00am ..."
const LM_LONG_RE = new RegExp(String.raw`^(.+?)\s+(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,\s+([A-Z][a-z]+)\s+(\d{1,2}),\s+(\d{4})\s+at\s+` + LM_TIME, "i");
const LM_LINK_RE = /\[\[LM:(\/event\/[\w-]+)\]\]/g;
const LM_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// Parses one card's text (link markers already removed).
function parseLibraryMarketBlock(blockText, href) {
  let monAbbr, day, year, title, startLabel, endLabel;
  const short = LM_SHORT_RE.exec(blockText);
  if (short) {
    [, monAbbr, day, year, title, startLabel, endLabel] = short;
  } else {
    const long = LM_LONG_RE.exec(blockText.replace(/This event is in the "[^"]+" group\.?/gi, " ").trim());
    if (!long) return null;
    [, title, monAbbr, day, year, startLabel, endLabel] = long;
    monAbbr = monAbbr.slice(0, 3);
  }
  const monthIdx = LM_MONTHS.indexOf(monAbbr);
  if (monthIdx === -1) return null;
  const eventDate = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

  const branchMatch = blockText.match(/(?:Library Branch|Location):\s*(.+?)(?:\s+Room:|\s+Age Group:|\s+Program Type:|\s+Event Details:|$)/i);
  const roomMatch = blockText.match(/Room:\s*(.+?)(?:\s+Age Group:|\s+Purpose of Meeting|\s+Program Type:|\s+Event Details:|$)/i);
  const ageGroupMatch = blockText.match(/Age Group:\s*(.+?)(?:\s+Program Type:|\s+Event Details:|\s+Registration|\s+Location:|\s+Room:|$)/i)
    // Compact cards only say: This event is in the "Children & Families" group.
    || blockText.match(/This event is in the "([^"]+)" group/i);
  const detailsMatch = blockText.match(/Event Details:\s*(.+?)(?:\s+Disclaimer\(?s?\)?|$)/i);
  title = decodeHtmlEntities(title).trim();
  return {
    title,
    eventDate,
    startLabel: startLabel.replace(/\s+/g, ""),
    endLabel: endLabel.replace(/\s+/g, ""),
    branch: branchMatch ? decodeHtmlEntities(branchMatch[1]).trim() : null,
    room: roomMatch ? decodeHtmlEntities(roomMatch[1]).trim() : null,
    ageGroup: ageGroupMatch ? ageGroupMatch[1].trim() : null,
    details: detailsMatch ? truncateAtBoundary(decodeHtmlEntities(detailsMatch[1]).trim(), 400) : null,
    notSponsored: LYONS_NOT_SPONSORED_RE.test(blockText),
    cancelled: looksCancelled(title, detailsMatch ? detailsMatch[1] : ""),
    href
  };
}

// Flat text with each /event/ link marked as [[LM:/event/slug]] so cards
// can be matched to their link by position, wherever the link sits.
function libraryMarketMarkedText(html) {
  const noScript = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const marked = noScript.replace(/<a\b[^>]*?href="(?:https?:\/\/[^"\/]+)?(\/event\/[\w-]+)\/?"[^>]*>/gi, " [[LM:$1]] ");
  return decodeHtmlEntities(stripTags(marked.replace(/>/g, "> "))).replace(/\s+/g, " ").trim();
}

// Splits a page into cards two ways and keeps whichever parses:
// at date headers ("Oct 13 2026 Tue", Lyons/Westminster) or at title links
// (Broomfield, whose date line follows the title). A card's link is the
// first marker inside it, else the last one before it.
function libraryMarketCards(text) {
  const links = [];
  let m;
  LM_LINK_RE.lastIndex = 0;
  while ((m = LM_LINK_RE.exec(text)) !== null) links.push({ href: m[1], index: m.index });
  const linkFor = (start, end) => {
    const inside = links.find((l) => l.index >= start && l.index < end);
    if (inside) return inside.href;
    const before = links.filter((l) => l.index < start).pop();
    return before ? before.href : null;
  };
  const clean = (t) => t.replace(LM_LINK_RE, " ").replace(/\s+/g, " ").trim();
  const cards = [];
  const headers = [];
  LM_HEADER_RE.lastIndex = 0;
  while ((m = LM_HEADER_RE.exec(text)) !== null) headers.push(m.index);
  const timeRe = new RegExp(LM_TIME, "i");
  headers.forEach((start, i) => {
    const end = i + 1 < headers.length ? headers[i + 1] : start + 3000;
    // A link counts as this card's only if it comes before the card's time
    // (i.e. on the title). One near the end belongs to the next card's
    // image, so fall back to the last link before the header.
    const t = timeRe.exec(text.slice(start, end));
    const titleEnd = t ? start + t.index : start + 300;
    cards.push({ text: clean(text.slice(start, end)), href: linkFor(start, titleEnd) });
  });
  links.forEach((l, i) => {
    const end = i + 1 < links.length ? links[i + 1].index : l.index + 3000;
    cards.push({ text: clean(text.slice(l.index, end)), href: l.href });
  });
  return cards;
}

// Returns { blocks, sample }. sample = start of the first page's text, used
// in the "found 0" error so a broken parser can be fixed from real markup.
// compass.broomfield.org started returning 403 to Worker fetches (Dec 2026), so
// when `env` is passed, pages go through fetchTextWithFallback (Browser Run on a
// block status). Browser Run is spaced ~11 s per call, so pages read that way
// are capped at LM_MAX_PAGES_VIA_BROWSER to stay inside the admin Run's 100 s.
const LM_MAX_PAGES_VIA_BROWSER = 4;
// The admin Run dies silently ("Failed to fetch", nothing logged) past Cloudflare's
// 100 s limit, so once blocked, stop starting new browser pages after this budget
// (2026-12-11: Broomfield's first run after the 403 fix hit it).
const LM_BROWSER_BUDGET_MS = 55000;
async function fetchLibraryMarketBlocks(listUrl, { maxPages = 4, env = null } = {}) {
  const blocks = [];
  const seen = new Map();
  let sample = null;
  let viaBrowser = false;
  const startedAt = Date.now();
  for (let page = 0; page < maxPages; page++) {
    if (viaBrowser && page >= LM_MAX_PAGES_VIA_BROWSER) break;
    if (viaBrowser && Date.now() - startedAt > LM_BROWSER_BUDGET_MS) break;
    const url = page === 0 ? listUrl : `${listUrl}${listUrl.includes("?") ? "&" : "?"}page=${page}`;
    let html;
    try {
      if (env && viaBrowser) {
        // Already known blocked: skip the plain fetch and read the server-rendered
        // HTML as soon as it arrives instead of waiting for the full page load.
        html = String(await browserRun(env, "content", { url, gotoOptions: { waitUntil: "domcontentloaded", timeout: 20000 } }) || "");
        if (!html.trim()) throw new Error("Browser Run came back empty");
      } else if (env) {
        const got = await fetchTextWithFallback(env, url, {}, "Library Market calendar", { gotoOptions: { waitUntil: "domcontentloaded", timeout: 20000 } });
        html = got.text;
        if (got.viaBrowser) viaBrowser = true;
      } else {
        const res = await fetch(url, { headers: { "User-Agent": "PlayrouteBot/1.0" } });
        if (!res.ok) throw new Error(`returned ${res.status}`);
        html = await res.text();
      }
    } catch (e) {
      if (page === 0) throw new Error(`${listUrl} fetch failed: ${e.message}`);
      break;
    }
    const text = libraryMarketMarkedText(html);
    if (page === 0) sample = text.replace(LM_LINK_RE, " ").slice(0, 1500);
    let added = 0;
    for (const card of libraryMarketCards(text)) {
      if (!card.href) continue;
      const parsed = parseLibraryMarketBlock(card.text, card.href);
      if (!parsed) continue;
      // The vendor can render a compact and an expanded copy of one event.
      // Keep the first copy but fill in anything only the other copy has
      // (Westminster's compact copy has no Age Group / branch / details,
      // which used to get every event filtered out).
      const sig = `${parsed.title}|${parsed.eventDate}|${parsed.startLabel}`;
      const prev = seen.get(sig);
      if (prev) {
        for (const k of ["branch", "room", "ageGroup", "details"]) if (!prev[k] && parsed[k]) prev[k] = parsed[k];
        continue;
      }
      seen.set(sig, parsed);
      blocks.push(parsed);
      added++;
    }
    if (added === 0) break;
  }
  return { blocks, sample };
}

function dayOfWeekFor(eventDate) {
  return ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][new Date(`${eventDate}T12:00:00Z`).getUTCDay()];
}

// Thrown when an automatic source parses nothing, so it shows as an error
// in admin (with what the page actually said) instead of "ok, 0 found".
function zeroFoundError(label, sample) {
  return new Error(`${label}: found 0 events -- the site may have changed. Page text: ${(sample || "(none)").slice(0, 900)}`);
}

async function fetchAndScanLyonsLibrary() {
  const { blocks, sample } = await fetchLibraryMarketBlocks(LYONS_LIBRARY_LIST_URL);
  if (blocks.length === 0) throw zeroFoundError("Lyons library", sample);
  const needsReview = [];
  for (const parsed of blocks) {
    if (parsed.notSponsored) continue;
    const ages = ageFromLyonsGroups(parsed.ageGroup);
    if (!ages) continue; // adults-only or unrecognized -- not Playroute content
    needsReview.push({
      title: parsed.title,
      source: `Lyons Regional Library${parsed.room ? " — " + parsed.room : ""}`,
      city: "Lyons",
      category: "library",
      cost: "free",
      age_min: ages.age_min,
      age_max: ages.age_max,
      day_of_week: dayOfWeekFor(parsed.eventDate),
      start_time: to24HourFromLabel(parsed.startLabel),
      display_time: `${parsed.startLabel}–${parsed.endLabel}`,
      recurrence: "dated",
      event_date: parsed.eventDate,
      note: parsed.details || null,
      source_url: `${LYONS_LIBRARY_BASE_URL}${parsed.href}`
    });
  }
  return needsReview;
}

SOURCE_RUNNERS.lyons_library = async () => fetchAndScanLyonsLibrary();

// --- Jefferson County Public Library, every branch (BiblioCommons) ----------
// Source: https://jeffcolibrary.bibliocommons.com/v2/events
// Started as Arvada Balsam (ARBA) only; widened 2026-11 for the Denver metro
// beta (Lakewood, Golden, Wheat Ridge, Littleton, Evergreen...). Audience
// filtering happens client-side on each event's own audience tags. Queued
// items stay review-only (auto_publish=0).
// 2026-10: the events page is drawn by JavaScript, so the HTML scrape found
// nothing after July. Read BiblioCommons' own data API instead. It ignores
// location/date filters (every branch, odd order, ~30 pages at 100 each), so
// page through it 6 at a time. 2026-11 (Denver metro beta): keeps EVERY
// physical branch now, each under its own city (src/jcpl-sources.js), for
// babies/toddlers/preschoolers in the next 30 days. Same requests as before.
const JCPL_GATEWAY = "https://gateway.bibliocommons.com/v2/libraries/jeffcolibrary/events?locale=en-US&limit=100";
const JCPL_HORIZON_DAYS = SCRAPE_HORIZON_DAYS;
const JCPL_MAX_PAGES = 80;

// Through Browser Run each page costs ~11 s (1 request / 10 s), so a blocked run
// reads only the first pages (soonest events) instead of all ~30.
const JCPL_MAX_PAGES_VIA_BROWSER = 8;
async function fetchAndScanJcpl(env) {
  const today = toMountainDateStr(new Date());
  const horizon = toMountainDateStr(new Date(Date.now() + JCPL_HORIZON_DAYS * 864e5));
  const headers = { Accept: "application/json", Origin: "https://jeffcolibrary.bibliocommons.com", Referer: "https://jeffcolibrary.bibliocommons.com/v2/events" };
  let viaBrowser = false;
  const getPage = async (page) => {
    const r = await fetchTextWithFallback(env, `${JCPL_GATEWAY}&page=${page}`, headers, "JCPL events API");
    if (r.viaBrowser) viaBrowser = true;
    try { return JSON.parse(r.text); } catch { throw new Error(`JCPL events API returned non-JSON: ${r.text.slice(0, 200)}`); }
  };
  const first = await getPage(1);
  const pages = Math.min((first.events && first.events.pagination && first.events.pagination.pages) || 1,
    viaBrowser ? JCPL_MAX_PAGES_VIA_BROWSER : JCPL_MAX_PAGES);
  const fetched = [first];
  const rest = Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2);
  // Browser Run is serialized anyway (one request per ~11 s), so go one page at a time there.
  const step = viaBrowser ? 1 : 6;
  for (let i = 0; i < rest.length; i += step) {
    const batch = await Promise.all(rest.slice(i, i + step).map((p) => getPage(p).catch(() => null)));
    fetched.push(...batch);
  }
  const collected = collectJcplPages(fetched);
  const { out, stats } = mapJcplEvents(collected, { today, horizon });
  const unmapped = Object.entries(stats.unmapped);
  if (unmapped.length) console.warn(`[jcpl] branches not placed in a city: ${unmapped.map(([c, n]) => `${c}=${n} (${stats.perBranch[c]})`).join(", ")}`);
  if (Object.keys(stats.perBranch).length === 0) throw zeroFoundError(`JCPL (no branch events in ${collected.events.length} read)`, JSON.stringify(Object.keys(first.entities || {})));
  if (out.length === 0) throw new Error(`JCPL read ${collected.events.length} events but kept none for young kids. Per branch: ${JSON.stringify(stats.perBranch)}; unplaced: ${JSON.stringify(stats.unmapped)}`);
  return out;
}

// source_key kept as jcpl_arvada (scrape_sources id 32) though it now covers every branch.
SOURCE_RUNNERS.jcpl_arvada = async (env) => fetchAndScanJcpl(env);

// --- Longmont Public Library (WordPress "Events Calendar"-family plugin) --
// Source: https://longmontcolorado.gov/events/category/library/
// Verified for real via a live fetch (2026-07-27): this genuinely is
// WordPress (wp-content/uploads paths on every event image), confirming
// the platform note that was already on this scrape_sources row. A
// separate claim on the same row -- that a "longmont-scrape" job had
// already shipped -- was false and was already corrected by a prior
// session; this is the actual first real implementation.
//
// Dated "Series" instances (recurring programs like Baby Storytime,
// Toddler Stay & Play) get a permalink with the specific date baked in:
// /event/{slug}/{YYYY-MM-DD}/. One-time specials instead get a bare
// /event/{slug}/ with no date segment. Only the dated kind are scraped
// here -- deliberately mirrors the original manual-review notes' own
// stated strategy ("only known recurring child/family program titles are
// auto-added; one-off specials still need manual review"), and it means
// event_date comes straight from the URL itself rather than being parsed
// out of display text, which is the most reliable field available.
//
// No structured age-group field exists on this platform (unlike JCPL's
// BiblioCommons), so kid-relevance is inferred from title text: a
// denylist catches clearly adult-only content (conversation groups, adult
// book/writers groups, closures), anything else that survives is treated
// as family content, matching the "nothing auto-publishes" safety net.
// UNVERIFIED against the real HTML tag structure, same as the other
// scraper-type sources -- confidence set to 'review' on purpose.
const LONGMONT_LIBRARY_LIST_URL = "https://longmontcolorado.gov/events/category/library/";
const LONGMONT_LIBRARY_MAX_PAGES = 6;
const LONGMONT_ADULT_DENYLIST_RE = /adult|senior center|writers group|book group|conversation group|library closed|current events meeting|resume|job (search|club)|tax help/i;

const LONGMONT_KID_RE = /\b(kids?|child|children|famil(y|ies)|toddlers?|bab(y|ies)|preschool(ers)?|little|discovery days|story ?time|storytime|tots?|youth|all ages|music & movement)\b/i;

function ageFromLongmontTitle(title) {
  const t = title.toLowerCase();
  if (/\bbaby\b/.test(t)) return { age_min: 0, age_max: 2 };
  if (/\btoddler\b/.test(t)) return { age_min: 1, age_max: 3 };
  if (/\bpreschool/.test(t)) return { age_min: 3, age_max: 5 };
  if (/\btween/.test(t)) return { age_min: 8, age_max: 12 };
  if (/\bteen/.test(t)) return { age_min: 12, age_max: 18 };
  if (/\bkids?\b|\bkid club\b/.test(t)) return { age_min: 5, age_max: 10 };
  return { age_min: 0, age_max: 18 }; // "all ages", "family", or unlabeled -- broad default, gated by review
}

// Start of the next listing's day header: optional "November 2026" month
// divider, then "Fri 16".
const LONGMONT_NEXT_HEADER_RE = /\s(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\s+)?(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+\d{1,2}(?:\s|$)/;
const LONGMONT_EVENT_PATH_RE = /^\/event\/[\w-]+\/\d{4}-\d{2}-\d{2}\/$/;
const LONGMONT_LINK_LABEL_RE = /^(read more|find out more|more info|details|view (event|details)|learn more)\b/i;

function longmontPath(href) {
  const h = String(href || "").replace(/&amp;|&#0?38;/g, "&").replace(/^https?:\/\/(www\.)?longmontcolorado\.gov/i, "");
  return h.split(/[?#]/)[0].replace(/\/?$/, "/");
}

// Every anchor's visible text, keyed by its normalized /event/slug/date/ path.
function longmontTitlesByPath(html) {
  const map = new Map();
  const anchorRe = /<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const path = longmontPath(m[1]);
    if (!LONGMONT_EVENT_PATH_RE.test(path)) continue;
    const text = decodeHtmlEntities(stripTags(m[2])).replace(/\s+/g, " ").trim();
    if (!text || LONGMONT_LINK_LABEL_RE.test(text)) continue;
    if (!map.has(path)) map.set(path, text);
  }
  return map;
}

function parseLongmontEventChunk(rawChunk, permalink, eventDate, opts = {}) {
  // Drop a tag cut off at the chunk's end, and keep a space where tags were
  // so "craft.</p><div>Fri 16" reads as two words.
  const cleaned = rawChunk.replace(/<[^>]*$/, "").replace(/>/g, "> ").replace(/</g, " <");
  const text = decodeHtmlEntities(stripTags(cleaned)).replace(/\s+/g, " ").trim();
  if (LONGMONT_ADULT_DENYLIST_RE.test(text)) return null;

  // Title comes from the caller (looked up by this event's own link). The
  // chunk starts at the event's date link, which sits AFTER its title on
  // the city's page, so the first title inside the chunk belongs to the
  // NEXT event -- that's how "Storytime with Author Lynn Becker" ended up on
  // Craft Storytime's date/time/description (fixed 2026-10-12).
  const title = (opts.knownTitle || "").trim();
  if (!title) return null;
  if (LONGMONT_ADULT_DENYLIST_RE.test(title)) return null;
  // The museum category mixes family programs with adult concerts/lectures;
  // keep only listings whose title or text signals kids/families.
  if (opts.kidOnly && !LONGMONT_KID_RE.test(`${title} ${text.slice(0, 400)}`)) return null;

  const timeMatch = text.match(/(\d{1,2}(?::\d{2})?\s*[ap]m)\s*[-\u2013\u2014]\s*(\d{1,2}(?::\d{2})?\s*[ap]m)/i);
  if (!timeMatch) return null; // no time range -- likely a multi-day banner (e.g. Summer Reading), skip
  // The next event's day header ("Fri 16", "November 2026 Sun 1") marks the
  // end of this event. A time found after it belongs to the next event.
  const nextHeader = LONGMONT_NEXT_HEADER_RE.exec(text);
  if (nextHeader && nextHeader.index < timeMatch.index) return null;
  const [, startLabel, endLabel] = timeMatch;

  // Everything after the matched time range, in order: an optional
  // "<Series Name> Series" label, an optional location line, then the
  // description. Sliced by position rather than chained regex matches --
  // an earlier version re-matched "pm" and grabbed the wrong occurrence
  // when a title had two time labels, and the address regex broke on the
  // literal period in "355 Emery St.,".
  let tail = text.slice(timeMatch.index + timeMatch[0].length).trim();
  tail = tail.replace(/^.*?\bSeries\b\s*/, "");

  const locationMatch = tail.match(/^Longmont Public Library\s+\d+.*?(?:CO|Colorado)(?:,\s*United States)?/);
  let location = opts.defaultSource || "Longmont Public Library";
  if (locationMatch) {
    location = locationMatch[0].trim();
    tail = tail.slice(locationMatch[0].length).trim();
  }
  const tailHeader = LONGMONT_NEXT_HEADER_RE.exec(" " + tail);
  if (tailHeader) tail = tail.slice(0, Math.max(0, tailHeader.index - 1)).trim();
  const description = tail ? tail.slice(0, 350) : null;

  const d = new Date(eventDate + "T12:00:00Z");
  const dayOfWeek = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][d.getUTCDay()];
  const ages = ageFromLongmontTitle(title);

  return {
    title,
    source: location,
    city: "Longmont",
    category: opts.category || "library",
    cost: "free",
    age_min: ages.age_min,
    age_max: ages.age_max,
    day_of_week: dayOfWeek,
    start_time: to24HourFromLabel(startLabel.replace(/^(\d{1,2})\s*([ap]m)$/i, "$1:00$2")),
    display_time: `${startLabel} - ${endLabel}`,
    recurrence: "dated",
    event_date: eventDate,
    note: description,
    source_url: `https://longmontcolorado.gov${permalink}`
  };
}

// Kid-program searches run against the library category after the main
// scan (2026-10). The library calendar is busy enough (Kids Café alone,
// adult programs, closures) that LONGMONT_LIBRARY_MAX_PAGES of the plain
// list only reaches about a week ahead, so every-other-week series like
// Craft Storytime and Yoga Storytime kept landing past the last page and
// were never seen. A keyword search returns just that series months out.
// Library only -- the museum runner doesn't pass searchTerms.
const LONGMONT_LIBRARY_CATEGORY_ID = 1251;
const LONGMONT_LIBRARY_KID_SEARCHES = [
  "storytime", "story time", "baby", "babies", "toddler", "preschool",
  "kids", "family", "tots", "lego", "stay and play", "music and movement",
  "sensory", "craft", "yoga", "dance", "puppet", "bilingual"
];
const LONGMONT_SEARCH_MAX_PAGES = 2;
// Searches run 6 at a time (Workers' open-connection limit) with a per-page
// timeout and an overall budget. Run one after another, ~50 page loads on
// the city's slow site took long enough that the admin "Run" request was
// cut off before the run finished or was recorded (2026-10-12).
const LONGMONT_SEARCH_CONCURRENCY = 6;
const LONGMONT_SEARCH_PAGE_TIMEOUT_MS = 10000;
const LONGMONT_SEARCH_BUDGET_MS = 45000;
// Search results run ~6 months out. Weekly runs pick up later dates as they
// come into range, so only queue the next 30 days. Results are in date
// order, so once a page is all past the window, paging stops (it adds
// nothing new), which keeps the run short.
const LONGMONT_SEARCH_HORIZON_DAYS = SCRAPE_HORIZON_DAYS;

function longmontSearchUrl(term, page) {
  const q = `?tribe-bar-search=${encodeURIComponent(term)}&tribe_eventcategory%5B0%5D=${LONGMONT_LIBRARY_CATEGORY_ID}`;
  return page === 1
    ? `https://longmontcolorado.gov/events/list/${q}`
    : `https://longmontcolorado.gov/events/list/page/${page}/${q}`;
}

// Parses one page of The Events Calendar list view (category list or
// search results -- same markup). Returns how many dated links it saw.
function scanLongmontListHtml(html, opts, seen, out, maxDate = null) {
  const noScript = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const hrefPositions = [];
  let m;
  const hrefOnlyRe = /href="(https?:\/\/longmontcolorado\.gov\/event\/[\w-]+\/(\d{4}-\d{2}-\d{2})\/)"/gi;
  while ((m = hrefOnlyRe.exec(noScript)) !== null) {
    const path = m[1].replace(/^https?:\/\/longmontcolorado\.gov/, "");
    hrefPositions.push({ href: path, eventDate: m[2], index: m.index });
  }
  const titles = longmontTitlesByPath(noScript);
  for (let i = 0; i < hrefPositions.length; i++) {
    if (maxDate && hrefPositions[i].eventDate > maxDate) continue;
    const start = hrefPositions[i].index;
    const end = i + 1 < hrefPositions.length ? hrefPositions[i + 1].index : start + 2500;
    // No guessing: if this event's own link has no title text, skip it.
    const knownTitle = titles.get(longmontPath(hrefPositions[i].href));
    const parsed = parseLongmontEventChunk(noScript.slice(start, end), hrefPositions[i].href, hrefPositions[i].eventDate, { ...opts, knownTitle });
    if (!parsed) continue;
    // Search results append "(11/23/2026)" or "(11/23/2026 10:30 am)" to the
    // title, which made each variant a new candidate and duplicate.
    parsed.title = stripDateSuffix(parsed.title);
    if (!parsed.title) continue;
    const dedupSig = `${parsed.title}|${parsed.event_date}|${parsed.start_time}`;
    if (seen.has(dedupSig)) continue;
    seen.add(dedupSig);
    out.push(parsed);
  }
  return hrefPositions.length;
}

// Same The Events Calendar list layout for every city category, so the
// museum (2026-10-01: 209 hand-entered events) reuses this parser.
async function fetchAndScanLongmontLibrary(opts = {}) {
  const listUrl = opts.listUrl || LONGMONT_LIBRARY_LIST_URL;
  const headers = { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)" };
  const needsReview = [];
  const seen = new Set();
  for (let page = 1; page <= LONGMONT_LIBRARY_MAX_PAGES; page++) {
    const url = page === 1 ? listUrl : `${listUrl}page/${page}/`;
    const res = await fetch(url, { headers });
    if (!res.ok) break;
    if (scanLongmontListHtml(await res.text(), opts, seen, needsReview) === 0) break;
  }

  if (opts.searchTerms && opts.searchTerms.length) {
    const maxDate = toMountainDateStr(new Date(Date.now() + LONGMONT_SEARCH_HORIZON_DAYS * 864e5));
    const deadline = Date.now() + LONGMONT_SEARCH_BUDGET_MS;
    const queue = [...opts.searchTerms];
    const searchTerm = async (term) => {
      for (let page = 1; page <= LONGMONT_SEARCH_MAX_PAGES; page++) {
        if (Date.now() > deadline) return;
        let html;
        try {
          const res = await fetch(longmontSearchUrl(term, page), { headers, signal: AbortSignal.timeout(LONGMONT_SEARCH_PAGE_TIMEOUT_MS) });
          if (!res.ok) return;
          html = await res.text();
        } catch (e) { return; }
        // Parsing is synchronous, so the shared seen/out arrays stay consistent.
        const before = needsReview.length;
        const links = scanLongmontListHtml(html, opts, seen, needsReview, maxDate);
        // Stop paging when a page is empty or adds nothing new.
        if (links === 0 || needsReview.length === before) return;
      }
    };
    const worker = async () => {
      while (queue.length && Date.now() <= deadline) await searchTerm(queue.shift());
    };
    await Promise.all(Array.from({ length: LONGMONT_SEARCH_CONCURRENCY }, worker));
  }
  return needsReview;
}

SOURCE_RUNNERS.longmont_library = async () => fetchAndScanLongmontLibrary({ searchTerms: LONGMONT_LIBRARY_KID_SEARCHES });
// Discovery Days list as one wide window ("8 am - 5 pm") but run as
// several sessions, listed lower on each event page ("9:15 am, 10:45 am,
// 1 pm; 1 hour 15 minutes per session"). Read one page per series and
// split each wide listing into its sessions (2026-11-22) -- the wide
// window kept getting flagged as a time change against the published
// per-session rows. If a page can't be read, the listing stays as it was
// and verification's wideListingCoversSession guard keeps it from
// flagging.
async function splitLongmontSessions(candidates) {
  const headers = { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)" };
  const slotsBySeries = new Map();
  const seriesOf = (c) => (String(c.source_url || "").match(/\/event\/([\w-]+)\//) || [])[1] || null;
  for (const c of candidates) {
    const series = seriesOf(c);
    if (!series || slotsBySeries.has(series) || !isWideWindow(c)) continue;
    let slots = null;
    try {
      const res = await fetch(c.source_url, { headers, signal: AbortSignal.timeout(LONGMONT_SEARCH_PAGE_TIMEOUT_MS) });
      if (res.ok) {
        const html = (await res.text()).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
        slots = parseSessionSlots(decodeHtmlEntities(stripTags(html.replace(/>/g, "> "))));
      }
    } catch (e) { slots = null; }
    slotsBySeries.set(series, slots);
  }
  return candidates.flatMap((c) => isWideWindow(c) ? expandToSessions(c, slotsBySeries.get(seriesOf(c)) || null) : [c]);
}

SOURCE_RUNNERS.longmont_museum = async () => splitLongmontSessions(await fetchAndScanLongmontLibrary({
  listUrl: "https://longmontcolorado.gov/events/category/museum/",
  category: "museum",
  defaultSource: "Longmont Museum",
  kidOnly: true
}));

// --- Museum of Boulder (WordPress The Events Calendar REST API) ---------
// Confirmed 2026-10-01: /wp-json/tribe/events/v1/events returns clean JSON
// with start/end times, permalinks and category names. Keep "For Kids and
// Families" / "Children's Program" listings; drop "Member Exclusive" ones
// (members-only, same rule as membership programming at businesses) unless
// the text says the public can drop in -- see museumKeep in tribe-sources.js.
const MUSEUM_OF_BOULDER_API = "https://museumofboulder.org/wp-json/tribe/events/v1/events";
async function fetchMuseumOfBoulder() {
  const today = toMountainDateStr(new Date());
  const end = toMountainDateStr(new Date(Date.now() + 42 * 864e5));
  const out = [];
  let url = `${MUSEUM_OF_BOULDER_API}?per_page=50&start_date=${today}&end_date=${end}`;
  for (let page = 0; url && page < 4; page++) {
    const res = await fetch(url, { headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)", "Accept": "application/json" } });
    if (!res.ok) throw new Error(`Museum of Boulder events API returned ${res.status}`);
    const data = await res.json();
    for (const e of data.events || []) {
      const cats = (e.categories || []).map((c) => String(c.name || ""));
      if (!museumKeep(e)) continue;
      if (e.all_day) continue; // no real time to show
      const title = decodeHtmlEntities(String(e.title || "")).trim();
      const [date, startClock] = String(e.start_date || "").split(" ");
      const endClock = String(e.end_date || "").split(" ")[1] || "";
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !startClock) continue;
      const start = startClock.slice(0, 5), endT = endClock.slice(0, 5);
      const fmt = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`; };
      const ages = ageFromLongmontTitle(title);
      const free = cats.some((c) => /free/i.test(c)) || /\bfree\b/i.test(String(e.cost || ""));
      const desc = museumNote(e);
      out.push({
        title,
        source: "Museum of Boulder",
        city: "Boulder",
        category: "museum",
        cost: free ? "free" : "paid",
        age_min: ages.age_min === 0 && ages.age_max === 18 ? 0 : ages.age_min,
        age_max: ages.age_min === 0 && ages.age_max === 18 ? 12 : ages.age_max,
        day_of_week: DAY_NAMES[new Date(`${date}T12:00:00Z`).getUTCDay()],
        start_time: start,
        display_time: endT ? `${fmt(start)} – ${fmt(endT)}` : fmt(start),
        recurrence: "dated",
        event_date: date,
        note: desc ? truncateAtBoundary(desc, 250) : null,
        source_url: e.url || "https://museumofboulder.org/events/"
      });
    }
    url = data.next_rest_url || null;
  }
  return out;
}
SOURCE_RUNNERS.museum_of_boulder = async () => fetchMuseumOfBoulder();

// --- Boulder County Parks & Open Space (bouldercounty.gov, same tribe API) --
// Replaces the manual Discover/Offero source (id 27): the county site lists
// the same programs with clean JSON. Filtering and row shape live in
// tribe-sources.js (mapBcParksEvent) so they are unit-tested.
async function fetchBoulderCountyParks() {
  const today = toMountainDateStr(new Date());
  const end = toMountainDateStr(new Date(Date.now() + 60 * 864e5));
  const out = [];
  let seen = 0;
  // Build each page URL ourselves: the API's next_rest_url drops the
  // categories filter (seen 2026-11-22), which would page through every
  // county event instead of the parks ones.
  const base = `${BC_PARKS_API}?per_page=50&categories=parks-open-space&start_date=${today}&end_date=${end}`;
  let totalPages = 1;
  for (let page = 1; page <= totalPages && page <= 6; page++) {
    const res = await fetch(`${base}&page=${page}`, { headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)", "Accept": "application/json" } });
    if (!res.ok) throw new Error(`Boulder County events API returned ${res.status}`);
    const data = await res.json();
    totalPages = Number(data.total_pages) || 1;
    for (const e of data.events || []) {
      seen++;
      const row = mapBcParksEvent(e);
      if (row) out.push({ ...row, note: truncateAtBoundary(row.note, 280) });
    }
  }
  if (!seen) throw zeroFoundError("Boulder County Parks & Open Space", "no events in the parks category");
  return out;
}
SOURCE_RUNNERS.bouldercounty_parks = async () => fetchBoulderCountyParks();

// --- Downtown Longmont (LDDA calendar) --------------------------------------
// See src/downtown-longmont.js for the page shapes and filters. Family
// candidates are picked from the calendar cards, then each distinct title's
// event page is read once (Details text = description, ages, cost). The site
// rate-limits bursts, so pages are fetched two at a time.
const DL_HEADERS = { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)", "Accept": "text/html" };
const DL_MAX_DETAILS = 30; // well inside the 50-subrequest Free-plan budget
async function fetchDowntownLongmont() {
  const today = toMountainDateStr(new Date());
  const res = await fetch(DL_CALENDAR_URL, { headers: DL_HEADERS, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Downtown Longmont calendar returned ${res.status}`);
  const html = await res.text();
  const cards = parseDlCards(html, today).filter((c) => c.date >= today);
  if (cards.length === 0) throw zeroFoundError("Downtown Longmont calendar", stripTags(html).replace(/\s+/g, " ").slice(0, 900));
  const candidates = cards.filter(dlCandidate);
  // One page per distinct title: repeats ("Aladdin Jr." x5) share a Details text.
  const byTitle = new Map();
  for (const c of candidates) {
    const k = dlCleanTitle(c.title, c.venue).toLowerCase();
    if (!byTitle.has(k) && byTitle.size < DL_MAX_DETAILS) byTitle.set(k, c.url);
  }
  const details = new Map();
  const entries = [...byTitle.entries()];
  let failed = 0;
  for (let i = 0; i < entries.length; i += 2) {
    await Promise.all(entries.slice(i, i + 2).map(async ([k, url]) => {
      try {
        const r = await fetch(url, { headers: DL_HEADERS, signal: AbortSignal.timeout(10000) });
        if (!r.ok) { failed++; return; }
        details.set(k, parseDlDetail(await r.text()));
      } catch (e) { failed++; }
    }));
  }
  if (entries.length > 0 && failed === entries.length) {
    throw new Error(`Downtown Longmont: ${entries.length} family candidates found but none of their event pages loaded.`);
  }
  const out = [];
  const drops = {};
  for (const c of candidates) {
    const d = details.get(dlCleanTitle(c.title, c.venue).toLowerCase());
    const row = mapDlEvent(c, d);
    if (row.drop) { drops[row.drop] = (drops[row.drop] || 0) + 1; continue; }
    row.note = truncateAtBoundary(row.note, 280);
    out.push(row);
  }
  console.log(`downtown_longmont: ${cards.length} cards, ${candidates.length} candidates, ${byTitle.size} pages, kept ${out.length}, dropped ${JSON.stringify(drops)}`);
  return out;
}
SOURCE_RUNNERS.downtown_longmont = async () => fetchDowntownLongmont();

// --- FIT4MOM North Metro Denver (nmdenver.fit4mom.com/events), monthly ---
// Each event links to its Glofox booking page; the link's epoch gives the date
// (src/fit4mom.js). Only kids'/stroller events are kept. Written without a
// raw copy of the page (the shell can't reach it), so a run that finds links
// but can't read titles throws with what the page said.
async function fetchFit4momNmd() {
  const today = toMountainDateStr(new Date());
  const res = await fetch(FIT4MOM_URL, { headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)", "Accept": "text/html" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`FIT4MOM events page returned ${res.status}`);
  const html = await responseText(res);
  const sample = stripTags(html).replace(/\s+/g, " ").slice(0, 900);
  const blocks = parseFit4momBlocks(html);
  if (blocks.length === 0) throw zeroFoundError("FIT4MOM North Metro Denver (no Glofox booking links)", sample);
  const out = [];
  const drops = {};
  for (const b of blocks) {
    const row = mapFit4momEvent(b, today);
    if (row.drop) { drops[row.drop] = (drops[row.drop] || 0) + 1; continue; }
    out.push(row);
  }
  console.log(`fit4mom_nmd: ${blocks.length} links, kept ${out.length}, dropped ${JSON.stringify(drops)}`);
  if (out.length === 0 && (drops.structure || 0) + (drops.location || 0) + (drops.time || 0) >= blocks.length / 2) {
    throw zeroFoundError(`FIT4MOM North Metro Denver (${blocks.length} links, drops ${JSON.stringify(drops)})`, sample);
  }
  return out;
}
SOURCE_RUNNERS.fit4mom_nmd = async () => fetchFit4momNmd();

// --- Ned to Go (Nederland community calendar, WordPress + WP Event Manager)
// Confirmed 2026-10-17: /wp-json/wp/v2/event_listing lists events (title,
// link, content) but exposes no date/time meta, so dates come from each event
// page, which renders "Oct-31-2026 (Sat) @ 10:00 AM to Oct-31-2026 (Sat) @
// 01:00 PM" plus a Location line. Most listings are bar/music nights, so only
// listings with a kid/family signal get a page fetch. A quiet month with no
// kids' events is normal here (QUIET_OK_SOURCES in pipeline.js); a feed with
// no listings at all still throws.
const NTG_SITE = "https://nedtogo.com";
const NTG_SOURCE = "Nederland — Ned to Go";
const NTG_HEADERS = { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)" };
const NTG_HORIZON_DAYS = 60;
const NTG_RECENT_DAYS = 150; // listings not edited in this long are old events
const NTG_MAX_DETAILS = 30;
const NTG_KID_RE = /\b(kids?|kiddos?|child|children|famil(y|ies)|toddlers?|bab(y|ies)|preschool\w*|story ?time|tots?|little ones?|all ages|youth|trick[- ]or[- ]treat\w*)\b/i;
const NTG_ADULT_ONLY_RE = /\b21\s*\+|\b21 and (over|up)\b|\badults? only\b/i;
const NTG_DATE_RE = /([A-Z][a-z]{2})-(\d{1,2})-(\d{4})\s*\(\w{3}\)\s*@\s*(\d{1,2}:\d{2}\s*[AP]M)(?:\s*to\s*([A-Z][a-z]{2})-(\d{1,2})-(\d{4})\s*\(\w{3}\)\s*@\s*(\d{1,2}:\d{2}\s*[AP]M))?/i;
const MONTHS_SHORT = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function ntgText(html) {
  return decodeHtmlEntities(stripTags(String(html || "").replace(/>/g, "> "))).replace(/\s+/g, " ").trim();
}

function ntgDate(mon, day, year) {
  const mi = MONTHS_SHORT.indexOf(String(mon).toLowerCase());
  return mi < 0 ? null : `${year}-${String(mi + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// "01:00 PM" -> "1:00 PM"
function ntgClock(label) {
  return String(label || "").replace(/\s+/g, " ").replace(/^0(\d)/, "$1").toUpperCase().trim();
}

function ntgCost(text) {
  if (/\$\s*\d/.test(text)) return "paid";
  return /\bfree\b/i.test(text) ? "free" : "paid";
}

async function fetchNedToGoListings() {
  const cutoff = new Date(Date.now() - NTG_RECENT_DAYS * 864e5).toISOString().slice(0, 10);
  const out = [];
  for (let page = 1; page <= 2; page++) {
    const url = `${NTG_SITE}/wp-json/wp/v2/event_listing?per_page=100&page=${page}&orderby=modified&order=desc&_fields=id,link,title,content,modified`;
    const res = await fetch(url, { headers: { ...NTG_HEADERS, Accept: "application/json" } });
    if (!res.ok) {
      if (page === 1) throw new Error(`Ned to Go events API returned ${res.status}`);
      break;
    }
    const items = await res.json();
    if (!Array.isArray(items) || items.length === 0) break;
    let older = false;
    for (const it of items) {
      if (String(it.modified || "").slice(0, 10) < cutoff) { older = true; continue; }
      out.push({
        title: decodeHtmlEntities(stripTags(it.title && it.title.rendered)).trim(),
        desc: ntgText(it.content && it.content.rendered),
        url: it.link
      });
    }
    if (older || items.length < 100) break;
  }
  return out;
}

async function fetchNedToGoDetail(listing) {
  try {
    const res = await fetch(listing.url, { headers: NTG_HEADERS, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const html = (await res.text()).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
    const text = ntgText(html);
    const m = NTG_DATE_RE.exec(text);
    if (!m) return { error: "no-date" };
    const date = ntgDate(m[1], m[2], m[3]);
    const endDate = m[5] ? ntgDate(m[5], m[6], m[7]) : null;
    const startLabel = ntgClock(m[4]);
    const endLabel = m[8] ? ntgClock(m[8]) : null;
    const startHHMM = to24HourFromLabel(startLabel);
    if (!date || !startHHMM) return { error: "no-date" };
    const loc = (text.match(/\bLocation\s+(.+?)\s+(?:Event Category|Share With Friends|Made with)\b/) || [])[1] || "";
    return {
      date,
      startHHMM,
      displayTime: endLabel && (!endDate || endDate === date) ? `${startLabel} – ${endLabel}` : startLabel,
      location: loc.slice(0, 120).trim()
    };
  } catch (e) {
    return null;
  }
}

async function fetchNedToGo() {
  const today = toMountainDateStr(new Date());
  const end = toMountainDateStr(new Date(Date.now() + NTG_HORIZON_DAYS * 864e5));
  const listings = await fetchNedToGoListings();
  if (listings.length === 0) throw zeroFoundError("Ned to Go (events API returned no recent listings)", "");
  const kid = listings
    .filter((l) => NTG_KID_RE.test(`${l.title} ${l.desc}`) && !NTG_ADULT_ONLY_RE.test(`${l.title} ${l.desc}`))
    .slice(0, NTG_MAX_DETAILS);
  const out = [];
  let noDate = 0;
  for (let i = 0; i < kid.length; i += 6) {
    const batch = kid.slice(i, i + 6);
    const details = await Promise.all(batch.map(fetchNedToGoDetail));
    details.forEach((d, j) => {
      if (!d) return;
      if (d.error) { noDate++; return; }
      if (d.date < today || d.date > end) return;
      const l = batch[j];
      const ages = ageFromLongmontTitle(l.title);
      const broad = ages.age_min === 0 && ages.age_max === 18;
      const note = [d.location ? `At ${d.location}.` : "", l.desc].filter(Boolean).join(" ");
      out.push({
        title: l.title,
        source: NTG_SOURCE,
        city: "Nederland",
        category: "community",
        cost: ntgCost(l.desc),
        age_min: broad ? 0 : ages.age_min,
        age_max: broad ? 12 : ages.age_max,
        day_of_week: dayOfWeekFor(d.date),
        start_time: d.startHHMM,
        display_time: d.displayTime,
        recurrence: "dated",
        event_date: d.date,
        note: note ? truncateAtBoundary(note, 250) : null,
        source_url: l.url
      });
    });
  }
  // Every kid listing fetched but none had a readable date: the page layout changed.
  if (kid.length > 0 && noDate === kid.length) {
    throw new Error(`Ned to Go: ${kid.length} kids' listings found but no "Mon-DD-YYYY (Day) @ H:MM AM" date on any event page -- the page layout may have changed.`);
  }
  return out;
}
SOURCE_RUNNERS.nedtogo = async () => fetchNedToGo();

// --- Jackrabbit class studios (public OpeningsJson) ----------------------
// Confirmed 2026-10-01 for Mountain Kids (org 135459): a clean JSON list of
// classes with meeting days, times, ages (ISO durations), location, fee and
// season dates. Policy: businesses get drop-in events only, not enrolled
// programs -- so keep $0 classes (their free drop-ins, e.g. Twinkle Stars)
// and anything named "drop-in"/"open gym"/"open play". Weekly listings with
// season_start/season_end from the class dates. Reusable for any studio on
// Jackrabbit: add an entry to JACKRABBIT_STUDIOS and a runner line.
const JACKRABBIT_STUDIOS = {
  mountain_kids: {
    orgId: 135459,
    source: "Mountain Kids",
    cities: { Louisville: "Louisville", Erie: "Erie" },
    url: "https://mountainkidslouisville.com/"
  }
};
const JR_DAYS = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };
function jrYears(iso) {
  const m = String(iso || "").match(/P(\d+)Y(\d+)M/);
  return m ? Math.round((Number(m[1]) + Number(m[2]) / 12) * 10) / 10 : null;
}
async function fetchJackrabbitStudio(key) {
  const cfg = JACKRABBIT_STUDIOS[key];
  const res = await fetch(`https://app.jackrabbitclass.com/jr3.0/Openings/OpeningsJson?OrgID=${cfg.orgId}`, {
    headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)", "Accept": "application/json" }
  });
  if (!res.ok) throw new Error(`Jackrabbit openings for ${cfg.source} returned ${res.status}`);
  const data = await res.json();
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) throw new Error(`Jackrabbit openings for ${cfg.source} returned no classes`);
  const today = toMountainDateStr(new Date());
  const fmt = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`; };
  const out = [];
  for (const r of rows) {
    const fee = Number(r.tuition && r.tuition.fee);
    const dropIn = /drop[- ]?in|open (gym|play)/i.test(r.name || "");
    if (!(fee === 0 || dropIn)) continue;
    if (r.end_date && r.end_date < today) continue;
    if (!/^\d{2}:\d{2}$/.test(r.start_time || "")) continue;
    const city = cfg.cities[r.location_name] || cfg.cities[Object.keys(cfg.cities)[0]];
    const title = jrCleanTitle(r.name);
    const ageMin = jrYears(r.min_age), ageMax = jrYears(r.max_age);
    // $0 tuition can still carry a fee in the class text ("$50 membership
    // fee per semester"), so the text decides free vs paid too.
    const desc = cleanEventDescription(r.description, { title: r.name });
    const paid = fee !== 0 || mentionsFee(desc);
    const note = desc ? truncateAtBoundary(desc, 250) : "";
    for (const [k, on] of Object.entries(r.meeting_days || {})) {
      if (!on || !JR_DAYS[k]) continue;
      out.push({
        title,
        source: `${cfg.source} ${r.location_name || city}`, // matches the manual rows ("Mountain Kids Erie")
        city,
        category: "rec",
        cost: paid ? "paid" : "free",
        age_min: ageMin ?? 0,
        age_max: ageMax ?? 5,
        day_of_week: JR_DAYS[k],
        start_time: r.start_time,
        display_time: r.end_time ? `${fmt(r.start_time)} – ${fmt(r.end_time)}` : fmt(r.start_time),
        recurrence: "weekly",
        season_start: r.start_date ? r.start_date.slice(5) : null,
        season_end: r.end_date ? r.end_date.slice(5) : null,
        note: note || (paid ? null : "Free drop-in."),
        source_url: cfg.url
      });
    }
  }
  return out;
}
SOURCE_RUNNERS.mountain_kids = async () => fetchJackrabbitStudio("mountain_kids");

// --- Anythink Thornton Community Center (Communico v2 XML export feed) --
// Source: https://api.communico.co/v2/anythinklibraries/events/export.xml
//   ?locations=Anythink+Thornton+Community+Center
//
// Genuinely more reliable than most other scrapers here: this is a real,
// documented XML export (not scraped HTML), and it already gives weekday,
// start/end time, and location as clean separate fields -- no chunk-
// boundary guessing, no regex against raw markup. Verified against real
// sample output before writing this (a live "Chair Yoga with Bo for
// Seniors" entry), not just the generic docs example.
//
// One real data-quality gotcha found in that same sample: the structured
// StartTime/EndTime fields for a specific date CAN disagree with what the
// event's own LongDescription prose says for that date (an 8:00-8:30am
// entry whose description text said "10-10:30 a.m." for that exact date).
// Trusting the structured fields as the source of truth here rather than
// trying to parse prose overrides -- too fragile, and the structured
// fields are what a human would see first anyway. Flagged with
// confidence='review' like every other scraper, so this is caught by a
// human either way, not silently trusted.
// Anythink branches physically in Thornton (incl. the Studio spaces and the
// City of Thornton's Nature Library). Everything else in the feed is
// another city or virtual.
const ANYTHINK_THORNTON_BRANCH_RE = /thornton community center|huron street|wright farms|nature library/i;
const ANYTHINK_THORNTON_URL = "https://api.communico.co/v2/anythinklibraries/events/export.xml?locations=Anythink+Thornton+Community+Center";
// Ages tags that mean "not for kids" on their own -- an event tagged
// ONLY with these (no kid/family tag alongside) gets skipped. Matches the
// denylist-over-allowlist approach used for other sources with no
// structured age field; this one DOES have a structured field, so this is
// simpler and more reliable than most.
const ANYTHINK_ADULT_ONLY_AGES = new Set(["adults", "seniors"]);
const ANYTHINK_YOUNG_KID_AGES = new Set(["babies", "toddlers", "children", "elementary", "families"]);
const ANYTHINK_AGE_RANGES = {
  babies: [0, 1], toddlers: [1, 3], children: [3, 10], elementary: [5, 11],
  tweens: [9, 13], teens: [13, 18], families: [0, 18]
};

function parseAnythinkAges(agesRaw) {
  const tags = agesRaw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (tags.length === 0) return null; // no age info at all -- can't safely classify, skip
  // Needs at least one young-kid tag. Teens/tweens alone used to count, so
  // "Teens, Adults" hobby classes (sewing, Cricut, crochet, D&D, birding,
  // Master Gardener...) got through -- ~60 rejections by Oct 2026.
  const hasKidTag = tags.some((t) => ANYTHINK_YOUNG_KID_AGES.has(t));
  if (!hasKidTag) return null; // adults/seniors/teens only -- not for this app
  // "families" is a modifier ("appropriate to attend together"), not a
  // real age constraint -- a real bug caught in testing: "Toddlers,
  // Families" was collapsing to a blanket 0-18 because Families' own
  // 0-18 range swamped Toddlers' much more specific 1-3 in a plain
  // min/max merge. Only fall back to it if nothing more specific exists.
  const specificTags = tags.filter((t) => t !== "families" && ANYTHINK_AGE_RANGES[t]);
  const tagsToUse = specificTags.length > 0 ? specificTags : tags;
  let min = 18, max = 0;
  for (const t of tagsToUse) {
    const range = ANYTHINK_AGE_RANGES[t];
    if (!range) continue;
    min = Math.min(min, range[0]);
    max = Math.max(max, range[1]);
  }
  if (max === 0) return { age_min: 0, age_max: 18 }; // had a kid-relevant tag but not one we mapped -- default broad
  return { age_min: min, age_max: max };
}

// The feed's <Date> field is like "Aug 21" with no year. Infer the year:
// if that month/day has already passed this year (more than ~2 months
// ago, to tolerate the feed listing a few recent-past events), assume
// it's next year -- handles the Dec/Jan rollover without needing the feed
// to ever say a plain year.
function resolveAnythinkYear(monthDayStr, now) {
  const thisYear = now.getFullYear();
  const guess = new Date(`${monthDayStr} ${thisYear} 12:00:00`);
  if (isNaN(guess.getTime())) return null;
  const daysDiff = (guess - now) / 86400000;
  if (daysDiff < -60) return thisYear + 1;
  return thisYear;
}

// Communico rows carry both a <Date> ("Oct 8") and a <Weekday> ("Thursday").
// Some Boulder rows were stored a day early (2026-10-02..05: "Nature
// Storytime" Thursday dated Oct 7, "Storytime at Meadows" Monday dated
// Oct 4) while the weekday matched the library's real calendar. Build the
// date from DateString/Date, then make sure it lands on the stated weekday,
// snapping to the nearest matching day (within 3) if it doesn't.
const COMMUNICO_WEEKDAY_INDEX = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
function communicoEventDate(fieldFn, now) {
  const weekday = String(fieldFn("Weekday") || "").trim();
  const fromString = String(fieldFn("DateString") || "").replace(/^[A-Za-z]+,\s*/, "").trim();
  const monthDay = fromString || String(fieldFn("Date") || "").trim();
  if (!monthDay) return null;
  const year = resolveAnythinkYear(monthDay, now);
  if (!year) return null;
  const base = new Date(`${monthDay} ${year} 12:00:00 UTC`);
  if (isNaN(base.getTime())) return null;
  const want = COMMUNICO_WEEKDAY_INDEX[weekday.toLowerCase()];
  let d = base, snapped = false;
  if (want !== undefined && base.getUTCDay() !== want) {
    for (const off of [-1, 1, -2, 2, -3, 3]) {
      const c = new Date(base.getTime() + off * 864e5);
      if (c.getUTCDay() === want) { d = c; snapped = true; break; }
    }
  }
  return { date: d.toISOString().slice(0, 10), weekday, snapped };
}

function to24HourAnythink(label) {
  const m = label.trim().match(/(\d{1,2}):(\d{2})\s*([ap])m/i);
  if (!m) return null;
  let [, h, min, ap] = m;
  h = +h;
  if (ap.toLowerCase() === "p" && h !== 12) h += 12;
  if (ap.toLowerCase() === "a" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${min}`;
}

async function fetchAndScanAnythinkThornton() {
  const res = await fetch(ANYTHINK_THORNTON_URL, {
    headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)" }
  });
  if (!res.ok) throw new Error(`Anythink Thornton feed returned ${res.status}`);
  const xml = await res.text();
  const now = new Date();
  // The export runs months ahead (it queued events through March 2027), so
  // keep only the shared one-month window, like JCPL and Longmont.
  const win = scrapeWindow(now);

  const candidates = [];
  const eventBlockRe = /<event>([\s\S]*?)<\/event>/g;
  const seen = new Set();
  let m;
  while ((m = eventBlockRe.exec(xml)) !== null) {
    const block = m[1];
    const field = (tag) => {
      const fm = block.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
      return fm ? decodeHtmlEntities(fm[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, "$1")).trim() : "";
    };

    const agesRaw = field("Ages");
    const ages = parseAnythinkAges(agesRaw);
    if (!ages) continue; // adults/seniors-only or unparseable -- skip, not for this app

    const title = field("Title");
    if (!title) continue;
    const monthDay = field("Date"); // e.g. "Aug 21"
    const weekday = field("Weekday");
    const startLabel = field("StartTime");
    const endLabel = field("EndTime");
    const location = field("Location");
    // The export's ?locations= filter is ignored server-side (confirmed
    // 2026-09: feed returned Bennett, Brighton, Commerce City, Perl Mack,
    // the virtual "Anythink World", etc.), so filter here instead.
    if (!ANYTHINK_THORNTON_BRANCH_RE.test(location)) continue;
    const shortDesc = field("ShortDescription");
    const startTime = to24HourAnythink(startLabel);
    if (!startTime || !monthDay || !weekday) continue; // can't build a usable event without these

    const resolved = communicoEventDate(field, now);
    if (!resolved) continue;
    const eventDate = resolved.date;
    if (!inScrapeWindow(eventDate, win)) continue; // past, or more than a month out

    const dedupSig = `${title}|${eventDate}|${startTime}|${location}`;
    if (seen.has(dedupSig)) continue;
    seen.add(dedupSig);

    candidates.push({
      title,
      source: /^anythink/i.test(location) ? location : `Anythink ${location || "Thornton Community Center"}`,
      city: "Thornton",
      category: "library",
      cost: "free",
      age_min: ages.age_min,
      age_max: ages.age_max,
      day_of_week: weekday,
      start_time: startTime,
      display_time: endLabel ? `${startLabel} - ${endLabel}` : startLabel,
      recurrence: "dated",
      event_date: eventDate,
      note: shortDesc ? shortDesc.slice(0, 350) : null,
      source_url: "https://events.anythinklibraries.org/events?l=Anythink+Thornton+Community+Center"
    });
  }
  return candidates;
}

SOURCE_RUNNERS.anythink_thornton = async () => fetchAndScanAnythinkThornton();

// --- My Nature Lab (Louisville), src/my-nature-lab.js ---
// Reads https://www.mynaturelab.org/special-events weekly (weekly-c). Queues dated
// special events (next 90 days) and, at most, one review item when the site's Story Time
// state (paused banner, days, time) disagrees with the two standing weekly Story Time rows
// (events with source_id = this source). Rebuilt 2026-12: the source had been disabled
// since 2026-10-01, and a disabled source's Run button showed "HTTP 200".
const MNL_HORIZON_DAYS = 90;

function stripHtmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

SOURCE_RUNNERS.my_nature_lab = async (env, source) => {
  const { text } = await fetchTextWithFallback(env, MNL_URL, {}, "My Nature Lab");
  const today = toMountainDateStr(new Date());
  const { storyTime, events } = parseMyNatureLab(text, { today, horizonDays: MNL_HORIZON_DAYS });
  // A page that no longer looks like the events page is a broken scraper, not a quiet month.
  if (!events.length && !storyTime.paused && !storyTime.days) {
    throw zeroFoundError("My Nature Lab", stripHtmlToText(text).slice(0, 900));
  }
  const { results: rows } = await env.DB.prepare(
    `SELECT title, day_of_week, start_time, excluded_ranges FROM events WHERE source_id = ? AND recurrence = 'weekly'`
  ).bind(source.id).all();
  return [...events, ...storyTimeFlags(storyTime, rows, { today })];
};

// --- Louisville Public Library (+ its Superior outreach storytime) ---
// Events live on events.louisvilleco.gov/cultural. Every event links to
// /cultural/detail/YYYY-MM-DD-HHMM-Slug, so date + start time come from
// the URL itself rather than fragile page text. Two pages are read and
// merged: the kids & families results page (broadest, but it blocks some
// bots -- if it 403s or renders nothing we just skip it) and the library's
// storytime page on louisvilleco.gov, which embeds the next ~2 weeks of
// storytimes server-side (confirmed 2026-09). Events mentioning Superior
// (e.g. "Family Storytime Superior Civic Space") are filed under Superior.
const LOUISVILLE_EVENT_PAGES = [
  "https://events.louisvilleco.gov/cultural/Results?&StartDate=&EndDate=undefined&Keywords=&EventFilter=&Age=Kids%20and%20Families&Age=Kids%20and%20Families",
  "https://www.louisvilleco.gov/library/kids-teens-adults/kids/storytime/"
];
const LOUISVILLE_DETAIL_RE = /href="((?:https?:\/\/events\.louisvilleco\.gov)?\/cultural\/detail\/(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-([^"?#]+))"[^>]*>([\s\S]*?)<\/a>/gi;
function ageFromLouisvilleTitle(title) {
  const t = title.toLowerCase();
  if (/\bbaby\b/.test(t)) return { age_min: 0, age_max: 1.5 };
  if (/\btoddler\b/.test(t)) return { age_min: 1.5, age_max: 3 };
  if (/storytime|story time|preschool/.test(t)) return { age_min: 0, age_max: 5 };
  if (/\bteen/.test(t)) return { age_min: 12, age_max: 18 };
  return { age_min: 0, age_max: 12 };
}
function parseLouisvilleEventsHtml(html) {
  const noScript = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const hits = [];
  let m;
  LOUISVILLE_DETAIL_RE.lastIndex = 0;
  while ((m = LOUISVILLE_DETAIL_RE.exec(noScript)) !== null) {
    hits.push({ index: m.index, end: LOUISVILLE_DETAIL_RE.lastIndex, href: m[1], date: m[2], hh: m[3], mm: m[4], slug: m[5], inner: m[6] });
  }
  const out = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const title = decodeHtmlEntities(stripTags(h.inner)).trim() || decodeURIComponent(h.slug).replace(/-/g, " ");
    if (!title) continue;
    const tail = decodeHtmlEntities(stripTags(noScript.slice(h.end, i + 1 < hits.length ? hits[i + 1].index : h.end + 1500).replace(/<[^>]*$/, "")));
    const range = tail.match(/(\d{1,2}:\d{2}\s*[AP]M)\s*[-\u2013]\s*(\d{1,2}:\d{2}\s*[AP]M)/i);
    const startTime = `${h.hh}:${h.mm}`;
    const startLabel = (/* @__PURE__ */ new Date(`2000-01-01T${startTime}:00`)).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    let desc = range ? tail.slice(tail.indexOf(range[0]) + range[0].length).trim() : "";
    const isSuperior = /superior/i.test(`${title} ${h.slug} ${desc.slice(0, 200)}`);
    const { age_min, age_max } = ageFromLouisvilleTitle(title);
    const url = h.href.startsWith("http") ? h.href : `https://events.louisvilleco.gov${h.href}`;
    out.push({
      title,
      source: isSuperior ? "Louisville Public Library \u2014 Superior Civic Space" : "Louisville Public Library",
      city: isSuperior ? "Superior" : "Louisville",
      category: "library",
      cost: "free",
      age_min,
      age_max,
      day_of_week: DAY_NAMES[(/* @__PURE__ */ new Date(`${h.date}T12:00:00Z`)).getUTCDay()],
      start_time: startTime,
      display_time: range ? `${range[1]} \u2013 ${range[2]}` : startLabel,
      recurrence: "dated",
      event_date: h.date,
      note: desc ? truncateAtBoundary(desc, 300) : null,
      source_url: url
    });
  }
  return out;
}
async function fetchAndScanLouisvilleLibrary() {
  const byUrl = new Map();
  const errors = [];
  for (const pageUrl of LOUISVILLE_EVENT_PAGES) {
    try {
      const res = await fetch(pageUrl, { headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)" } });
      if (!res.ok) { errors.push(`${res.status} from ${new URL(pageUrl).host}`); continue; }
      for (const ev of parseLouisvilleEventsHtml(await res.text())) byUrl.set(ev.source_url, ev);
    } catch (e) {
      errors.push(String(e));
    }
  }
  if (byUrl.size === 0 && errors.length === LOUISVILLE_EVENT_PAGES.length) {
    throw new Error(`Louisville event pages unreachable: ${errors.join("; ")}`);
  }
  const today = toMountainDateStr(new Date());
  return [...byUrl.values()].filter((ev) => ev.event_date >= today);
}
SOURCE_RUNNERS.louisville_library = async () => fetchAndScanLouisvilleLibrary();

// --- Athletic Adventures (Erie) -- iClassPro open API, drop-ins only ---
// Their portal (portal.iclasspro.com/athleticadventures) is backed by a
// public JSON API. Camps are grouped by "type"; only these types are true
// drop-ins (one date, pay per visit). Deliberately NOT included: classes,
// summer/day camps, school-day-off camps (multi-day or childcare), team.
// Confirmed 2026-09-29 against the live API. To add a type later, find its
// typeId in a portal link (camp-details/...?typeId=NN) and add it here.
const ATHLETIC_ADVENTURES_API = "https://app.iclasspro.com/api/open/v1/athleticadventures";
const ATHLETIC_ADVENTURES_LOCATION_ID = 4; // "Athletic Adventures Sports Center" (6 = aquatic center)
const ATHLETIC_ADVENTURES_DROPIN_TYPES = [
  { typeId: 61, name: "Drop-In Clinic" },
  { typeId: 79, name: "ASBC Open Gym" }
];
const ATHLETIC_ADVENTURES_SKIP_RE = /try[\s-]?out|team|camp\b|registration/i;
function cleanIClassProTitle(name) {
  // "10/10: Ages 6+: All Levels Tumbling Clinic" -> "All Levels Tumbling Clinic"
  return String(name || "").replace(/^\s*\d{1,2}\/\d{1,2}(?:\s*[-–]\s*\d{1,2}\/\d{1,2})?:\s*/, "").replace(/^\s*Ages?\s*[\d+–-]+\s*:\s*/i, "").trim();
}
// iClassPro's edge started returning 403 to Worker fetches (Oct 2026) while the
// same URL works from a browser. Send the headers the portal sends; if still
// blocked, load the JSON through Browser Run (different egress) and read the
// <pre> Chrome wraps it in.
const ICLASSPRO_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
  Origin: "https://portal.iclasspro.com",
  Referer: "https://portal.iclasspro.com/athleticadventures/"
};
// Feeds that started blocking Worker traffic (Nov 2026: Boulder Communico 451,
// JCPL BiblioCommons 403). Try a normal browser-like request first; on a block
// status, load the URL through Browser Run (different egress) and return the
// page text. Chrome wraps JSON in <pre>; XML comes back as the document source.
const BLOCK_STATUSES = new Set([401, 403, 429, 451]);
const BROWSERLIKE_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
async function fetchTextWithFallback(env, url, headers = {}, label = "feed", browserOpts = null) {
  const res = await fetch(url, { headers: { "User-Agent": BROWSERLIKE_UA, ...headers }, signal: AbortSignal.timeout(20000) });
  // Not res.text(): that turns any non-UTF-8 byte into U+FFFD (see text-decode.js).
  if (res.ok) return { text: await responseText(res), viaBrowser: false };
  if (!BLOCK_STATUSES.has(res.status)) throw new Error(`${label} returned ${res.status}`);
  let html;
  try {
    html = String(await browserRun(env, "content", { url, ...(browserOpts || {}) }) || "");
  } catch (e) {
    throw new Error(`${label} returned ${res.status}; Browser Run fallback failed: ${e.message}`);
  }
  const pre = html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
  const text = pre ? pre[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&amp;/g, "&") : html;
  if (!text.trim()) throw new Error(`${label} returned ${res.status}; Browser Run fallback came back empty`);
  return { text, viaBrowser: true };
}
async function fetchIClassProJson(env, url) {
  const res = await fetch(url, { headers: ICLASSPRO_HEADERS });
  if (res.ok) return res.json();
  if (res.status !== 403 && res.status !== 429) throw new Error(`HTTP ${res.status}`);
  let html;
  try {
    html = String(await browserRun(env, "content", { url }) || "");
  } catch (e) {
    throw new Error(`HTTP ${res.status}; Browser Run fallback failed: ${e.message}`);
  }
  const body = html.replace(/^[\s\S]*?<pre[^>]*>/i, "").replace(/<\/pre>[\s\S]*$/i, "").replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`HTTP ${res.status}; Browser Run returned non-JSON: ${body.slice(0, 200)}`);
  }
}
async function fetchAndScanAthleticAdventures(env) {
  const out = [];
  const errors = [];
  const today = toMountainDateStr(new Date());
  for (const t of ATHLETIC_ADVENTURES_DROPIN_TYPES) {
    let data;
    try {
      data = await fetchIClassProJson(env, `${ATHLETIC_ADVENTURES_API}/camps?locationId=${ATHLETIC_ADVENTURES_LOCATION_ID}&typeId=${t.typeId}`);
    } catch (e) {
      errors.push(`type ${t.typeId}: ${e.message}`);
      continue; // one blocked type shouldn't drop the others
    }
    for (const c of data.data || []) {
      if (!c.startDate || c.startDate !== c.endDate) continue; // single-day drop-ins only
      if (c.startDate < today) continue;
      if (ATHLETIC_ADVENTURES_SKIP_RE.test(c.name || "")) continue;
      const sched = (c.schedule || [])[0];
      const startTime = sched ? to24HourFromLabel(sched.startTime.replace(/\s+/g, "")) : null;
      const title = cleanIClassProTitle(c.name);
      if (!title) continue;
      out.push({
        title,
        source: "Athletic Adventures",
        city: "Erie",
        category: "rec",
        cost: "paid",
        age_min: typeof c.minAge === "number" ? c.minAge : 0,
        age_max: typeof c.maxAge === "number" ? c.maxAge : 12,
        day_of_week: DAY_NAMES[(/* @__PURE__ */ new Date(`${c.startDate}T12:00:00Z`)).getUTCDay()],
        start_time: startTime,
        display_time: sched ? `${sched.startTime} – ${sched.endTime}` : "Check listing for time",
        recurrence: "dated",
        event_date: c.startDate,
        note: `${t.name} at Athletic Adventures. Register ahead on their portal${c.openingsDisplay ? ` (${c.openingsDisplay.toLowerCase()})` : ""}.`,
        source_url: `https://portal.iclasspro.com/athleticadventures/camp-details/${c.id}?typeId=${t.typeId}`
      });
    }
  }
  if (errors.length === ATHLETIC_ADVENTURES_DROPIN_TYPES.length) throw new Error(`Athletic Adventures API failed for every type: ${errors.join("; ")}`);
  if (errors.length) console.warn(`Athletic Adventures partial: ${errors.join("; ")}`);
  return out;
}
SOURCE_RUNNERS.athletic_adventures = async (env) => fetchAndScanAthleticAdventures(env);

// --- Warrior Playground (Longmont) ---
// Their schedule is JS-rendered (Pike13 behind warriorplayground.com/schedule-page,
// no public feed: API 401, and the old /events page now lists only Challenge
// Nights), so it runs through Browser Run like the other studios: see
// WELLNESSLIVING_STUDIOS.warrior_playground below. Members-only sessions are skipped.
SOURCE_RUNNERS.warrior_playground = async (env) => runWellnessLivingStudio(env, "warrior_playground");

// ---------------------------------------------------------------------
// WellnessLiving studios (Louisville Community Yoga, and later Raising
// Parents). Their schedule widget is JS-rendered and its API requires a
// per-request signature computed by the widget's own code, so a plain
// fetch() gets nothing (confirmed 2026-09-30: ApiSignatureException).
// Instead we ask Cloudflare Browser Run to load the studio page in a real
// headless browser (so the widget signs its own requests) and extract the
// rendered workshops with the /json quick action.
//
// Auth: uses a Browser binding (env.BROWSER) if one is configured,
// otherwise the REST API with CF_ACCOUNT_ID + CF_BROWSER_TOKEN (token needs
// Account > Browser Rendering > Edit). Workers Free includes 10 browser
// minutes/day; one run is well under a minute.
//
// Everything goes to the pending-review queue (auto_publish stays 0). The
// /json action uses an AI model to read the page, so results are checked
// here (valid dates/times, family keyword filter) before they're queued.
const WELLNESSLIVING_STUDIOS = {
  louisville_community_yoga: {
    // WellnessLiving's 2026-12 redesign dropped session times from the
    // workshops list (cards show only a date range), so the list pager waited
    // for a time that never came. Read the week-view schedule instead, which
    // lists every session with its time.
    url: "https://louisvillecommunityyoga.com/schedule/",
    source: "Louisville Community Yoga",
    city: "Louisville",
    familyOnly: true, // mostly adult classes -- keep only kid/caregiver ones
    linkFallback: "https://louisvillecommunityyoga.com/workshops/",
    pageWeeks: 5,
    maxTokens: 8000,
    extractHint: "The schedule is mostly adult classes. List only sessions for babies, toddlers, kids, families, or a parent or caregiver with their child (for example Baby + Me, Toddler + Me, Mother & Baby). Keep each description under 80 characters."
  },
  raising_parents: {
    url: "https://raisingparentsco.com/calendar",
    source: "Raising Parents",
    city: "Lafayette",
    familyOnly: false, // everything they run is family programming
    linkFallback: "https://raisingparentsco.com/calendar",
    pageWeeks: 5, // the widget shows one week at a time; page through ~a month
    // 2026-12-05: five December weeks (~50 sessions) overflowed the default 4096-token reply, so
    // Claude's extraction failed and the slow per-week Cloudflare AI fallback read 0 sessions (the
    // admin Run then showed "Failed to fetch" past Cloudflare's 100 s limit). More room, and short
    // descriptions so the reply stays well under it and finishes fast.
    maxTokens: 8000,
    extractHint: "Keep each description under 80 characters."
  },
  // Little Grove (Erie play space, opened 2026-11): only its Sawyer
  // (hisawyer.com) drop-in calendar, not the website text (owner's call --
  // Sawyer has the real session names, ages and prices: "Open Play — Morning"
  // 1–7 yrs $25, "Infant Open Play — Afternoon" 0 mo–1 yrs $12, one-offs like
  // "Free Mini Play Session"). Sawyer shows start times only. Each session is
  // queued as a dated item; the review queue groups repeats.
  // The widget URL is the page itself (no iframe). Rendered at phone size,
  // where Sawyer shows its date-grouped list rather than a month grid.
  // Sawyer keeps analytics/chat connections open, so networkidle0 never
  // settled and the render ate its whole 60 s timeout; with extraction the
  // admin Run passed Cloudflare's 100 s limit ("Failed to fetch", nothing
  // logged). networkidle2 tolerates two open connections, and deadlineMs
  // makes a slow run fail with a recorded error.
  little_grove: {
    url: "https://www.hisawyer.com/little-grove-1/schedules/widget_calendar?schedule_id=drop-ins",
    source: "Little Grove",
    city: "Erie",
    familyOnly: false,
    direct: true,
    useExtractedAges: true,
    // Sawyer titles carry booking instructions ("Afternoon Art - MUST ALSO
    // BOOK OPEN PLAY"). Owner: distracting in the feed. Strip them from the
    // title and say it in the description instead.
    titleSuffixRe: /\s*[-–—:]?\s*must also book open play\s*$/i,
    titleSuffixNote: "Must also book open play.",
    // Owner, 2026-12-01: every Little Grove listing advertises the Playroute code
    // through the end of the year.
    promo: { text: "Use code PLAYROUTE for 10% off your visit (through Dec 31).", until: "2026-12-31" },
    defaultAges: [0, 7],
    viewport: { width: 430, height: 2400, deviceScaleFactor: 1 },
    gotoWait: "networkidle2",
    gotoTimeoutMs: 30000,
    settleMs: 6000,
    extractTimeoutMs: 40000,
    deadlineMs: 85000,
    horizonDays: 7, // owner: keep it short -- next week only, which also keeps extraction fast
    linkFallback: "https://www.hisawyer.com/little-grove-1/schedules/widget_calendar?schedule_id=drop-ins"
  },
  // Warrior Playground (Longmont): the owner moved the schedule onto
  // warriorplayground.com/schedule-page (2026-12-01). It's a JS widget, so render
  // it headless; if it sits in an iframe (Pike13 / LeadConnector), read that
  // frame instead. Only public drop-in sessions: Open Gym/Open Play, Parents
  // Night Out, Community Night, Challenge Night. Classes, camps, parties and
  // anything members-only (title or description) are dropped.
  warrior_playground: {
    url: "https://warriorplayground.com/schedule-page",
    source: "Warrior Playground",
    city: "Longmont",
    familyOnly: false,
    direct: true,
    frameRe: /pike13|leadconnector|msgsndr|gohighlevel/i,
    includeRe: /open\s*(gym|play)|parents?['’]?\s*night\s*out|community\s*(course\s*)?night|compunity|challenge\s*night|trunk\s*or\s*treat|late\s*start/i,
    skipRe: /members?[\s-]*only|only\s+for\s+members|members?\s+exclusive|\bmembers?\s+(open\s*(gym|play))/i, // not "free for members" (public sessions say that)
    skipMembersOnly: true,
    // The schedule page lists every class (ninja, preschool movement, strength,
    // adult fitness). Only ask for the drop-ins, which keeps the reply small.
    extractHint: "List only Open Gym / Open Play, Parents Night Out, Community Night and Challenge Night sessions (plus one-off holiday open plays); skip every recurring class, camp, team practice and party.",
    maxTokens: 8000,
    useExtractedAges: true,
    defaultAges: [3, 12],
    gotoWait: "networkidle2",
    gotoTimeoutMs: 30000,
    settleMs: 8000,
    extractTimeoutMs: 40000,
    deadlineMs: 85000,
    horizonDays: 30,
    linkFallback: "https://warriorplayground.com/schedule-page"
  }
};
// Only kid/caregiver offerings belong on Playroute; this studio's list is
// mostly adult workshops (yin, restorative, etc.).
const WL_FAMILY_RE = /\b(baby|babies|toddler|tot|kid|kids|child|children|family|families|mama|mom|parent|postpartum|prenatal|little ones?)\b/i;
const WL_SKIP_RE = /\bvirtual\b/i;

const WL_EVENT_SCHEMA = {
  type: "object",
  properties: {
    events: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          first_date: { type: "string", description: "YYYY-MM-DD of the first session" },
          last_date: { type: "string", description: "YYYY-MM-DD of the last session; same as first_date for a one-time event" },
          weekday: { type: "string", description: "Day of week the sessions run, e.g. Wednesday" },
          start_time: { type: "string", description: "24-hour HH:MM local start time" },
          end_time: { type: "string", description: "24-hour HH:MM local end time" },
          price: { type: "string", description: "Price text exactly as shown, e.g. $30 drop-in, $150 series" },
          description: { type: "string", description: "One or two sentence summary" },
          link: { type: "string", description: "Booking or details URL if shown" }
        },
        required: ["title", "first_date"]
      }
    }
  },
  required: ["events"]
};

// Workers Free allows one Browser Run request every 10 seconds (429 if
// faster). Space calls out within an isolate and retry a 429 once.
const BROWSER_RUN_GAP_MS = 11000;
let lastBrowserRunAt = 0;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

async function browserRun(env, action, body, attempt = 0) {
  const wait = lastBrowserRunAt + BROWSER_RUN_GAP_MS - Date.now();
  if (wait > 0) await sleepMs(wait);
  lastBrowserRunAt = Date.now();
  let res;
  if (env.BROWSER && typeof env.BROWSER.quickAction === "function") {
    res = await env.BROWSER.quickAction(action, body);
  } else if (env.CF_ACCOUNT_ID && env.CF_BROWSER_TOKEN) {
    res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/browser-run/${action}`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${env.CF_BROWSER_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } else {
    throw new Error("Browser Run not configured: add a BROWSER binding, or CF_ACCOUNT_ID + CF_BROWSER_TOKEN");
  }
  if (res.status === 429 && attempt === 0) {
    await sleepMs(BROWSER_RUN_GAP_MS);
    return browserRun(env, action, body, 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(`Browser Run /${action} failed: ${res.status} ${JSON.stringify(data.errors || data).slice(0, 300)}`);
  return data.result;
}

// The studio sites embed WellnessLiving in an <iframe>, and /json only reads
// the top-level document -- the first live run (2026-09-30) found 0 events
// for exactly this reason. So: list the page's iframes, and if one points at
// WellnessLiving, extract from that frame's URL directly.
async function findWellnessLivingFrame(env, pageUrl, frameRe = /wellnessliving\.com/i) {
  const result = await browserRun(env, "scrape", {
    url: pageUrl,
    gotoOptions: frameRe.source === "wellnessliving\\.com"
      ? { waitUntil: "networkidle0", timeout: 45000 }
      : { waitUntil: "networkidle2", timeout: 25000 }, // chatty widgets never reach networkidle0
    elements: [{ selector: "iframe" }]
  });
  const srcs = [];
  for (const group of Array.isArray(result) ? result : []) {
    for (const el of group.results || []) {
      const attrs = el.attributes || [];
      const src = (attrs.find((a) => a.name === "src") || {}).value;
      if (src) srcs.push(src);
    }
  }
  const wl = srcs.find((u) => frameRe.test(u));
  return { frameUrl: wl ? new URL(wl, pageUrl).toString() : null, srcs };
}

function wlAgeRange(text) {
  const t = text.toLowerCase();
  if (/postpartum|baby|babies|infant/.test(t)) return [0, 1];
  if (/toddler|tot\b/.test(t)) return [1, 5];
  if (/kid|child/.test(t)) return [3, 12];
  return [0, 12];
}

// Accepts "09:30", "9:30", "9:30 AM", "9:30am", "9 am"; returns "HH:MM" or null.
function wlParseTime(t) {
  const m = String(t || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?\s*m?\.?$/i);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] || 0); const ap = (m[3] || "").toLowerCase();
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function wlFmtTime(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${ap}`;
}

// Each run costs two Browser Run calls; verification re-runs the same
// runner right after ingest. Reuse a result from the last 10 minutes in
// this isolate instead of hitting the rate limit again.
const wlResultCache = new Map();
async function runWellnessLivingStudio(env, key) {
  const hit = wlResultCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.events;
  const cfg = WELLNESSLIVING_STUDIOS[key];
  const stage = { name: "starting", at: Date.now() };
  const work = scrapeWellnessLivingStudio(env, key, stage);
  let timer;
  const events = !cfg.deadlineMs ? await work : await Promise.race([
    work,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(
      `Timed out after ${Math.round(cfg.deadlineMs / 1000)} s while ${stage.name} (${Math.round((Date.now() - stage.at) / 1000)} s in that step) at ${cfg.url}`)), cfg.deadlineMs); })
  ]).finally(() => clearTimeout(timer));
  wlResultCache.set(key, { at: Date.now(), events });
  return events;
}

// In-page script for WellnessLiving's week view. Runs after load (via
// addScriptTag): finds the "Mon D, YYYY - Mon D, YYYY" week heading, captures
// the page text, clicks the control that advances the week, waits for the
// heading to change, and repeats. It then replaces the page with the captured
// weeks plus a #pr-weeks-done marker that waitForSelector waits on. If it
// can't find the heading or a "next" control it says so on a "PAGER:" line
// (with a snippet of the nearby controls) so the run's error explains why.
// Kept as a plain string, not a function: the bundler's keepNames helpers
// would not exist inside the page.
function wlWeekPagerScript(weeks) {
  return `(async function () {
  var WEEKS = ${Number(weeks) || 1};
  var RANGE = ${WL_WEEK_RANGE};
  var NEXT = /next|forward|right|\\u203a|\\u00bb|\\u2192|chevron-r|arrow-r/i;
  var PREV = /prev|back|left|\\u2039|\\u00ab|\\u2190|chevron-l|arrow-l/i;
  var deadline = Date.now() + 48000;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var weeksOut = [], notes = [];
  function heading() {
    var best = null;
    var els = document.querySelectorAll("body *");
    for (var i = 0; i < els.length; i++) {
      var t = (els[i].textContent || "").trim();
      if (t.length < 70 && RANGE.test(t) && (!best || t.length <= (best.textContent || "").trim().length)) best = els[i];
    }
    return best;
  }
  function label(el) {
    return [el.tagName.toLowerCase(), el.getAttribute("aria-label"), el.getAttribute("title"), el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className, el.id, (el.textContent || "").trim().slice(0, 12)].join(" ");
  }
  function nextControl(h) {
    var scope = h, seen = [];
    for (var up = 0; up < 5 && scope; up++, scope = scope.parentElement) {
      var cands = scope.querySelectorAll("button, a, [role=button], [onclick], [class*=next], [class*=arrow], [class*=right], i, svg, span");
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        if (c === h || c.contains(h) || h.contains(c)) continue;
        var l = label(c);
        if (seen.length < 8) seen.push(l.replace(/\\s+/g, " ").slice(0, 60));
        if (NEXT.test(l) && !PREV.test(l)) return { el: c };
      }
      var hr = h.getBoundingClientRect();
      for (var j = 0; j < cands.length; j++) {
        var d = cands[j];
        if (d === h || d.contains(h) || h.contains(d)) continue;
        var r = d.getBoundingClientRect();
        if (r.width > 0 && r.width < 80 && r.left >= hr.right - 2 && Math.abs((r.top + r.bottom) / 2 - (hr.top + hr.bottom) / 2) < 40 && !PREV.test(label(d))) return { el: d, guessed: true };
      }
    }
    return { el: null, seen: seen };
  }
  function click(el) {
    var target = el.closest ? (el.closest("button, a, [role=button]") || el) : el;
    ["mousedown", "mouseup", "click"].forEach(function (type) {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    });
  }
  try {
    var h = null;
    while (!(h = heading()) && Date.now() < deadline) await sleep(500);
    if (!h) notes.push("no week heading found");
    for (var w = 0; w < WEEKS && Date.now() < deadline; w++) {
      await sleep(1500);
      h = heading();
      var rangeText = h ? (h.textContent || "").trim() : "unknown";
      weeksOut.push("=== WEEK " + (w + 1) + ": " + rangeText + " ===\\n" + document.body.innerText);
      if (w === WEEKS - 1 || !h) break;
      var nc = nextControl(h);
      if (!nc.el) { notes.push("no next-week control near heading; saw: " + nc.seen.join(" | ")); break; }
      if (nc.guessed && notes.indexOf("next control guessed by position") < 0) notes.push("next control guessed by position");
      click(nc.el);
      var changed = false;
      while (Date.now() < deadline) {
        await sleep(400);
        var h2 = heading();
        if (h2 && (h2.textContent || "").trim() !== rangeText) { changed = true; break; }
      }
      if (!changed) { notes.push("week did not change after click (" + label(nc.el).slice(0, 60) + ")"); break; }
    }
  } catch (e) {
    notes.push("error: " + e);
  } finally {
    var pre = document.createElement("pre");
    pre.textContent = "PAGER: captured " + weeksOut.length + " of " + WEEKS + " weeks" + (notes.length ? "; " + notes.join("; ") : "") + "\\n\\n" + weeksOut.join("\\n\\n");
    var done = document.createElement("div");
    done.id = "pr-weeks-done";
    done.textContent = "done";
    document.body.innerHTML = "";
    document.body.appendChild(pre);
    document.body.appendChild(done);
  }
})();`;
}

// Extraction model for the rendered widget text. Sonnet is plenty for
// reading a schedule; it gets today's date so it can resolve WellnessLiving's
// year-less headings ("Mon, Sep 28").
const WL_EXTRACT_MODEL = "claude-sonnet-5-5";
// "YYYY-MM-DD" + n days, in plain calendar math (no time zone drift).
function addDaysStr(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const WL_TIME_RE = /\b\d{1,2}:\d{2}\s*[ap]\.?m\b/i;

// Sessions come back as a tool call, so the API hands us parsed JSON and a stray
// quote in a session description can't break it (2026-12-01: Warrior Playground's
// free-text reply failed JSON.parse at "Expected ',' or ']'", same bug the
// newsletter agent hit on Nov 5). tool_choice stays "auto" plus an instruction:
// Sonnet 5.5 returns 400 for a forced tool choice. Text parsing is the fallback.
const WL_SUBMIT_TOOL = {
  name: "submit_sessions",
  description: "Submit every session extracted from the schedule.",
  input_schema: {
    type: "object",
    properties: {
      events: {
        type: "array",
        items: {
          type: "object",
          properties: {
            ...WL_EVENT_SCHEMA.properties.events.items.properties,
            age_min: { type: "number", description: "Youngest age in whole years, only if an age range is shown" },
            age_max: { type: "number", description: "Oldest age in whole years, only if an age range is shown" }
          },
          required: ["title", "first_date"]
        }
      }
    },
    required: ["events"]
  }
};
async function wlExtractWithClaude(env, cfg, markdown, today) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: AbortSignal.timeout(cfg.extractTimeoutMs || 90000),
    headers: { "Content-Type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: WL_EXTRACT_MODEL,
      max_tokens: cfg.maxTokens || (cfg.pageList > 1 ? 12000 : 4096), // a 7-page list holds ~35 cards
      system: `You extract class and event sessions from a booking widget's rendered text. Submit them by calling the ${WL_SUBMIT_TOOL.name} tool exactly once. Do not reply with prose.`,
      tools: [WL_SUBMIT_TOOL], tool_choice: { type: "auto" },
      messages: [{ role: "user", content:
`Today is ${today} (US Mountain Time). Below is the rendered schedule for ${cfg.source} in ${cfg.city}, Colorado.

List every upcoming session shown in the schedule itself (not filter lists or menus)${cfg.horizonDays ? `, dated from ${today} through ${addDaysStr(today, cfg.horizonDays - 1)} only` : ""}. The text may contain several \"=== WEEK n: <date range> ===\" sections, one per week of the calendar; use each section's date range to resolve that section's day headings to full dates, and list a session once even if it appears in two sections. It may instead contain \"=== PAGE n of m ===\" sections, one per page of an event list; read every page, and use the dates printed on each card. Where a day heading omits the year, resolve it to the next occurrence on or after today. Use only times actually shown. Set last_date equal to first_date unless that specific listing explicitly says it repeats through a later date.

Return {"events":[{"title","first_date":"YYYY-MM-DD","last_date":"YYYY-MM-DD","weekday","start_time":"HH:MM 24h","end_time":"HH:MM 24h","price","age_min","age_max","description","link"}]}. Copy titles exactly as shown. age_min/age_max are whole years from an age range shown on the session (e.g. "0 mo – 1 yrs" = 0 and 1, "1 – 7 yrs" = 1 and 7); leave them out if none is shown. Copy price text exactly (e.g. "$12/class", "Free"). Skip sessions marked Closed only if their time has already passed today. Return {"events":[]} if no sessions are shown.${cfg.extractHint ? ` ${cfg.extractHint}` : ""}${cfg.skipMembersOnly ? " Leave out any session marked members only, for members, or member exclusive; list public sessions that members can also attend. If a session names a separate non-member price, put that in price." : ""}

---
${markdown.slice(0, 120000)}` }]
    })
  });
  if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const call = (data.content || []).find((c) => c.type === "tool_use" && c.name === WL_SUBMIT_TOOL.name);
  if (call && call.input && Array.isArray(call.input.events)) return call.input.events;
  if (data.stop_reason === "max_tokens") throw new Error(`model reply hit max_tokens (${cfg.maxTokens || 4096}) before finishing; raise maxTokens or narrow extractHint`);
  const text = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`Couldn't parse events from model reply: ${text.slice(0, 200)}`);
  const parsed = JSON.parse(m[0]);
  return Array.isArray(parsed.events) ? parsed.events : [];
}

// What the browser actually rendered, condensed for an error message.
function wlSnippet(markdown) {
  return String(markdown || "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim().slice(0, 280) || "(empty page)";
}

// Fallback extractor (Cloudflare's model). A single call over five weeks of
// widget text returned one session with no time (2026-10-02), so read one
// week at a time: smaller input, one date range per call. Uses the Workers AI
// binding when present (no Browser Run rate limit); otherwise /json per week.
const WL_FALLBACK_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
async function wlExtractWithCloudflareAI(env, markdown, today) {
  const prompt = (section) => `Today is ${today}. Below is ONE week or page of a family studio's class schedule (US Mountain Time). ` +
    `List every session in the schedule itself, ignoring filter lists and menus. Each session shows a start and end time next to its name: copy them as 24-hour HH:MM. ` +
    `Use the week's date range to turn each day heading into a full YYYY-MM-DD date. Set last_date equal to first_date.\n\n${section.slice(0, 14000)}`;
  const all = [];
  for (const section of wlSections(markdown)) {
    let events = [];
    if (env.AI && typeof env.AI.run === "function") {
      const res = await env.AI.run(WL_FALLBACK_MODEL, {
        messages: [
          { role: "system", content: "You extract schedule sessions into JSON. Never invent dates or times." },
          { role: "user", content: prompt(section) }
        ],
        response_format: { type: "json_schema", json_schema: WL_EVENT_SCHEMA },
        max_tokens: 3000
      });
      let body = res && res.response;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
      events = body && Array.isArray(body.events) ? body.events : [];
    } else {
      const result = await browserRun(env, "json", {
        html: `<pre>${section.slice(0, 14000).replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`,
        prompt: prompt(""),
        response_format: { type: "json_schema", json_schema: WL_EVENT_SCHEMA }
      });
      events = result && Array.isArray(result.events) ? result.events : [];
    }
    all.push(...events);
  }
  // Same session seen in two week captures -> keep one.
  const seen = new Set();
  return all.filter((e) => {
    const k = `${String(e.title || "").toLowerCase()}|${e.first_date}|${e.start_time}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function scrapeWellnessLivingStudio(env, key, stage = {}) {
  const cfg = WELLNESSLIVING_STUDIOS[key];
  const step = (name) => { stage.name = name; stage.at = Date.now(); };
  if (!env) throw new Error("env required for Browser Run");
  // `direct` pages render themselves; `frameRe` studios still look for an
  // iframe (using direct only as the fallback when none matches).
  const { frameUrl } = cfg.direct && !cfg.frameRe ? { frameUrl: null } : await findWellnessLivingFrame(env, cfg.url, cfg.frameRe);
  const target = cfg.frameUrl || frameUrl || cfg.url;
  const today = toMountainDateStr(new Date());
  // Render the widget to Markdown (deterministic, no AI). The widget fetches
  // its sessions with signed requests after load, so wait for the network to
  // settle and then a few seconds more before reading the page.
  const markdownBody = {
    url: target,
    gotoOptions: { waitUntil: cfg.gotoWait || "networkidle0", timeout: cfg.gotoTimeoutMs || 60000 }
  };
  if (cfg.viewport) markdownBody.viewport = cfg.viewport;
  if (cfg.pageWeeks > 1 || cfg.pageList > 1) {
    // Page through the widget in-browser (week view or numbered list pages)
    // and capture every page in this one Browser Run call (still 1 request
    // against the 1-per-10 s limit).
    const script = cfg.pageList > 1 ? wlListPagerScript(cfg.pageList) : wlWeekPagerScript(cfg.pageWeeks);
    markdownBody.addScriptTag = [{ content: script }];
    markdownBody.waitForSelector = { selector: "#pr-weeks-done", timeout: 55000 };
  } else {
    markdownBody.waitForTimeout = cfg.settleMs || 5000;
  }
  step("rendering the page in Browser Run");
  const renderStartedAt = Date.now();
  let markdown = String(await browserRun(env, "markdown", markdownBody) || "");
  // Client-rendered widgets (Sawyer: the server HTML is only the page head) sometimes
  // finish "network idle" before the sessions arrive. Little Grove did on 2026-12-11
  // after reading fine on Dec 6, so give a non-pager page one more render with a
  // doubled settle time, if the run still has room before its deadline.
  if (!WL_TIME_RE.test(markdown) && !markdownBody.addScriptTag && Date.now() - renderStartedAt < 40000) {
    step("re-rendering with a longer wait");
    try {
      const retry = String(await browserRun(env, "markdown", {
        ...markdownBody,
        gotoOptions: { waitUntil: cfg.gotoWait || "networkidle0", timeout: 20000 },
        waitForTimeout: (cfg.settleMs || 5000) * 2
      }) || "");
      if (retry.trim()) markdown = retry;
    } catch (e) {
      console.log(`${key}: longer-wait re-render failed: ${e.message}`);
    }
  }
  step("extracting sessions");
  const pagerNote = (markdown.match(/PAGER:[^\n]*/) || [""])[0];
  // No clock times anywhere means the sessions never rendered (widget blocked
  // headless, or nothing scheduled). Fail loudly with what the browser saw
  // instead of returning [] and letting every linked class look cancelled.
  if (!WL_TIME_RE.test(markdown)) {
    throw new Error(`No session times rendered at ${cfg.url} (frame ${frameUrl ? "found" : "not found"}). ${pagerNote} Browser saw: ${wlSnippet(markdown)}`);
  }
  // Claude first (better at reading the widget and resolving year-less dates).
  // If it fails for any reason -- no key, out of credits, API outage -- fall
  // back to Cloudflare's built-in model via Browser Run /json on the same
  // rendered text, so the source keeps working (2026-10-02: a low Anthropic
  // credit balance broke Raising Parents).
  let items = null;
  let extractNote = "";
  if (env.ANTHROPIC_API_KEY) {
    try {
      items = await wlExtractWithClaude(env, cfg, markdown, today);
    } catch (e) {
      extractNote = `Claude extraction failed (${String(e).slice(0, 160)}); used Cloudflare AI instead.`;
      console.warn(`[${key}] ${extractNote}`);
    }
  }
  if (!items) {
    items = await wlExtractWithCloudflareAI(env, markdown, today);
    extractNote += ` Cloudflare AI read ${items.length} session(s).`;
  }
  if (items.length === 0) {
    throw new Error(`Schedule rendered at ${target.slice(0, 120)} but no sessions were extracted. ${extractNote} ${pagerNote} Browser saw: ${wlSnippet(markdown)}`);
  }
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/, TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const out = [];
  const dropped = { notFamily: 0, virtual: 0, membersOnly: 0, notDropIn: 0, badDate: 0, past: 0, beyondHorizon: 0, noTime: 0 };
  for (const it of items) {
    let title = String(it.title || "").trim();
    let suffixNote = "";
    if (cfg.titleSuffixRe && cfg.titleSuffixRe.test(title)) {
      title = title.replace(cfg.titleSuffixRe, "").trim();
      suffixNote = cfg.titleSuffixNote || "";
    }
    const blob = `${title} ${it.description || ""}`;
    if (!title) continue;
    if (WL_SKIP_RE.test(title)) { dropped.virtual++; continue; }
    if (cfg.skipRe && cfg.skipRe.test(`${title} ${it.description || ""}`)) { dropped.membersOnly++; continue; }
    if (cfg.includeRe && !cfg.includeRe.test(title)) { dropped.notDropIn++; continue; }
    if (cfg.familyOnly && !WL_FAMILY_RE.test(blob)) { dropped.notFamily++; continue; }
    if (!DATE_RE.test(it.first_date || "")) { dropped.badDate++; continue; }
    const last = DATE_RE.test(it.last_date || "") ? it.last_date : it.first_date;
    if (last < today) { dropped.past++; continue; }
    if (cfg.horizonDays && it.first_date > addDaysStr(today, cfg.horizonDays - 1)) { dropped.beyondHorizon++; continue; }
    const start = wlParseTime(it.start_time);
    if (!start) { dropped.noTime++; continue; } // no reliable time -> skip rather than guess
    const end = wlParseTime(it.end_time);
    const firstDay = DAY_NAMES[new Date(`${it.first_date}T12:00:00Z`).getUTCDay()];
    const isSeries = last !== it.first_date;
    let [ageMin, ageMax] = wlAgeRange(blob);
    if (cfg.useExtractedAges) {
      const lo = Number(it.age_min), hi = Number(it.age_max);
      [ageMin, ageMax] = Number.isFinite(lo) && Number.isFinite(hi) && it.age_min !== "" && it.age_max !== "" && hi >= lo && hi <= 18
        ? [Math.round(lo), Math.max(Math.round(hi), Math.round(lo))]
        : (cfg.defaultAges || [ageMin, ageMax]);
    }
    const price = String(it.price || "").trim();
    const isFree = /\bfree\b/i.test(price) && !/\$\s*[1-9]/.test(price);
    // Partner promo code, shown first so a length cap never cuts it; only on sessions
    // dated on or before promo.until, so it drops off by itself when the offer ends.
    const promo = cfg.promo && it.first_date <= cfg.promo.until ? cfg.promo.text : "";
    const note = [promo, String(it.description || "").trim(), price, suffixNote].filter(Boolean).join(" ");
    const ev = {
      title,
      source: cfg.source,
      city: cfg.city,
      category: "rec",
      cost: isFree ? "free" : "paid",
      age_min: ageMin,
      age_max: ageMax,
      day_of_week: firstDay,
      start_time: start,
      display_time: end ? `${wlFmtTime(start)} – ${wlFmtTime(end)}` : wlFmtTime(start),
      note: truncateAtBoundary(note, 300),
      source_url: /^https?:\/\//.test(it.link || "") ? it.link : cfg.linkFallback,
      dedup_key: `wl:${key}:${title.toLowerCase()}:${it.first_date}:${start}`,
      raw_excerpt: JSON.stringify(it).slice(0, 500)
    };
    if (isSeries) {
      Object.assign(ev, { recurrence: "weekly", season_start: it.first_date.slice(5), season_end: last.slice(5) });
    } else {
      Object.assign(ev, { recurrence: "dated", event_date: it.first_date });
    }
    out.push(ev);
  }
  if (out.length === 0) {
    const why = Object.entries(dropped).filter(([, n]) => n).map(([k, n]) => `${k}: ${n}`).join(", ");
    throw new Error(`Browser saw ${items.length} events but none were usable (${why || "no titles"}). ${extractNote} ${pagerNote} First: ${JSON.stringify(items[0]).slice(0, 200)}`);
  }
  return out;
}
// 2026-12-21: Louisville Community Yoga moved to a weekly Claude Duet task, like
// Raising Parents and Little Grove. The Dec 20 run rendered the schedule (PR 146
// works) but Claude extraction failed for lack of Anthropic API credits and the
// Cloudflare AI fallback read 0 sessions. The Duet task reads the schedule in a
// browser and inserts only into pending_events (dedup_key
// "duet:louisville_community_yoga:...", job_runs "louisville_community_yoga_weekly").
// This guard stops a cron or admin Run from spending API credits.
SOURCE_RUNNERS.louisville_community_yoga = async () => {
  throw new Error("Louisville Community Yoga now runs as a weekly Claude Duet task, not in the Worker (no API credits). See job_runs 'louisville_community_yoga_weekly' for its runs.");
};
// 2026-12-18: Raising Parents moved to a weekly Claude Duet task (guide:
// raising-parents-guide.md in the project files). Its widget needs an LLM to
// read, and the Worker's Claude extraction stopped when the Anthropic API
// credits ran out (the Cloudflare AI fallback read 0 sessions). The Duet task
// reads the calendar in a browser and inserts only into pending_events
// (dedup_key "duet:raising_parents:...", job_runs "raising_parents_weekly").
// scrape_sources row 53 is mode 'manual', so cron and verification skip it;
// this guard stops an admin Run from spending API credits by mistake.
SOURCE_RUNNERS.raising_parents = async () => {
  throw new Error("Raising Parents now runs as a weekly Claude Duet task, not in the Worker (no API credits). See job_runs 'raising_parents_weekly' for its runs.");
};
// 2026-12-19: Little Grove moved to a weekly Claude Duet task, like Raising
// Parents. The Worker's Claude extraction failed once the Anthropic API credits
// ran out and the Cloudflare AI fallback read 0 sessions. The Duet task reads the
// Sawyer calendar in a browser and inserts only into pending_events (dedup_key
// "duet:little_grove:...", job_runs "little_grove_weekly"). scrape_sources row 80
// is mode 'manual', so cron and verification skip it; this guard stops an admin
// Run from spending API credits by mistake.
SOURCE_RUNNERS.little_grove = async () => {
  throw new Error("Little Grove now runs as a weekly Claude Duet task, not in the Worker (no API credits). See job_runs 'little_grove_weekly' for its runs.");
};



const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function json(data, status = 200) {
  return Response.json(data, { status, headers: CORS_HEADERS });
}

function errorResponse(err, status = 500) {
  console.error(err);
  return json({ error: String(err && err.message ? err.message : err) }, status);
}

// --- Weekly Active Users tracking ---
// Privacy-friendly: hashes IP + User-Agent with a salt that rotates every
// Monday, so the same visitor gets a stable hash within one week (counted
// once for that week's WAU) but a different, unlinkable hash the next week.
// No cookies, no persistent client-side ID, nothing stored that identifies
// a specific person across weeks.
function currentWeekSalt() {
  // Mountain-Time-anchored so the hash rotates at Monday midnight MT, not
  // UTC Monday — otherwise a visitor near the day boundary could get an
  // inconsistent hash relative to what "this week" means for them.
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  const day = mtNow.getDay() || 7; // Mon=1..Sun=7
  mtNow.setDate(mtNow.getDate() - day + 1); // back up to Monday of this week, MT
  return `${mtNow.getFullYear()}-${String(mtNow.getMonth() + 1).padStart(2, "0")}-${String(mtNow.getDate()).padStart(2, "0")}`;
}

// Same privacy model as currentWeekSalt, but rotating monthly instead of
// weekly — needed for MAU. IMPORTANT: this is deliberately a *separate*
// hash (see visitorHashMonth in hashVisitor below), not a wider window on
// the weekly one. The weekly salt rotates every Monday, so a naive
// COUNT(DISTINCT visitor_hash) over a 30-day span would span 4-5 salt
// rotations and could count the same real visitor multiple times. A
// dedicated monthly-rotating hash keeps MAU an honest unique count while
// leaving DAU/WAU untouched.
function currentMonthSalt() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  return `${mtNow.getFullYear()}-${String(mtNow.getMonth() + 1).padStart(2, "0")}`;
}

// Formats a Date as 'YYYY-MM-DD HH:MM:SS' in UTC, matching the string format
// SQLite's CURRENT_TIMESTAMP produces (page_views.viewed_at's default) — the
// stats queries below compare against this as plain strings, so the format
// has to line up exactly.
function toSqliteUTCString(date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}
function mtCalendarDateStr(mtDate) {
  return `${mtDate.getFullYear()}-${String(mtDate.getMonth() + 1).padStart(2, "0")}-${String(mtDate.getDate()).padStart(2, "0")}`;
}
// Start of "today" in Mountain Time, expressed as the equivalent UTC instant.
// Reuses toMountainDate (already DST-aware) rather than converting directly,
// since a naive toISOString() on a reinterpreted-timezone Date silently
// applies zero offset instead of the real +/-6 or 7 hour Mountain offset.
function mountainMidnightTodayUTC() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}
// Start of "this week" (Monday) in Mountain Time, as the equivalent UTC instant.
function mountainMidnightThisWeekUTC() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  const day = mtNow.getDay() || 7;
  mtNow.setDate(mtNow.getDate() - day + 1);
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}
// Start of "yesterday" in Mountain Time -- for day-over-day comparisons.
function mountainMidnightYesterdayUTC() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  mtNow.setDate(mtNow.getDate() - 1);
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}
// Start of "last week" (the Monday one week before this week's Monday) in
// Mountain Time -- the start of the comparison window for week-over-week
// stats. Paired with mountainMidnightThisWeekUTC as the window's end.
function mountainMidnightPrevWeekUTC() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  const day = mtNow.getDay() || 7;
  mtNow.setDate(mtNow.getDate() - day + 1 - 7);
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}
// Generalized version of the two helpers above -- the Monday-midnight-MT
// boundary for any week offset (0 = this week's Monday, 1 = last week's,
// 2 = two weeks back, etc; negative values work too, giving a future
// Monday). Built for the WAU trend below, which needs many week boundaries
// rather than just "this" and "last".
function mountainMondayOffsetUTC(weeksAgo) {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  const day = mtNow.getDay() || 7;
  mtNow.setDate(mtNow.getDate() - day + 1 - 7 * weeksAgo);
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}
// Start of "this month" (the 1st) in Mountain Time, as the equivalent UTC
// instant -- the MAU counterpart to mountainMidnightThisWeekUTC.
function mountainMidnightThisMonthUTC() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  mtNow.setDate(1);
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}
// Start of "last month" (the 1st of the prior calendar month) in Mountain
// Time -- the comparison window for month-over-month stats, paired with
// mountainMidnightThisMonthUTC as the window's end.
function mountainMidnightPrevMonthUTC() {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  mtNow.setMonth(mtNow.getMonth() - 1, 1);
  return toSqliteUTCString(toMountainDate(mtCalendarDateStr(mtNow), 0, 0));
}

// Returns both hashes -- visitorHash rotates weekly (existing DAU/WAU
// behavior, unchanged), visitorHashMonth rotates monthly (new, for MAU).
// Computed together since they share the same IP+UA input; only the salt
// differs.
async function hashVisitor(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const ua = request.headers.get("User-Agent") || "";
  const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  const weeklyData = new TextEncoder().encode(`${ip}|${ua}|${currentWeekSalt()}`);
  const monthlyData = new TextEncoder().encode(`${ip}|${ua}|${currentMonthSalt()}`);
  const [weekBuf, monthBuf] = await Promise.all([
    crypto.subtle.digest("SHA-256", weeklyData),
    crypto.subtle.digest("SHA-256", monthlyData),
  ]);
  return { visitorHash: toHex(weekBuf), visitorHashMonth: toHex(monthBuf) };
}

// ── First-seen cookie (2026-11) ──
// One first-party cookie, pr_fs = "<random id>.<first-seen MT date>.<prior>",
// set by the Worker on the pageview beacon. Server-set (not document.cookie)
// so Safari doesn't cap it at 7 days; NOT HttpOnly so the app can read it
// (Playroute+ eligibility is decided in the browser). <prior> is 1 when the
// browser already had Playroute data in localStorage the first time the
// cookie was set, i.e. a returning visitor from before the cookie existed.
// Holds no personal data. Re-sent on every pageview to roll the expiry.
// D1: visitor_first_seen (migrations/2026-11-17-visitor-first-seen.sql).
const FS_COOKIE = "pr_fs";
const FS_MAX_AGE = 400 * 24 * 60 * 60; // Chrome's cap
function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) {
      try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; }
    }
  }
  return null;
}
function parseFirstSeen(v) {
  const m = /^([a-f0-9]{32})\.(\d{4}-\d{2}-\d{2})\.([01])$/.exec(v || "");
  return m ? { id: m[1], first: m[2], prior: Number(m[3]) } : null;
}
function randomHex(bytes = 16) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
}
function firstSeenCookieHeader(fs) {
  return `${FS_COOKIE}=${fs.id}.${fs.first}.${fs.prior}; Max-Age=${FS_MAX_AGE}; Path=/; Secure; SameSite=Lax`;
}
// Returns the visitor's first-seen record, creating one when the cookie is
// missing, and logs today's visit. Never throws (a missing table must not
// break pageviews).
async function touchFirstSeen(request, env, hadLocal) {
  const today = todayMT();
  let fs = parseFirstSeen(readCookie(request, FS_COOKIE));
  if (!fs) fs = { id: randomHex(16), first: today, prior: hadLocal ? 1 : 0 };
  try {
    // SQLite evaluates every SET expression against the OLD row, so
    // visit_days compares the previous last_seen before it's overwritten.
    await env.DB.prepare(
      `INSERT INTO visitor_first_seen (fs_id, first_seen, prior_local, last_seen, visit_days)
       VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(fs_id) DO UPDATE SET
         visit_days = visit_days + (last_seen <> excluded.last_seen),
         last_seen = excluded.last_seen`
    ).bind(fs.id, fs.first, fs.prior, today).run();
  } catch (e) { console.warn("first-seen write skipped:", e && e.message); }
  return fs;
}

async function handlePageView(request, env) {
  const { visitorHash, visitorHashMonth } = await hashVisitor(request);
  const cf = request.cf || {};
  const ua = request.headers.get("User-Agent") || "";
  const deviceType = /Mobi|Android/i.test(ua) ? "mobile" : "desktop";
  let source = null;
  let sawRecommended = 0;
  let experimentArm = null, experimentSessionId = null;
  let hadLocal = false, plusGroup = null;
  try {
    const body = await request.json();
    if (body && body.hadLocal) hadLocal = true;
    if (body && ["limited", "open"].includes(body.plusGroup)) plusGroup = body.plusGroup;
    if (body && body.source) source = String(body.source).slice(0, 50);
    // Adoption tracking for the "Recommended for you" feature -- fed by
    // whether renderFeed() actually rendered the section this load (see
    // sawRecommended in index.html), not a guess. Client-side-only feature
    // otherwise has zero server-side visibility at all.
    if (body && body.sawRecommended) sawRecommended = 1;
    // A/B experiment (2026-09): arm is assigned once client-side (persisted
    // in localStorage, stable across sessions for a given browser) and
    // logged here purely as a passthrough -- the SERVER never assigns or
    // re-randomizes it, just records what the client already decided.
    // sessionId is per-tab (sessionStorage, not localStorage) -- this is
    // deliberately a DIFFERENT identifier than visitor_hash (which rotates
    // monthly for privacy reasons unrelated to this experiment, and would
    // silently fragment a session's data if reused here).
    if (body && body.experimentArm && (body.experimentArm === "treatment" || body.experimentArm === "control")) {
      experimentArm = body.experimentArm;
      experimentSessionId = body.experimentSessionId ? String(body.experimentSessionId).slice(0, 64) : null;
    }
  } catch { /* no body / not JSON — fine, organic visit */ }
  await env.DB.prepare(
    `INSERT INTO page_views (visitor_hash, visitor_hash_month, city, country, region, device_type, source, saw_recommended) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(visitorHash, visitorHashMonth, cf.city || null, cf.country || null, cf.regionCode || null, deviceType, source, sawRecommended).run();
  if (experimentArm && experimentSessionId) {
    // ON CONFLICT DO NOTHING -- a pageview only ever ESTABLISHES a
    // session's initial (unengaged) row; it must never overwrite an
    // already-engaged=1 row from a click that happened to log first (e.g.
    // a fast click before this beacon's response returns).
    await env.DB.prepare(
      `INSERT INTO experiment_sessions (session_id, arm, engaged, exposed) VALUES (?, ?, 0, ?)
       ON CONFLICT(session_id) DO UPDATE SET exposed = MAX(exposed, excluded.exposed)`
    ).bind(experimentSessionId, experimentArm, sawRecommended).run();
  }
  const fs = await touchFirstSeen(request, env, hadLocal);
  if (plusGroup) await recordPlusStep(env, fs.id, plusGroup, "assigned"); // only sent while a Plus pilot runs
  const headers = new Headers({ ...CORS_HEADERS, "Set-Cookie": firstSeenCookieHeader(fs) });
  // Remembers a pilot visitor's group past Safari's 7-day localStorage limit (server-set, no personal data).
  if (plusGroup) headers.append("Set-Cookie", `pr_pg=${plusGroup}.${fs.first}; Max-Age=${FS_MAX_AGE}; Path=/; Secure; SameSite=Lax`);
  return Response.json({ ok: true }, { headers });
}

// Admin > Tests: how many visitors are brand new each day vs. already known,
// and how often recent visitors come back. Sizes the Playroute+ test and
// shows whether the warm-up has tagged the regulars. Edge-cached 5 min.
async function handleFirstSeenStats(env) {
  const since = addDays(todayMT(), -13);
  try {
    const [daily, returns, totals] = await Promise.all([
      env.DB.prepare(
        `SELECT first_seen AS day,
                SUM(prior_local = 0) AS new_visitors,
                SUM(prior_local = 1) AS returning_tagged
           FROM visitor_first_seen WHERE first_seen >= ?
          GROUP BY first_seen ORDER BY first_seen`
      ).bind(since).all(),
      env.DB.prepare(
        `SELECT CASE WHEN visit_days >= 5 THEN '5+' ELSE CAST(visit_days AS TEXT) END AS days,
                COUNT(*) AS n
           FROM visitor_first_seen WHERE last_seen >= ?
          GROUP BY 1 ORDER BY 1`
      ).bind(since).all(),
      env.DB.prepare(`SELECT COUNT(*) AS n, MIN(first_seen) AS started FROM visitor_first_seen`).first(),
    ]);
    return json({ since, daily: daily.results || [], visitDays: returns.results || [], total: totals?.n || 0, startedAt: totals?.started || null });
  } catch (e) {
    return json({ notReady: true, error: "visitor_first_seen table is missing — run migrations/2026-11-17-visitor-first-seen.sql" });
  }
}

// What people search for and how many results it returned -- the
// zero-result queries are the real signal here (someone looking for
// "pottery" or "swim lessons" and finding nothing is a direct content-gap
// pointer, more actionable than guessing from click data alone). Debounced
// client-side (see trackSearch() in index.html) so this logs the settled
// query, not every keystroke.
async function handleTrackSearch(request, env) {
  // Search tracking only ever needed the weekly hash -- monthly isn't
  // used here, just destructured and left unused.
  const { visitorHash } = await hashVisitor(request);
  const cf = request.cf || {};
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }
  const query = String(body.query || "").trim().slice(0, 200);
  if (!query) return json({ ok: true, skipped: "empty query" });
  const resultsCount = Number.isFinite(body.resultsCount) ? body.resultsCount : null;
  await env.DB.prepare(
    `INSERT INTO search_queries (query, results_count, visitor_hash, city, country) VALUES (?, ?, ?, ?, ?)`
  ).bind(query, resultsCount, visitorHash, cf.city || null, cf.country || null).run();
  return json({ ok: true });
}

async function handleSearchInsights(env) {
  const days = 30;
  // Zero-result queries first -- these are the direct, actionable signal:
  // someone typed something and Playroute had nothing for it. Grouped by
  // lowercase query text since the same search from different visitors
  // should count as one repeated signal, not scattered rows.
  const zeroResults = await env.DB.prepare(
    `SELECT query, COUNT(*) AS n, MAX(searched_at) AS last_searched
     FROM search_queries
     WHERE results_count = 0 AND searched_at >= datetime('now', ?)
     GROUP BY LOWER(query)
     ORDER BY n DESC, last_searched DESC
     LIMIT 25`
  ).bind(`-${days} days`).all();
  const topSearches = await env.DB.prepare(
    `SELECT query, COUNT(*) AS n, AVG(results_count) AS avg_results
     FROM search_queries
     WHERE searched_at >= datetime('now', ?)
     GROUP BY LOWER(query)
     ORDER BY n DESC
     LIMIT 25`
  ).bind(`-${days} days`).all();
  const totals = await env.DB.prepare(
    `SELECT COUNT(*) AS total, COUNT(DISTINCT visitor_hash) AS unique_searchers,
       SUM(CASE WHEN results_count = 0 THEN 1 ELSE 0 END) AS zero_result_count
     FROM search_queries WHERE searched_at >= datetime('now', ?)`
  ).bind(`-${days} days`).first();
  return json({ days, totals, zeroResults: zeroResults.results, topSearches: topSearches.results });
}

function pctChange(curr, prev) {
  if (!prev) return curr > 0 ? null : 0; // no prior data to compare against — don't claim a % change out of nowhere
  return Math.round(((curr - prev) / prev) * 1000) / 10; // one decimal place
}

// Weekly-active-users for each of the last `weeks` weeks, oldest first --
// lets you actually see a trend over time instead of just this-week-vs-
// last-week. Kept as its own endpoint rather than folded into handleStats,
// since that runs on every dashboard load and doesn't need N extra queries
// every time -- this is a deliberate drill-down the admin panel fetches
// separately.
async function getWauTrend(env, weeks = 12) {
  const trend = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const weekStart = mountainMondayOffsetUTC(i);
    const weekEnd = mountainMondayOffsetUTC(i - 1);
    const row = await env.DB.prepare(
      `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE country = 'US' AND viewed_at >= ? AND viewed_at < ?`
    ).bind(weekStart, weekEnd).first();
    trend.push({
      week_start: weekStart.slice(0, 10),
      is_current_week: i === 0,
      weekly_active_users: row?.n || 0
    });
  }
  return trend;
}

// Referral volume driven to trending/popular events over time -- distinct
// from the badge scoring above (which flags *why* an event is hot); this
// answers "how many people am I actually sending to it, and is that number
// growing." Reads from engagement_digests since source_clicks per event per
// week is already computed there -- no need to re-aggregate raw link_clicks.
//
// Two tiers on purpose: many titles ("Playtime by Reservation", "Connect
// Tour", "Drop-In Tot Time") are genuinely different bookable instances --
// one events-table row per weekday -- that happen to share a name. Comparing
// one instance's this-week count against a *different* instance's last-week
// count isn't a valid week-over-week trend, so instance rows never carry a
// delta. `top_series` aggregates by (event_title, event_city) instead --
// summing across every instance that shares a name at that location -- and
// is the only place a week-over-week comparison is computed.
async function getReferralsTrend(env, weeks = 8) {
  const weeklyTrend = await env.DB.prepare(
    `SELECT week_start,
       SUM(source_clicks) AS total_referrals,
       SUM(CASE WHEN badge IS NOT NULL THEN source_clicks ELSE 0 END) AS badged_referrals
     FROM engagement_digests
     WHERE week_start >= date('now', ?)
     GROUP BY week_start
     ORDER BY week_start ASC`
  ).bind(`-${weeks * 7} days`).all();

  // Tier 1: raw instances at latest week, no delta.
  const topEvents = await env.DB.prepare(
    `SELECT event_id, event_title, event_city, event_category, badge, source_clicks, week_start
     FROM engagement_digests
     WHERE week_start = (SELECT MAX(week_start) FROM engagement_digests)
       AND badge IS NOT NULL
     ORDER BY source_clicks DESC
     LIMIT 15`
  ).all();

  // Tier 2: series-level rollup -- same (event_title, event_city) merged
  // across however many instance event_ids share that name, for the last
  // two scored weeks, so we can compute a real this-week-vs-last-week delta
  // at the level a person actually thinks of as "the event."
  const seriesRows = await env.DB.prepare(
    `SELECT event_title, COALESCE(event_city,'') AS event_city, week_start,
       SUM(source_clicks) AS source_clicks,
       MAX(CASE badge WHEN 'trending' THEN 2 WHEN 'popular' THEN 1 ELSE 0 END) AS badge_rank,
       COUNT(DISTINCT event_id) AS instance_count
     FROM engagement_digests
     WHERE week_start IN (
       SELECT DISTINCT week_start FROM engagement_digests ORDER BY week_start DESC LIMIT 2
     )
     GROUP BY event_title, event_city, week_start`
  ).all();

  const byKey = {};
  for (const r of (seriesRows.results || [])) {
    const key = `${r.event_title}|${r.event_city}`;
    (byKey[key] ||= []).push(r);
  }
  const rankToBadge = { 2: "trending", 1: "popular", 0: null };
  const topSeries = Object.values(byKey)
    .map((weeksForKey) => {
      weeksForKey.sort((a, b) => a.week_start.localeCompare(b.week_start));
      const current = weeksForKey[weeksForKey.length - 1];
      const prior = weeksForKey.length > 1 ? weeksForKey[weeksForKey.length - 2] : null;
      if (current.badge_rank === 0) return null; // not currently badged, skip
      return {
        event_title: current.event_title,
        event_city: current.event_city || null,
        instance_count: current.instance_count,
        badge: rankToBadge[current.badge_rank],
        source_clicks: current.source_clicks,
        prior_week_source_clicks: prior ? prior.source_clicks : null
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.source_clicks - a.source_clicks)
    .slice(0, 15);

  return {
    weekly_trend: weeklyTrend.results || [],
    top_events: topEvents.results || [],
    top_series: topSeries
  };
}

// ── COVERAGE ALERTS ── answers two questions in one place: "which city am I
// about to run dry on" and "which city just doesn't have enough coming up
// right now." Deliberately does NOT try to be a full analytics view --
// only surfaces cities that need attention, so the admin page can show
// nothing at all when everything's fine instead of a wall of green rows.
//
// Tunable thresholds, all in one place:
const COVERAGE_LOOKAHEAD_DAYS = 30; // window used to count "upcoming" events
const FRESHNESS_WINDOW_DAYS = 60;   // per-source "upcoming" on the Pipeline freshness panel (owner, 2026-12-11)
const COVERAGE_DEADLINE_DAYS = 14; // furthest dated event closer than this = "running out soon"
const COVERAGE_LOW_THRESHOLD = 8;   // fewer than this many upcoming events in the window = "low"
const COVERAGE_CRITICAL_THRESHOLD = 3; // fewer than this = "critical"

const WEEKDAY_INDEX = { Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6 };

// Weekly/monthly recurring rows have no event_date, so they were previously
// invisible to the alert math entirely -- a city could have 20 weekly
// storytimes and zero dated events and still get flagged "critical: no
// events." This estimates how many times each recurring row will actually
// occur within the lookahead window, so real ongoing coverage counts as
// coverage. Deliberately approximate (calendar-exact recurrence, e.g. "1st
// Friday" cadences, isn't worth modeling here) -- close enough to separate
// "well covered" from "actually thin," which is all this needs to do.
// season_start/season_end are MM-DD (wraparound allowed); a row with no season is year-round.
function inSeasonOn(day, seasonStart, seasonEnd) {
  if (!seasonStart || !seasonEnd) return true;
  const md = `${String(day.getUTCMonth() + 1).padStart(2, "0")}-${String(day.getUTCDate()).padStart(2, "0")}`;
  return seasonStart <= seasonEnd ? md >= seasonStart && md <= seasonEnd : md >= seasonStart || md <= seasonEnd;
}

// Seasonal rows (Pumpkin Princess, Sep 25-Oct 31) count only for the days of the window that fall in season,
// so they stop inflating "upcoming" the day their season ends (owner, 2026-12-11).
function estimateOccurrencesInWindow(dayOfWeek, recurrence, windowDays, seasonStart = null, seasonEnd = null) {
  const rec = (recurrence || "").toLowerCase();
  const today = new Date();
  let seasonDays = 0;
  for (let d = 0; d < windowDays; d++) {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() + d);
    if (inSeasonOn(day, seasonStart, seasonEnd)) seasonDays++;
  }
  if (seasonDays === 0) return 0;
  if (rec.startsWith("monthly")) return 1; // roughly one occurrence per 30-day window
  if (rec !== "weekly") return dayOfWeek ? 1 : 0; // unrecognized cadence: count conservatively rather than not at all
  if (dayOfWeek === "Weekend") return Math.round((seasonDays / 7) * 2);
  const idx = WEEKDAY_INDEX[dayOfWeek];
  if (idx === undefined) return Math.floor(seasonDays / 7); // e.g. multi-day labels like "Tue-Fri" -- treat as one weekly slot
  let count = 0;
  for (let d = 0; d < windowDays; d++) {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() + d);
    if (day.getUTCDay() === idx && inSeasonOn(day, seasonStart, seasonEnd)) count++;
  }
  return count;
}

async function handleCoverageAlerts(env) {
  const { results } = await env.DB.prepare(
    `WITH city_list AS (
       SELECT DISTINCT city FROM events WHERE city IS NOT NULL AND city != ''
     ),
     dated_upcoming AS (
       SELECT city, COUNT(*) AS n
       FROM events
       WHERE event_date IS NOT NULL
         AND event_date >= date('now')
         AND event_date <= date('now', '+${COVERAGE_LOOKAHEAD_DAYS} days')
       GROUP BY city
     ),
     furthest_dated AS (
       SELECT city, MAX(event_date) AS last_date
       FROM events
       WHERE event_date IS NOT NULL AND event_date >= date('now')
       GROUP BY city
     )
     SELECT
       cl.city,
       COALESCE(du.n, 0) AS dated_next_30d,
       fd.last_date AS runway_end,
       CAST(julianday(fd.last_date) - julianday('now') AS INTEGER) AS runway_days
     FROM city_list cl
     LEFT JOIN dated_upcoming du ON du.city = cl.city
     LEFT JOIN furthest_dated fd ON fd.city = cl.city`
  ).all();

  // Recurring rows fetched separately (need day_of_week + recurrence per
  // row to estimate occurrences, which isn't expressible as a plain COUNT).
  const { results: recurringRows } = await env.DB.prepare(
    `SELECT city, day_of_week, recurrence, season_start, season_end FROM events WHERE event_date IS NULL AND recurrence != 'irregular' AND city IS NOT NULL AND city != ''`
  ).all();
  const recurringByCity = new Map();
  for (const r of recurringRows) {
    const occurrences = estimateOccurrencesInWindow(r.day_of_week, r.recurrence, COVERAGE_LOOKAHEAD_DAYS, r.season_start, r.season_end);
    recurringByCity.set(r.city, (recurringByCity.get(r.city) || 0) + occurrences);
  }

  const alerts = [];
  for (const row of results) {
    const recurringUpcoming = recurringByCity.get(row.city) || 0;
    const totalUpcoming = row.dated_next_30d + recurringUpcoming;

    // Priority order matters -- a city can technically match more than one
    // condition, but each city gets exactly ONE status: the most urgent
    // thing true about it, not a pile of overlapping badges. "Deadline"
    // (a seasonal/dated series about to lapse) only surfaces as urgent when
    // recurring coverage ISN'T already backstopping it -- a city with solid
    // weekly storytimes isn't actually in trouble just because one dated
    // series is ending.
    let status = null, message = null;
    if (totalUpcoming < COVERAGE_CRITICAL_THRESHOLD) {
      status = "critical";
      message = totalUpcoming === 0
        ? `Nothing coming up in the next ${COVERAGE_LOOKAHEAD_DAYS} days at all`
        : `Only ${totalUpcoming} event${totalUpcoming === 1 ? "" : "s"} coming up in the next ${COVERAGE_LOOKAHEAD_DAYS} days (dated + recurring combined)`;
    } else if (row.runway_end !== null && row.runway_days <= COVERAGE_DEADLINE_DAYS && recurringUpcoming < COVERAGE_LOW_THRESHOLD) {
      status = "deadline";
      message = row.runway_days <= 0
        ? `Dated coverage already ran out (last known event was ${row.runway_end}), and recurring coverage is thin too`
        : `Dated coverage runs out in ${row.runway_days} day${row.runway_days === 1 ? "" : "s"} (${row.runway_end}), and recurring coverage is thin too`;
    } else if (totalUpcoming < COVERAGE_LOW_THRESHOLD) {
      status = "low";
      message = `Just ${totalUpcoming} events coming up in the next ${COVERAGE_LOOKAHEAD_DAYS} days (dated + recurring combined)`;
    }
    if (status) {
      alerts.push({ city: row.city, status, message, dated_next_30d: row.dated_next_30d, recurring_upcoming_30d: recurringUpcoming, runway_end: row.runway_end });
    }
  }
  // Worst first: critical, then deadline, then low.
  const order = { critical: 0, deadline: 1, low: 2 };
  alerts.sort((a, b) => order[a.status] - order[b.status]);
  return json({ alerts, checkedCities: results.length, generatedAt: new Date().toISOString() });
}

// ── MANUAL SOURCE GAPS ── Holly's own request: "highlight which [manual
// sources] don't have any future events listed, so it can remind me to go
// manually pull them again." Manual sources (mode='manual' in
// scrape_sources) have no code runner at all -- someone has to visit the
// real site and re-enter events by hand, so there's no automatic signal
// when one has quietly gone stale the way there is for scraped sources.
//
// Deliberately excludes llm_discovery_* sources even though they're also
// mode='manual' -- those aren't something Holly manually re-pulls by
// visiting a site, they're the LLM discovery pipeline's own tracking rows,
// reviewed through the pending-events queue instead. This feature is
// specifically about the "go check this website by hand" kind of source.
//
// WHY THIS CAN'T BE A CLEAN DATABASE JOIN: only 216 of ~1,300+ events have
// source_id populated at all -- most events (including nearly everything
// added by hand this year) have no formal foreign-key link back to
// scrape_sources. A strict JOIN would report nearly every manual source as
// "no future events" even when it's actually fine, which is worse than
// not having this feature at all. So this matches on a hand-curated
// keyword per source instead, checked as a substring against events.source
// (case-insensitive, NOT restricted to the source's own city -- several
// real sources turned out to have their events filed under a different
// city than the scrape_sources row itself claims, a separate drift worth
// knowing about but not this feature's job to fix).
//
// Sources with no reliable keyword (platform listed as "Squarespace",
// "Unknown", "Eventbrite", "CivicPlus/CivicEngage", etc. -- describing the
// underlying website tech, not a specific organization name) are listed
// separately as "can't auto-check" rather than either guessing a keyword
// that might silently mismatch, or wrongly asserting they're empty.
//
// MAINTENANCE NOTE: add new manual sources here by their scrape_sources.id
// when they're created, or they'll silently show up as "can't auto-check"
// forever -- there's no way to derive a reliable keyword automatically
// from an arbitrary platform-name string.
const MANUAL_SOURCE_KEYWORDS = {
  8: "City of Louisville",
  10: "Thorne",
  12: "City of Longmont Recreation",
  13: "YA YA Farm",
  14: "Bee Hugger",
  15: "Luvin Arms",
  16: "Strawberry Fields Farm",
  18: "Jeff and Paige",
  19: "Kidcreate",
  21: "Museum of Boulder",
  22: "Tinker Art Studio",
  23: "Junkyard Social Club",
  26: "Nederland Community Library",
  27: "Boulder County Parks",
  28: "Downtown Longmont",
  29: "Relish Food Hall",
  33: "Nature Program",
  51: "Radiant Roots",
  52: "Longmont Museum",
  53: "Raising Parents",
  54: "Anderson Farms",
  55: "Play Street Museum",
  56: "Raising Strong",
  57: "FIT4MOM",
  58: "Westminster Sports Center",
  59: "Little Monkey Bizness",
  60: "Butterfly Pavilion",
  61: "Arbor Gymnastics",
  62: "ABC Kids Climbing",
  63: "CATS Gym",
  64: "Mountain Kids",
  65: "Yoga Pearl",
  66: "Superhuman Academy",
  67: "Scribble Art",
  68: "Get Air",
  69: "A Montessori Nest",
  70: "Buckaroo",
  71: "Purple Piano",
  72: "Shredder",
  73: "Heart of Longmont",
  74: "Rush Bowls",
  75: "Farmers Market",
  76: "Louisville Community Yoga",
  77: "Mindful Yoga",
  82: "CU Museum of Natural History"
};

// ── SOURCE + CITY FRESHNESS ── full (not problems-only) view for the admin
// page. handleCoverageAlerts only emits rows for cities in trouble, so a
// healthy city like Longmont never appears there; this lists EVERY enabled
// source and EVERY city so nothing is invisible. Auto sources are judged by
// last run; manual sources by how recently an event was added and whether
// any upcoming events remain. Note: older auto-scraped rows have no
// source_id, so auto-source event counts can understate -- last_run is the
// real signal for those.
async function handleSourceFreshness(env) {
  const { results: src } = await env.DB.prepare(
    `SELECT s.id, s.city, s.platform, s.mode, s.last_run_at, s.last_run_status, s.source_key, s.method, s.adapter_type, s.cadence,
            s.last_found,
            COUNT(e.id) AS total,
            SUM(CASE WHEN e.event_date >= date('now') AND e.event_date <= date('now', '+${FRESHNESS_WINDOW_DAYS} days') THEN 1 ELSE 0 END) AS upcoming,
            MAX(e.created_at) AS last_added,
            MAX(CASE WHEN e.event_date >= date('now') THEN e.event_date END) AS furthest
     FROM scrape_sources s LEFT JOIN events e ON e.source_id = s.id
     WHERE s.enabled = 1 AND (s.source_key IS NULL OR s.source_key NOT LIKE 'llm_discovery_%')
     GROUP BY s.id`
  ).all();
  const now = Date.now();
  const ageDays = (t) => {
    if (!t) return null;
    const ms = Date.parse(String(t).includes("T") ? t : String(t).replace(" ", "T") + "Z");
    return Number.isFinite(ms) ? Math.floor((now - ms) / 86400000) : null;
  };
  // Recurring rows (no event_date), once: feeds both the per-source "upcoming" count (60-day window, in season
  // only) and the per-city count below. Irregular rows never display, so they never count.
  const { results: rec } = await env.DB.prepare(
    `SELECT source_id, city, day_of_week, recurrence, season_start, season_end FROM events
     WHERE event_date IS NULL AND recurrence != 'irregular'`
  ).all();
  const recBySource = new Map();
  for (const r of rec) {
    if (r.source_id == null) continue;
    recBySource.set(r.source_id, (recBySource.get(r.source_id) || 0) +
      estimateOccurrencesInWindow(r.day_of_week, r.recurrence, FRESHNESS_WINDOW_DAYS, r.season_start, r.season_end));
  }
  for (const r of src) r.upcoming = (r.upcoming || 0) + (recBySource.get(r.id) || 0);
  // Past one-time events move to events_archive after ARCHIVE_AFTER_DAYS; their add
  // dates still count toward "last added" (idx_events_archive_source_created).
  try {
    const { results: arch } = await env.DB.prepare(
      `SELECT source_id, MAX(created_at) AS t FROM events_archive WHERE source_id IS NOT NULL GROUP BY source_id`
    ).all();
    const archBySource = new Map(arch.map((a) => [a.source_id, a.t]));
    for (const r of src) {
      const t = archBySource.get(r.id);
      if (t && (!r.last_added || t > r.last_added)) r.last_added = t;
    }
  } catch { /* events_archive not created yet */ }
  const sources = src.map((r) => {
    let status, detail;
    if (isDuetSource(r)) {
      // Read by a Claude Duet scheduled task: judge by its last run vs cadence.
      ({ status, detail } = duetSourceStatus(r, ageDays(r.last_run_at)));
    } else if (r.mode === "auto") {
      const d = ageDays(r.last_run_at);
      if (r.last_run_status === "error" || r.last_run_status === "partial_error") { status = "error"; detail = `last run failed${d !== null ? ` ${d}d ago` : ""}`; }
      else if (d === null) { status = "stale"; detail = "never run"; }
      else if (d > 10) { status = "stale"; detail = `last ran ${d}d ago`; }
      else { status = "fresh"; detail = d === 0 ? "ran today" : `ran ${d}d ago`; }
    } else {
      const d = ageDays(r.last_added);
      if (!r.upcoming) { status = "empty"; detail = "no upcoming events"; }
      else if (d === null) { status = "aging"; detail = "no add date on record"; }
      else if (d > 30) { status = "stale"; detail = `last added ${d}d ago`; }
      else if (d > 14) { status = "aging"; detail = `last added ${d}d ago`; }
      else { status = "fresh"; detail = d === 0 ? "added today" : `last added ${d}d ago`; }
    }
    return { id: r.id, city: r.city, platform: r.platform, mode: r.mode, status, detail, upcoming: r.upcoming || 0, furthest: r.furthest,
             source_key: r.source_key, method: r.method, adapter_type: r.adapter_type, cadence: r.cadence,
             last_run_at: r.last_run_at, last_run_status: r.last_run_status };
  });

  const { results: dated } = await env.DB.prepare(
    `SELECT city, COUNT(*) AS n FROM events WHERE event_date IS NOT NULL AND event_date >= date('now')
       AND event_date <= date('now', '+${COVERAGE_LOOKAHEAD_DAYS} days') AND city IS NOT NULL AND city != '' GROUP BY city`
  ).all();
  const cityMap = new Map();
  const bump = (c, k, n) => { const o = cityMap.get(c) || { city: c, dated: 0, recurring: 0 }; o[k] += n; cityMap.set(c, o); };
  for (const d of dated) bump(d.city, "dated", d.n);
  for (const r of rec) if (r.city) bump(r.city, "recurring", estimateOccurrencesInWindow(r.day_of_week, r.recurrence, COVERAGE_LOOKAHEAD_DAYS, r.season_start, r.season_end));
  const cities = [...cityMap.values()].map((c) => ({ ...c, total: c.dated + c.recurring })).sort((a, b) => b.total - a.total);
  const runHistory = await loadSourceRunHistory(env);
  enrichSourcesForTriage(sources, cities, runHistory);
  return json({ sources, cities, lookaheadDays: COVERAGE_LOOKAHEAD_DAYS, runwayWindowDays: RUNWAY_WINDOW_DAYS, triageShowThreshold: TRIAGE_SHOW_THRESHOLD, generatedAt: new Date().toISOString() });
}

// ── Source triage for the admin "Coverage runway" ──────────────────────────
// Two judgments per source, both recomputed on every request from data we
// already keep:
//   ease     -- how hard it would be to automate (or keep automated) this
//               source, from its platform family, whether a runner/adapter
//               already exists, and how its recent runs went (job_runs).
//   priority -- how urgently it needs attention: how soon its upcoming events
//               run out, how thin its city is, and its current status.
// Ease is shown next to priority but doesn't feed it, so a hard-but-urgent
// source still ranks high and you can pick quick wins by eye.
const RUNWAY_WINDOW_DAYS = 56;
const RUN_HISTORY_DAYS = 60;

// Platform families, matched against platform + method + adapter_type.
// feed: publishes a structured feed or has a known API we can read with fetch().
// widget: JS-rendered, needs Browser Run (1 request / 10 s on Workers Free).
const PLATFORM_FAMILIES = [
  { key: "libcal", re: /libcal|springshare/i, kind: "feed", label: "LibCal" },
  { key: "communico", re: /communico|anythink/i, kind: "feed", label: "Communico" },
  { key: "civicplus", re: /civicplus|civicengage/i, kind: "feed", label: "CivicPlus (iCal)" },
  { key: "squarespace", re: /squarespace/i, kind: "feed", label: "Squarespace (JSON)" },
  { key: "ical", re: /\bical\b|\.ics|icalendar|google calendar/i, kind: "feed", label: "iCal" },
  { key: "wordpress", re: /wordpress|tribe|the events calendar/i, kind: "feed", label: "WordPress events API" },
  { key: "eventbrite", re: /eventbrite/i, kind: "api", label: "Eventbrite" },
  { key: "wellnessliving", re: /wellnessliving/i, kind: "widget", label: "WellnessLiving" },
  { key: "iclasspro", re: /iclasspro/i, kind: "widget", label: "iClassPro" },
  { key: "arketa", re: /arketa/i, kind: "widget", label: "Arketa" },
  { key: "mindbody", re: /mindbody/i, kind: "widget", label: "Mindbody" },
];

function platformFamily(s) {
  const text = [s.platform, s.method, s.adapter_type].filter(Boolean).join(" ");
  return PLATFORM_FAMILIES.find((f) => f.re.test(text)) || null;
}

// Per-source ok/error counts from the last RUN_HISTORY_DAYS of source runs.
// job_runs.details is a JSON array of { source, status, ... } but is capped at
// 4000 chars, so fall back to a regex over truncated JSON.
async function loadSourceRunHistory(env) {
  const hist = new Map();
  let rows = [];
  try {
    ({ results: rows } = await env.DB.prepare(
      `SELECT details FROM job_runs WHERE ran_at >= datetime('now', ?) AND details LIKE '%"source%'`
    ).bind(`-${RUN_HISTORY_DAYS} days`).all());
  } catch (e) {
    return hist; // triage still works without history
  }
  const bump = (key, status, error) => {
    if (!key) return;
    const h = hist.get(key) || { runs: 0, errors: 0, lastError: null };
    h.runs += 1;
    if (error || /error/i.test(String(status))) { h.errors += 1; if (error && !h.lastError) h.lastError = String(error).slice(0, 160); }
    hist.set(key, h);
  };
  for (const r of rows || []) {
    const text = String(r.details || "");
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
    if (Array.isArray(parsed)) {
      for (const x of parsed) bump(x.source_key || x.source, x.status, x.error);
    } else if (parsed && Array.isArray(parsed.errors)) {
      for (const x of parsed.errors) bump(x.source_key || x.source, "error", x.error || "error");
    } else if (!parsed) {
      // details are capped at 4000 chars, so truncated JSON falls back to a regex
      const re = /"source(?:_key)?":"([^"]+)"[^{}]*?"(?:status|error)":"([^"]+)"/g;
      let m;
      while ((m = re.exec(text))) bump(m[1], m[2], /error/i.test(m[2]) ? m[2] : null);
    }
  }
  return hist;
}

function assessAutomationEase(s, ctx) {
  const fam = platformFamily(s);
  const reasons = [];
  let level;
  const hist = s.run_history;
  const peer = fam ? ctx.healthyAutoByFamily.get(fam.key) : null;
  const peerOther = peer && peer.id !== s.id ? peer : null;

  if (s.mode === "auto") {
    const hasRunner = !!(s.source_key && SOURCE_RUNNERS[s.source_key]);
    if (!hasRunner) {
      level = "medium";
      reasons.push("No runner registered for this source yet");
    } else if (!s.last_run_at) {
      level = "easy";
      reasons.push("Runner exists, it has just never run");
    } else if (hist && hist.runs >= 3 && hist.errors / hist.runs > 0.5) {
      level = peerOther ? "medium" : "hard";
      reasons.push(`Breaks often: ${hist.errors} of ${hist.runs} recent runs failed`);
      if (peerOther) reasons.push(`Same ${fam.label} adapter works for ${peerOther.city}`);
    } else if (s.status === "error") {
      level = "easy";
      reasons.push(peerOther ? `Same ${fam.label} adapter works for ${peerOther.city}` : "Already automated; fix the failing run");
      if (hist && hist.runs) reasons.push(`${hist.runs - hist.errors} of ${hist.runs} recent runs succeeded`);
    } else {
      level = "easy";
      reasons.push(hist && hist.runs ? `Automated; ${hist.runs - hist.errors} of ${hist.runs} recent runs succeeded` : "Already automated");
    }
  } else if (!s.platform || /unknown/i.test(s.platform)) {
    level = "hard";
    reasons.push("Platform unknown; check the site first");
  } else if (fam && peerOther && fam.kind !== "widget") {
    level = "easy";
    reasons.push(`Reuse the ${fam.label} adapter already running for ${peerOther.city}`);
  } else if (fam && fam.kind === "feed") {
    level = "easy";
    reasons.push(`${fam.label} publishes a structured feed`);
  } else if (fam && fam.kind === "api") {
    level = "medium";
    reasons.push(`${fam.label}: organizer-level API only`);
  } else if (fam && fam.kind === "widget") {
    level = "medium";
    reasons.push(`${fam.label} is a JS widget; needs Browser Run (1 request per 10 s)`);
    if (peerOther) reasons.push(`Browser Run already used for ${peerOther.city}`);
  } else {
    level = "hard";
    reasons.push("Bespoke site; keep manual, LLM discovery, or a batched sweep");
  }
  if (hist && hist.lastError && /\b(403|429)\b|forbidden|blocked/i.test(hist.lastError)) {
    if (level === "easy") level = "medium";
    reasons.push("Site has blocked our requests (403/429) recently");
  } else if (hist && hist.lastError && /too many subrequests/i.test(hist.lastError)) {
    reasons.push("Hits the Worker subrequest cap; split across cadences");
  }
  if (s.mode !== "auto" && s.upcoming > 0 && s.upcoming <= 3 && !s.furthest) {
    reasons.push(`Low yield: ${s.upcoming} recurring listing${s.upcoming === 1 ? "" : "s"}`);
  }
  return { level, family: fam ? fam.label : null, reasons };
}

// Ranking rules, tuned so only a handful of sources surface at once:
//  - "Unknown" platforms are left out entirely (nothing actionable to rank).
//  - Status and how soon dated events run out drive urgency.
//  - "No upcoming events" only scores high when the city is thin; an empty
//    single-venue source in Boulder barely changes what families see.
//  - Low-yield manual sources (three or fewer recurring listings, nothing
//    dated, or nothing at all) outside thin cities are discounted.
//  - Failing sources that feed many events get a volume bump.
const TRIAGE_SHOW_THRESHOLD = 45;
function computeTriagePriority(s, cityTotal) {
  if (!s.platform || /unknown/i.test(s.platform)) {
    return { score: 0, reason: "Platform unknown, not ranked", excluded: true };
  }
  if (s.status === "fresh" && (s.runway_days === null || s.runway_days > 28)) {
    return { score: 0, reason: "Healthy" };
  }
  const cityWeight = cityTotal < 20 ? 1 : cityTotal < 50 ? 0.3 : 0.15;
  let score = { error: 30, empty: 15, stale: 18, aging: 6, fresh: 0 }[s.status] || 0;
  const drivers = [];
  if (s.runway_days !== null) {
    score += Math.max(0, RUNWAY_WINDOW_DAYS - s.runway_days) / RUNWAY_WINDOW_DAYS * 40;
    if (s.runway_days <= 21) drivers.push(s.runway_days <= 0 ? "Dated events end today" : `Dated events end in ${s.runway_days} days`);
  } else if (!s.upcoming) {
    score += 10 + 30 * cityWeight;
    drivers.push("No upcoming events");
  } else {
    score += 5; // recurring-only: still showing something, just nothing new or seasonal
  }
  if (cityTotal < 20) { score += 25; drivers.unshift(`${s.city} has only ${cityTotal} events in the next 30 days`); }
  else if (cityTotal < 50) { score += 12; drivers.push(`${s.city} is thin (${cityTotal} in 30 days)`); }
  if (s.status === "error" && s.upcoming) {
    score += Math.min(s.upcoming, 200) / 200 * 30;
    drivers.push(`Feeds ${s.upcoming} upcoming events`);
  }
  if (s.mode !== "auto" && s.upcoming <= 3 && !s.furthest && cityTotal >= 20) score *= 0.6;
  if (s.status === "error" && !drivers.length) drivers.push("Last run failed");
  if (!drivers.length) drivers.push(s.detail);
  score = Math.round(score);
  return { score, reason: drivers[0], drivers, show: score >= TRIAGE_SHOW_THRESHOLD };
}

function enrichSourcesForTriage(sources, cities, runHistory) {
  const today = Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  const cityTotals = new Map(cities.map((c) => [c.city, c.total]));
  const healthyAutoByFamily = new Map();
  for (const s of sources) {
    const fam = platformFamily(s);
    if (fam && s.mode === "auto" && s.status === "fresh" && !healthyAutoByFamily.has(fam.key)) healthyAutoByFamily.set(fam.key, s);
  }
  for (const s of sources) {
    s.runway_days = s.furthest ? Math.round((Date.parse(s.furthest + "T00:00:00Z") - today) / 86400000) : null;
    s.run_history = (s.source_key && runHistory.get(s.source_key)) || runHistory.get(s.platform) || null;
  }
  for (const s of sources) {
    s.ease = assessAutomationEase(s, { runHistory, healthyAutoByFamily });
    // Multi-city sources don't belong to one city's thinness score.
    const cityTotal = /multi/i.test(s.city || "") ? 999 : (cityTotals.get(s.city) ?? 0);
    s.priority = computeTriagePriority(s, cityTotal);
  }
}


async function handleManualSourceGaps(env) {
  const { results: sources } = await env.DB.prepare(
    `SELECT id, city, platform, source_key FROM scrape_sources
     WHERE mode = 'manual' AND enabled = 1
       AND (source_key IS NULL OR source_key NOT LIKE 'llm_discovery_%')`
  ).all();

  const emptySources = [];
  const unmappedSources = [];
  for (const src of sources) {
    const keyword = MANUAL_SOURCE_KEYWORDS[src.id];
    if (!keyword) {
      unmappedSources.push({ id: src.id, city: src.city, platform: src.platform });
      continue;
    }
    // "Has future events" = an upcoming dated/seasonal occurrence, OR any
    // weekly/monthly row at all (those don't carry their own end date, so
    // simply existing counts -- whether that recurring row is itself
    // stale is a job for the coverage-alerts feature, not this one).
    const { results: hit } = await env.DB.prepare(
      `SELECT 1 FROM events
       WHERE source LIKE ?
         AND (
           (event_date IS NOT NULL AND event_date >= date('now'))
           OR event_date IS NULL
         )
       LIMIT 1`
    ).bind(`%${keyword}%`).all();
    if (hit.length === 0) {
      emptySources.push({ id: src.id, city: src.city, platform: src.platform, keyword });
    }
  }
  return json({ emptySources, unmappedSources, checkedCount: sources.length, generatedAt: new Date().toISOString() });
}

// ── RECOMMENDED SECTION ADOPTION ── the "relevant to me" feature (tier 1,
// 2026-09) is entirely client-side/localStorage otherwise -- this is the
// ONLY place any signal about it reaches the server at all, fed by
// saw_recommended on page_views and from_recommended on link_clicks (both
// set client-side, see index.html). Deliberately just impressions/clicks/
// CTR for now, not a full breakdown by category or city -- adoption of a
// still feature-flagged-off feature doesn't need more than "is this worth
// finishing and turning on," and that's answerable with three numbers.
async function handleRecommendedAdoption(env) {
  const { results: impressionRows } = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE saw_recommended = 1 AND viewed_at >= datetime('now', '-7 days')`
  ).all();
  const { results: clickRows } = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks WHERE from_recommended = 1 AND clicked_at >= datetime('now', '-7 days')`
  ).all();
  const { results: voteRows } = await env.DB.prepare(
    `SELECT vote, COUNT(*) AS n FROM recommended_feedback WHERE submitted_at >= datetime('now', '-7 days') GROUP BY vote`
  ).all();
  const impressions = impressionRows[0]?.n || 0;
  const clicks = clickRows[0]?.n || 0;
  const ctr = impressions > 0 ? Math.round((clicks / impressions) * 1000) / 10 : null; // one decimal place, null (not 0) when there's no traffic to compute a rate from at all
  const votesUp = voteRows.find((r) => r.vote === "up")?.n || 0;
  const votesDown = voteRows.find((r) => r.vote === "down")?.n || 0;
  return json({ impressions, clicks, ctr, votesUp, votesDown, windowDays: 7, generatedAt: new Date().toISOString() });
}

// Tiny feedback loop on the recommended section itself -- "was this
// helpful," shown once per person (see index.html) so it's a light-touch
// signal, not a recurring nag. session_id is optional/best-effort here
// (not required the way experiment logging is) since this can fire even
// for someone outside the A/B experiment (e.g. viewing via ?ff_recommended=1
// directly) -- a vote is worth recording either way.
async function handleRecommendedFeedback(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid body" }, 400); }
  if (body.vote !== "up" && body.vote !== "down") return json({ error: "vote must be 'up' or 'down'" }, 400);
  const sessionId = body.experimentSessionId ? String(body.experimentSessionId).slice(0, 64) : null;
  await env.DB.prepare(
    `INSERT INTO recommended_feedback (session_id, vote) VALUES (?, ?)`
  ).bind(sessionId, body.vote).run();
  return json({ ok: true });
}

// ── RECOMMENDED SECTION A/B EXPERIMENT ── control/treatment split at
// 50/50, assigned client-side once and persisted in localStorage (see
// index.html). This is deliberately a DIFFERENT question than adoption
// above: adoption measures "do people click the strip once shown it";
// this measures "does showing it change whether the session engages with
// Playroute at all" -- the one that actually justifies turning the
// feature fully on. Control sessions never see the strip, so there's no
// control-arm strip-CTR to compare treatment's against; the shared
// metric that exists in BOTH arms is "did this session click anything."
//
// Directional-read philosophy, not a formal pre-registered stopping rule
// (per instruction, 2026-09): always returns the current best read,
// including the required-sample-size-for-80%-power calculation based on
// the effect size observed SO FAR -- which will itself keep moving as
// more data comes in. That number is a "how far along" indicator, not a
// target to hit before looking; the p-value/significance read is shown
// at any sample size, just honestly labeled when it's still small.
const normalCdf = (z) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
};
function twoProportionZTest(x1, n1, x2, n2) {
  if (n1 === 0 || n2 === 0) return { p1: n1 ? x1 / n1 : null, p2: n2 ? x2 / n2 : null, diff: null, z: null, pValue: null };
  const p1 = x1 / n1, p2 = x2 / n2;
  const pooled = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (se === 0) return { p1, p2, diff: p2 - p1, z: 0, pValue: 1 };
  const z = (p2 - p1) / se;
  return { p1, p2, diff: p2 - p1, z, pValue: 2 * (1 - normalCdf(Math.abs(z))) };
}
// Significance threshold for the recommended A/B test: 80% confidence
// (two-tailed alpha = 0.20), chosen by the owner for directional reads.
const EXPERIMENT_ALPHA = 0.2;
function sampleSizeForPower(p1, p2, power = 0.8) {
  if (p1 === null || p2 === null || p1 === p2) return null;
  const zAlpha = 1.281552; // two-tailed, alpha=0.20 (80% confidence)
  const zBeta = power === 0.8 ? 0.841621 : 1.281552; // 80% or 90% -- only these two supported, matches the UI's own choice
  const pBar = (p1 + p2) / 2;
  const num = Math.pow(zAlpha * Math.sqrt(2 * pBar * (1 - pBar)) + zBeta * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2)), 2);
  const den = Math.pow(p2 - p1, 2);
  return Math.ceil(num / den);
}

async function handleExperimentExposure(request, env) {
  let body = {};
  try { body = await request.json(); } catch {}
  const arm = body.experimentArm;
  const sid = body.experimentSessionId ? String(body.experimentSessionId).slice(0, 64) : null;
  if (!sid || (arm !== "treatment" && arm !== "control")) return json({ error: "arm + session required" }, 400);
  await env.DB.prepare(
    `INSERT INTO experiment_sessions (session_id, arm, engaged, exposed) VALUES (?, ?, 0, 1)
     ON CONFLICT(session_id) DO UPDATE SET exposed = 1`
  ).bind(sid, arm).run();
  return json({ ok: true });
}

// Per-arm metrics for the admin card. "Engaged" = any click; "clicked
// through" = at least one "View source" click (the real referral CTR);
// "expanded" = at least one event card opened. Rates are per session.
async function handleRecommendedExperiment(env) {
  const { results } = await env.DB.prepare(
    `SELECT arm, COUNT(*) AS sessions, SUM(engaged) AS engaged,
       SUM(detail_views > 0) AS expanded_sessions, SUM(source_clicks > 0) AS clickthrough_sessions,
       SUM(detail_views) AS detail_views, SUM(source_clicks) AS source_clicks,
       SUM(exposed) AS exposed, SUM(rec_clicks) AS rec_clicks, MIN(created_at) AS started_at
     FROM experiment_sessions GROUP BY arm`
  ).all();
  const pick = (arm) => results.find((r) => r.arm === arm) || { sessions: 0, engaged: 0, expanded_sessions: 0, clickthrough_sessions: 0, detail_views: 0, source_clicks: 0, exposed: 0, rec_clicks: 0 };
  const c = pick("control"), t = pick("treatment");
  // Thumbs up/down on the recommended strip, attributed to an arm through the
  // experiment session id the client now sends with each vote. Votes from
  // before that fix (or from someone outside the experiment, e.g. via
  // ?ff_recommended=1) have no matching session and are reported separately.
  const { results: voteRows } = await env.DB.prepare(
    `SELECT COALESCE(es.arm, 'unattributed') AS arm, f.vote, COUNT(*) AS n
     FROM recommended_feedback f LEFT JOIN experiment_sessions es ON es.session_id = f.session_id
     GROUP BY COALESCE(es.arm, 'unattributed'), f.vote`
  ).all();
  const votes = (arm, vote) => (voteRows || []).find((r) => r.arm === arm && r.vote === vote)?.n || 0;
  const metric = (key) => {
    const r = twoProportionZTest(c[key] || 0, c.sessions || 0, t[key] || 0, t.sessions || 0);
    const need = sampleSizeForPower(r.p1, r.p2, 0.8);
    return { control: r.p1, treatment: r.p2, liftPct: r.p1 ? Math.round(((r.p2 - r.p1) / r.p1) * 1000) / 10 : null, pValue: r.pValue, significant: r.pValue !== null && r.pValue < EXPERIMENT_ALPHA, sessionsNeededPerArm: need };
  };
  const perSession = (x) => (x.sessions ? Math.round(((x.detail_views || 0) / x.sessions) * 100) / 100 : null);
  const armOut = (x, arm) => ({ sessions: x.sessions || 0, engaged: x.engaged || 0, expanded: x.expanded_sessions || 0, clickedThrough: x.clickthrough_sessions || 0, detailViews: x.detail_views || 0, sourceClicks: x.source_clicks || 0, exposed: x.exposed || 0, recClicks: x.rec_clicks || 0, expandsPerSession: perSession(x), votesUp: votes(arm, "up"), votesDown: votes(arm, "down") });
  const started = [c.started_at, t.started_at].filter(Boolean).sort()[0] || null;
  return json({
    startedAt: started,
    control: armOut(c, "control"),
    treatment: armOut(t, "treatment"),
    metrics: { engaged: metric("engaged"), expanded: metric("expanded_sessions"), clickedThrough: metric("clickthrough_sessions") },
    unattributedVotes: { up: votes("unattributed", "up"), down: votes("unattributed", "down") },
    // Which numbers are site-wide vs strip-only, so the admin can say so.
    scope: {
      siteWide: ["sessions", "engaged", "expanded", "clickedThrough", "detailViews", "sourceClicks", "expandsPerSession"],
      recommendedWidgetOnly: ["exposed", "recClicks", "votesUp", "votesDown", "unattributedVotes"]
    },
    generatedAt: new Date().toISOString()
  });
}


async function handleStats(env) {

  const todayStart = mountainMidnightTodayUTC();
  const weekStart = mountainMidnightThisWeekUTC();
  const yesterdayStart = mountainMidnightYesterdayUTC();
  const prevWeekStart = mountainMidnightPrevWeekUTC();
  const monthStart = mountainMidnightThisMonthUTC();
  // Every "this week" metric below is week-to-date (Monday midnight MT to now),
  // because the weekly visitor-hash salt rotates at that same boundary for
  // privacy. Comparing Mon-Wed against a full prior week made Wednesdays look
  // like a 60% crash, so "prev" windows now stop at the same elapsed point of
  // last week (a like-for-like pace comparison). The full prior week is still
  // reported as weekly_active_users_prev_full.
  const sqliteMs = (t) => Date.parse(String(t).replace(" ", "T") + "Z");
  const prevWeekSameTime = toSqliteUTCString(new Date(sqliteMs(prevWeekStart) + (Date.now() - sqliteMs(weekStart))));
  const prevMonthStart = mountainMidnightPrevMonthUTC();
  // Filtering to US only — the product is Colorado-specific and country-level
  // geo (from Cloudflare's edge) is reliable enough as the filter. Visitor
  // city/state breakdowns were removed from the admin on purpose.
  const US = `AND country = 'US'`;

  const dau = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? ${US}`
  ).bind(todayStart).first();
  // "Yesterday" as a comparison window: from yesterday's midnight up to (not
  // including) today's midnight -- a clean full-day window, not "last 24h".
  const dauPrev = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? AND viewed_at < ? ${US}`
  ).bind(yesterdayStart, todayStart).first();
  const wau = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? ${US}`
  ).bind(weekStart).first();
  const wauPrev = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? AND viewed_at < ? ${US}`
  ).bind(prevWeekStart, prevWeekSameTime).first();
  const wauPrevFull = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? AND viewed_at < ? ${US}`
  ).bind(prevWeekStart, weekStart).first();
  // MAU uses visitor_hash_month, NOT visitor_hash -- the weekly hash rotates
  // every Monday, so counting DISTINCT visitor_hash across a full calendar
  // month would span 4-5 salt rotations and overcount real unique visitors.
  // See currentMonthSalt() for why this needed its own hash column.
  const mau = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash_month) AS n FROM page_views WHERE viewed_at >= ? ${US}`
  ).bind(monthStart).first();
  const mauPrev = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash_month) AS n FROM page_views WHERE viewed_at >= ? AND viewed_at < ? ${US}`
  ).bind(prevMonthStart, monthStart).first();
  const totalViewsThisWeek = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE viewed_at >= ? ${US}`
  ).bind(weekStart).first();
  const totalViewsPrevWeek = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE viewed_at >= ? AND viewed_at < ? ${US}`
  ).bind(prevWeekStart, prevWeekSameTime).first();
  const byDevice = await env.DB.prepare(
    `SELECT device_type, COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? ${US} GROUP BY device_type`
  ).bind(weekStart).all();

  // Visits that came specifically from clicking the link in a digest email
  // (tagged ?src=newsletter) — lets you see whether the newsletter is
  // actually driving people back into the app, separate from organic visits.
  const newsletterVisits1d = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE viewed_at >= ? ${US} AND source = 'newsletter'`
  ).bind(todayStart).first();
  const newsletterVisits7d = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE viewed_at >= ? ${US} AND source = 'newsletter'`
  ).bind(weekStart).first();
  const newsletterVisits7dPrev = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE viewed_at >= ? AND viewed_at < ? ${US} AND source = 'newsletter'`
  ).bind(prevWeekStart, prevWeekSameTime).first();
  const newsletterVisitors7d = await env.DB.prepare(
    `SELECT COUNT(DISTINCT visitor_hash) AS n FROM page_views WHERE viewed_at >= ? ${US} AND source = 'newsletter'`
  ).bind(weekStart).first();

  // Click tracking (source links, "Open in Maps" on playgrounds/hikes, and
  // the support/feedback links) grouped by category — 1-day and 7-day windows.
  const clicksByType1d = await env.DB.prepare(
    `SELECT category, COUNT(*) AS n FROM link_clicks WHERE clicked_at >= ? GROUP BY category ORDER BY n DESC`
  ).bind(todayStart).all();
  const clicksByType7d = await env.DB.prepare(
    `SELECT category, COUNT(*) AS n FROM link_clicks WHERE clicked_at >= ? GROUP BY category ORDER BY n DESC`
  ).bind(weekStart).all();
  const totalClicks1d = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks WHERE clicked_at >= ?`
  ).bind(todayStart).first();
  const totalClicks7d = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks WHERE clicked_at >= ?`
  ).bind(weekStart).first();
  const totalClicks7dPrev = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks WHERE clicked_at >= ? AND clicked_at < ?`
  ).bind(prevWeekStart, prevWeekSameTime).first();

  // "Events discovered, all time" — a promotable number for the app itself.
  // Counts every real signal someone found an event useful: expanding a card
  // to read details, clicking through to the source, or adding it to their
  // calendar. Deliberately excludes "Open in Maps" clicks on playgrounds/hikes
  // and the coffee/feedback links, since those aren't about discovering an
  // event. Note: this counts actions, not deduplicated unique events — someone
  // expanding, then clicking source, then adding to calendar for the same
  // event counts as 3, which is an honest reflection of engagement depth,
  // not an inflated number pretending to be unique events. No "previous
  // period" here on purpose -- it's a cumulative all-time counter, so a
  // period-over-period comparison wouldn't mean anything.
  const eventsDiscoveredAllTime = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks WHERE category NOT IN ('playground','hike','support')`
  ).first();

  const dauN = dau?.n || 0, dauPrevN = dauPrev?.n || 0;
  const wauN = wau?.n || 0, wauPrevN = wauPrev?.n || 0;
  const mauN = mau?.n || 0, mauPrevN = mauPrev?.n || 0;
  const views7dN = totalViewsThisWeek?.n || 0, views7dPrevN = totalViewsPrevWeek?.n || 0;
  const clicks7dN = totalClicks7d?.n || 0, clicks7dPrevN = totalClicks7dPrev?.n || 0;
  const newsletter7dN = newsletterVisits7d?.n || 0, newsletter7dPrevN = newsletterVisits7dPrev?.n || 0;

  // --- All-time metrics ---------------------------------------------------
  // Meant for advertiser-facing numbers, not day-to-day monitoring. Pulls
  // from the same page_views/link_clicks tables, just with no date filter.
  // IMPORTANT: "all time" really means "since analytics tracking started"
  // (see tracking_since below) — the README already notes tracking doesn't
  // cover the app's full history, so don't quote these as if they do.
  const trackingSince = await env.DB.prepare(
    `SELECT MIN(viewed_at) AS d FROM page_views WHERE country = 'US'`
  ).first();
  const pageViewsAllTime = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM page_views WHERE country = 'US'`
  ).first();
  // "All-time" unique visitors, patched to reduce (not eliminate) the same
  // overcounting problem MAU had to solve. visitor_hash rotates weekly, so
  // COUNT(DISTINCT visitor_hash) across the app's entire lifetime spans
  // every weekly rotation since tracking_since -- a single real visitor who
  // returns across multiple weeks gets counted once per week they showed up.
  //
  // Fix: prefer visitor_hash_month (rotates monthly, ~4x fewer rotations
  // per year than the weekly hash) wherever it's populated, and only fall
  // back to visitor_hash for rows written before this column existed. That
  // fallback period is small and fixed (everything before this deploy) and
  // won't grow, so its contribution to the overcount shrinks over time as a
  // share of total traffic.
  //
  // This is a real improvement, not a full fix -- visitor_hash_month still
  // rotates, so a visitor active in both July and September is still two
  // distinct hashes. A fully accurate all-time unique count would need a
  // non-rotating (or very-long-rotating) identifier, which is a deliberate
  // trade this app doesn't make -- see currentWeekSalt()'s privacy comment.
  // If a truly accurate lifetime number ever matters more than the current
  // privacy model, that's a product decision, not just a query fix.
  const uniqueVisitorsAllTime = await env.DB.prepare(
    `SELECT COUNT(DISTINCT COALESCE(visitor_hash_month, visitor_hash)) AS n FROM page_views WHERE country = 'US'`
  ).first();
  const linkClicksAllTime = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks`
  ).first();
  const activeSubscribers = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM subscribers WHERE active = 1`
  ).first();
  const contentCounts = await env.DB.prepare(
    `SELECT
      (SELECT COUNT(*) FROM events) AS events,
      (SELECT COUNT(*) FROM playgrounds) AS playgrounds,
      (SELECT COUNT(*) FROM hikes) AS hikes,
      (SELECT COUNT(*) FROM (SELECT city FROM playgrounds UNION SELECT city FROM hikes UNION SELECT city FROM events)) AS cities`
  ).first();

  const uniqueAllTimeN = uniqueVisitorsAllTime?.n || 0;

  return json({
    monthly_active_users: mauN,
    monthly_active_users_prev: mauPrevN,
    monthly_active_users_change_pct: pctChange(mauN, mauPrevN),
    weekly_active_users: wauN,
    weekly_active_users_prev: wauPrevN,
    weekly_active_users_change_pct: pctChange(wauN, wauPrevN),
    weekly_active_users_prev_full: wauPrevFull?.n || 0,
    week_comparison: "week-to-date vs the same elapsed time last week",
    daily_active_users: dauN,
    daily_active_users_prev: dauPrevN,
    daily_active_users_change_pct: pctChange(dauN, dauPrevN),
    page_views_7d: views7dN,
    page_views_7d_prev: views7dPrevN,
    page_views_7d_change_pct: pctChange(views7dN, views7dPrevN),
    by_device_7d: byDevice.results || [],
    newsletter_visits_1d: newsletterVisits1d?.n || 0,
    newsletter_visits_7d: newsletter7dN,
    newsletter_visits_7d_prev: newsletter7dPrevN,
    newsletter_visits_7d_change_pct: pctChange(newsletter7dN, newsletter7dPrevN),
    newsletter_unique_visitors_7d: newsletterVisitors7d?.n || 0,
    link_clicks_1d: totalClicks1d?.n || 0,
    link_clicks_7d: clicks7dN,
    link_clicks_7d_prev: clicks7dPrevN,
    link_clicks_7d_change_pct: pctChange(clicks7dN, clicks7dPrevN),
    link_clicks_by_type_1d: clicksByType1d.results || [],
    link_clicks_by_type_7d: clicksByType7d.results || [],
    events_discovered_all_time: eventsDiscoveredAllTime?.n || 0,
    all_time: {
      tracking_since: trackingSince?.d || null,
      page_views: pageViewsAllTime?.n || 0,
      unique_visitors: uniqueAllTimeN,
      link_clicks: linkClicksAllTime?.n || 0,
      active_subscribers: activeSubscribers?.n || 0,
      total_events: contentCounts?.events || 0,
      total_playgrounds: contentCounts?.playgrounds || 0,
      total_hikes: contentCounts?.hikes || 0,
      cities_covered: contentCounts?.cities || 0
    }
  });
}

async function upsertEvent(env, ev) {
  await env.DB.prepare(
    `INSERT INTO events
      (title, source, city, category, cost, age_min, age_max, day_of_week,
       start_time, display_time, recurrence, event_date, note, source_url,
       verified, libcal_event_id, season_start, season_end, source_id, duration_minutes, last_scraped_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(libcal_event_id) WHERE libcal_event_id IS NOT NULL DO UPDATE SET
       title=excluded.title,
       source=excluded.source,
       city=excluded.city,
       cost=excluded.cost,
       age_min=excluded.age_min,
       age_max=excluded.age_max,
       day_of_week=excluded.day_of_week,
       start_time=excluded.start_time,
       display_time=excluded.display_time,
       event_date=excluded.event_date,
       note=excluded.note,
       source_url=excluded.source_url,
       verified=excluded.verified,
       season_start=excluded.season_start,
       season_end=excluded.season_end,
       source_id=excluded.source_id,
       duration_minutes=COALESCE(excluded.duration_minutes, events.duration_minutes),
       last_scraped_at=CURRENT_TIMESTAMP
     ON CONFLICT(title, city, source, day_of_week, start_time, COALESCE(event_date,'')) DO UPDATE SET
       category=excluded.category,
       cost=excluded.cost,
       age_min=excluded.age_min,
       age_max=excluded.age_max,
       recurrence=excluded.recurrence,
       note=excluded.note,
       source_url=excluded.source_url,
       verified=excluded.verified,
       libcal_event_id=excluded.libcal_event_id,
       season_start=excluded.season_start,
       season_end=excluded.season_end,
       source_id=excluded.source_id,
       duration_minutes=COALESCE(excluded.duration_minutes, events.duration_minutes),
       last_scraped_at=CURRENT_TIMESTAMP`
  ).bind(
    ev.title,
    ev.source,
    ev.city,
    ev.category,
    ev.cost,
    ev.age_min,
    ev.age_max,
    ev.day_of_week ?? null,
    ev.start_time,
    ev.display_time,
    ev.recurrence,
    ev.event_date ?? null,
    ev.note,
    ev.source_url,
    ev.verified,
    ev.libcal_event_id,
    ev.season_start ?? null,
    ev.season_end ?? null,
    ev.source_id ?? null,
    eventMinutes(ev)
  ).run();
}

// Boulder and Erie each get their own runner (rather than one runner
// looping both) so they're tracked and error-isolated separately in
// scrape_sources — one failing shouldn't obscure the other's last_run_at.
// Boulder Public Library moved off LibCal to Communico (~2026-09-28): the
// old iCal feed and every calendar.boulderlibrary.org/event/<id> link now
// 404/403. The Communico XML export works and has clean structured fields
// (same platform as Anythink). It has no per-event link, so source_url is
// the branch-filtered listing. Each request returns ~12 days from `start`,
// so we fetch a few windows to cover ~5 weeks. Kept under the existing
// boulder_ical source_key so no scrape_sources change is needed to run it.
const BOULDER_COMMUNICO_URL = "https://api.communico.co/v2/boulderlibrary/events/export.xml";
const BOULDER_WINDOW_STARTS = [0, 12, 24]; // days from today
// Hard horizon: the export can return far more than ~12 days per request (a
// 2026-10-02 run queued events through Aug 2027), so cap what we keep and
// skip later windows once the horizon is already covered.
const BOULDER_HORIZON_DAYS = 35;
// Ages values seen in the export: "Birth to age 5", "Ages 5 to 8",
// "Ages 9 to 11", "Ages 12 to 18", "Ages 18+", "All ages". The old feed was
// birth-5 only; keep young kids and all-ages, drop 9+ and adult-only.
function parseBoulderAges(raw) {
  let min = 99, max = -1, kid = false, allAges = false;
  for (const tag of String(raw || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean)) {
    if (/all ages/.test(tag)) { allAges = true; continue; }
    if (/18\s*\+|adult/.test(tag)) continue;
    const birth = /birth/.test(tag);
    const nums = (tag.match(/\d+/g) || []).map(Number);
    const lo = birth ? 0 : nums[0];
    const hi = nums.length ? nums[nums.length - 1] : null;
    if (lo === undefined || hi === null || lo >= 9) continue;
    kid = true; min = Math.min(min, lo); max = Math.max(max, hi);
  }
  if (kid) return { age_min: min, age_max: max };
  // "All ages" alone is too broad here (HiSET tutoring, concerts, makerspace
  // studios carry it), so the caller only keeps it with a kid/family title.
  return allAges ? { age_min: 0, age_max: 12, allAgesOnly: true } : null;
}
const BOULDER_KID_TITLE_RE = /\b(kids?|child|children|famil(y|ies)|toddlers?|bab(y|ies)|preschool|story ?time|storytime|tots?|little|pajama|lego|sensory|play(time|group|date)?|puppet|stay & play|music & movement)\b/i;
const BOULDER_SKIP_TITLE_RE = /school visit|class visit|hiset|tutoring|open studio|esl|english conversation|citizenship|tax help|book club|book group/i;

function boulderBranchUrl(location) {
  return `https://calendar.boulderlibrary.org/events/?l=${encodeURIComponent(location || "Main Library").replace(/%20/g, "+")}`;
}

async function fetchBoulderCommunico(env) {
  const now = new Date();
  const today = toMountainDateStr(now);
  const horizon = toMountainDateStr(new Date(now.getTime() + BOULDER_HORIZON_DAYS * 864e5));
  const candidates = [], seen = new Set();
  let furthestSeen = today;
  for (const offset of BOULDER_WINDOW_STARTS) {
    if (furthestSeen >= horizon) break; // earlier window already reached the horizon
    const start = toMountainDateStr(new Date(now.getTime() + offset * 864e5));
    const { text: xml } = await fetchTextWithFallback(env, `${BOULDER_COMMUNICO_URL}?start=${start}`,
      { Accept: "application/xml,text/xml;q=0.9,*/*;q=0.8", Referer: "https://calendar.boulderlibrary.org/" },
      `Boulder Communico export (start=${start})`);
    const eventRe = /<event>([\s\S]*?)<\/event>/g;
    let m;
    while ((m = eventRe.exec(xml)) !== null) {
      // One pass over the event's child tags (cheaper than a new RegExp per field).
      const fields = {};
      const tagRe = /<(\w+)>([\s\S]*?)<\/\1>/g;
      let t;
      while ((t = tagRe.exec(m[1])) !== null) fields[t[1]] = t[2];
      const field = (tag) => {
        if (!fields[tag]) return "";
        const v = decodeHtmlEntities(fields[tag].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/, "$1")).trim();
        if (!v.includes("\uFFFD")) return v;
        // The bytes decoded cleanly but the export itself sent U+FFFD.
        console.warn(`[boulder] U+FFFD in ${tag} from the export; repaired: "${v.slice(0, 80)}"`);
        return repairReplacementChars(v);
      };
      const location = field("Location");
      if (!location || /virtual|online/i.test(location)) continue; // a place families can go
      const ages = parseBoulderAges(field("Ages"));
      if (!ages) continue;
      const title = field("Title");
      const monthDay = field("Date");
      const weekday = field("Weekday");
      const startLabel = field("StartTime");
      const endLabel = field("EndTime");
      const startTime = to24HourAnythink(startLabel);
      if (!title || !monthDay || !weekday || !startTime) continue;
      // The calendar shows a "Canceled" badge while the title stays the same
      // (Craft Storytime, Nov 2026), so check the description and every other
      // field too, not just a leading "Cancel" in the title. Dropping it here
      // also lets the weekly verification flag the live copy for removal.
      if (looksCancelled(title, field("ShortDescription"), Object.keys(fields).filter((k) => k !== "Title").map(field)) || BOULDER_SKIP_TITLE_RE.test(title)) continue;
      if (ages.allAgesOnly && !BOULDER_KID_TITLE_RE.test(title)) continue;
      const resolved = communicoEventDate(field, now);
      if (!resolved) continue;
      const eventDate = resolved.date;
      if (resolved.snapped) console.warn(`[boulder] date snapped to ${resolved.weekday}: "${title}" ${monthDay} -> ${eventDate}`);
      if (eventDate > furthestSeen) furthestSeen = eventDate;
      if (eventDate < today || eventDate > horizon) continue;
      const room = field("RoomName");
      const sig = `${title}|${eventDate}|${startTime}|${location}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      const desc = field("ShortDescription").replace(/\s+/g, " ").trim();
      candidates.push({
        title,
        // Same "Boulder Public Library — Room, Branch" shape the old iCal
        // feed produced, so duplicate checks against live rows still match.
        source: `Boulder Public Library — ${room ? `${room}, ` : ""}${location}`,
        city: "Boulder",
        category: "library",
        cost: "free",
        age_min: ages.age_min,
        age_max: ages.age_max,
        day_of_week: weekday,
        start_time: startTime,
        display_time: endLabel ? `${startLabel} - ${endLabel}` : startLabel,
        recurrence: "dated",
        event_date: eventDate,
        note: desc ? desc.slice(0, 300) : null,
        source_url: boulderBranchUrl(location)
      });
    }
  }
  if (candidates.length === 0) throw new Error("Boulder Communico export returned no kid events across all windows");
  return candidates;
}
SOURCE_RUNNERS.boulder_ical = async (env) => fetchBoulderCommunico(env);
SOURCE_RUNNERS.boulder_communico = async (env) => fetchBoulderCommunico(env);
SOURCE_RUNNERS.erie_ical = async () => {
  const lib = ICAL_LIBRARIES.find((l) => l.city === "Erie");
  return fetchAndNormalizeICalFeed(lib.url, lib.city, { trustSourceFilter: lib.trustSourceFilter });
};
// Mead Public Library (High Plains Library District, opened 2026-10-03).
// 2026-10: the district iCal feed puts the ROOM ("Mead Meeting Room") in
// LOCATION, so filtering it on "Mead Public Library" never matched and the
// source queued nothing. LibCal's JSON list has a real `campus` field and
// audience tags, so use that: the district calendar (cid 8181), 100 per
// page, keep campus "Mead Public Library".
const MEAD_LIBCAL_LIST = "https://highplains.libcal.com/ajax/calendar/list?c=8181&date=0000-00-00&perpage=100&audience=&cats=&camps=&inc=0";
const MEAD_HORIZON_DAYS = 45;
// Shared HPLD LibCal campus runner: walks the district list and keeps one
// campus. Used by Mead and Carbon Valley (Firestone).
async function fetchHpldCampus({ name, isCampus, mapEvent }) {
  const today = toMountainDateStr(new Date());
  const horizon = toMountainDateStr(new Date(Date.now() + MEAD_HORIZON_DAYS * 864e5));
  const out = [];
  let seen = 0, sample = null;
  for (let page = 1; page <= 5; page++) {
    const res = await fetch(`${MEAD_LIBCAL_LIST}&page=${page}`, { headers: { "User-Agent": "PlayrouteBot/1.0 (+https://playroute.co)", Accept: "application/json" } });
    if (!res.ok) throw new Error(`HPLD LibCal list fetch failed: ${res.status}`);
    const body = await res.text();
    let data;
    try { data = JSON.parse(body); } catch (e) { throw new Error(`HPLD LibCal list wasn't JSON: ${body.slice(0, 300)}`); }
    const items = data.results || [];
    if (page === 1) sample = JSON.stringify(items.slice(0, 2)).slice(0, 900);
    for (const ev of items) {
      if (!isCampus(ev)) continue;
      seen++;
      const row = mapEvent(ev, { today, horizon });
      if (row) out.push(row);
    }
    if (items.length < 100) break; // last page
  }
  // No campus events at all (any audience) means the feed or campus name
  // changed; events that are all adult-only just means a quiet week.
  if (seen === 0) throw zeroFoundError(`${name} (no events with that campus)`, sample);
  return out;
}
async function fetchMeadLibrary() {
  return fetchHpldCampus({ name: "Mead library", isCampus: isMeadEvent, mapEvent: mapMeadEvent });
}
SOURCE_RUNNERS.mead_library = async () => fetchMeadLibrary();
// Carbon Valley Regional Library, Firestone (HPLD), added 2026-12.
SOURCE_RUNNERS.carbon_valley_library = async () =>
  fetchHpldCampus({ name: "Carbon Valley library", isCampus: isCarbonValleyEvent, mapEvent: mapCarbonValleyEvent });

// Denver Public Library (LibCal, denverlibrary.libcal.com), added 2026-11 for
// the Denver metro beta. Same list endpoint as Mead, but c=-1 (all public
// calendars) since DPL's calendar id wasn't confirmed. The default list only
// covers about ten days, so the runner reads it first and then asks for each
// later day up to the horizon (one request a day). Every branch is city
// "Denver" with the branch in `source`. Review-only like every other library
// feed.
const DPL_HORIZON_DAYS = SCRAPE_HORIZON_DAYS;
const DPL_MAX_PAGES = 10;
// List requests per run, inside the 50-subrequest Free-plan budget. When it
// runs out, the run keeps the soonest days and says so in the log.
const DPL_MAX_FETCHES = 32;
async function fetchDenverLibrary(env) {
  const today = toMountainDateStr(new Date());
  const horizon = toMountainDateStr(new Date(Date.now() + DPL_HORIZON_DAYS * 864e5));
  const out = [];
  let read = 0, inPerson = 0, sample = null, fetches = 0, lastDate = today;
  const audienceSeen = new Map();
  const seenIds = new Set();
  const getList = async (url, label) => {
    fetches++;
    const { text } = await fetchTextWithFallback(env, url,
      { Accept: "application/json", Referer: `${DPL_LIBCAL_BASE}/calendar` }, label);
    try { return JSON.parse(text).results || []; } catch { throw new Error(`Denver LibCal list wasn't JSON: ${text.slice(0, 300)}`); }
  };
  const take = (items) => {
    for (const ev of items) {
      if (ev.id != null && seenIds.has(ev.id)) continue;
      if (ev.id != null) seenIds.add(ev.id);
      read++;
      for (const a of ev.audiences || []) audienceSeen.set(a.name, (audienceSeen.get(a.name) || 0) + 1);
      if (dplBranch(ev)) inPerson++;
      const d = String(ev.startdt || "").slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d > lastDate) lastDate = d;
      const row = mapDenverEvent(ev, { today, horizon });
      if (row) out.push(row);
    }
  };
  // 1) The default list: about the next ten days, in date order.
  for (let page = 1; page <= DPL_MAX_PAGES; page++) {
    const items = await getList(`${DPL_LIBCAL_LIST}&page=${page}`, `Denver LibCal list (page ${page})`);
    if (page === 1) sample = JSON.stringify(items.slice(0, 2)).slice(0, 900);
    take(items);
    if (items.length < 100 || lastDate > horizon) break;
  }
  // 2) Each later day on its own. The last day the default list reached is
  // read again in case the list stopped partway through it; ids dedupe it.
  let capped = null;
  for (const day of dplDays(lastDate, horizon)) {
    if (fetches >= DPL_MAX_FETCHES) { capped = day; break; }
    for (let page = 1; page <= 3; page++) {
      const items = await getList(`${dplDayListUrl(day)}&page=${page}`, `Denver LibCal ${day} (page ${page})`);
      take(items);
      if (items.length < 100 || fetches >= DPL_MAX_FETCHES) break;
    }
  }
  if (capped) console.warn(`[dpl] request budget used up; read through the day before ${capped}, horizon ${horizon}`);
  if (read === 0) throw zeroFoundError("Denver LibCal list (no events)", sample);
  // Events exist but none for young kids: the audience labels probably
  // changed, so name them instead of reporting "ok, 0 found".
  if (out.length === 0) throw new Error(`Denver LibCal: read ${read} events (${inPerson} at a branch) but kept none for young kids. Audiences seen: ${JSON.stringify([...audienceSeen].slice(0, 25))}`);
  return out;
}
SOURCE_RUNNERS.denver_library = async (env) => fetchDenverLibrary(env);
SOURCE_RUNNERS.lafayette_ical = async () => {
  const lib = ICAL_LIBRARIES.find((l) => l.city === "Lafayette");
  return fetchAndNormalizeICalFeed(lib.url, lib.city, { trustSourceFilter: lib.trustSourceFilter });
};

// ---------------------------------------------------------------------
// Broomfield Library (compass.broomfield.org). Uses /events/list, not
// /events/upcoming: upcoming's text has no per-event date. The list's date
// line reads "Monday, December 23, 2024 at 4:00pm - 5:00pm". (Pages seen
// through Claude's fetch tool showed late-2024 dates -- a stale cache on
// that tool's side, not what the Worker receives.)
// 2026-10: the original parser split the page into lines with a custom
// HTML-to-lines converter and a rigid field-order regex; it never matched
// the Worker's real fetch and the source queued nothing. Now parsed by the
// shared Library Market parser (flat text per /event/ link, both date
// formats), which is what works for Lyons.

// Broomfield's own audience taxonomy, mapped to age ranges. Events tagged
// with NONE of these (i.e. only Adults/55+/Teens) are filtered out
// entirely rather than queued -- this source covers the whole library's
// calendar, most of which (tech tutoring, adult book clubs, etc.) is
// correctly out of scope for a kids/family app.
function ageFromBroomfieldGroups(groupText) {
  const g = (groupText || "").toLowerCase();
  let min = null, max = null;
  const widen = (lo, hi) => {
    if (min === null || lo < min) min = lo;
    if (max === null || hi > max) max = hi;
  };
  if (g.includes("birth to pre-k") || g.includes("birth")) widen(0, 5);
  if (g.includes("elementary")) widen(5, 11);
  if (g.includes("tweens")) widen(10, 13);
  if (g.includes("families") || g.includes("everyone")) widen(0, 18);
  return min === null ? null : { age_min: min, age_max: max };
}

const BROOMFIELD_LIST_URL = "https://compass.broomfield.org/events/list";

async function fetchAndScanBroomfieldLibrary(env) {
  const { blocks, sample } = await fetchLibraryMarketBlocks(BROOMFIELD_LIST_URL, { maxPages: 6, env });
  if (blocks.length === 0) throw zeroFoundError("Broomfield library", sample);
  const today = toMountainDateStr(new Date());
  const needsReview = [];
  for (const parsed of blocks) {
    if (parsed.cancelled || parsed.eventDate < today) continue;
    const ages = ageFromBroomfieldGroups(parsed.ageGroup);
    if (!ages) continue; // Adults/55+/Teens-only -- out of scope for this app
    // Same source strings as the hand-entered weekly rows.
    const source = /eisenhower/i.test(parsed.room || "")
      ? "Broomfield Library — Eisenhower Meeting Room"
      : "Broomfield Library & Auditorium";
    needsReview.push({
      title: parsed.title,
      source,
      city: "Broomfield",
      category: "library",
      cost: "free",
      age_min: ages.age_min,
      age_max: ages.age_max,
      day_of_week: dayOfWeekFor(parsed.eventDate),
      start_time: to24HourFromLabel(parsed.startLabel),
      display_time: `${parsed.startLabel} – ${parsed.endLabel}`,
      recurrence: "dated",
      event_date: parsed.eventDate,
      note: parsed.details || null,
      source_url: `https://compass.broomfield.org${parsed.href}`
    });
  }
  return needsReview;
}
SOURCE_RUNNERS.broomfield_library = async (env) => fetchAndScanBroomfieldLibrary(env);

// Playroute Plus gate (src/plus.js). Off (and in the ?ff_plus=plus preview)
// this is the plain list. Gated, the free list stops after PLUS_FREE_DAYS and
// two headers say what's past it, so the response stays one public,
// edge-cacheable copy for everyone; members fetch the rest from
// /api/plus/events (private, never cached). ?event=<id> keeps one shared
// event in the free list so a shared link always opens.
async function handleEvents(env, url) {
  const mode = plusMode(url);
  const gated = serverGates(env, mode); // false while Plus is off or in a new-visitor pilot
  const { list, irregular } = await computeEventList(env, url, gated ? 90 : null);
  if (!gated || mode === "preview-plus") {
    return Response.json([...list, ...irregular], {
      headers: { ...CORS_HEADERS, "Cache-Control": "public, max-age=180" }
    });
  }
  const { free, locked } = splitFreeWindow(list, new Date(), occurrenceWithinDays, PLUS_FREE_DAYS, url.searchParams.get("event"));
  return Response.json([...free, ...irregular], {
    headers: {
      ...CORS_HEADERS, "Cache-Control": "public, max-age=180",
      "Access-Control-Expose-Headers": "X-Plus-Locked, X-Plus-Locked-Areas",
      "X-Plus-Locked": String(locked.length),
      // Count, first date and next few titles per area, so the upsell only
      // shows events the visitor would see (URI-encoded JSON: headers are ASCII).
      "X-Plus-Locked-Areas": encodeURIComponent(JSON.stringify(plusLockedByArea(locked)))
    }
  });
}

// Members only: the events past the free window, same shape as /api/events.
async function handlePlusEvents(request, env, url) {
  const mode = plusMode(url);
  const priv = { "Cache-Control": "private, no-store" };
  if (!gateOn(mode)) return Response.json({ error: "Not available" }, { status: 404, headers: priv });
  const sess = mode === "preview-plus" ? null : await getPlusSession(request, env);
  if (!entitlementActive(sess, { mode, tester: isTester(env, sess?.email) })) {
    return Response.json({ error: "Plus membership required" }, { status: 403, headers: priv });
  }
  const { list } = await computeEventList(env, url, 90);
  const { locked } = splitFreeWindow(list, new Date(), occurrenceWithinDays, PLUS_FREE_DAYS);
  return Response.json(locked, { headers: sess?.setCookie ? { ...priv, "Set-Cookie": sess.setCookie } : priv });
}

async function computeEventList(env, url, forceDays = null) {
  const city = url.searchParams.get("city");
  const category = url.searchParams.get("category");
  const cost = url.searchParams.get("cost");
  const ageBucket = url.searchParams.get("age");
  const includeIrregular = url.searchParams.get("includeIrregular") === "1";
  // How far ahead to fetch dated one-off events by default. Without this,
  // the query returns literally every future dated event no matter how far
  // out (some are 6+ months away), and that payload only grows as more
  // events get added -- it had reached ~500KB/522 events with no ceiling in
  // sight. Weekly/monthly recurring events are unaffected by this (they
  // have no event_date to filter on, and are inherently "always soon"
  // since occurrence is computed as next-from-now). A `days` param lets a
  // future "browse further ahead" UI feature request a wider window
  // explicitly; the default keeps the common case small.
  const forwardDays = forceDays || Math.min(Math.max(parseInt(url.searchParams.get("days")) || 90, 7), 365);
  const conditions = [
    `(recurrence != 'dated' OR (event_date >= date('now','-1 day') AND event_date <= date('now', ?)))`
  ];
  const binds = [`+${forwardDays} days`];
  if (city) {
    conditions.push("city = ?");
    binds.push(city);
  }
  if (category) {
    conditions.push("category = ?");
    binds.push(category);
  }
  if (cost) {
    conditions.push("cost = ?");
    binds.push(cost);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;
  const { results: rawResults } = await env.DB.prepare(
    `SELECT *, (created_at >= datetime('now','-7 days')) AS is_new FROM events ${where}`
  ).bind(...binds).all();
  const results = gateDenverMetro(rawResults, denverMetroVisible(url));

  // Attach this week's engagement badge, if any. Computed weekly by
  // runWeeklyEngagementDigest (see the Sunday cron branch below) —
  // 'trending' means this week's clicks/calendar-adds/shares are running
  // well above that event's own recent average, 'popular' means it's in the
  // top slice by raw volume this week regardless of trend direction. Most
  // events get neither, which is the point — a badge on everything means
  // nothing.
  const badgeRows = await env.DB.prepare(
    `SELECT event_id, badge FROM engagement_digests
     WHERE week_start = (SELECT MAX(week_start) FROM engagement_digests) AND badge IS NOT NULL`
  ).all();
  const badgeByEventId = new Map(badgeRows.results.map((r) => [r.event_id, r.badge]));

  const now = new Date();
  const withOccurrence = [];
  const irregular = [];
  for (const ev of results) {
    ev.badge = badgeByEventId.get(ev.id) || null;
    if (!ageMatchesBucket(ev, ageBucket)) continue;
    if (ev.recurrence === "irregular") {
      if (includeIrregular) irregular.push({ ...ev, occurrence: null, occurrence_label: "Check dates \u2014 no fixed schedule" });
      continue;
    }
    const occ = getOccurrence(ev, now);
    if (!occ) continue;
    // Recurring series are walked forward to their next in-season date, which
    // can be next year (a Sept-Dec program in November). Same ceiling as the
    // dated-event filter in the query above.
    if (!occurrenceWithinDays(occ, now, forwardDays)) continue;
    withOccurrence.push({
      ...ev,
      occurrence: occ.toISOString(),
      occurrence_label: formatOccurrenceLabel(occ)
    });
  }
  withOccurrence.sort((a, b) => new Date(a.occurrence) - new Date(b.occurrence));
  // Callers send a 3-minute public cache header (see handleEvents): a quick
  // repeat refresh hits the browser cache, and admin-approved changes still
  // show up reasonably promptly.
  return { list: withOccurrence, irregular };
}

async function handlePlaygrounds(env, url) {
  const city = url.searchParams.get("city");
  const sql = city ? "SELECT * FROM playgrounds WHERE city = ?" : "SELECT * FROM playgrounds";
  const { results } = await env.DB.prepare(sql).bind(...city ? [city] : []).all();
  return json(gateDenverMetro(results, denverMetroVisible(url)));
}

async function handleHikes(env, url) {
  const city = url.searchParams.get("city");
  const sql = city ? "SELECT * FROM hikes WHERE city = ?" : "SELECT * FROM hikes";
  const { results } = await env.DB.prepare(sql).bind(...city ? [city] : []).all();
  return json(gateDenverMetro(results, denverMetroVisible(url)));
}

// ── WEEKLY DISCOVERY (CLAUDE) ── admin Pipeline card. Shows each weekly
// Claude Duet run (job_runs rows, job_name WEEKLY_DISCOVERY_JOB), checks each
// run's reported counts against pending_events, and checks that every live
// event tagged with this source came through an approved Review item.
// Not edge-cached: it's an admin view loaded on open, a few thousand reads.
async function handleDiscoveryRuns(env) {
  const src = await env.DB.prepare(
    `SELECT id, last_run_at, last_run_status, last_found, last_error, enabled FROM scrape_sources WHERE source_key = ?`
  ).bind(WEEKLY_DISCOVERY_KEY).first();
  if (!src) return json({ configured: false });
  const { results: jobRows } = await env.DB.prepare(
    `SELECT id, ran_at, status, details FROM job_runs WHERE job_name = ? ORDER BY ran_at DESC LIMIT 6`
  ).bind(WEEKLY_DISCOVERY_JOB).all();
  const summaries = jobRows.map(summarizeDiscoveryRun);
  const starts = summaries.map((r) => r.started_at).filter(Boolean).sort();
  // One pass each over this source's pending rows and over events added since
  // the oldest run shown, instead of a query per run.
  let pendingTimes = [], liveTimes = [];
  if (starts.length) {
    ({ results: pendingTimes } = await env.DB.prepare(
      `SELECT discovered_at AS t FROM pending_events WHERE source_id = ? AND discovered_at >= ?`
    ).bind(src.id, starts[0]).all());
    ({ results: liveTimes } = await env.DB.prepare(
      `SELECT created_at AS t FROM events WHERE created_at >= ?`
    ).bind(starts[0]).all());
  }
  const countIn = (rows, a, b) => rows.filter((r) => r.t >= a && r.t <= b).length;
  const runs = summaries.map((r) => r.started_at && r.finished_at
    ? auditDiscoveryRun(r, { pendingInWindow: countIn(pendingTimes, r.started_at, r.finished_at), liveInWindow: countIn(liveTimes, r.started_at, r.finished_at) })
    : auditDiscoveryRun(r));
  const review = await env.DB.prepare(
    `SELECT SUM(status = 'pending') AS pending, SUM(status = 'approved') AS approved, SUM(status = 'rejected') AS rejected
     FROM pending_events WHERE source_id = ?`
  ).bind(src.id).first();
  const live = await env.DB.prepare(
    `SELECT COUNT(*) AS live,
            SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM pending_events p WHERE p.dedup_key = e.libcal_event_id AND p.source_id = e.source_id AND p.status = 'approved') THEN 1 ELSE 0 END) AS untraced
     FROM events e WHERE e.source_id = ?`
  ).bind(src.id).first();
  let guardInstalled = null;
  try {
    const g = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name = ?`).bind(WEEKLY_DISCOVERY_GUARD_TRIGGER).first();
    guardInstalled = !!(g && g.n);
  } catch { guardInstalled = null; }
  return json({
    configured: true,
    source: src,
    runs,
    review: { pending: review?.pending || 0, approved: review?.approved || 0, rejected: review?.rejected || 0 },
    live: { total: live?.live || 0, untraced: live?.untraced || 0 },
    guardInstalled,
    workflowEnabled: discoveryWorkflowEnabled(env)
  });
}

async function handleSources(env) {
  const { results } = await env.DB.prepare("SELECT * FROM scrape_sources").all();
  return json(results);
}

// Recognized action_type values. 'category' historically also carried these
// same strings for a few click sites (card_expand/calendar/share/support),
// which meant a single column did double duty as both "what type of click
// was this" and "what category is this event" depending on which button was
// clicked — that made cross-event engagement analysis unreliable. action_type
// is now the dedicated field for that; category (when sent) stays the real
// event category throughout.
const KNOWN_ACTION_TYPES = new Set(["view_details", "add_to_calendar", "share", "support_click", "source_click", "pick_click"]);

async function handleTrackClick(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  if (!body.source_url || !body.event_title) {
    return json({ error: "event_title and source_url are required" }, 400);
  }
  // Back-compat: older cached frontend bundles may still send an
  // action-type string in `category` and no `action` at all. Prefer the
  // explicit `action` field; fall back to inferring it from `category` so
  // in-flight clients don't silently stop being tracked during rollout.
  const action = KNOWN_ACTION_TYPES.has(body.action)
    ? body.action
    : (KNOWN_ACTION_TYPES.has(body.category) ? body.category : "source_click");
  const category = KNOWN_ACTION_TYPES.has(body.category) ? null : (body.category ?? null);
  // Same adoption-tracking purpose as saw_recommended on page_views above --
  // fromRecommended set client-side by buildEventCard() when the card being
  // clicked lives in the recommended strip, not the normal day-grouped feed.
  const fromRecommended = body.fromRecommended ? 1 : 0;
  await env.DB.prepare(
    `INSERT INTO link_clicks (event_id, event_title, city, category, source_url, action_type, from_recommended)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).bind(body.event_id ?? null, body.event_title, body.city ?? null, category, body.source_url, action, fromRecommended).run();
  // Experiment engagement -- ANY click at all (not just clicks inside the
  // recommended strip) counts as "this session engaged," since the real
  // question is whether the feature moves overall behavior, not just
  // whether the strip itself gets clicked (control sessions never see the
  // strip at all, so strip-only CTR has no control-arm counterpart to
  // compare against). ON CONFLICT DO UPDATE with MAX() so this can only
  // ever move engaged 0->1, never accidentally back to 0 on a later,
  // out-of-order beacon.
  if (body.experimentArm && body.experimentSessionId && (body.experimentArm === "treatment" || body.experimentArm === "control")) {
    const sid = String(body.experimentSessionId).slice(0, 64);
    await env.DB.prepare(
      `INSERT INTO experiment_sessions (session_id, arm, engaged, detail_views, source_clicks, rec_clicks)
       VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET engaged = MAX(engaged, 1),
         detail_views = detail_views + excluded.detail_views,
         source_clicks = source_clicks + excluded.source_clicks,
         rec_clicks = rec_clicks + excluded.rec_clicks,
         updated_at = datetime('now')`
    ).bind(sid, body.experimentArm, action === "view_details" ? 1 : 0, action === "source_click" ? 1 : 0, fromRecommended).run();
  }
  return json({ ok: true });
}

async function handleIngest(request, env) {
  if (!env.INGEST_SECRET) {
    return json({ error: "INGEST_SECRET not configured on this Worker \u2014 see README" }, 500);
  }
  const auth = request.headers.get("Authorization") || "";
  if (auth !== `Bearer ${env.INGEST_SECRET}`) {
    return json({ error: "Unauthorized" }, 401);
  }
  const body = await request.json();
  const events = Array.isArray(body.events) ? body.events : [];
  if (events.length === 0) {
    return json({ error: "No events provided \u2014 expected { events: [...] }" }, 400);
  }

  // Same pipeline as every other source now — validate, dedupe (on a
  // stable key, not whatever the caller happened to pass), queue into
  // pending_events. No more INGEST_REVIEW_MODE branch; this always queues.
  const queued = [];
  const skipped = [];
  for (const ev of events) {
    const result = await ingestCandidate(env, { source_key: "external_ingest", confidence: "review" }, ev);
    if (result.reason === "duplicate-in-events") {
      skipped.push({ title: ev.title, reason: "already exists in events" });
    } else if (result.queued) {
      queued.push({ title: ev.title, severity: result.severity });
    } else {
      skipped.push({ title: ev.title, reason: "duplicate pending candidate" });
    }
  }
  return json({ queued: queued.length, skipped: skipped.length, details: { queued, skipped } });
}

// ---------------------------------------------------------------------
// WEEKLY DIGEST EMAIL — Sunday ~12pm Mountain, snapshot of the week ahead
// plus a link back to Playroute. Sent via Resend (https://resend.com);
// requires RESEND_API_KEY and DIGEST_FROM secrets (see README). MVP
// scope: text/HTML summary of top upcoming events, no screenshot —
// fastest path to something useful; a real screenshot via Cloudflare
// Browser Rendering is a reasonable fast-follow if this gets used.
// ---------------------------------------------------------------------

const DIGEST_SITE_URL = "https://playroute.co";
const DIGEST_MAX_PER_DAY = 6;
const DIGEST_MAX_DAYS = 7;

function escapeHtml(s) {
  return (s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// cleanSourceForDisplay lives in digest-rules.js (shared with the eval).

// asOf: build the week as it will look on the send day (the Thursday draft
// previews Sunday's issue). Defaults to now for the Sunday send itself.
async function getWeekAheadEvents(env, asOf = new Date()) {
  const { results: allRows } = await env.DB.prepare("SELECT * FROM events").all();
  // Denver metro beta: the newsletter's readers are Boulder-area families, so
  // its week stays Boulder-area only until the owner decides otherwise.
  // One-off New Year's Eve section (null outside Dec 24-30, 2026). Its events are left
  // out of the picks and day list below so nothing appears twice in one email.
  const nye = buildNyeSection(allRows, mtCalendarDateStr(asOf));
  const results = allRows.filter((r) => !DENVER_METRO_BETA_CITIES.has(r.city) && !(nye && nye.ids.has(Number(r.id))));
  const now = new Date();
  // The digest should cover "starting tomorrow," not "starting right now" --
  // sending Sunday's own remaining events in a Sunday digest is redundant
  // (anyone who'd see it in their inbox that morning could've already
  // caught it in the app), and reads oddly next to "This week" framing that
  // implies what's still ahead. Computed the same DST-aware way as the
  // other mountainMidnight* helpers in this file (see below) rather than a
  // naive +24h, which would drift across the spring/fall DST transitions.
  const mtNow = new Date(asOf.toLocaleString("en-US", { timeZone: TZ }));
  mtNow.setDate(mtNow.getDate() + 1);
  const windowStart = toMountainDate(mtCalendarDateStr(mtNow), 0, 0);
  const cutoff = new Date(windowStart.getTime() + DIGEST_MAX_DAYS * 864e5);
  // Used to build a subject line that actually varies week to week (see
  // runWeeklyDigest) -- Gmail threads emails by matching subject text, so
  // a fully static subject like "This week on Playroute" sent every single
  // week would merge every week's digest into one ever-growing thread,
  // collapsing all but the latest behind "Show trimmed/quoted content."
  const startLabel = windowStart.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ });
  // cutoff is midnight AFTER the last day, so label the day before it
  // (Mon–Sun reads "Nov 9–15", not "Nov 9–16").
  const endLabel = new Date(cutoff.getTime() - 12 * 36e5).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TZ });
  // Only abbreviate the end date to just a day number when both dates
  // share a month (e.g. "Aug 3-9") -- across a month boundary, spelling
  // out both months avoids a confusing "Jul 31-7" with no month on the "7".
  const sameMonth = startLabel.split(" ")[0] === endLabel.split(" ")[0];
  const weekLabel = sameMonth ? `${startLabel}\u2013${endLabel.split(" ")[1]}` : `${startLabel}\u2013${endLabel}`;

  // Same badge lookup handleEvents() uses for the site — see
  // runWeeklyEngagementDigest(). Subscribers should see the same
  // trending/popular signal site visitors do, not a stripped-down version.
  const latestWeek = await env.DB.prepare(`SELECT MAX(week_start) AS w FROM engagement_digests`).first();
  let badgeByEventId = new Map();
  if (latestWeek?.w) {
    const badgeRows = await env.DB.prepare(
      `SELECT event_id, badge FROM engagement_digests WHERE week_start = ? AND badge IS NOT NULL`
    ).bind(latestWeek.w).all();
    badgeByEventId = new Map(badgeRows.results.map((r) => [r.event_id, r.badge]));
  }

  const withOccurrence = [];
  for (const ev of results) {
    if (ev.recurrence === "irregular") continue;
    const occ = getOccurrence(ev, windowStart);
    if (!occ || occ > cutoff) continue;
    withOccurrence.push({ ...ev, occurrence: occ, occurrence_label: formatOccurrenceLabel(occ), badge: badgeByEventId.get(ev.id) || null });
  }
  // Chronological sort BEFORE grouping into days -- byDayAll below is a Map
  // keyed by day label, and Map preserves insertion order. Without this
  // sort, days land in whatever order the SQL query happened to return
  // rows in (not chronological), which is exactly the bug that shipped:
  // the interest-score rewrite replaced the old sort but never restored an
  // equivalent one before day-grouping.
  withOccurrence.sort((a, b) => a.occurrence - b.occurrence);

  // "Most interesting to parents" isn't cost tier -- it's whether the event
  // is actually notable. Trending/popular badges are the strongest signal
  // (real engagement data); a one-off dated special (is_special) is the
  // next best signal even before it's accumulated any clicks (a new farm
  // festival won't have engagement history yet, but it's still clearly
  // more noteworthy than a routine weekly storytime). A small freshness
  // bonus for recently-added events (is_new) gives brand-new listings a
  // fighting chance against established badge-holders, rather than always
  // losing out until they've accumulated a week of clicks. Routine
  // recurring events are the baseline. This replaces an earlier
  // free-before-paid sort that technically prevented an early paid drop-in
  // from always winning the top slot, but overcorrected into crowding paid
  // events out of the digest entirely on days with several free options.
  function interestScore(ev) {
    let score = 0;
    if (ev.badge === "trending") score = 3;
    else if (ev.badge === "popular") score = 2;
    else if (ev.is_special) score = 1;
    if (ev.is_new) score += 0.5;
    return score;
  }

  const byDayAll = new Map();
  for (const ev of withOccurrence) {
    const list = byDayAll.get(ev.occurrence_label) || [];
    list.push(ev);
    byDayAll.set(ev.occurrence_label, list);
  }

  // Day-by-day picks: same-day sessions merged, one entry per venue per
  // day, each series once per week ("also Thu, Fri"), and a venue on at
  // most 3 days. Rules + reasoning in digest-rules.js. `total` still drives
  // the "+N more" link back to the app.
  const { byDay, firstAppearances } = selectDigestDays([...byDayAll], interestScore, { maxPerDay: DIGEST_MAX_PER_DAY, tz: TZ });

  // Spotlight picks for the top-of-email highlight section: the most
  // genuinely notable events of the week, reusing the same interest score
  // as day-level selection above (trending > popular > one-off special,
  // plus a freshness nudge). Deliberately NOT limited to weekly-recurring
  // events -- a one-off farm festival or concert is exactly the kind of
  // thing worth surfacing here, it just won't have a badge yet if it's
  // brand new.
  //
  // Diversity-aware on purpose, not just top-3 by raw score: without this,
  // 3 similar high-scoring events (e.g. three different storytimes that
  // all happen to be trending) can crowd out a great one-off in a
  // different category, and the "best picks" section reads as repetitive
  // week over week. Greedily picks the single best-scored event per
  // category first, then only reuses a category if there genuinely aren't
  // 3 distinct categories worth including.
  //
  // Source diversity added alongside category diversity (2026-09):
  // a venue with several separate weekly rows (e.g. a museum open every
  // weekday, each day stored as its own row) could otherwise win its
  // category's spotlight slot almost every week purely by having more
  // rows to accumulate engagement on than a single-occurrence event has
  // -- winning fair and square by the scoring rule, but not because it's
  // actually more noteworthy. Same two-pass structure as category: try
  // for both category AND source diversity first, only relax source
  // diversity in the last-resort fill pass if there genuinely aren't
  // enough distinct sources to reach 3 picks.
  // Built from the day picks' entries so merged times and "also" notes
  // carry over, and a multi-session class counts once.
  const spotlightCandidates = firstAppearances
    .filter((ev) => interestScore(ev) > 0)
    .sort((a, b) => {
      const scoreDiff = interestScore(b) - interestScore(a);
      if (scoreDiff !== 0) return scoreDiff;
      return a.occurrence - b.occurrence;
    });
  const spotlight = [];
  const usedCategories = new Set();
  const usedSources = new Set();
  for (const ev of spotlightCandidates) {
    if (spotlight.length >= 3) break;
    if (usedCategories.has(ev.category)) continue;
    if (usedSources.has(ev.source)) continue;
    spotlight.push(ev);
    usedCategories.add(ev.category);
    usedSources.add(ev.source);
  }
  if (spotlight.length < 3) {
    // Second pass: category reuse allowed, but still hold the line on
    // source -- the same venue shouldn't take 2 of 3 slots just because
    // its category ran out of other options.
    for (const ev of spotlightCandidates) {
      if (spotlight.length >= 3) break;
      if (spotlight.includes(ev)) continue;
      if (usedSources.has(ev.source)) continue;
      spotlight.push(ev);
      usedSources.add(ev.source);
    }
  }
  if (spotlight.length < 3) {
    // Last resort: the candidate pool is genuinely too thin (fewer than
    // 3 distinct sources with any positive interest score this week) --
    // only now allow a repeat source, since 3 picks total still beats
    // an artificially short spotlight over a diversity rule with nothing
    // left to apply it to.
    for (const ev of spotlightCandidates) {
      if (spotlight.length >= 3) break;
      if (spotlight.includes(ev)) continue;
      spotlight.push(ev);
    }
  }

  // Same real number used elsewhere (/api/public-stats, the app footer) --
  // total tracked interactions with event content, not a fabricated figure.
  const statRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM link_clicks WHERE category NOT IN ('playground','hike','support')`
  ).first();

  return { byDay, spotlight, firstAppearances, eventsDiscovered: statRow?.n || 0, weekLabel, nye };
}

// Category icons for the email -- same shapes as the app's blaze icon set
// (public/index.html) so the newsletter visually matches the app instead of
// looking like a generic email template. NOTE: inline SVG has patchy
// support in Outlook desktop specifically (Word rendering engine) though it
// works fine in Gmail, Apple Mail, and Outlook web/mobile. Given the
// audience mostly opens on phones this is an acceptable tradeoff for now,
// but flagging it: if Outlook-desktop rendering turns out to matter, these
// would need to become small PNGs instead.
// Category colors for the email -- matches the app's category icon colors,
// but rendered as a plain colored block instead of an SVG shape. Inline
// SVG in email is NOT reliably supported (confirmed broken on Gmail
// Android specifically, and generally unreliable across clients beyond
// Apple Mail) -- a table cell with a background color has zero image/SVG
// dependency and renders identically everywhere, which matters more here
// than the shape did. If real per-category icon imagery is wanted later,
// the safe path is small hosted PNGs referenced by <img src>, not inline
// SVG or CSS shapes relying on unsupported properties.
const DIGEST_CATEGORY_COLORS = {
  library: "#7A5568",
  rec: "#6E8B8A",
  museum: "#C79A4B",
  outdoor: "#B4805A",
  community: "#9B8AAE",
  farmers_market: "#B85C4A"
};
function digestColorBlock(category, size) {
  const color = DIGEST_CATEGORY_COLORS[category] || DIGEST_CATEGORY_COLORS.outdoor;
  return `<table role="presentation" width="${size}" height="${size}" cellpadding="0" cellspacing="0"><tr><td bgcolor="${color}" width="${size}" height="${size}" style="border-radius:${Math.round(size / 3)}px;font-size:0;line-height:0;">&nbsp;</td></tr></table>`;
}

function digestBadgeHtml(badge) {
  if (badge === "trending") return `<span style="display:inline-block;background:#B23368;color:#fff;font-size:10px;font-weight:700;letter-spacing:0.03em;padding:2px 7px;border-radius:20px;margin-top:4px;">TRENDING</span>`;
  if (badge === "popular") return `<span style="display:inline-block;background:#A6791E;color:#fff;font-size:10px;font-weight:700;letter-spacing:0.03em;padding:2px 7px;border-radius:20px;margin-top:4px;">POPULAR</span>`;
  return "";
}

// Newsletter offer slot (the tan strip above the Ko-fi ask). Owner, 2026-12-05: Little Grove's
// PLAYROUTE code replaces the Best Day Ever Kids affiliate line while the code is valid (same
// promo as the Little Grove listings, WELLNESSLIVING_STUDIOS.little_grove.promo); after
// `until` it falls back to the affiliate line on its own, so an expired code never goes out.
const DIGEST_LITTLE_GROVE = {
  code: "PLAYROUTE",
  until: "2026-12-31",
  url: "https://www.hisawyer.com/little-grove-1/schedules/widget_calendar?schedule_id=drop-ins"
};
const DIGEST_BDEK_URL = "https://bestdayeverkids.com?sca_ref=11971740.LIQBY7i7kE";
function digestLittleGroveActive(now = new Date()) {
  const today = now.toLocaleDateString("en-CA", { timeZone: "America/Denver" });
  return today <= DIGEST_LITTLE_GROVE.until;
}
function digestOfferHtml(now = new Date()) {
  if (digestLittleGroveActive(now)) {
    return `<span style="font-size:13px;">🌟 Use code <b style="color:#A8623A;">${DIGEST_LITTLE_GROVE.code}</b> for 10% off a visit to <a href="${DIGEST_LITTLE_GROVE.url}" style="color:#A8623A;font-weight:700;text-decoration:none;" target="_blank" rel="noopener noreferrer">Little Grove Erie</a>, a new play space <span style="color:#a89478;">(through Dec 31)</span></span>`;
  }
  return `<span style="font-size:13px;">👕 We love <a href="${DIGEST_BDEK_URL}" style="color:#A8623A;font-weight:700;text-decoration:none;" target="_blank" rel="noopener noreferrer sponsored">Best Day Ever Kids'</a> clothes for adventure-ready kids <span style="color:#a89478;">(affiliate link)</span></span>`;
}
function digestOfferText(now = new Date()) {
  if (digestLittleGroveActive(now)) {
    return `Use code ${DIGEST_LITTLE_GROVE.code} for 10% off a visit to Little Grove Erie, a new play space (through Dec 31): ${DIGEST_LITTLE_GROVE.url}`;
  }
  return `We love Best Day Ever Kids' clothes for adventure-ready kids (affiliate link): ${DIGEST_BDEK_URL}`;
}

// Ko-fi footer -- same words as the app's footer callout (public/index.html,
// #coffeeCalloutText) so the ask reads the same in both places.
// Same link as the app.
const DIGEST_KOFI_URL = "https://ko-fi.com/playroute";
const DIGEST_KOFI_TEXT = "🧡 I built this app — buy my wife the SAHM a coffee.";
const DIGEST_KOFI_HTML = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:0 24px 18px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1E7D2;border-radius:12px;"><tr>
        <td align="center" style="padding:16px;font-family:-apple-system,sans-serif;">
          <div style="font-size:13px;line-height:1.5;color:#3A4F45;">${DIGEST_KOFI_TEXT}</div>
          <table role="presentation" cellpadding="0" cellspacing="0" style="margin:10px auto 0;"><tr><td align="center" bgcolor="#ffffff" style="border:1px solid #D3D8C8;border-radius:10px;">
            <a href="${DIGEST_KOFI_URL}" target="_blank" rel="noopener noreferrer" style="display:block;padding:10px 18px;font-size:13.5px;font-weight:700;color:#A8623A;text-decoration:none;">☕ Wife's coffee fund</a>
          </td></tr></table>
        </td>
      </tr></table>
    </td></tr></table>`;

const DIGEST_DEFAULT_INTRO = "A quick look at what's coming up for the kids this week.";

// opts.intro: the approved intro line from the weekly draft (falls back to the default).
function buildDigestHtml(byDay, spotlight, eventsDiscovered, unsubscribeUrl, picks = [], opts = {}) {
  const days = [...byDay.entries()];
  const intro = opts.intro || DIGEST_DEFAULT_INTRO;
  const ctaButton = (label) => `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:14px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td align="center" bgcolor="#A8623A" style="border-radius:10px;">
        <a href="${DIGEST_SITE_URL}/?src=newsletter" style="display:block;padding:13px 20px;font-family:-apple-system,sans-serif;font-size:14.5px;font-weight:700;color:#ffffff;text-decoration:none;">${label} \u2192</a>
      </td></tr></table>
    </td></tr></table>`;

  const spotlightHtml = spotlight.length ? `
    <p style="padding:22px 24px 8px;margin:0;font-size:11px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#3C5548;font-family:-apple-system,sans-serif;">Don't miss these</p>
    ${spotlight.map((ev) => {
      const cleanSource = cleanSourceForDisplay(ev.source);
      // Each spotlight card is a full <a> block wrapping the whole table so
      // the entire card (not just a "more" link elsewhere) is tappable --
      // previously these cards had no href at all. display:block + color:
      // inherit keeps the link from visually looking/behaving like inline
      // text while remaining a single tap target on mobile mail clients.
      return `
      <a href="${DIGEST_SITE_URL}/?src=newsletter" style="display:block;text-decoration:none;color:inherit;margin:0 24px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;background:#F1E7D2;border:1px solid #D3D8C8;border-radius:14px;">
        <tr>
          <td width="46" style="padding:14px 0 14px 14px;vertical-align:top;">
            ${digestColorBlock(ev.category, 34)}
          </td>
          <td style="padding:14px 14px 14px 10px;font-family:-apple-system,sans-serif;">
            <div style="font-weight:700;font-size:15px;color:#1F2A22;">${escapeHtml(ev.title)}</div>
            <div style="font-size:12px;color:#6B7268;margin-top:3px;">${escapeHtml(cleanSource)}${cleanSource ? " \u00B7 " : ""}${escapeHtml(ev.city)} \u00B7 ${escapeHtml(ev.occurrence_label)}, ${escapeHtml(ev.display_time)}</div>
            ${digestBadgeHtml(ev.badge)}
          </td>
        </tr>
      </table>
      </a>`;
    }).join("")}
  ` : "";

  const dayBlocks = days.map(([label, { shown, total }]) => {
    const rows = shown.map((ev) => {
      const cleanSource = cleanSourceForDisplay(ev.source);
      // Same fix as the spotlight cards above: wrap the row content in an
      // <a> (via a block-level anchor inside the cell, since <a> can't
      // legally wrap a <tr>/<td> directly) so each daily list item opens
      // Playroute instead of being inert text.
      return `
      <tr>
        <td width="24" valign="top" style="padding:9px 0;">${digestColorBlock(ev.category, 16)}</td>
        <td style="padding:0;border-bottom:1px solid #F1E7D2;">
          <a href="${DIGEST_SITE_URL}/?src=newsletter" style="display:block;text-decoration:none;color:inherit;padding:9px 0 9px 10px;font-family:-apple-system,sans-serif;">
            <div style="font-weight:600;font-size:13.5px;color:#1F2A22;">${escapeHtml(ev.title)}</div>
            <div style="font-size:11.5px;color:#6B7268;margin-top:2px;">${escapeHtml(cleanSource)}${cleanSource ? " \u00B7 " : ""}${escapeHtml(ev.display_time)}</div>
            <span style="display:inline-block;font-size:10px;font-weight:600;padding:2px 7px;border-radius:6px;margin-top:4px;${ev.cost === "free" ? "background:#D4EBC9;color:#3A5C2A;" : "background:#E8DED0;color:#5C4A38;"}">${ev.cost === "free" ? "Free" : "Paid"}</span>
            ${ev.is_new ? `<span style="display:inline-block;font-size:10px;font-weight:600;padding:2px 7px;border-radius:6px;margin:4px 0 0 4px;background:#3C5548;color:#fff;">New</span>` : ""}
          </a>
        </td>
      </tr>`;
    }).join("");
    const overflow = total - shown.length;
    const overflowRow = overflow > 0
      ? `<tr><td colspan="2" style="padding:8px 0 2px;font-family:-apple-system,sans-serif;font-size:12.5px;">
           <a href="${DIGEST_SITE_URL}/?src=newsletter" style="color:#9B5C2A;font-weight:700;text-decoration:none;">+ ${overflow} more event${overflow === 1 ? "" : "s"} on Playroute \u2192</a>
         </td></tr>`
      : "";
    return `
      <p style="margin:18px 24px 8px;padding:0;"><span style="font-size:12px;font-weight:700;color:#1F2A22;background:#D3D8C8;padding:3px 11px;border-radius:20px;font-family:-apple-system,sans-serif;">${escapeHtml(label)}</span></p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 24px;width:calc(100% - 48px);">${rows}${overflowRow}</table>`;
  }).join("");

  const bodyContent = days.length
    ? dayBlocks
    : `<p style="padding:0 24px;font-family:-apple-system,sans-serif;color:#8a7a63;">No events loaded for this week yet \u2014 check the app directly.</p>`;

  return `
  <div style="max-width:600px;margin:0 auto;background:#FBF6EC;font-family:-apple-system,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><td background="${DIGEST_SITE_URL}/hero-flatirons.jpg" style="background-image:url('${DIGEST_SITE_URL}/hero-flatirons.jpg');background-size:cover;background-position:center 65%;height:150px;" height="150">
        <table role="presentation" width="100%" height="150" cellpadding="0" cellspacing="0"><tr><td valign="bottom" style="padding:16px 24px;background:linear-gradient(180deg,rgba(31,42,34,0.05) 0%,rgba(31,42,34,0.6) 100%);">
          <div style="font-family:Georgia,serif;font-size:24px;font-weight:700;color:#ffffff;">Playroute</div>
        </td></tr></table>
      </td></tr>
    </table>

    <div style="padding:20px 24px 4px;">
      <h1 style="font-family:Georgia,serif;font-size:19px;color:#1F2A22;margin:0 0 6px;">This week on Playroute</h1>
      <p style="font-size:13px;color:#6B7268;margin:0;line-height:1.5;">${escapeHtml(intro)}</p>
    </div>
    <div style="padding:0 24px;">${ctaButton("Open Playroute")}</div>
    ${digestPlusNoticeHtml()}

    ${digestPicksHtml(picks)}
    ${nyeSectionHtml(opts.nye)}
    ${spotlightHtml}
    <p style="padding:18px 24px 4px;margin:0;font-size:11px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#3C5548;font-family:-apple-system,sans-serif;">This week, day by day</p>
    ${bodyContent}

    <div style="padding:20px 24px 4px;">${ctaButton("See the full week")}</div>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:18px 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px dashed #D3D8C8;border-radius:12px;"><tr><td align="center" style="padding:13px;font-family:-apple-system,sans-serif;font-size:12.5px;color:#6B7268;">
        <span style="font-family:Georgia,serif;font-size:15px;color:#A8623A;font-weight:700;">${eventsDiscovered.toLocaleString()}</span> events discovered through Playroute so far
      </td></tr></table>
    </td></tr></table>

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:0 24px 18px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F1E7D2;border-radius:12px;"><tr>
        <td align="center" style="padding:14px 16px;font-family:-apple-system,sans-serif;font-size:12.5px;color:#6B7268;">
          ${digestOfferHtml()}
        </td>
      </tr></table>
    </td></tr></table>

    ${DIGEST_KOFI_HTML}

    <p style="text-align:center;font-size:11px;color:#b5a88f;font-family:-apple-system,sans-serif;padding-bottom:20px;">You're getting this because you subscribed to Playroute's weekly digest. <a href="${unsubscribeUrl}" style="color:#b5a88f;">Unsubscribe</a><br>© ${new Date().getFullYear()} Playroute LLC</p>
  </div>`;
}

function buildDigestText(byDay, spotlight, eventsDiscovered, picks = [], opts = {}) {
  const lines = ["This week on Playroute", opts.intro || DIGEST_DEFAULT_INTRO, "", `Open Playroute: ${DIGEST_SITE_URL}/?src=newsletter`, ""];
  lines.push(...digestPlusNoticeText());
  lines.push(...digestPicksText(picks));
  lines.push(...nyeSectionText(opts.nye));

  if (spotlight.length) {
    lines.push("DON'T MISS THESE");
    for (const ev of spotlight) {
      const badge = ev.badge === "trending" ? "[TRENDING] " : ev.badge === "popular" ? "[POPULAR] " : "";
      const cleanSource = cleanSourceForDisplay(ev.source);
      lines.push(`- ${badge}${ev.title} \u2014 ${cleanSource}${cleanSource ? ", " : ""}${ev.city} \u00B7 ${ev.occurrence_label}, ${ev.display_time}`);
    }
    lines.push("");
  }

  for (const [label, { shown, total }] of byDay.entries()) {
    lines.push(label.toUpperCase());
    for (const ev of shown) {
      const badge = ev.badge === "trending" ? "[TRENDING] " : ev.badge === "popular" ? "[POPULAR] " : ev.is_new ? "[NEW] " : "";
      const cleanSource = cleanSourceForDisplay(ev.source);
      const location = cleanSource ? `${cleanSource}, ` : "";
      lines.push(`- ${badge}${ev.title} \u2014 ${ev.display_time} \u00B7 ${location}${ev.city} \u00B7 ${ev.cost === "free" ? "Free" : "Paid"}`);
    }
    const overflow = total - shown.length;
    if (overflow > 0) {
      lines.push(`+ ${overflow} more event${overflow === 1 ? "" : "s"} on Playroute: ${DIGEST_SITE_URL}/?src=newsletter`);
    }
    lines.push("");
  }
  lines.push(`${eventsDiscovered.toLocaleString()} events discovered through Playroute so far`);
  lines.push("");
  lines.push(digestOfferText());
  lines.push("");
  lines.push(`${DIGEST_KOFI_TEXT} ☕ Wife's coffee fund: ${DIGEST_KOFI_URL}`);
  lines.push("");
  lines.push(`Open Playroute: ${DIGEST_SITE_URL}/?src=newsletter`);
  return lines.join("\n");
}

// replyTo is optional and additive -- every existing call site (the
// subscriber digest) omits it and keeps behaving exactly as before,
// replies still going wherever DIGEST_FROM already goes. Only the new
// partner approval email passes one, so only that email's replies get
// redirected to partners@playroute.co.
async function sendDigestEmail(env, toEmail, html, text, subject = "This week on Playroute \uD83C\uDF33", replyTo = null) {
  if (!env.RESEND_API_KEY || !env.DIGEST_FROM) {
    throw new Error("RESEND_API_KEY / DIGEST_FROM not configured \u2014 see README");
  }
  // Resend allows 10 requests/second; a 429 is retried (honoring Retry-After) so a
  // burst can't silently drop subscribers (13 of 43 missed the 2026-11-22 issue).
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: env.DIGEST_FROM,
        to: [toEmail],
        subject,
        html,
        text,
        ...(replyTo ? { reply_to: replyTo } : {})
      })
    });
    if (res.status !== 429 || attempt >= 4) break;
    const wait = Number(res.headers.get("retry-after")) * 1000 || 500 * (attempt + 1);
    await new Promise((r) => setTimeout(r, Math.min(wait, 3000)));
  }
  if (!res.ok) {
    throw new Error(`Resend send failed for ${toEmail}: ${res.status} ${await res.text()}`);
  }
  // Resend's email id -- the newsletter records it so open/click webhooks
  // can be matched back to the issue and variant. Other callers ignore it.
  const data = await res.json().catch(() => ({}));
  return data.id || null;
}

// ---------------------------------------------------------------------
// WEEKLY ENGAGEMENT DIGEST — separate from the subscriber email digest
// above. Scores each event's link_clicks (views/calendar-adds/shares) for
// the trailing 7 days into engagement_digests, then assigns a badge:
//   'trending' — this week's total is >=1.5x that event's own prior
//                3-week average, with a floor of 5 interactions so a
//                1->2 click jump doesn't get flagged
//   'popular'  — top ~12% by raw volume this week, regardless of trend
// Runs off the same Sunday cron as the subscriber digest (see scheduled()
// below). handleEvents() reads the latest week's badges and attaches them
// to the /api/events response for the frontend to render.
// ---------------------------------------------------------------------
// Checks already-PUBLISHED events against their source, looking for
// cancellations or time changes -- different from every other function in
// this file, which only looks for NEW candidates. Reuses pending_events
// (via the change_type/existing_event_id columns) rather than a separate
// admin dialog: same approve/reject tokens, same weekly review email, same
// one-tap UI. Only works for events with a source_id (added 2026-08-21) --
// events approved before that column existed have no link back to verify
// against, so this only covers sources built after that point (starting
// with Anythink Thornton) until/unless older approved events get backfilled
// with a source_id some other way.
async function queueChangeCandidate(env, ev) {
  await env.DB.prepare(
    `INSERT INTO pending_events
      (title, source, city, category, cost, age_min, age_max, day_of_week,
       event_date, start_time, display_time, recurrence, note, source_url,
       raw_excerpt, dedup_key, approval_token, severity, validation_notes,
       source_id, change_type, existing_event_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'review', '[]', ?, ?, ?)
     ON CONFLICT(dedup_key) DO NOTHING`
  ).bind(
    ev.title, ev.source, ev.city, ev.category, ev.cost, ev.age_min, ev.age_max,
    ev.day_of_week, ev.event_date, ev.start_time, ev.display_time, ev.recurrence,
    ev.note, ev.source_url, ev.note, ev.dedup_key, crypto.randomUUID(),
    ev.source_id, ev.change_type, ev.existing_event_id
  ).run();
}

// Titles drift between what's typed by hand and what a source shows
// ("Baby + Me Yoga" vs "Baby + Me Yoga Series", "Pop-Up" vs "Pop Up"), so
// verification compares a normalized form, and accepts one containing the
// other, instead of requiring an exact string match.
function normEventTitle(t) {
  return String(t || "").toLowerCase().replace(/\b(series|class|session)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
}
function sameEventTitle(a, b) {
  const x = normEventTitle(a), y = normEventTitle(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

async function runSourceVerification(env, cadence = null, sourceKey = null) {
  // cadence filter added alongside the weekly-a/b/c split above: without
  // this, verification would re-run the full fetch pattern for EVERY
  // linked source regardless of which group's invocation called it,
  // undoing most of the point of splitting the scrape itself into three
  // separate subrequest budgets -- this function's own re-fetching turned
  // out to be a bigger contributor to the original overload than the
  // initial scrape was. Each group now only verifies its own sources.
  const { results: sources } = await env.DB.prepare(
    sourceKey
      ? `SELECT * FROM scrape_sources WHERE mode = 'auto' AND enabled = 1 AND source_key = ?`
      : cadence
        ? `SELECT * FROM scrape_sources WHERE mode = 'auto' AND enabled = 1 AND cadence = ?`
        : `SELECT * FROM scrape_sources WHERE mode = 'auto' AND enabled = 1`
  ).bind(...(sourceKey ? [sourceKey] : cadence ? [cadence] : [])).all();

  let totalFlagged = 0;
  const errors = [];

  for (const source of sources) {
    const runner = SOURCE_RUNNERS[source.source_key];
    if (!runner) continue;

    // Only bother re-fetching a source's feed if anything is actually
    // linked to it -- most auto sources feed the review queue directly and
    // nothing gets approved from them with a source_id carried through
    // until a human approves it, so this naturally stays cheap.
    const { results: linkedEvents } = await env.DB.prepare(
      `SELECT * FROM events WHERE source_id = ? AND ((recurrence = 'dated' AND event_date >= date('now')) OR recurrence = 'weekly')`
    ).bind(source.id).all();
    if (linkedEvents.length === 0) continue;

    let freshCandidates;
    try {
      freshCandidates = await runner(env, source);
    } catch (err) {
      // A fetch failure must NOT be treated as "everything got cancelled"
      // -- that would turn a temporary site outage into dozens of false
      // cancellation flags. Skip verifying this source for this run and
      // move on; the next weekly run tries again.
      errors.push({ source: source.source_key, error: String(err) });
      continue;
    }

    // An empty result while this source has live linked events almost
    // always means the scrape failed (page changed, widget didn't load),
    // not that every single class was cancelled at once. Don't flag.
    if (!freshCandidates || freshCandidates.length === 0) {
      errors.push({ source: source.source_key, error: "returned 0 events; skipped cancellation check" });
      continue;
    }

    // Only judge live events the feed could actually contain: anything dated
    // after the feed's furthest date isn't "missing", it's out of range
    // (Boulder's export covers ~5 weeks; live rows run further out).
    const horizon = freshCandidates.map((c) => c.event_date).filter(Boolean).sort().pop() || null;
    const toCheck = linkedEvents.filter((e) => verifiableLinkedEvent(source.source_key, e, horizon));
    // Safety brake: if a big share of linked events would be flagged at once,
    // the source almost certainly changed format (titles/times), not that
    // half its programs were cancelled. Report it instead of flooding the queue.
    const unmatched = toCheck.filter((existing) => !freshCandidates.some((c) =>
      sameEventTitle(c.title, existing.title) &&
      (existing.recurrence === "dated" ? c.event_date === existing.event_date : c.day_of_week === existing.day_of_week)));
    if (unmatched.length > 10 && unmatched.length > toCheck.length * 0.3) {
      errors.push({ source: source.source_key, error: `${unmatched.length} of ${toCheck.length} linked events not found in the feed; skipped flagging (source format likely changed)` });
      continue;
    }

    for (const existing of toCheck) {
      // A program can run more than once on the same day (TinkerTots at 10:00
      // AND 2:00). Prefer the fresh session at the SAME time; only call it a
      // time change when there's exactly one fresh session for that slot and
      // its time differs. Several at other times = ambiguous, don't flag.
      const sameSlot = freshCandidates.filter((c) =>
        sameEventTitle(c.title, existing.title) &&
        (existing.recurrence === "dated" ? c.event_date === existing.event_date : c.day_of_week === existing.day_of_week)
      );
      const match = sameSlot.find((c) => c.start_time === existing.start_time) || (sameSlot.length === 1 ? sameSlot[0] : null);
      if (!match && sameSlot.length > 1) continue;
      // One wide listing ("8 am - 5 pm") for a program that runs as several
      // sessions that day is the same program, not a time change
      // (Longmont Discovery Days, 2026-11-22).
      if (match && match.start_time !== existing.start_time) {
        const liveSessionsThatDay = toCheck.filter((e) => sameEventTitle(e.title, existing.title) &&
          (existing.recurrence === "dated" ? e.event_date === existing.event_date : e.day_of_week === existing.day_of_week)).length;
        if (wideListingCoversSession(match, existing, liveSessionsThatDay)) continue;
      }

      if (!match) {
        // Skip if there's already an unresolved flag for this exact event
        // -- don't clutter the queue with a second copy of the same
        // question while the first is still sitting there. Once resolved
        // (approved or rejected either way), this check no longer blocks
        // it, so a later run can flag it again if the condition recurs.
        const alreadyFlagged = await env.DB.prepare(
          `SELECT 1 FROM pending_events WHERE existing_event_id = ? AND change_type = 'cancelled' AND status = 'pending'`
        ).bind(existing.id).first();
        if (alreadyFlagged) continue;
        await queueChangeCandidate(env, {
          change_type: "cancelled",
          existing_event_id: existing.id,
          title: `\u26A0\uFE0F Possibly cancelled: ${existing.title}`,
          source: existing.source, city: existing.city, category: existing.category,
          cost: existing.cost, age_min: existing.age_min, age_max: existing.age_max,
          day_of_week: existing.day_of_week, event_date: existing.event_date,
          start_time: existing.start_time, display_time: existing.display_time,
          recurrence: existing.recurrence,
          note: `No longer appears in ${source.platform}'s current listing as of this week's check. Could be a real cancellation, or the source just changed how it's listed -- confirm before approving (approving removes it from Playroute).`,
          source_url: existing.source_url,
          // Includes today's date, not just the event id -- a dedup_key
          // with no time component would permanently block ever flagging
          // this same event again once this row is resolved (rejected as
          // a false alarm, or approved), even if it genuinely gets
          // cancelled for real weeks later. The "already flagged" check
          // above is what prevents duplicate clutter while unresolved;
          // this is what prevents a stale key from blocking it forever.
          dedup_key: `verify-cancelled:${existing.id}:${mtCalendarDateStr(new Date())}`,
          source_id: source.id
        });
        totalFlagged++;
        continue;
      }

      const timeChanged = match.start_time !== existing.start_time ||
        (existing.recurrence === "weekly" && match.day_of_week !== existing.day_of_week) ||
        (existing.recurrence === "dated" && match.event_date !== existing.event_date);
      if (timeChanged) {
        const alreadyFlagged = await env.DB.prepare(
          `SELECT 1 FROM pending_events WHERE existing_event_id = ? AND change_type = 'time_changed' AND status = 'pending'`
        ).bind(existing.id).first();
        if (alreadyFlagged) continue;
        await queueChangeCandidate(env, {
          change_type: "time_changed",
          existing_event_id: existing.id,
          title: `\u26A0\uFE0F Time changed: ${existing.title}`,
          source: existing.source, city: existing.city, category: existing.category,
          cost: existing.cost, age_min: existing.age_min, age_max: existing.age_max,
          day_of_week: match.day_of_week, event_date: match.event_date,
          start_time: match.start_time, display_time: match.display_time,
          recurrence: existing.recurrence,
          note: `Currently on Playroute as ${existing.display_time}${existing.day_of_week ? " " + existing.day_of_week : ""}. The source now shows ${match.display_time}${match.day_of_week ? " " + match.day_of_week : ""} instead. Approving updates the live event to this new time.`,
          source_url: existing.source_url,
          dedup_key: `verify-timechange:${existing.id}:${match.start_time}:${match.day_of_week || match.event_date}:${mtCalendarDateStr(new Date())}`,
          source_id: source.id
        });
        totalFlagged++;
      }
    }
  }

  await env.DB.prepare(`INSERT INTO job_runs (job_name, status, details) VALUES (?, 'success', ?)`)
    .bind("source_verification", JSON.stringify({ sourcesChecked: sources.length, totalFlagged, errors })).run();

  return { sourcesChecked: sources.length, totalFlagged, errors };
}

async function runWeeklyEngagementDigest(env) {
  // INSERT OR REPLACE relies on idx_engagement_digest_unique (event_id,
  // event_title, week_start) -- without it, re-running this job for a week
  // that's already been scored (e.g. a manual re-trigger, or the cron
  // firing twice) silently piled up duplicate rows instead of updating in
  // place. Safe to replace-on-conflict here even though this INSERT leaves
  // prior_avg_interactions/trend_ratio/badge as NULL: the three UPDATE
  // statements right below unconditionally recompute those for the whole
  // week regardless of whether this was an insert or a replace.
  await env.DB.prepare(
    `INSERT OR REPLACE INTO engagement_digests
      (event_id, event_title, event_category, event_city,
       week_start, week_end, views, calendar_adds, shares, source_clicks,
       total_interactions, prior_avg_interactions, trend_ratio, badge)
     SELECT
       lc.event_id, lc.event_title, e.category, e.city,
       date('now','-7 days'), date('now'),
       SUM(CASE WHEN lc.action_type='view_details' THEN 1 ELSE 0 END),
       SUM(CASE WHEN lc.action_type='add_to_calendar' THEN 1 ELSE 0 END),
       SUM(CASE WHEN lc.action_type='share' THEN 1 ELSE 0 END),
       SUM(CASE WHEN lc.action_type='source_click' THEN 1 ELSE 0 END),
       COUNT(*), NULL, NULL, NULL
     FROM link_clicks lc
     INNER JOIN events e ON e.id = lc.event_id
     WHERE lc.clicked_at >= datetime('now','-7 days')
     GROUP BY lc.event_id, lc.event_title`
  ).run();

  await env.DB.prepare(
    `UPDATE engagement_digests
     SET prior_avg_interactions = (
       SELECT AVG(total_interactions) FROM engagement_digests prev
       WHERE prev.event_id = engagement_digests.event_id
         AND prev.week_start < date('now','-7 days')
         AND prev.week_start >= date('now','-28 days')
     )
     WHERE week_start = date('now','-7 days')`
  ).run();

  await env.DB.prepare(
    `UPDATE engagement_digests
     SET trend_ratio = CASE WHEN prior_avg_interactions > 0
           THEN CAST(total_interactions AS REAL) / prior_avg_interactions ELSE NULL END
     WHERE week_start = date('now','-7 days')`
  ).run();

  // Popular badge, two tiers. Tier 1 (core coverage cities): percentile
  // computed against ONLY that city's own events -- without this,
  // Boulder/Longmont's much higher raw volume structurally crowded out
  // every other city (verified against real data: the old global-only
  // version gave zero 'popular' badges to Westminster, Lyons, Arvada, or
  // Superior despite real scored activity in each). Tier 2 (everywhere
  // else): incidental one-off cities fall back to the old global
  // percentile rather than getting their own slot -- simulated first, and
  // giving every city its own tier meant a city with one random event
  // auto-qualified just for being the only thing that happened there that
  // week, which is noise, not signal. Both tiers require >=3
  // total_interactions -- 'popular' previously had no absolute floor.
  const CORE_CITIES = ["Boulder","Longmont","Erie","Lafayette","Louisville","Westminster","Superior","Broomfield","Arvada"];
  const coreCitiesSql = CORE_CITIES.map((c) => `'${c}'`).join(",");
  // UPDATE...FROM with preceding CTEs, not nested correlated subqueries --
  // an earlier version of this used subqueries nested inside an OFFSET
  // clause (matching the original single-tier code this replaced), and it
  // was NEVER ACTUALLY TESTED against real D1 before being written. It was
  // caught here, before shipping: D1's SQLite does not support that depth
  // of correlation and throws "no such column" on both a SELECT and an
  // UPDATE using that shape. This CTE + UPDATE...FROM version was verified
  // working directly against production data before being put here.
  await env.DB.prepare(
    `WITH city_ranked AS (
       SELECT id,
         ROW_NUMBER() OVER (PARTITION BY event_city ORDER BY total_interactions DESC) as city_rnk,
         COUNT(*) OVER (PARTITION BY event_city) as city_n
       FROM engagement_digests WHERE week_start = date('now','-7 days')
     ),
     global_ranked AS (
       SELECT id,
         ROW_NUMBER() OVER (ORDER BY total_interactions DESC) as g_rnk,
         COUNT(*) OVER () as g_n
       FROM engagement_digests WHERE week_start = date('now','-7 days')
     )
     UPDATE engagement_digests
     SET badge = CASE
       WHEN trend_ratio >= 1.5 AND total_interactions >= 5 THEN 'trending'
       WHEN event_city IN (${coreCitiesSql})
         AND total_interactions >= 3
         AND cr.city_rnk <= CAST(cr.city_n * 0.12 AS INTEGER) + 1
       THEN 'popular'
       WHEN event_city NOT IN (${coreCitiesSql})
         AND total_interactions >= 3
         AND gr.g_rnk <= CAST(gr.g_n * 0.12 AS INTEGER) + 1
       THEN 'popular'
       ELSE NULL
     END
     FROM city_ranked cr, global_ranked gr
     WHERE engagement_digests.id = cr.id
       AND engagement_digests.id = gr.id
       AND engagement_digests.week_start = date('now','-7 days')`
  ).run();

  const scored = await env.DB.prepare(`SELECT COUNT(*) n FROM engagement_digests WHERE week_start = date('now','-7 days')`).first();
  const trending = await env.DB.prepare(`SELECT COUNT(*) n FROM engagement_digests WHERE week_start = date('now','-7 days') AND badge='trending'`).first();
  const popular = await env.DB.prepare(`SELECT COUNT(*) n FROM engagement_digests WHERE week_start = date('now','-7 days') AND badge='popular'`).first();

  await env.DB.prepare(`INSERT INTO job_runs (job_name, status, details) VALUES (?, 'success', ?)`)
    .bind("weekly_engagement_digest", JSON.stringify({
      week_start: "last 7 days", events_scored: scored.n, trending_count: trending.n, popular_count: popular.n
    })).run();

  return { events_scored: scored.n, trending_count: trending.n, popular_count: popular.n };
}

// ---------------------------------------------------------------------
// WEEKLY NEWSLETTER: agent draft -> owner approval -> send (2026-10)
// Thursday (daily cron, 09:00 UTC) the agent drafts Sunday's issue: subject,
// intro, "Don't miss these" picks and one A/B test, using past results.
// The owner reviews it in admin > Newsletter. Sunday's cron sends ONLY an
// approved draft; with no approval that week is skipped. Resend webhooks
// (/api/resend-webhook) record delivered/opened/clicked per variant.
// Pure helpers + tests: src/newsletter-agent.js, src/newsletter-agent-eval.js.
// Event selection is unchanged (digest-rules.js); the agent only writes the
// editorial layer, and the event list is rebuilt fresh at send time.
// ---------------------------------------------------------------------
const NEWSLETTER_MODEL = "claude-sonnet-5-5";
const ADMIN_NEWSLETTER_URL = `${DIGEST_SITE_URL}/admin.html#newsletter`;

function newsletterDefaultSubject(weekLabel) {
  return `This week on Playroute 🌳 — ${weekLabel}`;
}
// Build the week as it will look on the send morning.
function newsletterAsOf(sendDate) {
  return toMountainDate(sendDate, 11, 0);
}
function newsletterScore(ev) {
  let s = ev.badge === "trending" ? 3 : ev.badge === "popular" ? 2 : ev.is_special ? 1 : 0;
  if (ev.is_new) s += 0.5;
  return s;
}
// Candidates the agent (and the admin checkboxes) can pick spotlight events
// from: each series' first appearance this week, most notable first.
function newsletterCandidates(week, limit = 25) {
  return [...week.firstAppearances]
    .sort((a, b) => (newsletterScore(b) - newsletterScore(a)) || (a.occurrence - b.occurrence))
    .slice(0, limit);
}
function newsletterCompactEvent(ev) {
  const out = { id: ev.id, title: ev.title, day: ev.occurrence_label, time: ev.display_time, city: ev.city, venue: cleanSourceForDisplay(ev.source), category: ev.category, cost: ev.cost };
  if (ev.badge) out.badge = ev.badge;
  if (ev.is_special) out.one_off = true;
  if (ev.is_new) out.new = true;
  return out;
}
// Approved spotlight ids -> this week's events. An approved pick that has
// since dropped out (cancelled, deleted) is replaced by the rules' pick.
function applyNewsletterSpotlight(week, ids) {
  if (!Array.isArray(ids) || !ids.length) return week.spotlight;
  const pool = new Map(week.firstAppearances.map((ev) => [Number(ev.id), ev]));
  const chosen = [];
  for (const id of ids) {
    const ev = pool.get(Number(id));
    if (ev && !chosen.includes(ev)) chosen.push(ev);
  }
  let missing = Math.min(ids.length, 3) - chosen.length;
  for (const ev of week.spotlight) {
    if (missing <= 0) break;
    if (chosen.some((c) => c.id === ev.id)) continue;
    chosen.push(ev);
    missing--;
  }
  return chosen.length ? chosen : week.spotlight;
}
function decodeNewsletterDraft(d) {
  if (!d) return null;
  const parse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } };
  return { ...d, spotlight_ids: parse(d.spotlight_ids, []), test_plan: parse(d.test_plan, null), send_summary: parse(d.send_summary, null) };
}
function formatSendDate(sendDate) {
  return toMountainDate(sendDate, 12, 0).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: TZ });
}

async function getUpcomingNewsletterDraft(env) {
  return await env.DB.prepare(
    `SELECT * FROM newsletter_drafts WHERE send_date >= ? AND status IN ('draft','approved','sending') ORDER BY send_date LIMIT 1`
  ).bind(mtDateStr()).first();
}

// The next Sunday that still needs an issue. Skips a Sunday that was
// already sent early (admin "send now") or skipped.
async function firstOpenSendDate(env) {
  let d = nextSendDate();
  for (let i = 0; i < 6; i++) {
    const row = await env.DB.prepare(`SELECT status FROM newsletter_drafts WHERE send_date = ?`).bind(d).first();
    if (!row || ["draft", "approved"].includes(row.status)) return d;
    const t = new Date(`${d}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() + 7);
    d = t.toISOString().slice(0, 10);
  }
  return d;
}

// Sent issues with per-variant results, newest first.
async function getNewsletterHistory(env, limit = 8) {
  const { results: drafts } = await env.DB.prepare(
    `SELECT * FROM newsletter_drafts WHERE status = 'sent' ORDER BY send_date DESC LIMIT ?`
  ).bind(limit).all();
  if (!drafts.length) return [];
  const ids = drafts.map((d) => d.id);
  const { results: rows } = await env.DB.prepare(
    `SELECT s.draft_id, s.variant, COUNT(DISTINCT s.resend_id) AS sent,
       COUNT(DISTINCT CASE WHEN e.type = 'delivered' THEN s.resend_id END) AS delivered,
       COUNT(DISTINCT CASE WHEN e.type = 'opened' THEN s.resend_id END) AS opened,
       COUNT(DISTINCT CASE WHEN e.type = 'clicked' THEN s.resend_id END) AS clicked
     FROM newsletter_sends s LEFT JOIN newsletter_events e ON e.resend_id = s.resend_id
     WHERE s.draft_id IN (${ids.map(() => "?").join(",")})
     GROUP BY s.draft_id, s.variant`
  ).bind(...ids).all();
  return drafts.map((d) => ({
    ...decodeNewsletterDraft(d),
    results: summarizeResults(rows.filter((r) => r.draft_id === d.id))
  }));
}

async function callNewsletterAgent(env, input) {
  const { system, user } = buildAgentPrompt(input);
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    // Tool call: the API hands back the draft as parsed JSON, so a stray quote
    // in an event title can't break it (Nov 5 2026: a free-text reply with an
    // unescaped quote failed JSON.parse). The tool is offered with
    // tool_choice "auto" plus an instruction to use it: Sonnet 5.5 rejects a
    // forced choice ({type:"tool"} / "any") with a 400, which skipped the
    // agent for the Nov 15 issue. Text parsing stays as a fallback.
    body: JSON.stringify({
      model: NEWSLETTER_MODEL, max_tokens: 4000,
      system: `${system}\n\nSubmit your draft by calling the ${NEWSLETTER_DRAFT_TOOL.name} tool exactly once. Do not reply with prose.`,
      tools: [NEWSLETTER_DRAFT_TOOL], tool_choice: { type: "auto" },
      messages: [{ role: "user", content: user }]
    })
  });
  if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const call = (data.content || []).find((c) => c.type === "tool_use" && c.name === NEWSLETTER_DRAFT_TOOL.name);
  if (call && call.input && typeof call.input === "object") return call.input;
  return parseAgentReply((data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n"));
}

const NEWSLETTER_DRAFT_TOOL = {
  name: "submit_draft",
  description: "Submit this week's newsletter draft.",
  input_schema: {
    type: "object",
    properties: {
      subject_a: { type: "string" },
      subject_b: { type: "string", description: "Empty unless testing the subject." },
      intro: { type: "string" },
      intro_b: { type: "string", description: "Empty unless testing the intro." },
      spotlight_ids: { type: "array", items: { type: "integer" }, maxItems: 3 },
      test: {
        type: "object",
        properties: { variable: { type: "string", enum: ["subject", "intro", "none"] }, hypothesis: { type: "string" } },
        required: ["variable", "hypothesis"]
      },
      last_issue_readout: { type: "string" },
      rationale: { type: "string" }
    },
    required: ["subject_a", "intro", "spotlight_ids", "test", "last_issue_readout", "rationale"]
  }
};

// Drafts (or redrafts) the issue for sendDate. Never touches an issue that's
// already approved-and-sent or skipped unless force is set by the admin.
async function generateNewsletterDraft(env, { sendDate = null, force = false, notify = true } = {}) {
  if (!sendDate) sendDate = await firstOpenSendDate(env);
  const existing = await env.DB.prepare(`SELECT * FROM newsletter_drafts WHERE send_date = ?`).bind(sendDate).first();
  if (existing && ["sent", "sending"].includes(existing.status)) return { created: false, reason: `already ${existing.status}` };
  if (existing && !force) return { created: false, reason: "a draft already exists", draft: decodeNewsletterDraft(existing) };

  const week = await getWeekAheadEvents(env, newsletterAsOf(sendDate));
  const history = await getNewsletterHistory(env, 8);
  const candidates = newsletterCandidates(week);
  const defaults = {
    candidateIds: candidates.map((ev) => ev.id),
    defaultSpotlightIds: week.spotlight.map((ev) => ev.id),
    defaultSubject: newsletterDefaultSubject(week.weekLabel),
    pastSubjects: history.flatMap((h) => [h.subject_a, h.subject_b]).filter(Boolean)
  };

  let draft, generatedBy = NEWSLETTER_MODEL;
  try {
    if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY isn't set");
    const raw = await callNewsletterAgent(env, {
      send_date: sendDate,
      week_label: week.weekLabel,
      days: [...week.byDay.entries()].map(([day, { shown, total }]) => ({ day, more_on_site: total - shown.length, events: shown.map(newsletterCompactEvent) })),
      spotlight_candidates: candidates.map(newsletterCompactEvent),
      default_spotlight_ids: defaults.defaultSpotlightIds,
      history: history.map((h) => ({ send_date: h.send_date, subject_a: h.subject_a, subject_b: h.subject_b, intro: h.intro, intro_b: h.intro_b, test: h.test_plan, results: h.results }))
    });
    draft = validateAgentDraft(raw, defaults);
  } catch (err) {
    generatedBy = "rules";
    draft = validateAgentDraft({}, defaults);
    draft.rationale = `The agent couldn't run (${String(err.message || err).slice(0, 200)}), so this is the standard rules-only issue with no test. Approve it as is, or edit the subject and intro first.`;
  }

  await env.DB.prepare(
    `INSERT INTO newsletter_drafts (send_date, status, subject_a, subject_b, intro, intro_b, spotlight_ids, test_plan, rationale, last_issue_readout, generated_by, updated_at)
     VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(send_date) DO UPDATE SET status = 'draft', subject_a = excluded.subject_a, subject_b = excluded.subject_b,
       intro = excluded.intro, intro_b = excluded.intro_b, spotlight_ids = excluded.spotlight_ids, test_plan = excluded.test_plan,
       rationale = excluded.rationale, last_issue_readout = excluded.last_issue_readout, generated_by = excluded.generated_by,
       approved_at = NULL, updated_at = CURRENT_TIMESTAMP`
  ).bind(
    sendDate, draft.subject_a, draft.subject_b, draft.intro, draft.intro_b,
    JSON.stringify(draft.spotlight_ids), draft.test_plan ? JSON.stringify(draft.test_plan) : null,
    draft.rationale, draft.last_issue_readout, generatedBy
  ).run();

  if (notify && env.ADMIN_EMAIL) {
    const testLine = draft.test_plan
      ? `Test: ${draft.test_plan.variable === "subject" ? `subject A "${draft.subject_a}" vs B "${draft.subject_b}"` : "two intro lines"}`
      : "No A/B test this week.";
    const html = `<div style="max-width:520px;margin:0 auto;font-family:-apple-system,sans-serif;color:#1F2A22;">
      <h1 style="font-size:19px;">Newsletter for ${escapeHtml(formatSendDate(sendDate))} is ready to review</h1>
      <p style="font-size:14px;"><b>Subject:</b> ${escapeHtml(draft.subject_a)}</p>
      <p style="font-size:14px;">${escapeHtml(testLine)}</p>
      <p style="font-size:14px;color:#5E6658;">${escapeHtml(draft.rationale || "")}</p>
      <p style="font-size:14px;color:#5E6658;">It only sends if you approve it before Sunday at 11am.</p>
      <a href="${ADMIN_NEWSLETTER_URL}" style="display:inline-block;background:#245E7A;color:#fff;text-decoration:none;padding:11px 18px;border-radius:8px;font-weight:700;">Review the draft</a>
    </div>`;
    try {
      await sendDigestEmail(env, env.ADMIN_EMAIL, html, null, `Newsletter draft for ${formatSendDate(sendDate)} is ready to review`);
    } catch (err) { console.error("draft notify failed", err); }
  }
  return { created: true, send_date: sendDate, generated_by: generatedBy };
}

// Renders one variant of a draft (for the admin preview and test sends).
async function renderNewsletterDraft(env, draft, variant = "A", { asOf, unsubscribeUrl = "#unsubscribe" } = {}) {
  const week = await getWeekAheadEvents(env, asOf || newsletterAsOf(draft.send_date));
  const spotlight = applyNewsletterSpotlight(week, draft.spotlight_ids);
  const picks = PICKS_PUBLIC ? await getLivePicks(env) : [];
  const useB = variant === "B";
  const subject = (useB && draft.subject_b) || draft.subject_a || newsletterDefaultSubject(week.weekLabel);
  const intro = (useB && draft.intro_b) || draft.intro || null;
  return {
    subject,
    html: buildDigestHtml(week.byDay, spotlight, week.eventsDiscovered, unsubscribeUrl, picks, { intro, nye: week.nye }),
    text: buildDigestText(week.byDay, spotlight, week.eventsDiscovered, picks, { intro, nye: week.nye }),
    week, spotlight, picks, intro
  };
}

// Sends one rendered issue to each address, ~7/s (Resend's cap is 10/s) with
// sendDigestEmail retrying 429s. Returns who failed so they can be retried.
async function deliverNewsletter(env, draft, rendered, emails) {
  const sendRows = [], errors = [], failed = [];
  const counts = { A: 0, B: 0 };
  for (const email of emails) {
    const variant = draft.test_plan ? variantFor(email, draft.id) : "A";
    const r = rendered[variant] || rendered.A;
    const unsubscribeUrl = `${DIGEST_SITE_URL}/api/unsubscribe?email=${encodeURIComponent(email)}`;
    try {
      const id = await sendDigestEmail(env, email, r.html.split("__UNSUB__").join(unsubscribeUrl), r.text, r.subject);
      counts[variant]++;
      if (id) sendRows.push([id, draft.id, variant]);
    } catch (err) {
      failed.push(email);
      errors.push(String(err.message || err).slice(0, 200));
    }
    await new Promise((res) => setTimeout(res, 140));
  }
  // One D1 batch per 50 rows instead of a write per subscriber.
  for (let i = 0; i < sendRows.length; i += 50) {
    await env.DB.batch(sendRows.slice(i, i + 50).map(([id, draftId, variant]) =>
      env.DB.prepare(`INSERT OR IGNORE INTO newsletter_sends (resend_id, draft_id, variant) VALUES (?, ?, ?)`).bind(id, draftId, variant)
    ));
  }
  return { counts, errors, failed };
}

// Re-sends a sent issue to the addresses recorded in send_summary.failed
// (still active subscribers only), then updates the summary.
async function resendFailedNewsletter(env, row) {
  const prev = (() => { try { return JSON.parse(row.send_summary || "{}"); } catch (e) { return {}; } })();
  const wanted = Array.isArray(prev.failed) ? prev.failed : [];
  if (!wanted.length) return { sent: false, reason: "No failed recipients are recorded for this issue." };
  const { results: active } = await env.DB.prepare("SELECT email FROM subscribers WHERE active = 1").all();
  const activeSet = new Set(active.map((s) => s.email.toLowerCase()));
  const emails = wanted.filter((e) => activeSet.has(String(e).toLowerCase()));
  const draft = decodeNewsletterDraft(row);
  const now = new Date();
  const rendered = {
    A: await renderNewsletterDraft(env, draft, "A", { asOf: now, unsubscribeUrl: "__UNSUB__" }),
    B: draft.test_plan ? await renderNewsletterDraft(env, draft, "B", { asOf: now, unsubscribeUrl: "__UNSUB__" }) : null
  };
  const out = await deliverNewsletter(env, draft, rendered, emails);
  const summary = {
    ...prev, A: (prev.A || 0) + out.counts.A, B: (prev.B || 0) + out.counts.B,
    errors: out.failed.length, errors_sample: out.errors.slice(0, 5), failed: out.failed
  };
  await env.DB.prepare(`UPDATE newsletter_drafts SET send_summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(JSON.stringify(summary), row.id).run();
  return { sent: true, retried: emails.length, delivered: out.counts.A + out.counts.B, still_failed: out.failed.length };
}

// Sunday send. Only an approved draft goes out; otherwise the week is
// skipped (owner's call, 2026-10). manual = the admin "Send approved draft
// now" button, which never skips anything.
async function sendApprovedNewsletter(env, { sendDate = mtDateStr(), manual = false } = {}) {
  const row = await env.DB.prepare(`SELECT * FROM newsletter_drafts WHERE send_date = ?`).bind(sendDate).first();
  if (!row || row.status !== "approved") {
    if (manual) return { sent: false, reason: row ? `This issue is "${row.status}". Approve it first.` : `There's no draft for ${sendDate}.` };
    if (row && ["sent", "sending", "skipped"].includes(row.status)) return { sent: false, reason: `already ${row.status}` };
    if (row) {
      await env.DB.prepare(`UPDATE newsletter_drafts SET status = 'skipped', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO newsletter_drafts (send_date, status, subject_a, rationale, generated_by) VALUES (?, 'skipped', '(no draft)', 'No draft existed at send time.', 'none')`
      ).bind(sendDate).run();
    }
    if (env.ADMIN_EMAIL) {
      try {
        await sendDigestEmail(env, env.ADMIN_EMAIL,
          `<div style="font-family:-apple-system,sans-serif;max-width:520px;margin:0 auto;"><p>No approved draft for ${escapeHtml(formatSendDate(sendDate))}, so this week's newsletter was skipped. Nothing was sent to subscribers.</p><p><a href="${ADMIN_NEWSLETTER_URL}">Open the Newsletter admin</a></p></div>`,
          null, `Skipped the ${formatSendDate(sendDate)} newsletter (not approved)`);
      } catch (err) { console.error("skip notify failed", err); }
    }
    return { sent: false, skipped: true, send_date: sendDate };
  }

  // Claim the issue so a retried cron or a double-tap can't send it twice.
  const claim = await env.DB.prepare(
    `UPDATE newsletter_drafts SET status = 'sending', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'approved'`
  ).bind(row.id).run();
  if (!claim.meta || claim.meta.changes !== 1) return { sent: false, reason: "already being sent" };

  const draft = decodeNewsletterDraft(row);
  let subs;
  try {
    ({ results: subs } = await env.DB.prepare("SELECT email FROM subscribers WHERE active = 1").all());
  } catch (err) {
    await env.DB.prepare(`UPDATE newsletter_drafts SET status = 'approved' WHERE id = ?`).bind(row.id).run();
    throw err;
  }
  // Build each variant once; only the unsubscribe link differs per person.
  const now = new Date();
  const rendered = {
    A: await renderNewsletterDraft(env, draft, "A", { asOf: now, unsubscribeUrl: "__UNSUB__" }),
    B: draft.test_plan ? await renderNewsletterDraft(env, draft, "B", { asOf: now, unsubscribeUrl: "__UNSUB__" }) : null
  };
  const out = await deliverNewsletter(env, draft, rendered, subs.map((s) => s.email));
  const summary = { A: out.counts.A, B: out.counts.B, errors: out.failed.length, subscribers: subs.length, errors_sample: out.errors.slice(0, 5), failed: out.failed };
  await env.DB.prepare(
    `UPDATE newsletter_drafts SET status = 'sent', sent_at = CURRENT_TIMESTAMP, send_summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(JSON.stringify(summary), draft.id).run();
  return { sent: true, send_date: sendDate, ...summary };
}

// Admin "Send test" and /api/digest-now. With an email: sends the upcoming
// draft (both variants when there's a test) to that one address, or the
// rules-only issue if no draft exists yet. Without an email: sends the
// approved draft to everyone, and refuses if it isn't approved.
async function runWeeklyDigest(env, testEmail = null) {
  const upcoming = decodeNewsletterDraft(await getUpcomingNewsletterDraft(env));
  if (!testEmail) {
    return sendApprovedNewsletter(env, { sendDate: upcoming ? upcoming.send_date : await firstOpenSendDate(env), manual: true });
  }
  const timeMarker = new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ });
  const unsubscribeUrl = `${DIGEST_SITE_URL}/api/unsubscribe?email=${encodeURIComponent(testEmail)}`;
  const draft = upcoming || { send_date: await firstOpenSendDate(env), spotlight_ids: [], subject_a: null, test_plan: null };
  const variants = draft.test_plan ? ["A", "B"] : ["A"];
  const results = [];
  for (const v of variants) {
    const r = await renderNewsletterDraft(env, draft, v, { unsubscribeUrl });
    const label = variants.length > 1 ? ` ${v}` : "";
    try {
      await sendDigestEmail(env, testEmail, r.html, r.text, `[TEST${label} ${timeMarker}] ${r.subject}`);
      results.push({ email: testEmail, variant: v, status: "sent (test)" });
    } catch (err) {
      results.push({ email: testEmail, variant: v, status: "error", error: String(err) });
    }
  }
  return results;
}

async function handleResendWebhook(request, env) {
  if (!env.RESEND_WEBHOOK_SECRET) return json({ error: "RESEND_WEBHOOK_SECRET isn't set" }, 503);
  const body = await request.text();
  const svixId = request.headers.get("svix-id");
  const ok = await verifyResendWebhook(env.RESEND_WEBHOOK_SECRET, {
    id: svixId, timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature")
  }, body);
  if (!ok) return json({ error: "bad signature" }, 401);
  let evt;
  try { evt = JSON.parse(body); } catch { return json({ error: "bad json" }, 400); }
  const type = RESEND_EVENT_TYPES[evt.type];
  const emailId = evt.data && evt.data.email_id;
  if (!type || !emailId) return json({ ignored: true });
  // Only newsletter emails are stored (admin and partner emails go through
  // Resend too). svix_id is unique, so Resend's retries don't double count.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO newsletter_events (svix_id, resend_id, type, link)
     SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM newsletter_sends WHERE resend_id = ?)`
  ).bind(svixId, emailId, type, (evt.data.click && evt.data.click.link) || null, emailId).run();
  // A spam complaint unsubscribes that address.
  if (type === "complained" && Array.isArray(evt.data.to) && evt.data.to[0]) {
    await env.DB.prepare(
      `UPDATE subscribers SET active = 0, unsubscribed_at = CURRENT_TIMESTAMP WHERE email = ? AND active = 1`
    ).bind(String(evt.data.to[0]).toLowerCase()).run();
  }
  return json({ ok: true });
}

// ── Admin > Newsletter. Behind the admin sign-in like the rest (src/admin-auth.js).
async function handleAdminNewsletter(env) {
  const upcomingRow = await getUpcomingNewsletterDraft(env);
  const upcoming = decodeNewsletterDraft(upcomingRow);
  const history = await getNewsletterHistory(env, 8);
  const { results: skipped } = await env.DB.prepare(
    `SELECT send_date, status FROM newsletter_drafts WHERE status = 'skipped' ORDER BY send_date DESC LIMIT 4`
  ).all();
  let candidates = [];
  if (upcoming) {
    const week = await getWeekAheadEvents(env, newsletterAsOf(upcoming.send_date));
    candidates = newsletterCandidates(week).map(newsletterCompactEvent);
  }
  const nextOpen = upcoming ? upcoming.send_date : await firstOpenSendDate(env);
  return json({ upcoming, next_send_date: nextOpen, send_label: formatSendDate(nextOpen), candidates, history, skipped, tests_paused: NEWSLETTER_TESTS_PAUSED });
}

async function handleAdminNewsletterPreview(env, url) {
  const id = Number(url.searchParams.get("id"));
  const variant = url.searchParams.get("variant") === "B" ? "B" : "A";
  const row = await env.DB.prepare(`SELECT * FROM newsletter_drafts WHERE id = ?`).bind(id).first();
  if (!row) return new Response("No such draft", { status: 404 });
  const r = await renderNewsletterDraft(env, decodeNewsletterDraft(row), variant);
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(r.subject)}</title><body style="margin:0;background:#E9E3D6;">${r.html}</body>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
  });
}

async function handleAdminNewsletterSave(request, env) {
  const body = await request.json().catch(() => ({}));
  const row = await env.DB.prepare(`SELECT * FROM newsletter_drafts WHERE id = ?`).bind(Number(body.id)).first();
  if (!row) return json({ error: "No such draft" }, 404);
  if (!["draft", "approved"].includes(row.status)) return json({ error: `Can't edit a ${row.status} issue` }, 409);
  const current = decodeNewsletterDraft(row);
  const week = await getWeekAheadEvents(env, newsletterAsOf(row.send_date));
  const candidates = newsletterCandidates(week);
  const history = await getNewsletterHistory(env, 8);
  const variable = ["subject", "intro", "none"].includes(body.test_variable) ? body.test_variable : (current.test_plan ? current.test_plan.variable : "none");
  const next = validateAgentDraft({
    subject_a: body.subject_a, subject_b: body.subject_b, intro: body.intro, intro_b: body.intro_b,
    spotlight_ids: Array.isArray(body.spotlight_ids) ? body.spotlight_ids : current.spotlight_ids,
    test: { variable, hypothesis: current.test_plan ? current.test_plan.hypothesis : "Set by hand in admin." },
    rationale: current.rationale, last_issue_readout: current.last_issue_readout
  }, {
    candidateIds: candidates.map((ev) => ev.id),
    defaultSpotlightIds: week.spotlight.map((ev) => ev.id),
    defaultSubject: newsletterDefaultSubject(week.weekLabel),
    pastSubjects: history.flatMap((h) => [h.subject_a, h.subject_b]).filter(Boolean)
  });
  // Editing an approved issue sends it back to draft: approval covers what you saw.
  await env.DB.prepare(
    `UPDATE newsletter_drafts SET subject_a = ?, subject_b = ?, intro = ?, intro_b = ?, spotlight_ids = ?, test_plan = ?,
       status = 'draft', approved_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
  ).bind(next.subject_a, next.subject_b, next.intro, next.intro_b, JSON.stringify(next.spotlight_ids),
    next.test_plan ? JSON.stringify(next.test_plan) : null, row.id).run();
  return json({ ok: true, status: "draft" });
}

async function handleAdminNewsletterAction(request, env) {
  const body = await request.json().catch(() => ({}));
  const action = body.action;
  if (action === "generate") {
    return json(await generateNewsletterDraft(env, { force: false, notify: false }));
  }
  if (action === "resend_failed") {
    // No id = the most recent sent issue.
    const sent = await env.DB.prepare(`SELECT * FROM newsletter_drafts WHERE status = 'sent' AND (? = 0 OR id = ?) ORDER BY send_date DESC LIMIT 1`)
      .bind(Number(body.id) || 0, Number(body.id) || 0).first();
    if (!sent) return json({ error: "No sent issue found" }, 404);
    return json(await resendFailedNewsletter(env, sent));
  }
  const row = await env.DB.prepare(`SELECT * FROM newsletter_drafts WHERE id = ?`).bind(Number(body.id)).first();
  if (!row) return json({ error: "No such draft" }, 404);
  const isFuture = row.send_date >= mtDateStr();
  if (action === "approve" && row.status === "draft") {
    await env.DB.prepare(`UPDATE newsletter_drafts SET status = 'approved', approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    return json({ ok: true, status: "approved" });
  }
  if (action === "unapprove" && row.status === "approved") {
    await env.DB.prepare(`UPDATE newsletter_drafts SET status = 'draft', approved_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    return json({ ok: true, status: "draft" });
  }
  if (action === "skip" && ["draft", "approved"].includes(row.status)) {
    await env.DB.prepare(`UPDATE newsletter_drafts SET status = 'skipped', approved_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    return json({ ok: true, status: "skipped" });
  }
  if (action === "regenerate" && isFuture && ["draft", "approved", "skipped"].includes(row.status)) {
    return json(await generateNewsletterDraft(env, { sendDate: row.send_date, force: true, notify: false }));
  }
  return json({ error: `Can't ${action} a ${row.status} issue` }, 409);
}

// Cron triggers at both 18:00 and 19:00 UTC on Sundays (see wrangler.jsonc)
// so the digest self-corrects across the MST/MDT switch without needing a
// manual cron edit twice a year — whichever firing lands closest to noon
// Mountain time is the one that actually sends.
function isNearNoonMountain(now) {
  const hourMT = +now.toLocaleString("en-US", { timeZone: TZ, hour: "2-digit", hour12: false });
  return hourMT === 12;
}

// Decoupled from any specific scan — call this after any runSources() run
// (daily, weekly, monthly, or the admin panel's "run everything" button) to
// notify you if anything new is sitting in the review queue. Only emails if
// there's something to actually review, no empty "nothing found" noise.
async function emailPendingReviewIfAny(env) {
  const { results: pending } = await env.DB.prepare(
    `SELECT * FROM pending_events WHERE status = 'pending' ORDER BY discovered_at DESC`
  ).all();
  if (pending.length === 0 || !env.ADMIN_EMAIL) return { sent: false, count: pending.length };
  const html = buildPendingEventsEmailHtml(pending);
  // Includes the count so the subject varies run to run -- otherwise this
  // fires every time new events are scraped with an identical subject line,
  // and Gmail threads same-subject emails together, collapsing everything
  // but the latest run behind "Show trimmed content." The count is also
  // just more useful to see at a glance in an inbox list.
  await sendDigestEmail(env, env.ADMIN_EMAIL, html, null, `${pending.length} new event${pending.length === 1 ? "" : "s"} to review on Playroute`);
  return { sent: true, count: pending.length };
}

function buildPendingEventsEmailHtml(pending) {
  const rows = pending.map(p => `
    <tr><td style="padding:16px 0;border-bottom:1px solid #eee;font-family:sans-serif;">
      <div style="font-size:15px;font-weight:600;color:#2c1f14;">${escapeHtml(p.title)}</div>
      <div style="font-size:12px;color:#8a7a63;margin:2px 0 8px;">${escapeHtml(p.city || "")} ${p.source ? "· " + escapeHtml(p.source) : ""}</div>
      <div style="font-size:13px;color:#5c4a38;margin-bottom:10px;">${escapeHtml((p.note || "").slice(0, 200))}</div>
      ${p.source_url ? `<div style="font-size:12px;margin-bottom:10px;"><a href="${p.source_url}" style="color:#9b5c2a;">View original listing ↗</a></div>` : ""}
      <a href="${DIGEST_SITE_URL}/api/approve-pending?token=${p.approval_token}" style="display:inline-block;background:#2c1f14;color:#fff;text-decoration:none;padding:8px 16px;border-radius:6px;font-size:13px;font-family:sans-serif;margin-right:8px;">Approve</a>
      <a href="${DIGEST_SITE_URL}/api/reject-pending?token=${p.approval_token}&reason=not_for_kids" style="display:inline-block;background:#eee;color:#5c4a38;text-decoration:none;padding:8px 16px;border-radius:6px;font-size:13px;font-family:sans-serif;">Reject: not for kids</a>
      <a href="${DIGEST_SITE_URL}/api/reject-pending?token=${p.approval_token}&reason=not_relevant" style="display:inline-block;background:#eee;color:#5c4a38;text-decoration:none;padding:8px 16px;border-radius:6px;font-size:13px;font-family:sans-serif;margin-left:6px;">Reject: not relevant</a>
    </td></tr>`).join("");

  return `
  <div style="max-width:520px;margin:0 auto;font-family:sans-serif;">
    <h1 style="font-family:serif;font-size:20px;color:#2c1f14;">New events to review</h1>
    <p style="color:#8a7a63;font-size:13px;">Found by the scrapers and waiting for review. A reject with a reason teaches the scraper; grouped repeats are easier to handle in the admin page.</p>
    <table width="100%" cellpadding="0" cellspacing="0">${rows}</table>
  </div>`;
}

async function handleApprovePending(env, url) {
  const token = url.searchParams.get("token");
  if (!token || token === "null" || token === "undefined") {
    return new Response(
      "Missing or invalid approval token — this pending row likely has approval_token = NULL " +
      "(happens if it was inserted directly rather than through ingestCandidate()/the /api/ingest " +
      "pipeline, which always generates one). Nothing was changed. Backfill a token for this row " +
      "before it can be approved or rejected.",
      { status: 400, headers: { "Content-Type": "text/plain" } }
    );
  }
  const row = await env.DB.prepare(`SELECT * FROM pending_events WHERE approval_token = ? AND status = 'pending'`).bind(token).first();
  if (!row) return new Response("This item was already handled or doesn't exist.", { status: 404, headers: { "Content-Type": "text/plain" } });

  // Cancellation / time-change flags take a completely different path than
  // a normal new-event candidate: approving one doesn't INSERT a new row,
  // it acts on the existing live event this flag is about. Reuses the same
  // pending_events queue/approve/reject flow rather than a separate admin
  // dialog on purpose -- same tokens, same one-tap approve/reject, same
  // weekly pending-review email, nothing new to learn.
  if (row.change_type === "cancelled") {
    if (!row.existing_event_id) {
      return new Response("This cancellation flag is missing its target event id -- can't act on it safely. Reject it instead.", { status: 422, headers: { "Content-Type": "text/plain" } });
    }
    await env.DB.prepare(`DELETE FROM events WHERE id = ?`).bind(row.existing_event_id).run();
    await env.DB.prepare(`UPDATE pending_events SET status = 'approved', decided_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    return new Response(`Removed "${row.title.replace(/^\u26A0\uFE0F Possibly cancelled: /, "")}" from Playroute.`, { headers: { "Content-Type": "text/plain" } });
  }
  if (row.change_type === "time_changed") {
    if (!row.existing_event_id) {
      return new Response("This time-change flag is missing its target event id -- can't act on it safely. Reject it instead.", { status: 422, headers: { "Content-Type": "text/plain" } });
    }
    try {
      await env.DB.prepare(
        `UPDATE events SET start_time = ?, day_of_week = ?, event_date = ?, display_time = ?, duration_minutes = COALESCE(?, duration_minutes), last_scraped_at = CURRENT_TIMESTAMP WHERE id = ?`
      ).bind(row.start_time, row.day_of_week, row.event_date, row.display_time, eventMinutes(row), row.existing_event_id).run();
    } catch (err) {
      // idx_events_dedup: a live row already exists at the "new" time, so this
      // was two sessions of the same program, not a time change. Leave both
      // live rows alone and close the flag as a false alarm.
      if (!/UNIQUE constraint failed/i.test(String(err))) throw err;
      await env.DB.prepare(`UPDATE pending_events SET status = 'rejected', reject_reason = 'wrong_details', decided_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
      return new Response(`"${row.title.replace(/^\u26A0\uFE0F Time changed: /, "")}" already has a session at ${row.display_time || row.start_time} that day, so this looks like two sessions, not a time change. Nothing changed; the flag is closed as a false alarm.`, { headers: { "Content-Type": "text/plain" } });
    }
    await env.DB.prepare(`UPDATE pending_events SET status = 'approved', decided_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
    return new Response(`Updated "${row.title.replace(/^\u26A0\uFE0F Time changed: /, "")}" to its new time on Playroute.`, { headers: { "Content-Type": "text/plain" } });
  }

  // Re-validate server-side rather than trusting whatever severity was
  // stamped when this was first queued — a stale/tampered token shouldn't
  // be able to skip this check. This is also where the old code used to
  // silently fill in guessed defaults (category||"outdoor", cost||"free",
  // age_min??0, recurrence||"dated") for anything missing — exactly the
  // "Westminster queues start_time: null and nothing flags it before you
  // approve it live" problem. No more silent fallbacks: if it's missing
  // something required, you get told, not a guessed value.
  const candidate = {
    title: row.title, source: row.source, city: row.city, category: row.category,
    cost: row.cost, age_min: row.age_min, age_max: row.age_max, day_of_week: row.day_of_week,
    start_time: row.start_time, display_time: row.display_time, recurrence: row.recurrence,
    event_date: row.event_date, note: row.note, source_url: row.source_url
  };
  const { severity, issues } = validateCandidate(candidate);
  if (severity === "error") {
    const reasons = issues.filter(i => i.level === "error").map(i => `- ${i.reason}`).join("\n");
    return new Response(
      `Can't approve "${row.title}" yet — it's missing information a real event needs:\n\n${reasons}\n\nEdit the row directly in D1 (or reject it) rather than publishing something incomplete.`,
      { status: 422, headers: { "Content-Type": "text/plain" } }
    );
  }

  try {
    await upsertEvent(env, {
      title: row.title,
      source: row.source,
      city: row.city,
      category: row.category,
      cost: row.cost,
      age_min: row.age_min,
      age_max: row.age_max,
      day_of_week: row.day_of_week,
      start_time: row.start_time,
      display_time: row.display_time,
      recurrence: row.recurrence,
      event_date: row.event_date,
      note: row.note,
      source_url: row.source_url,
      verified: 0,
      libcal_event_id: row.dedup_key,
      source_id: row.source_id ?? null,
      season_start: row.season_start ?? null,
      season_end: row.season_end ?? null,
      duration_minutes: row.duration_minutes ?? null
    });
  } catch (err) {
    // Belt-and-suspenders: upsertEvent's two chained ON CONFLICT clauses
    // (2026-07-14 fix) should already handle both real unique constraints
    // on `events` gracefully, but if some future schema change introduces
    // a third one, fail with something you can actually act on instead of
    // a raw D1 error.
    return new Response(
      `Couldn't publish "${row.title}" — the database rejected it: ${String(err)}\n\nThis pending item is still sitting in the queue, untouched, so nothing was lost. Worth flagging if you see this.`,
      { status: 500, headers: { "Content-Type": "text/plain" } }
    );
  }
  await env.DB.prepare(`UPDATE pending_events SET status = 'approved', decided_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run();
  const warnings = issues.filter(i => i.level === "warn");
  const warnNote = warnings.length ? ` (heads up: ${warnings.map(w => w.reason).join("; ")})` : "";
  return new Response(`"${row.title}" has been added to Playroute. Thanks for reviewing!${warnNote}`, { headers: { "Content-Type": "text/plain" } });
}

async function handleRejectPending(env, url) {
  const token = url.searchParams.get("token");
  if (!token || token === "null" || token === "undefined") {
    return new Response(
      "Missing or invalid approval token — this pending row likely has approval_token = NULL. " +
      "Nothing was changed. Backfill a token for this row before it can be approved or rejected.",
      { status: 400, headers: { "Content-Type": "text/plain" } }
    );
  }
  // Optional feedback (admin panel): ?reason=<REJECT_REASONS key> and
  // ?skip_future=1 to stop this program from this source ever being queued
  // again. Email rejects send a reason (not_for_kids / not_relevant) so they feed the learning too.
  const reasonParam = url.searchParams.get("reason");
  const reason = reasonParam && REJECT_REASONS[reasonParam] ? reasonParam : null;
  const skipFuture = url.searchParams.get("skip_future") === "1";
  const row = await env.DB.prepare(
    `SELECT id, title, source_id FROM pending_events WHERE approval_token = ? AND status = 'pending'`
  ).bind(token).first();
  const res = await env.DB.prepare(`UPDATE pending_events SET status = 'rejected', reject_reason = ?, decided_at = CURRENT_TIMESTAMP WHERE approval_token = ? AND status = 'pending'`).bind(reason, token).run();
  if (res.meta.changes === 0) return new Response("This item was already handled or doesn't exist.", { status: 404, headers: { "Content-Type": "text/plain" } });
  if (skipFuture && row && row.source_id) {
    await env.DB.prepare(
      `INSERT INTO review_rules (source_id, title_key, title_example, action, reason, created_from_pending_id)
       VALUES (?, ?, ?, 'skip', ?, ?) ON CONFLICT(source_id, title_key) DO NOTHING`
    ).bind(row.source_id, titleKey(row.title), row.title, reason, row.id).run();
    return new Response(`Got it — rejected, and "${row.title}" from this source will be skipped from now on.`, { headers: { "Content-Type": "text/plain" } });
  }
  return new Response("Got it — dismissed and won't be suggested again.", { headers: { "Content-Type": "text/plain" } });
}


// Per-source review quality -- what the approve/reject history says about
// each scraper. Scraper-level reject reasons (wrong details, broken link,
// duplicate) point at code that needs fixing; item-level ones are handled
// automatically by review_rules / learned skips in pipeline.js.
async function handleReviewStats(env) {
  const [{ results: bySource }, { results: reasons }, { results: rules }] = await Promise.all([
    env.DB.prepare(
      `SELECT s.id source_id, s.source_key, s.city, s.platform,
              SUM(p.status = 'approved') approved, SUM(p.status = 'rejected') rejected,
              SUM(p.status = 'pending') pending
         FROM pending_events p JOIN scrape_sources s ON s.id = p.source_id
        WHERE p.change_type IS NULL
        GROUP BY s.id ORDER BY rejected DESC`
    ).all(),
    env.DB.prepare(
      `SELECT source_id, COALESCE(reject_reason, 'unspecified') reason, COUNT(*) n
         FROM pending_events WHERE status = 'rejected' AND change_type IS NULL
        GROUP BY source_id, reason`
    ).all(),
    env.DB.prepare(
      `SELECT r.id, r.source_id, s.source_key, s.city, r.title_example, r.reason, r.hits, r.created_at, r.last_hit_at
         FROM review_rules r LEFT JOIN scrape_sources s ON s.id = r.source_id
        ORDER BY r.created_at DESC`
    ).all()
  ]);
  const reasonsBySource = {};
  for (const r of reasons) (reasonsBySource[r.source_id] ||= {})[r.reason] = r.n;
  return json({
    reasons: Object.fromEntries(Object.entries(REJECT_REASONS).map(([k, v]) => [k, v.label])),
    sources: bySource.map((s) => ({ ...s, reject_reasons: reasonsBySource[s.source_id] || {} })),
    rules
  });
}

async function handleDeleteReviewRule(env, url) {
  const id = Number(url.searchParams.get("id"));
  if (!id) return json({ error: "missing id" }, 400);
  const res = await env.DB.prepare(`DELETE FROM review_rules WHERE id = ?`).bind(id).run();
  return json({ deleted: res.meta.changes });
}

// JSON list for admin.html's "Pending events" card -- same underlying data
// as the email digest (buildPendingEventsEmailHtml), just queryable on
// demand instead of only arriving Sunday at noon or after a manual scan.
async function handlePendingEventsList(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, title, source, city, category, cost, age_min, age_max, day_of_week,
            event_date, start_time, display_time, note, source_url, dedup_key,
            approval_token, discovered_at, severity, validation_notes,
            change_type, existing_event_id, source_id, recurrence, season_start, season_end
     FROM pending_events WHERE status = 'pending'
     ORDER BY CASE WHEN change_type IS NOT NULL THEN 0 ELSE 1 END,
              CASE severity WHEN 'error' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, discovered_at DESC`
  ).all();
  // Duplicate hints on each Review card (src/review-tools.js): one batched read of
  // the live rows in the queue's cities and date span, never a query per item.
  const live = await loadLiveForDuplicateHints(env, results);
  const hints = findDuplicateHints(results, live, results);
  for (const r of results) r.dup_hints = hints.get(r.id) || [];
  return json({ count: results.length, pending: results });
}

async function loadLiveForDuplicateHints(env, pending) {
  const { cities, minDate, maxDate } = duplicateScope(pending);
  if (cities.length > 90) cities.length = 90; // stay under D1's bound-parameter limit
  if (!cities.length) return [];
  const datedClause = minDate ? `(event_date BETWEEN ? AND ?)` : `0`;
  const { results } = await env.DB.prepare(
    `SELECT id, title, city, source, source_id, recurrence, event_date, day_of_week, start_time, display_time,
            season_start, season_end, excluded_ranges
       FROM events
      WHERE city IN (${cities.map(() => "?").join(",")})
        AND recurrence != 'irregular'
        AND (event_date IS NULL OR ${datedClause})`
  ).bind(...cities, ...(minDate ? [minDate, maxDate] : [])).all();
  return results || [];
}

// Admin Review: fix a queued item before approving it (Dec 2026). Change-type flags
// (cancellation / time change) act on a live row and can't be edited. The item is
// re-validated, so a fixed "missing info" item becomes approvable.
async function handleUpdatePending(request, env, url) {
  const token = url.searchParams.get("token");
  if (!token) return json({ error: "Missing token" }, 400);
  const row = await env.DB.prepare(`SELECT * FROM pending_events WHERE approval_token = ? AND status = 'pending'`).bind(token).first();
  if (!row) return json({ error: "This item was already handled or doesn't exist." }, 404);
  if (row.change_type) return json({ error: "Cancellation and time-change flags can't be edited. Approve or reject them." }, 400);
  let changes;
  try {
    changes = normalizePendingEdit(await request.json(), row);
  } catch (err) {
    return json({ error: err.message || String(err) }, 400);
  }
  const merged = { ...row, ...changes };
  if (!merged.source) return json({ error: "Location (where it happens) can't be empty." }, 400);
  const sourceRow = row.source_id ? await env.DB.prepare(`SELECT * FROM scrape_sources WHERE id = ?`).bind(row.source_id).first() : null;
  const { severity, issues } = validateCandidate(merged, sourceRow);
  const prior = safeJsonArray(row.validation_notes).filter((i) => i.level === "info");
  const notes = [...issues, ...prior.filter((p) => !issues.some((i) => i.reason === p.reason))];
  const cols = Object.keys(changes);
  await env.DB.prepare(
    `UPDATE pending_events SET ${cols.map((c) => `${c} = ?`).join(", ")}${cols.length ? ", " : ""}severity = ?, validation_notes = ?
      WHERE id = ? AND status = 'pending'`
  ).bind(...cols.map((c) => changes[c]), severity, JSON.stringify(notes), row.id).run();
  const item = await env.DB.prepare(`SELECT * FROM pending_events WHERE id = ?`).bind(row.id).first();
  return json({ ok: true, item, severity, issues: notes });
}

function safeJsonArray(s) {
  try { const v = JSON.parse(s || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}

// Admin Review: add an event by hand (Dec 2026). Owner's rule: anything added by
// hand goes into the Review queue for approval, never straight to the live
// calendar. Same checks as a scraped item: required fields block it, and a likely
// duplicate (live or already queued) asks before queuing unless force=1.
const ADMIN_MANUAL_KEY = "admin_manual";
async function handleAddPending(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Expected JSON" }, 400); }
  let ev;
  const ageWarn = [];
  try {
    const recurrence = String(body.recurrence || "").trim() || (String(body.event_date || "").trim() ? "dated" : "");
    ev = normalizePendingEdit({ ...body, recurrence });
  } catch (err) {
    return json({ error: err.message || String(err) }, 400);
  }
  if (ev.age_min == null || ev.age_max == null) {
    ageWarn.push({ level: "warn", reason: `No age range given; set to ${ev.age_min ?? 0}\u2013${ev.age_max ?? 12}` });
    ev.age_min = ev.age_min ?? 0;
    ev.age_max = ev.age_max ?? 12;
  }
  if (!ev.source) return json({ error: "Add where it happens (the venue or library branch)." }, 400);
  // A registered manual source gets its source_id, so freshness tracking counts it.
  let sourceId = null;
  for (const [id, kw] of Object.entries(MANUAL_SOURCE_KEYWORDS)) {
    if (ev.source.toLowerCase().includes(String(kw).toLowerCase())) { sourceId = Number(id); break; }
  }
  const { severity, issues } = validateCandidate(ev, null);
  issues.push(...ageWarn);
  if (severity === "error") {
    return json({ error: "Missing or invalid details", issues: issues.filter((i) => i.level === "error") }, 422);
  }
  const candidate = { ...ev, id: -1, source_id: sourceId };
  const [live, { results: queued }] = await Promise.all([
    loadLiveForDuplicateHints(env, [candidate]),
    env.DB.prepare(`SELECT id, title, city, source, source_id, recurrence, event_date, day_of_week, start_time, display_time, change_type
                      FROM pending_events WHERE status = 'pending' AND city = ?`).bind(ev.city).all()
  ]);
  const hints = findDuplicateHints([candidate], live, queued).get(-1) || [];
  const likely = hints.filter((h) => h.level === "likely");
  if (likely.length && !body.force) {
    return json({ duplicate: true, hints: likely }, 409);
  }
  if (likely.length) {
    const h = likely[0];
    issues.push({ level: "warn", reason: `Added anyway though it matches ${h.kind === "live" ? "live" : "queued"} "${h.title}" at ${h.display_time || h.start_time} (${h.when})` });
  }
  issues.push({ level: "info", reason: "Added by hand in admin" });
  const finalSeverity = issues.some((i) => i.level === "warn") ? "warn" : "clean";
  const dedupKey = buildStableDedupKey(ADMIN_MANUAL_KEY, ev);
  const res = await env.DB.prepare(
    `INSERT INTO pending_events
      (title, source, city, category, cost, age_min, age_max, day_of_week, event_date, start_time,
       display_time, recurrence, note, source_url, raw_excerpt, dedup_key, approval_token, severity,
       validation_notes, source_id, season_start, season_end)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(dedup_key) DO NOTHING`
  ).bind(
    ev.title, ev.source, ev.city, ev.category, ev.cost, ev.age_min, ev.age_max, ev.day_of_week,
    ev.event_date ?? null, ev.start_time, ev.display_time, ev.recurrence, ev.note ?? null, ev.source_url,
    "Added by hand in admin", dedupKey, crypto.randomUUID(), finalSeverity, JSON.stringify(issues), sourceId,
    ev.season_start ?? null, ev.season_end ?? null
  ).run();
  if (!(res.meta.changes > 0)) return json({ error: "This exact event was already added by hand before (it's queued or was decided)." }, 409);
  return json({ ok: true, id: res.meta.last_row_id, severity: finalSeverity, issues });
}

// ---------------------------------------------------------------------
// PAST-EVENT ARCHIVE (Dec 2026). One-time events whose date is more than
// ARCHIVE_AFTER_DAYS gone move from `events` to `events_archive` (same columns
// plus archived_at). Nothing families see reads them: /api/events, the
// newsletter, the sitemap and SEO pages only read from yesterday on. Old share
// links (/e/<id>) still find the row in the archive. Every row is kept, so
// history and stats stay answerable. Weekly/monthly series are never archived.
// Runs from the daily cron; admin > Pipeline has a button and the counts.
// ---------------------------------------------------------------------
async function archivePastEvents(env, { maxBatches = 10 } = {}) {
  const colsOf = async (t) => (await env.DB.prepare(`PRAGMA table_info(${t})`).all()).results.map((r) => r.name);
  const archCols = await colsOf("events_archive");
  if (!archCols.length) return { ok: false, error: "events_archive table is missing (see migrations/2026-12-16-events-archive.sql)" };
  const cols = archiveColumns(await colsOf("events"), archCols);
  const list = cols.join(", ");
  const cutoff = `-${ARCHIVE_AFTER_DAYS} days`;
  let moved = 0;
  for (let i = 0; i < maxBatches; i++) {
    const { results: ids } = await env.DB.prepare(
      `SELECT id FROM events WHERE recurrence = 'dated' AND event_date IS NOT NULL AND event_date < date('now', ?) LIMIT ?`
    ).bind(cutoff, ARCHIVE_BATCH).all();
    if (!ids.length) break;
    const idList = ids.map((r) => Number(r.id)).filter(Number.isFinite).join(",");
    // One batch = one transaction: copied and removed together, or neither.
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO events_archive (${list}, archived_at) SELECT ${list}, CURRENT_TIMESTAMP FROM events WHERE id IN (${idList})`),
      env.DB.prepare(`DELETE FROM events WHERE id IN (${idList}) AND id IN (SELECT id FROM events_archive)`)
    ]);
    moved += ids.length;
    if (ids.length < ARCHIVE_BATCH) break;
  }
  await env.DB.prepare(`INSERT INTO job_runs (job_name, status, details) VALUES ('archive_past_events', 'ok', ?)`)
    .bind(JSON.stringify({ moved, after_days: ARCHIVE_AFTER_DAYS })).run();
  return { ok: true, moved, after_days: ARCHIVE_AFTER_DAYS };
}

async function handleArchiveStatus(env) {
  const live = await env.DB.prepare(
    `SELECT SUM(CASE WHEN event_date < date('now', ?) THEN 1 ELSE 0 END) AS due,
            SUM(CASE WHEN event_date < date('now') THEN 1 ELSE 0 END) AS past
       FROM events WHERE recurrence = 'dated' AND event_date IS NOT NULL`
  ).bind(`-${ARCHIVE_AFTER_DAYS} days`).first();
  let archived = null, lastRun = null;
  try {
    archived = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM events_archive`).first()).n;
  } catch { archived = null; }
  lastRun = await env.DB.prepare(
    `SELECT ran_at, details FROM job_runs WHERE job_name = 'archive_past_events' ORDER BY id DESC LIMIT 1`
  ).first();
  return json({
    after_days: ARCHIVE_AFTER_DAYS,
    due: live?.due || 0,
    past_still_live: live?.past || 0,
    archived,
    table_ready: archived !== null,
    last_run: lastRun ? { ran_at: lastRun.ran_at, ...safeJsonObject(lastRun.details) } : null
  });
}

function safeJsonObject(s) {
  try { const v = JSON.parse(s || "{}"); return v && typeof v === "object" ? v : {}; } catch { return {}; }
}

// Self-service answer to "how do I know the pending queue doesn't already
// duplicate something live?" -- cross-checks every current pending item
// against `events` using the same title+city+day-or-date+source identity
// checkDuplicateRisk uses at ingest time. Two buckets:
//   exact: same time too -- an unambiguous duplicate, safe to bulk-reject
//   time_conflict: same everything except time -- needs a look (could be
//     a real schedule change, or a leftover artifact like the ones found
//     2026-07-17) rather than being auto-resolved either direction
async function handleCheckPendingDuplicates(env) {
  const { results } = await env.DB.prepare(`
    SELECT p.id as pending_id, p.title, p.city, p.event_date, p.day_of_week,
           p.start_time as pending_time, p.source, p.approval_token,
           e.id as live_event_id, e.start_time as live_time
    FROM pending_events p
    JOIN events e ON p.title = e.title AND p.city = e.city AND p.source = e.source
      AND (
        (p.event_date IS NOT NULL AND p.event_date = e.event_date)
        OR (p.event_date IS NULL AND p.day_of_week = e.day_of_week)
      )
    WHERE p.status = 'pending'
    ORDER BY p.title
  `).all();

  const exact = results.filter(r => r.pending_time === r.live_time);
  const timeConflict = results.filter(r => r.pending_time !== r.live_time);
  return json({
    checked_at: new Date().toISOString(),
    exact_duplicates: exact,
    time_conflicts: timeConflict,
    summary: `${exact.length} exact duplicate(s) already live, ${timeConflict.length} same-slot-different-time conflict(s) needing a look`
  });
}

// ---------------------------------------------------------------------
// PARTNER PROGRAM INTAKE — playroute.co/partners (see public/partners.html)
// Writes a pending_review row for you to approve in the admin dashboard.
// No token/portal access is granted here — that only happens on approval
// (see handleApprovePartner, next). Deliberately mirrors handleSubscribe's
// shape above: same json() helper, same inline validation style.
// ---------------------------------------------------------------------
const PARTNER_TIERS = new Set(["dayof", "leadup", "picks"]);

// ---------------------------------------------------------------------
// PARTNER APPROVAL — admin clicks a link from the admin dashboard (same
// unlisted-URL security model as handleApprovePending; the id itself is
// the unguessable part, consistent with how this dashboard already works
// per its own "this page has no password" banner). Generates the token
// that becomes the partner's only credential for their manage page, and
// reuses sendDigestEmail as-is -- no new email infrastructure, same
// RESEND_API_KEY / DIGEST_FROM secrets already configured for the
// subscriber digest.
// ---------------------------------------------------------------------
const PARTNER_TIER_LABELS = { dayof: "Day-Of Spotlight", leadup: "Lead-Up Spotlight", picks: "Playroute's Picks" };
// Requires Cloudflare Email Routing set up for this address separately
// (dashboard-only step, not something the API/Worker can provision) --
// otherwise this is a valid-looking reply-to that silently bounces.
const PARTNER_REPLY_TO = "partners@playroute.co";
// Interim: where new partner requests are emailed (see handlePartnerSubmit).
const PARTNER_NOTIFY_EMAIL = "hndunn9@gmail.com";

function buildPartnerApprovalHtml(partner, tierLabel, manageUrl) {
  const eventLine = partner.event_title
    ? `<p style="margin:0 0 16px;font-size:14px;color:#3A4F45;">Event: <strong>${escapeHtml(partner.event_title)}</strong> on ${escapeHtml(partner.event_date || "")}</p>`
    : "";
  return `
<div style="font-family:Georgia,serif;max-width:480px;margin:0 auto;background:#F4F5F0;padding:0;">
  <div style="background:#1B2B26;padding:28px 24px;">
    <h1 style="margin:0;color:#fff;font-size:22px;">Playroute</h1>
    <p style="margin:6px 0 0;color:#D7DBD3;font-size:13px;">Partners</p>
  </div>
  <div style="padding:24px;">
    <h2 style="font-size:18px;color:#1E2622;margin:0 0 12px;">You're approved! 🎉</h2>
    <p style="font-size:14px;color:#1E2622;line-height:1.6;margin:0 0 16px;">
      ${escapeHtml(partner.business_name)} is now live as a <strong>${escapeHtml(tierLabel)}</strong> partner on Playroute.
    </p>
    ${eventLine}
    <p style="font-size:14px;color:#1E2622;line-height:1.6;margin:0 0 20px;">
      Use your private partner page to upload your logo${partner.tier === "picks" ? ", set your brand color," : ""} and manage your listing any time — no password needed, just keep this link.
    </p>
    <a href="${manageUrl}" style="display:inline-block;background:#46707E;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-size:14px;font-weight:bold;">Manage your listing</a>
    <p style="font-size:12px;color:#5B6560;line-height:1.6;margin:24px 0 0;">
      Questions? Just reply to this email.
    </p>
  </div>
</div>`.trim();
}

async function handleApprovePartner(env, url) {
  const id = url.searchParams.get("id");
  if (!id) {
    return new Response("Missing id", { status: 400, headers: { "Content-Type": "text/plain" } });
  }

  const partner = await env.DB.prepare(
    `SELECT * FROM partners WHERE id = ? AND status = 'pending_review'`
  ).bind(id).first();
  if (!partner) {
    return new Response("This partner request was already handled or doesn't exist.", { status: 404, headers: { "Content-Type": "text/plain" } });
  }

  const accessToken = crypto.randomUUID().replace(/-/g, "");
  // 30-day default for picks -- payment stays manual for now (see partner
  // portal plan), so this is a placeholder expiry you extend by hand each
  // time a monthly payment comes in, not a real billing cycle.
  const membershipExpiresAt = partner.tier === "picks"
    ? new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)
    : null;

  await env.DB.prepare(
    `UPDATE partners SET status = 'active', access_token = ?, membership_expires_at = ? WHERE id = ?`
  ).bind(accessToken, membershipExpiresAt, id).run();

  const manageUrl = `${DIGEST_SITE_URL}/partners/manage/${accessToken}`;
  const tierLabel = PARTNER_TIER_LABELS[partner.tier] || partner.tier;
  const html = buildPartnerApprovalHtml(partner, tierLabel, manageUrl);
  const text = `You're approved for ${tierLabel} on Playroute!\n\nManage your listing here: ${manageUrl}\n\nQuestions? Just reply to this email.`;

  try {
    await sendDigestEmail(env, partner.contact_email, html, text, "You're approved for Playroute Partners \uD83C\uDF89", PARTNER_REPLY_TO);
  } catch (err) {
    // The approval itself already committed -- don't report failure on
    // the whole operation just because the email step broke separately.
    return json({ ok: true, warning: `Approved, but email failed to send: ${String(err)}`, manageUrl });
  }

  return json({ ok: true, manageUrl });
}

async function handlePartnerSubmit(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const tier = String(body.tier || "");
  if (!PARTNER_TIERS.has(tier)) {
    return json({ error: "tier must be one of: dayof, leadup, picks" }, 400);
  }

  const businessName = (body.business_name || "").trim();
  const email = (body.contact_email || "").trim().toLowerCase();
  if (!businessName) return json({ error: "business_name required" }, 400);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "Valid contact_email required" }, 400);
  }

  // dayof / leadup: all events on Playroute come from scraping, not partner
  // submission -- these fields are NOT new event content to publish
  // verbatim. They're a description Holly uses to manually find and match
  // the already-scraped listing (via partner_id/promo_type on the real
  // events row), same as the "which event?" framing on the public form.
  // picks doesn't need any of this -- it promotes the business itself, not
  // a single dated event (see the offer sheet's "how it's different" note).
  let eventTitle = null, eventDate = null, details = null, tagline = null, brandColor = null;
  if (tier === "dayof" || tier === "leadup") {
    eventTitle = (body.event_title || "").trim();
    eventDate = (body.event_date || "").trim();
    details = (body.details || "").trim() || null;
    if (!eventTitle) return json({ error: "Tell us which event you'd like promoted" }, 400);
    if (!eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
      return json({ error: "Approximate event date required, format YYYY-MM-DD -- helps us find the right listing" }, 400);
    }
    if (tier === "leadup") {
      const days = Math.ceil((new Date(eventDate) - new Date()) / 86400000);
      if (days < 7) {
        return json({ error: "Lead-Up Spotlight needs at least 7 days notice before the event date" }, 400);
      }
    }
  } else {
    // picks
    tagline = (body.tagline || "").trim() || null;
    brandColor = /^#[0-9A-Fa-f]{6}$/.test(body.brand_color || "") ? body.brand_color : null;
  }

  const leadSource = String(body.lead_source || "").trim().slice(0, 120) || null;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO partners
       (id, business_name, contact_email, contact_phone, tier, event_title, event_date, details, tagline, brand_color, lead_source, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review')`
  ).bind(
    id, businessName, email, (body.contact_phone || "").trim() || null, tier,
    eventTitle, eventDate, details, tagline, brandColor, leadSource
  ).run();

  // Emails on submit. INTERIM (2026-09-29): Resend sends haven't been
  // arriving and the Cloudflare/Resend setup hasn't been debugged yet, so
  // the admin heads-up always goes to PARTNER_NOTIFY_EMAIL, and if Resend
  // fails it falls back to FormSubmit (formsubmit.co, no account needed;
  // the very first send triggers a one-time "activate" email to that inbox).
  // Every attempt is logged to job_runs (job_name 'partner_email') with the
  // exact error, which is the starting point for fixing Resend properly.
  // The row is already saved, so none of this can fail the submission.
  const tierLabel = PARTNER_TIER_LABELS[tier] || tier;
  const lines = [
    `Tier: ${tierLabel}`,
    `Business: ${businessName}`,
    `Email: ${email}`,
    `Phone: ${(body.contact_phone || "").trim() || "—"}`,
    eventTitle ? `Event: ${eventTitle} ${eventDate || ""}` : null,
    details ? `Details: ${details}` : null,
    tagline ? `Promoting: ${tagline}` : null,
    `Found us via: ${leadSource || "—"}`,
    `Review: ${DIGEST_SITE_URL}/admin`
  ].filter(Boolean);
  const subject = `New partner request: ${businessName} (${tierLabel})`;
  const logEmail = async (status, detail) => {
    try {
      await env.DB.prepare(`INSERT INTO job_runs (job_name, status, details) VALUES ('partner_email', ?, ?)`)
        .bind(status, JSON.stringify({ partner_id: id, ...detail }).slice(0, 1000)).run();
    } catch {}
  };
  let adminSent = false;
  try {
    const adminHtml = lines.map((l) => `<p style="margin:0 0 6px;">${escapeHtml(l)}</p>`).join("");
    await sendDigestEmail(env, PARTNER_NOTIFY_EMAIL, adminHtml, lines.join("\n"), subject, email);
    adminSent = true;
    await logEmail("success", { via: "resend", to: "admin" });
  } catch (err) {
    await logEmail("error", { via: "resend", to: "admin", error: String(err) });
  }
  if (!adminSent) {
    try {
      const res = await fetch(`https://formsubmit.co/ajax/${PARTNER_NOTIFY_EMAIL}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Origin: DIGEST_SITE_URL, Referer: `${DIGEST_SITE_URL}/partners` },
        body: JSON.stringify({ _subject: subject, _template: "table", _captcha: "false", _replyto: email, tier: tierLabel, business: businessName, email, phone: (body.contact_phone || "").trim() || "—", event: eventTitle ? `${eventTitle} ${eventDate || ""}` : "—", details: details || tagline || "—", found_us_via: leadSource || "—", review: `${DIGEST_SITE_URL}/admin` })
      });
      const text = await res.text();
      await logEmail(res.ok ? "success" : "error", { via: "formsubmit", to: "admin", status: res.status, response: text.slice(0, 300) });
    } catch (err) {
      await logEmail("error", { via: "formsubmit", to: "admin", error: String(err) });
    }
  }
  // Partner receipt: Resend only (no fallback -- a relay can't send to
  // arbitrary addresses). Logged so the Resend fix can be confirmed.
  try {
    const receiptText = `Thanks for applying to Playroute Partners, ${businessName}!\n\nWe review every request, usually within a day. Once approved you'll get a second email with a link to your own partner page.\n\nQuestions? Just reply to this email.`;
    const receiptHtml = `<div style="font-family:Georgia,serif;max-width:480px;margin:0 auto;padding:24px;color:#1E2622;">`
      + `<h2 style="font-size:18px;margin:0 0 12px;">Thanks, ${escapeHtml(businessName)}!</h2>`
      + `<p style="font-size:14px;line-height:1.6;">We got your <strong>${escapeHtml(tierLabel)}</strong> request. We review every request, usually within a day. Once approved you'll get a second email with a link to your own partner page.</p>`
      + `<p style="font-size:12px;color:#5B6560;">Questions? Just reply to this email.</p></div>`;
    await sendDigestEmail(env, email, receiptHtml, receiptText, "We got your Playroute Partners request", PARTNER_REPLY_TO);
    await logEmail("success", { via: "resend", to: "partner" });
  } catch (err) {
    await logEmail("error", { via: "resend", to: "partner", error: String(err) });
  }

  return json({ ok: true, id });
}

async function handleSubscribe(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }
  const email = (body.email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "Valid email required" }, 400);
  }
  // Denver metro waitlist (Dec 2026): the weekly email is Boulder-area only, so these emails go in their own
  // table and never into the send list (sendApprovedNewsletter reads subscribers WHERE active = 1 only).
  if (body.waitlist === "denver") {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO newsletter_waitlist (email, region) VALUES (?, 'denver')`
    ).bind(email).run();
    return json({ ok: true });
  }
  await env.DB.prepare(
    `INSERT INTO subscribers (email, active) VALUES (?, 1)
     ON CONFLICT(email) DO UPDATE SET active = 1, unsubscribed_at = NULL`
  ).bind(email).run();
  return json({ ok: true });
}

async function handleUnsubscribe(request, env, url) {
  const email = (url.searchParams.get("email") || "").trim().toLowerCase();
  if (!email) return json({ error: "email query param required" }, 400);
  await env.DB.prepare(
    `UPDATE subscribers SET active = 0, unsubscribed_at = CURRENT_TIMESTAMP WHERE email = ?`
  ).bind(email).run();
  return new Response("You're unsubscribed from the Playroute weekly digest. Sorry to see you go!", {
    headers: { "Content-Type": "text/plain", ...CORS_HEADERS }
  });
}

// ---------------------------------------------------------------------
// PARTNER MANAGE PAGE — playroute.co/partners/manage/:token
//
// DELIBERATE SCOPE LIMIT: every write here touches ONLY the partner's own
// row in the `partners` table (logo_url, brand_color, tagline). Nothing
// here ever writes to `events` or `pending_events` -- a partner editing
// their logo or color can never change what's live on the public site.
// Getting new content actually published stays a manual, by-hand step for
// you, same as everything else today. This is intentional, not a
// half-built shortcut -- see chat for why.
//
// Server-rendered (like handleApprovePending's plain-Response style)
// rather than a static shell + client fetch, so there's no separate
// public "look up a partner by token" JSON endpoint to worry about.
// ---------------------------------------------------------------------

function partnerManagePageHtml(partner) {
  const tierLabel = PARTNER_TIER_LABELS[partner.tier] || partner.tier;
  const isPicks = partner.tier === "picks";
  const logoImg = partner.logo_url
    ? `<img src="${escapeHtml(partner.logo_url)}" alt="Current logo" style="max-width:120px;max-height:120px;border-radius:10px;display:block;margin-bottom:10px;">`
    : `<p style="font-size:12.5px;color:#5B6560;margin-bottom:10px;">No logo uploaded yet.</p>`;

  const eventBlock = !isPicks ? `
    <div style="background:#ECEEE8;border:1px solid #D7DBD3;border-radius:10px;padding:14px 16px;margin-bottom:20px;">
      <p style="font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:#5B6560;margin:0 0 6px;font-weight:600;">Event you requested</p>
      <p style="font-size:14px;color:#1E2622;margin:0 0 3px;font-weight:600;">${escapeHtml(partner.event_title || "")}</p>
      <p style="font-size:13px;color:#5B6560;margin:0;">${escapeHtml(partner.event_date || "")}</p>
      <p style="font-size:11.5px;color:#5B6560;margin:8px 0 0;line-height:1.5;">
        We match this to one of our scraped listings by hand — this isn't something you can edit here.
        Need to change what you asked for? Reply to your approval email or email
        <a href="mailto:partners@playroute.co">partners@playroute.co</a>.
      </p>
    </div>` : "";

  const picksFields = isPicks ? `
    <div class="field">
      <label>Brand color</label>
      <div class="color-row" id="colorRow">
        ${["#46707E","#A88B3E","#B2555A","#7A8B76","#5B84A0"].map(c =>
          `<span class="color-swatch${c.toLowerCase() === (partner.brand_color||"").toLowerCase() ? " active" : ""}" style="background:${c}" data-color="${c}" onclick="pickColor(this)"></span>`
        ).join("")}
      </div>
    </div>
    <div class="field">
      <label for="tagline">One-line description</label>
      <input type="text" id="tagline" value="${escapeHtml(partner.tagline || "")}" placeholder="Drop-in art classes for ages 3–12">
    </div>
    <button type="button" class="submit-btn" onclick="saveProfile()">Save changes</button>
    <p class="form-note" id="profileMsg"></p>` : "";

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Manage your Playroute listing</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=DM+Sans:wght@400;500;600;700&display=swap">
<style>
:root{--soil:#1B2B26;--bark:#3A4F45;--fog:#D7DBD3;--ink:#1E2622;--ink-soft:#5B6560;--cream:#F4F5F0;--clay:#5B84A0;}
*{box-sizing:border-box;margin:0;padding:0;}
body{background:var(--soil);font-family:'DM Sans',sans-serif;color:var(--ink);}
.page{max-width:480px;margin:0 auto;background:var(--cream);min-height:100vh;}
.pheader{background:var(--soil);padding:26px 20px;}
.pheader h1{font-family:'Playfair Display',serif;color:#fff;font-size:22px;margin-bottom:4px;}
.pheader p{color:var(--fog);font-size:12.5px;}
.tierpill{display:inline-block;margin-top:10px;background:rgba(255,255,255,0.12);color:#fff;font-size:11px;font-weight:700;padding:3px 10px;border-radius:100px;}
.section{padding:22px 16px;}
.field{margin-bottom:16px;}
.field label{display:block;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-soft);margin-bottom:6px;}
.field input[type=text]{width:100%;padding:11px 13px;border-radius:10px;border:1px solid var(--fog);font-size:14px;}
.color-row{display:flex;gap:8px;}
.color-swatch{width:30px;height:30px;border-radius:50%;border:2px solid transparent;cursor:pointer;}
.color-swatch.active{border-color:var(--ink);}
.submit-btn{width:100%;padding:12px 0;border-radius:8px;border:none;font-weight:700;font-size:14px;color:#fff;background:var(--clay);cursor:pointer;margin-top:4px;}
.form-note{font-size:12px;color:var(--ink-soft);margin-top:8px;min-height:16px;}
.form-note.ok{color:#3A5C2A;}
.form-note.err{color:#8A3B2A;}
.divider{border:none;border-top:1px solid var(--fog);margin:24px 0;}
</style></head>
<body><div class="page">
  <div class="pheader">
    <h1>${escapeHtml(partner.business_name)}</h1>
    <p>Manage your Playroute listing</p>
    <span class="tierpill">${escapeHtml(tierLabel)}</span>
  </div>
  <div class="section">
    ${eventBlock}
    <div class="field">
      <label>Logo</label>
      ${logoImg}
      <input type="file" id="logoFile" accept="image/jpeg,image/png,image/webp">
      <button type="button" class="submit-btn" style="margin-top:8px;" onclick="uploadLogo()">Upload logo</button>
      <p class="form-note" id="logoMsg"></p>
    </div>
    <hr class="divider">
    ${picksFields}
  </div>
</div>
<script>
const TOKEN = "${partner.access_token}";

async function uploadLogo(){
  const fileInput = document.getElementById('logoFile');
  const msg = document.getElementById('logoMsg');
  if(!fileInput.files[0]){ msg.textContent = 'Choose a file first.'; msg.className='form-note err'; return; }
  const fd = new FormData();
  fd.append('token', TOKEN);
  fd.append('file', fileInput.files[0]);
  msg.textContent = 'Uploading…'; msg.className = 'form-note';
  try{
    const res = await fetch('/api/partners/manage/logo', { method:'POST', body: fd });
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || 'Upload failed');
    msg.textContent = 'Logo updated.'; msg.className = 'form-note ok';
  } catch(err){
    msg.textContent = String(err.message || err); msg.className = 'form-note err';
  }
}

let selectedColor = document.querySelector('.color-swatch.active')?.dataset.color || null;
function pickColor(el){
  document.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active'));
  el.classList.add('active');
  selectedColor = el.dataset.color;
}

async function saveProfile(){
  const msg = document.getElementById('profileMsg');
  const tagline = document.getElementById('tagline')?.value.trim() || null;
  msg.textContent = 'Saving…'; msg.className = 'form-note';
  try{
    const res = await fetch('/api/partners/manage/update', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ token: TOKEN, tagline, brand_color: selectedColor })
    });
    const data = await res.json();
    if(!res.ok) throw new Error(data.error || 'Save failed');
    msg.textContent = 'Saved.'; msg.className = 'form-note ok';
  } catch(err){
    msg.textContent = String(err.message || err); msg.className = 'form-note err';
  }
}
</script></body></html>`;
}

async function handlePartnerManagePage(env, token) {
  const partner = await env.DB.prepare(
    `SELECT * FROM partners WHERE access_token = ? AND status = 'active'`
  ).bind(token).first();
  if (!partner) {
    return new Response(
      "This link isn't valid or your partnership has ended. If that seems wrong, email partners@playroute.co.",
      { status: 404, headers: { "Content-Type": "text/plain" } }
    );
  }
  return new Response(partnerManagePageHtml(partner), { headers: { "Content-Type": "text/html;charset=UTF-8" } });
}

// ---------------------------------------------------------------------
// PLAYROUTE'S PICKS — partner previews, approval, and (flagged) placement
//
// One row in partner_previews = one Picks placement. Lifecycle:
//   draft -> partner approves on /partners/preview/:token -> approved
//   you mark it paid in admin (Partners view) -> paid_at set
//   live in app + newsletter when approved AND paid AND today is within
//   go_live_date..ends_on, AND the PICKS_PUBLIC flag is on.
// Editing content in admin after approval resets it to draft so the
// partner re-approves what will actually run.
//
// FEATURE FLAG: while PICKS_PUBLIC is false, no visitor or subscriber sees
// any Pick. Previews still work: the app shows one Pick only when opened
// with ?ff_picks=<token>, and /partners/preview/:token/newsletter renders
// this week's real digest with that Pick added (never sent).
// Writes here touch ONLY partner_previews (and R2 logos), never events,
// pending_events or partners.
// ---------------------------------------------------------------------
const PICKS_PUBLIC = false;
const PICK_CONTENT_FIELDS = ["business_name", "tagline", "description", "location", "ages", "cta_label", "email_cta_label", "email_description", "badge", "chips", "note", "link_url", "brand_color", "price_label", "go_live_date", "ends_on"];

function pickColor(p) {
  return /^#[0-9A-Fa-f]{6}$/.test(p.brand_color || "") ? p.brand_color : "#46707E";
}
function pickSlug(p) {
  return String(p.business_name || "partner").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "partner";
}
// Adds UTM tags unless the partner's link already carries its own.
function pickLinkUrl(p) {
  if (!p.link_url) return null;
  try {
    const u = new URL(p.link_url);
    if (!/^https?:$/.test(u.protocol)) return null;
    if (!u.searchParams.has("utm_source")) {
      u.searchParams.set("utm_source", "playroute");
      u.searchParams.set("utm_medium", "picks");
      u.searchParams.set("utm_campaign", pickSlug(p));
    }
    return u.toString();
  } catch { return null; }
}
// Optional background photo (uploaded in admin, stored in R2). Only our own
// /api/photos/ paths are allowed, since it lands inside CSS url().
function pickBgUrl(p) {
  return /^\/api\/photos\/[A-Za-z0-9%._-]+$/.test(p.bg_url || "") ? p.bg_url : null;
}
function pickHost(p) {
  try { return new URL(p.link_url).hostname.replace(/^www\./, ""); } catch { return ""; }
}
function absSiteUrl(u) {
  return u && u.startsWith("/") ? DIGEST_SITE_URL + u : u;
}
function publicPick(p) {
  return {
    business_name: p.business_name, tagline: p.tagline, description: p.description,
    location: p.location, ages: p.ages, cta_label: p.cta_label || "Learn more",
    email_cta_label: p.email_cta_label || null,
    link_url: pickLinkUrl(p), brand_color: pickColor(p), logo_url: p.logo_url || null,
    bg_url: pickBgUrl(p),
    // Visual card extras (pickcard test): a short badge, up to 3 chips from a
    // comma-separated field, and a small note beside the button.
    badge: p.badge || null, note: p.note || null,
    chips: String(p.chips || "").split(",").map((c) => c.trim().slice(0, 30)).filter(Boolean).slice(0, 3),
    // Public id for impression/click counting. Never the token: the token
    // opens the partner's approval page.
    pick_id: pickSlug(p)
  };
}
function todayMT() {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}
function addDays(ymd, n) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function pickEndsOn(p) {
  if (p.ends_on) return p.ends_on;
  return /^\d{4}-\d{2}-\d{2}$/.test(p.go_live_date || "") ? addDays(p.go_live_date, 30) : null;
}
// What a Pick has cost the partner so far, read from the price label.
// "$75/month" is prorated at price x days/30 over the run so far (capped at
// the run window); any other "$N" is a flat fee once the run has started.
// Null when the label has no dollar amount or there is no go-live date.
function pickCostSoFar(p, today = todayMT()) {
  const m = /\$\s*([\d,]+(?:\.\d+)?)/.exec(p.price_label || "");
  if (!m || !/^\d{4}-\d{2}-\d{2}$/.test(p.go_live_date || "")) return null;
  const amount = parseFloat(m[1].replace(/,/g, ""));
  const span = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);
  const windowDays = Math.max(1, span(p.go_live_date, pickEndsOn(p)));
  const elapsed = Math.min(Math.max(span(p.go_live_date, today) + 1, 0), windowDays);
  if (elapsed === 0) return { cost: 0, basis: "Not started yet" };
  if (/month/i.test(p.price_label)) {
    return { cost: (amount * elapsed) / 30, basis: `${p.price_label}, prorated over ${elapsed} day${elapsed === 1 ? "" : "s"}` };
  }
  return { cost: amount, basis: `${p.price_label}, flat fee` };
}
function pickRunState(p, today = todayMT()) {
  if (!p.go_live_date) return "unscheduled";
  if (today < p.go_live_date) return "scheduled";
  const end = pickEndsOn(p);
  if (end && today > end) return "ended";
  return "in-window";
}
function pickIsLive(p, today = todayMT()) {
  return p.status === "approved" && !!p.paid_at && pickRunState(p, today) === "in-window";
}
async function getLivePicks(env) {
  const today = todayMT();
  const { results } = await env.DB.prepare(
    `SELECT * FROM partner_previews WHERE status = 'approved' AND paid_at IS NOT NULL AND go_live_date <= ? ORDER BY go_live_date LIMIT 10`
  ).bind(today).all();
  return (results || []).filter((p) => pickIsLive(p, today)).slice(0, 3);
}

// Email-safe block used by the real digest AND the preview pages, so the
// partner sees exactly what subscribers will get.
function digestPicksHtml(picks) {
  if (!picks || !picks.length) return "";
  return `
    <p style="padding:22px 24px 8px;margin:0;font-size:11px;font-weight:700;letter-spacing:0.09em;text-transform:uppercase;color:#3C5548;font-family:-apple-system,sans-serif;">Playroute's Picks</p>
    ${picks.map((raw) => {
      const p = publicPick(raw);
      // Newsletter-only blurb when the partner supplied one (blank lines kept
      // as paragraph breaks); otherwise the same description as the app card.
      const emailText = String(raw.email_description || p.description || "").trim();
      // <br> rather than white-space:pre-line, which Outlook desktop ignores.
      const emailTextHtml = escapeHtml(emailText).replace(/\r?\n/g, "<br>");
      const color = p.brand_color;
      const logo = p.logo_url
        ? `<img src="${escapeHtml(absSiteUrl(p.logo_url))}" width="40" height="40" alt="" style="display:block;width:40px;height:40px;border-radius:8px;object-fit:contain;background:#ffffff;">`
        : `<div style="width:40px;height:40px;border-radius:8px;background:${color};color:#ffffff;font:700 17px/40px -apple-system,sans-serif;text-align:center;">${escapeHtml((p.business_name || "?").charAt(0).toUpperCase())}</div>`;
      const meta = [p.business_name, p.location, p.ages].filter(Boolean).map(escapeHtml).join(" · ");
      // With a background photo: a banner row across the top of the card that
      // fades into white, text full width below. Same layout at every width
      // (a side panel squeezed the text on phones, and media queries aren't
      // reliable in a body-only email). Outlook desktop drops background
      // images, so the banner is kept short.
      const bg = p.bg_url ? escapeHtml(absSiteUrl(p.bg_url)) : "";
      const photoRow = bg
        ? `<tr><td colspan="2" height="140" style="height:140px;font-size:0;line-height:0;background-color:#ffffff;background-image:linear-gradient(180deg,rgba(255,255,255,0) 50%,#ffffff 100%),url('${bg}');background-size:cover;background-position:center 30%;background-repeat:no-repeat;border-radius:0 13px 0 0;">&nbsp;</td></tr>`
        : "";
      const inner = `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="width:100%;background:#ffffff;border:1px solid #D3D8C8;border-left:4px solid ${color};border-radius:14px;">
        ${photoRow}<tr>
          <td width="54" style="padding:14px 0 14px 14px;vertical-align:top;">${logo}</td>
          <td style="padding:14px 14px 14px 10px;font-family:-apple-system,sans-serif;">
            <div style="font-weight:700;font-size:15px;color:#1F2A22;line-height:1.3;">${escapeHtml(p.tagline || p.business_name)}</div>
            <div style="font-size:12px;color:#6B7268;margin-top:3px;">${meta}</div>
            ${emailText ? `<div style="font-size:13px;color:#3A4F45;margin-top:6px;line-height:1.45;">${emailTextHtml}</div>` : ""}
            <div style="font-size:13px;font-weight:700;color:${color};margin-top:8px;">${escapeHtml(p.email_cta_label || p.cta_label)} →</div>
          </td>
        </tr>
      </table>
      <div style="font-size:10.5px;color:#9AA096;margin-top:4px;font-family:-apple-system,sans-serif;">Promoted by a local partner</div>`;
      return p.link_url
        ? `<a href="${escapeHtml(p.link_url)}" style="display:block;text-decoration:none;color:inherit;margin:0 24px 12px;">${inner}</a>`
        : `<div style="margin:0 24px 12px;">${inner}</div>`;
    }).join("")}`;
}
function digestPicksText(picks) {
  if (!picks || !picks.length) return [];
  const lines = ["PLAYROUTE'S PICKS"];
  for (const raw of picks) {
    const p = publicPick(raw);
    lines.push(`- ${p.business_name}: ${p.tagline || ""}${p.link_url ? " " + p.link_url : ""} (promoted by a local partner)`);
  }
  lines.push("");
  return lines;
}

function fmtLongDate(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || "")) return null;
  return new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
}

function partnerPreviewPageHtml(p) {
  const e = escapeHtml;
  const pp = publicPick(p);
  const color = pp.brand_color;
  const tok = encodeURIComponent(p.token);
  const goLive = fmtLongDate(p.go_live_date);
  const endsOn = fmtLongDate(pickEndsOn(p));
  const dueDay = p.go_live_date ? fmtLongDate(addDays(p.go_live_date, -1)) : null;
  const price = e(p.price_label || "$75/month");
  // Venmo pay link: opens the app on phones (web on desktop) with the
  // amount and a note prefilled, so partners don't have to type anything.
  const amount = (String(p.price_label || "$75/month").match(/\$\s*([0-9]+(?:\.[0-9]{1,2})?)/) || [])[1] || "";
  const venmo = "https://venmo.com/hnjames9?" + new URLSearchParams({ txn: "pay", ...(amount ? { amount } : {}), note: `Playroute's Pick: ${p.business_name || "partner"}` }).toString();
  const logo = pp.logo_url
    ? `<img class="logo" src="${e(pp.logo_url)}" alt="">`
    : `<span class="logo ph">${e((p.business_name || "?").charAt(0).toUpperCase())}</span>`;
  const approved = p.status === "approved";
  // Larger "visual" card from the pickcard test, so partners see both formats.
  const vBadge = pp.badge
    ? `<span style="display:inline-block;background:var(--brand);color:#fff;font-weight:700;font-size:13px;padding:5px 10px;border-radius:999px;${pp.bg_url ? "position:absolute;left:12px;bottom:10px;box-shadow:0 2px 6px rgba(20,24,22,.25)" : "margin-bottom:8px"}">${e(pp.badge)}</span>`
    : "";
  const vChips = (pp.chips || []).map((c) => `<span style="display:inline-block;font-size:11px;font-weight:500;padding:2px 8px;border-radius:6px;background:#E3E2DA;color:#3A4F45;margin:0 5px 4px 0">${e(c)}</span>`).join("");
  const visualCard = `<div class="card" style="display:block;padding:0;overflow:hidden">
${pp.bg_url ? `<div style="height:128px;position:relative;background:url('${e(pp.bg_url)}') center 32%/cover no-repeat,#E3E2DA">${vBadge}</div>` : ""}
<div style="padding:12px 14px 14px">${pp.bg_url ? "" : vBadge}
<div style="display:flex;gap:10px;align-items:center">${logo}<div style="min-width:0"><div class="t">${e(p.tagline || p.business_name)}</div><div class="m">${[p.business_name, p.location, p.ages].filter(Boolean).map(e).join(" · ")}</div></div></div>
${p.description ? `<div class="d" style="margin-top:8px">${e(p.description)}</div>` : ""}
${vChips ? `<div style="margin-top:9px">${vChips}</div>` : ""}
<div style="display:flex;align-items:center;gap:8px;margin-top:11px">${pp.note ? `<span style="font-size:12px;color:var(--ink-soft)">${e(pp.note)}</span>` : ""}<span style="margin-left:auto;background:var(--brand);color:#fff;font-weight:700;font-size:13.5px;padding:9px 14px;border-radius:8px;white-space:nowrap">${e(pp.cta_label)} →</span></div>
</div></div>`;
  const meta = [p.business_name, p.location, p.ages].filter(Boolean).map(e).join(" · ");
  const host = pickHost(p);
  const payBlock = goLive
    ? `<p>Desired start date: <b>${e(goLive)}</b>, running through <b>${e(endsOn)}</b>.</p><br><p><b>Payment is due 24 hours before your desired start date (by ${e(dueDay)}).</b></p>`
    : `<p><b>Payment is due 24 hours before your desired start date.</b></p>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex,nofollow"><title>Preview: ${e(p.business_name)} on Playroute</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&family=DM+Sans:wght@400;500;600;700&display=swap">
<style>
:root{color-scheme:light;--soil:#1B2B26;--bark:#3A4F45;--clay:#5B84A0;--cream:#F4F5F0;--parchment:#ECEEE8;--fog:#D7DBD3;--ink:#1E2622;--ink-soft:#5B6560;--sky:#46707E;--ember:#B2555A;--gold:#A88B3E;--radius-md:14px;--pill-green-bg:#D4EBC9;--pill-green-text:#3A5C2A;--brand:${color};}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--cream);font-family:'DM Sans',sans-serif;color:var(--ink);font-size:15px;line-height:1.55;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}
.page{max-width:560px;margin:0 auto;padding:18px 16px 56px}
.wordmark{font-family:'Playfair Display',serif;font-weight:700;font-size:19px;color:var(--ink);padding-bottom:14px;border-bottom:1px solid var(--fog)}
.banner{margin:16px 0 0;padding:10px 12px;border-radius:8px;background:color-mix(in srgb,var(--sky) 10%,transparent);border:1px solid color-mix(in srgb,var(--sky) 40%,transparent);font-size:13px}
h1{font-family:'Playfair Display',serif;font-weight:600;font-size:28px;line-height:1.2;margin:22px 0 10px}
h2{font-family:'Playfair Display',serif;font-weight:600;font-size:20px;margin:30px 0 4px}
.sub{color:var(--ink-soft);font-size:14px;margin-bottom:10px}
.box{background:var(--parchment);border:1px solid var(--fog);border-radius:10px;padding:14px}
.app{border-radius:var(--radius-md);overflow:hidden;border:1px solid var(--fog);box-shadow:0 2px 8px rgba(20,24,22,.07)}
.app-bar{background:var(--soil);color:#fff;font-family:'Playfair Display',serif;font-weight:700;font-size:17px;padding:12px 14px}
.app-main{background:var(--cream);padding:12px 12px 4px}
.sec{font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:var(--bark);margin:2px 0 10px}
.card{background:var(--parchment);border:1px solid var(--brand);box-shadow:0 0 0 1px var(--brand),0 2px 8px rgba(20,24,22,.07);border-radius:var(--radius-md);padding:13px 14px;display:flex;gap:11px;align-items:flex-start;margin-bottom:10px}
.logo{width:40px;height:40px;border-radius:8px;object-fit:contain;flex-shrink:0;background:#fff}
.logo.ph{background:var(--brand);color:#fff;font-weight:700;display:flex;align-items:center;justify-content:center}
.t{font-weight:600;font-size:14.5px;line-height:1.3}.m{font-size:12.5px;color:var(--ink-soft);margin-top:3px}
.d{font-size:13px;margin-top:5px;line-height:1.45}
.vlabel{font-size:12px;font-weight:700;color:var(--bark);margin:14px 0 6px}
.tags{display:flex;flex-wrap:wrap;gap:4px 6px;margin-top:7px;align-items:center}
.tag{font-size:11px;font-weight:700;padding:2px 8px;border-radius:6px;background:var(--brand);color:#fff}
.cta{font-size:12.5px;font-weight:700;color:var(--brand);text-decoration:none}
.sponsor{font-size:10.5px;color:var(--ink-soft);margin:-4px 0 8px 2px}
.real{display:inline-block;margin-top:10px;font-size:14px;font-weight:600;color:var(--sky)}
.mail{background:#FBF6EC;border-radius:var(--radius-md);border:1px solid var(--fog);padding:2px 0 6px;overflow:hidden}
ul.cmp{list-style:none}
ul.cmp li{padding:8px 0;border-bottom:1px solid var(--fog);font-size:14px}
ul.cmp li:last-child{border-bottom:0}
a{color:var(--sky)}
.field{margin:14px 0}.field label{display:block;font-weight:600;font-size:14px;margin-bottom:6px}
.field input[type=text]{width:100%;padding:11px 12px;border-radius:6px;border:1px solid var(--fog);background:var(--parchment);font:inherit;color:var(--ink);outline:none}
.field input[type=text]:focus{border-color:var(--sky)}
.chk{display:flex;gap:10px;align-items:flex-start;font-size:14px;margin:12px 0}.chk input{margin-top:4px;width:18px;height:18px;accent-color:var(--sky);flex-shrink:0}
.btn{padding:12px 22px;border-radius:6px;border:0;background:var(--sky);color:#fff;font:inherit;font-weight:600;cursor:pointer;min-height:44px}
.btn:disabled{opacity:.6;cursor:not-allowed}
.btn.venmo{display:inline-flex;align-items:center;background:#0074DE;text-decoration:none}.pay-note{font-size:13px;color:var(--ink-soft);margin-top:8px}
.msg{font-size:14px;margin-top:10px}.msg.err{color:var(--ember)}.done{padding:14px;border-radius:10px;background:var(--pill-green-bg);color:var(--pill-green-text);font-weight:600}
</style></head><body><div class="page">
<div class="wordmark">Playroute</div>
<div class="banner">Brand preview. Not live yet, and only visible to people with this link.</div>
<h1>${e(p.business_name)} on Playroute</h1>
<p class="sub">Check your name, logo, color, wording and link below. Nothing goes live until you approve it here and payment is received.</p>

<h2>In the app</h2>
<p class="sub">A card in the events feed, labeled as a Playroute's Pick. We're testing two card formats, so families may see either one below, and the design can change during your run.</p>
<p class="vlabel">Standard card</p>
<div class="app"><div class="app-bar">Playroute</div><div class="app-main"><div class="sec">Playroute's Picks</div>
<div class="card"${pp.bg_url ? ` style="background:linear-gradient(rgba(236,238,232,.85),rgba(236,238,232,.85)),url('${e(pp.bg_url)}') 70% 35%/cover no-repeat,var(--parchment)"` : ""}>${logo}<div style="min-width:0"><div class="t">${e(p.tagline || p.business_name)}</div><div class="m">${meta}</div>
${p.description ? `<div class="d">${e(p.description)}</div>` : ""}
<div class="tags"><span class="tag">${e(p.business_name)}</span>${pp.link_url ? `<a class="cta" href="${e(pp.link_url)}" target="_blank" rel="noopener">${e(pp.cta_label)} →</a>` : `<span class="cta">${e(pp.cta_label)} →</span>`}</div></div></div><div class="sponsor">Promoted by a local partner</div></div></div>
<a class="real" href="/?ff_picks=${tok}&amp;ff_pickcard=standard" target="_blank" rel="noopener">See the standard card in the real Playroute app →</a>
<p class="vlabel">Larger photo card</p>
<div class="app"><div class="app-bar">Playroute</div><div class="app-main"><div class="sec">Playroute's Picks</div>${visualCard}<div class="sponsor">Promoted by a local partner</div></div></div>
<a class="real" href="/?ff_picks=${tok}&amp;ff_pickcard=visual" target="_blank" rel="noopener">See the larger card in the real Playroute app →</a>

<h2>In the Sunday newsletter</h2>
<p class="sub">Included in the weekly emails sent during your run.</p>
<div class="mail">${digestPicksHtml([p])}</div>
<a class="real" href="/partners/preview/${tok}/newsletter" target="_blank" rel="noopener">See it in this week's full newsletter →</a>

<h2>What Playroute is (and isn't)</h2>
<p class="sub">Playroute is a text-first guide parents check to plan the week, not a social feed, so it works differently from Meta ads.</p>
<ul class="cmp">
<li><b>Native format.</b> A short headline, a sentence or two, your logo, your brand color and optionally a photo, styled to fit the rest of the feed.</li>
<li><b>Sits alongside real events.</b> Families see your card in the same feed they already use, labeled as a Pick.</li>
<li><b>One clear link.</b> Taps go to ${host ? `<b>${e(host)}</b>` : "your page"}, tagged with utm_source=playroute so visits show up in your own analytics.</li>
<li><b>No targeting or bidding.</b> A flat price for the run. Playroute decides where in the feed your Pick appears and how often.</li>
</ul>

<h2>Terms</h2>
<div class="box"><p><b>${price}</b> for a Playroute's Pick in the app and the weekly newsletter. Playroute is operated by <b>Playroute LLC</b>, and this agreement is between your business and Playroute LLC.</p><br>
<p>We don't guarantee a number of clicks or conversions.</p><br>
${payBlock}<br>
<p><a class="btn venmo" href="${e(venmo)}" target="_blank" rel="noopener">Pay ${amount ? "$" + e(amount) + " " : ""}with Venmo</a></p><p class="pay-note">Opens Venmo with the amount and note filled in. Or pay <b>@hnjames9</b> directly. If payment hasn't arrived by then, your start date moves back until it does.</p><br>
<p>Content can be updated by request, once per month. Any change needs your approval again here before it runs. Questions: <a href="mailto:hndunn9@gmail.com">hndunn9@gmail.com</a>.</p></div>

<h2>Approve</h2>
${approved
  ? `<div class="done">Approved${p.approved_by ? " by " + e(p.approved_by) : ""}. Thank you! We'll confirm your start date by email once payment is in.</div>`
  : `<div class="field"><label for="nm">Your name</label><input type="text" id="nm" autocomplete="name"></div>
<label class="chk"><input type="checkbox" id="ok"><span>I approve how ${e(p.business_name)} appears above, agree to the terms above with Playroute LLC, and understand payment is due 24 hours before my desired start date.</span></label>
<button class="btn" id="go">Approve preview</button><p class="msg" id="msg"></p>`}
</div>
<script>
(function(){
  var go=document.getElementById('go'); if(!go) return;
  var msg=document.getElementById('msg');
  go.addEventListener('click',function(){
    var name=document.getElementById('nm').value.trim();
    if(!name){msg.textContent='Please enter your name.';msg.className='msg err';return;}
    if(!document.getElementById('ok').checked){msg.textContent='Please tick the box to approve.';msg.className='msg err';return;}
    go.disabled=true;
    fetch('/api/partners/preview/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:${JSON.stringify(p.token).replace(/</g, "\\u003c")},name:name})})
      .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||'Failed');return j;});})
      .then(function(){location.reload();})
      .catch(function(err){go.disabled=false;msg.textContent=String(err.message||err);msg.className='msg err';});
  });
})();
</script></body></html>`;
}

async function getPreviewRow(env, token) {
  return token ? await env.DB.prepare(`SELECT * FROM partner_previews WHERE token = ?`).bind(String(token)).first() : null;
}
const PREVIEW_HEADERS = { "Content-Type": "text/html;charset=UTF-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" };
const PREVIEW_404 = () => new Response("This preview link isn't valid. Email hndunn9@gmail.com.", { status: 404, headers: { "Content-Type": "text/plain", "X-Robots-Tag": "noindex" } });

async function handlePartnerPreviewPage(env, token) {
  const p = await getPreviewRow(env, token);
  if (!p) return PREVIEW_404();
  return new Response(partnerPreviewPageHtml(p), { headers: PREVIEW_HEADERS });
}

// This week's real digest with the partner's Pick added. Rendered only, never sent.
async function handlePartnerPreviewNewsletter(env, token) {
  const p = await getPreviewRow(env, token);
  if (!p) return PREVIEW_404();
  const { byDay, spotlight, eventsDiscovered } = await getWeekAheadEvents(env);
  const body = buildDigestHtml(byDay, spotlight, eventsDiscovered, "#", [p]);
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex,nofollow"><title>Newsletter preview: ${escapeHtml(p.business_name)}</title></head>
<body style="margin:0;background:#1B2B26;"><div style="max-width:600px;margin:0 auto;padding:10px 0;"><div style="margin:0 12px 10px;padding:10px 12px;border-radius:8px;background:#F4F5F0;border:1px solid #46707E;font:13px/1.4 -apple-system,sans-serif;color:#1E2622;">Preview of this week's Playroute newsletter with your Pick added. This copy was not sent to anyone.</div>${body}</div></body></html>`;
  return new Response(html, { headers: PREVIEW_HEADERS });
}

async function notifyPickApproved(env, p) {
  const subject = `Pick approved: ${p.business_name}`;
  const text = `${p.business_name} approved their Playroute's Pick preview (signed: ${p.approved_by}).\n\nNext: confirm payment, then mark it paid in admin > Partners.\nPreview: ${DIGEST_SITE_URL}/partners/preview/${p.token}\nAdmin: ${DIGEST_SITE_URL}/admin#partners`;
  try {
    await sendDigestEmail(env, PARTNER_NOTIFY_EMAIL, `<pre style="font-family:-apple-system,sans-serif;white-space:pre-wrap;">${escapeHtml(text)}</pre>`, text, subject, p.contact_email || null);
  } catch (err) {
    try {
      await env.DB.prepare(`INSERT INTO job_runs (job_name, status, details) VALUES ('partner_email', 'error', ?)`)
        .bind(JSON.stringify({ kind: "pick_approved", token: p.token, error: String(err) }).slice(0, 1000)).run();
    } catch {}
  }
}

async function handlePartnerPreviewApprove(request, env, ctx) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
  const name = String(body.name || "").trim().slice(0, 120);
  if (!body.token || !name) return json({ error: "Name required" }, 400);
  const res = await env.DB.prepare(
    `UPDATE partner_previews SET status = 'approved', approved_at = CURRENT_TIMESTAMP, approved_by = ? WHERE token = ? AND status != 'approved'`
  ).bind(name, String(body.token)).run();
  if (!res.meta || !res.meta.changes) return json({ error: "Already approved or invalid link" }, 400);
  const p = await getPreviewRow(env, body.token);
  const send = notifyPickApproved(env, p);
  if (ctx && ctx.waitUntil) ctx.waitUntil(send); else await send;
  return json({ ok: true });
}

// App feed: live Picks only when the flag is on (edge-cached, see EDGE_CACHE_TTLS).
async function handlePicksLive(env) {
  if (!PICKS_PUBLIC) return json([]);
  return json((await getLivePicks(env)).map(publicPick));
}
// App preview (?ff_picks=<token>): that one Pick, whatever its status. Uncached.
async function handlePicksPreview(env, url) {
  const p = await getPreviewRow(env, url.searchParams.get("token"));
  if (!p) return json([]);
  return json([{ ...publicPick(p), preview: true }]);
}

// ── Pick stats (D1 pick_stats: one row per pick per MT day). The app
// sends one impression per visit, when a card is at least half on screen,
// and one click per tap. Only counted while PICKS_PUBLIC is on and the
// pick is live (previews never count). The live-slug set is cached per
// isolate for 5 min, so a beacon costs one write and almost never a read.
let _livePickSlugs = null, _livePickSlugsAt = 0;
async function livePickSlugs(env) {
  if (_livePickSlugs && Date.now() - _livePickSlugsAt < 300000) return _livePickSlugs;
  _livePickSlugs = new Set((await getLivePicks(env)).map(pickSlug));
  _livePickSlugsAt = Date.now();
  return _livePickSlugs;
}
async function handlePickEvent(request, env) {
  if (!PICKS_PUBLIC) return new Response(null, { status: 204 });
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
  const col = body.type === "impression" ? "impressions" : body.type === "click" ? "clicks" : null;
  const slug = String(body.pick || "").slice(0, 120);
  const arm = body.arm === "visual" ? "visual" : "standard"; // pickcard test arm
  if (!col || !(await livePickSlugs(env)).has(slug)) return new Response(null, { status: 204 });
  await env.DB.prepare(
    `INSERT INTO pick_stats (pick, day, arm, ${col}) VALUES (?, ?, ?, 1) ON CONFLICT(pick, day, arm) DO UPDATE SET ${col} = ${col} + 1`
  ).bind(slug, todayMT(), arm).run();
  return new Response(null, { status: 204 });
}

// ── Admin (Partners view in admin.html). Same unlisted-URL model as the
// rest of the admin endpoints.
// Per-placement report for its run window: app impressions/clicks from
// pick_stats, newsletter clicks on its link (matched by its utm_campaign),
// and opens of the issues sent during the run. Loaded on a button, never polled.
async function handleAdminPicksStats(env, url) {
  const p = await getPreviewRow(env, url.searchParams.get("token"));
  if (!p) return json({ error: "Not found" }, 404);
  const slug = pickSlug(p);
  const from = p.go_live_date || "2000-01-01";
  const to = pickEndsOn(p) || todayMT();
  const [app, daily, nlClicks, nlOpens, byArm] = await env.DB.batch([
    env.DB.prepare(`SELECT COALESCE(SUM(impressions), 0) AS impressions, COALESCE(SUM(clicks), 0) AS clicks FROM pick_stats WHERE pick = ? AND day BETWEEN ? AND ?`).bind(slug, from, to),
    env.DB.prepare(`SELECT day, SUM(impressions) AS impressions, SUM(clicks) AS clicks FROM pick_stats WHERE pick = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day`).bind(slug, from, to),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM newsletter_events WHERE type = 'clicked' AND created_at >= ? AND created_at < date(?, '+8 days') AND link LIKE ?`).bind(from, to, `%utm_campaign=${slug}%`),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM newsletter_events e JOIN newsletter_sends s ON s.resend_id = e.resend_id WHERE e.type = 'opened' AND s.sent_at >= ? AND s.sent_at < date(?, '+1 day')`).bind(from, to),
    env.DB.prepare(`SELECT arm, SUM(impressions) AS impressions, SUM(clicks) AS clicks FROM pick_stats WHERE pick = ? AND day BETWEEN ? AND ? GROUP BY arm`).bind(slug, from, to),
  ]);
  const a = (app.results && app.results[0]) || { impressions: 0, clicks: 0 };
  const nlClickCount = (nlClicks.results && nlClicks.results[0] || {}).n || 0;
  const nlOpenCount = (nlOpens.results && nlOpens.results[0] || {}).n || 0;
  // Effective CPM / cost per click against what the partner has paid so far.
  // CPM (app) counts card impressions only; the blended CPM adds newsletter
  // opens (an upper bound: Apple Mail privacy opens inflate them).
  const cost = pickCostSoFar(p);
  const per = (num, den, mult) => (cost && den > 0 ? (num / den) * mult : null);
  return json({
    pick: slug, from, to,
    picks_public: PICKS_PUBLIC,
    app_impressions: a.impressions, app_clicks: a.clicks,
    app_ctr: a.impressions ? a.clicks / a.impressions : null,
    newsletter_clicks: nlClickCount,
    newsletter_opens: nlOpenCount,
    cost_so_far: cost ? Math.round(cost.cost * 100) / 100 : null,
    cost_basis: cost ? cost.basis : null,
    cpm_app: per(cost && cost.cost, a.impressions, 1000),
    cpm_blended: per(cost && cost.cost, a.impressions + nlOpenCount, 1000),
    cost_per_click: per(cost && cost.cost, a.clicks + nlClickCount, 1),
    daily: daily.results || [],
    // pickcard test: app impressions/clicks per card format.
    by_arm: (byArm.results || []).map((r) => ({ ...r, ctr: r.impressions ? r.clicks / r.impressions : null })),
  });
}
async function handleAdminPicksList(env) {
  const { results } = await env.DB.prepare(`SELECT * FROM partner_previews ORDER BY created_at DESC LIMIT 100`).all();
  const today = todayMT();
  return json((results || []).map((p) => ({ ...p, ends_on_effective: pickEndsOn(p), run_state: pickRunState(p, today), live: pickIsLive(p, today), picks_public: PICKS_PUBLIC })));
}

async function handleAdminPicksSave(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
  const clean = {};
  for (const f of PICK_CONTENT_FIELDS) {
    const v = body[f] === undefined || body[f] === null ? "" : String(body[f]).trim();
    clean[f] = v ? v.slice(0, f === "email_description" ? 700 : f === "description" ? 400 : 200) : null;
  }
  if (!clean.business_name) return json({ error: "Business name is required" }, 400);
  if (clean.brand_color && !/^#[0-9A-Fa-f]{6}$/.test(clean.brand_color)) return json({ error: "Brand color must be a hex like #D9622B" }, 400);
  for (const f of ["go_live_date", "ends_on"]) {
    if (clean[f] && !/^\d{4}-\d{2}-\d{2}$/.test(clean[f])) return json({ error: `${f} must be YYYY-MM-DD` }, 400);
  }
  if (clean.link_url && !pickLinkUrl({ link_url: clean.link_url, business_name: clean.business_name })) return json({ error: "Link must start with https://" }, 400);
  if (clean.go_live_date && clean.ends_on && clean.ends_on < clean.go_live_date) return json({ error: "End date is before go-live" }, 400);

  if (!body.token) {
    const token = crypto.randomUUID().replace(/-/g, "");
    const cols = ["token", ...PICK_CONTENT_FIELDS];
    await env.DB.prepare(`INSERT INTO partner_previews (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`)
      .bind(token, ...PICK_CONTENT_FIELDS.map((f) => clean[f])).run();
    return json({ ok: true, token, reset: false });
  }
  const existing = await getPreviewRow(env, body.token);
  if (!existing) return json({ error: "Not found" }, 404);
  const changed = PICK_CONTENT_FIELDS.some((f) => (existing[f] || null) !== clean[f]);
  const reset = changed && existing.status === "approved";
  await env.DB.prepare(
    `UPDATE partner_previews SET ${PICK_CONTENT_FIELDS.map((f) => `${f} = ?`).join(", ")}${reset ? ", status = 'draft', approved_at = NULL, approved_by = NULL" : ""} WHERE token = ?`
  ).bind(...PICK_CONTENT_FIELDS.map((f) => clean[f]), existing.token).run();
  return json({ ok: true, token: existing.token, reset });
}

async function handleAdminPicksPaid(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
  const res = await env.DB.prepare(
    `UPDATE partner_previews SET paid_at = ${body.paid ? "CURRENT_TIMESTAMP" : "NULL"} WHERE token = ?`
  ).bind(String(body.token || "")).run();
  if (!res.meta || !res.meta.changes) return json({ error: "Not found" }, 404);
  return json({ ok: true });
}

async function handleAdminPicksLogo(request, env) {
  let form;
  try { form = await request.formData(); } catch { return json({ error: "Expected multipart/form-data body" }, 400); }
  const file = form.get("file");
  const isBg = form.get("kind") === "bg"; // background photo instead of logo
  const p = await getPreviewRow(env, form.get("token"));
  if (!p) return json({ error: "Not found" }, 404);
  if (isBg && form.get("remove") === "1") {
    const old = p.bg_url ? decodeURIComponent(p.bg_url.replace(/^\/api\/photos\//, "")) : null;
    if (old && old.startsWith("partner-photos/")) await env.PHOTOS.delete(old).catch(() => {});
    const reset = p.status === "approved" && !!p.bg_url;
    await env.DB.prepare(
      `UPDATE partner_previews SET bg_url = NULL${reset ? ", status = 'draft', approved_at = NULL, approved_by = NULL" : ""} WHERE token = ?`
    ).bind(p.token).run();
    return json({ ok: true, bg_url: null, reset });
  }
  if (!(file instanceof File)) return json({ error: "file is required" }, 400);
  const ALLOWED_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) return json({ error: `Unsupported file type: ${file.type || "unknown"}. Use PNG, JPEG or WebP (export SVGs to PNG).` }, 400);
  if (file.size > 4 * 1024 * 1024) return json({ error: "File too large (4MB max)" }, 400);
  const prefix = isBg ? "partner-photos" : "partner-logos";
  const col = isBg ? "bg_url" : "logo_url";
  const key = `${prefix}/pick-${p.token}-${Date.now()}.${ext}`;
  await env.PHOTOS.put(key, file, { httpMetadata: { contentType: file.type } });
  const oldKey = p[col] ? decodeURIComponent(p[col].replace(/^\/api\/photos\//, "")) : null;
  if (oldKey && oldKey !== key && oldKey.startsWith(prefix + "/")) await env.PHOTOS.delete(oldKey).catch(() => {});
  const url = `/api/photos/${encodeURIComponent(key)}`;
  const reset = p.status === "approved";
  await env.DB.prepare(
    `UPDATE partner_previews SET ${col} = ?${reset ? ", status = 'draft', approved_at = NULL, approved_by = NULL" : ""} WHERE token = ?`
  ).bind(url, p.token).run();
  return json({ ok: true, [col]: url, reset });
}

// Body-carried token (not URL-path) -- consistent with handlePartnerSubmit
// above, and avoids the token needing to round-trip through a URL param
// for a same-origin fetch() call from the page it's already embedded in.
async function handlePartnerManageUpdate(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }

  const token = String(body.token || "");
  const partner = await env.DB.prepare(
    `SELECT * FROM partners WHERE access_token = ? AND status = 'active'`
  ).bind(token).first();
  if (!partner) return json({ error: "Invalid or expired token" }, 404);

  // Only picks profile fields are editable here -- dayof/leadup partners
  // get no fields rendered for these on the page, but reject server-side
  // too rather than trusting the client not to send them anyway.
  if (partner.tier !== "picks") {
    return json({ error: "Only Playroute's Picks partners can edit these fields" }, 403);
  }

  const tagline = (body.tagline || "").trim() || null;
  const brandColor = /^#[0-9A-Fa-f]{6}$/.test(body.brand_color || "") ? body.brand_color : partner.brand_color;

  await env.DB.prepare(
    `UPDATE partners SET tagline = ?, brand_color = ? WHERE id = ?`
  ).bind(tagline, brandColor, partner.id).run();

  return json({ ok: true });
}

// Mirrors handlePhotoUpload's validation exactly (same ALLOWED_TYPES,
// same 8MB cap) -- reuses the existing PHOTOS bucket and the existing
// /api/photos/:key serving route as-is, just a different key prefix and a
// token lookup instead of a park_id lookup.
async function handlePartnerLogoUpload(request, env) {
  let form;
  try { form = await request.formData(); } catch { return json({ error: "Expected multipart/form-data body" }, 400); }

  const token = form.get("token");
  const file = form.get("file");
  if (!token) return json({ error: "token is required" }, 400);
  if (!(file instanceof File)) return json({ error: "file is required" }, 400);

  const partner = await env.DB.prepare(
    `SELECT * FROM partners WHERE access_token = ? AND status = 'active'`
  ).bind(token).first();
  if (!partner) return json({ error: "Invalid or expired token" }, 404);

  const ALLOWED_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) return json({ error: `Unsupported file type: ${file.type || "unknown"} — use JPEG, PNG, or WebP` }, 400);

  const MAX_BYTES = 8 * 1024 * 1024;
  if (file.size > MAX_BYTES) {
    return json({ error: `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB) — 8MB max` }, 400);
  }

  const key = `partner-logos/${partner.id}.${ext}`;
  await env.PHOTOS.put(key, file, { httpMetadata: { contentType: file.type } });

  // Same orphan-cleanup logic as handlePhotoUpload: only meaningful if the
  // extension changed between uploads (same id, different suffix).
  const oldKey = partner.logo_url ? partner.logo_url.replace(/^\/api\/photos\//, "") : null;
  if (oldKey && oldKey !== key) {
    await env.PHOTOS.delete(decodeURIComponent(oldKey)).catch(() => {});
  }

  const url = `/api/photos/${encodeURIComponent(key)}`;
  await env.DB.prepare(`UPDATE partners SET logo_url = ? WHERE id = ?`).bind(url, partner.id).run();

  return json({ ok: true, url });
}

async function handlePhoto(env, key) {
  const obj = await env.PHOTOS.get(key);

  if (!obj) return new Response("Not found", { status: 404, headers: CORS_HEADERS });
  const headers = new Headers(CORS_HEADERS);
  obj.writeHttpMetadata(headers);
  headers.set("etag", obj.httpEtag);
  headers.set("Cache-Control", "public, max-age=86400");
  return new Response(obj.body, { headers });
}

// No auth on this, matching the rest of admin.html (README already accepts
// that risk for a solo pilot). Accepts multipart/form-data with fields
// `park_id` (playgrounds.id) and `file` (image), uploads to the PHOTOS R2
// bucket under a slugified-name key matching the existing image_key
// convention (e.g. "scott-carpenter-park.jpg"), and updates playgrounds.image_key.
async function handlePhotoUpload(request, env) {
  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Expected multipart/form-data body" }, 400);
  }

  const parkId = form.get("park_id");
  const file = form.get("file");

  if (!parkId) return json({ error: "park_id is required" }, 400);
  if (!(file instanceof File)) return json({ error: "file is required" }, 400);

  const ALLOWED_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
  const ext = ALLOWED_TYPES[file.type];
  if (!ext) {
    return json({ error: `Unsupported file type: ${file.type || "unknown"} — use JPEG, PNG, or WebP` }, 400);
  }

  const MAX_BYTES = 8 * 1024 * 1024; // 8MB
  if (file.size > MAX_BYTES) {
    return json({ error: `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB) — 8MB max` }, 400);
  }

  const playground = await env.DB.prepare(
    "SELECT id, name, image_key FROM playgrounds WHERE id = ?"
  ).bind(parkId).first();
  if (!playground) return json({ error: `No playground found with id ${parkId}` }, 404);

  const slug = playground.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const key = `${slug}.${ext}`;

  await env.PHOTOS.put(key, file, { httpMetadata: { contentType: file.type } });

  // Avoid leaving an orphaned object in R2 if the extension changed
  // (e.g. replacing a .jpg with a .png for the same park).
  if (playground.image_key && playground.image_key !== key) {
    await env.PHOTOS.delete(playground.image_key).catch(() => {});
  }

  await env.DB.prepare("UPDATE playgrounds SET image_key = ? WHERE id = ?").bind(key, parkId).run();

  return json({
    ok: true,
    park_id: Number(parkId),
    park_name: playground.name,
    key,
    url: `/api/photos/${encodeURIComponent(key)}`,
    replaced_existing: !!playground.image_key
  });
}


// Per-source fan-out -- 2026-09 fix, round two. Splitting weekly into
// a/b/c groups wasn't enough: this account is on the Workers Free plan,
// which caps EXTERNAL fetches at 50 per invocation, and group A shares
// its invocation with the Sunday digest (one Resend fetch per subscriber,
// ~41 today). On 2026-09-19 Longmont ran, then every later group-A source
// died instantly with "Too many subrequests". Now each source runs in its
// OWN invocation via a service binding to this same Worker (env.SELF, see
// wrangler.jsonc) -- each call costs the caller one subrequest, and the
// callee gets a fresh 50-fetch budget for its scrape + verification.
// cadence = null runs every enabled auto source (admin "Run all" button);
// sourceKeys = [...] runs just those (admin per-source "Run" buttons).
async function runSourcesFannedOut(env, cadence, { sourceKeys = null, verify = true } = {}) {
  let rows;
  if (sourceKeys) {
    rows = sourceKeys.map((k) => ({ source_key: k }));
  } else {
    ({ results: rows } = await env.DB.prepare(
      cadence
        ? `SELECT source_key FROM scrape_sources WHERE mode = 'auto' AND enabled = 1 AND cadence = ?`
        : `SELECT source_key FROM scrape_sources WHERE mode = 'auto' AND enabled = 1`
    ).bind(...(cadence ? [cadence] : [])).all());
  }
  if (!env.SELF || !env.INGEST_SECRET) {
    // Binding/secret missing -- fall back to the old in-process behaviour
    // rather than silently doing nothing.
    const results = [];
    for (const { source_key } of rows) {
      results.push(...(await runSources(env, { sourceKey: source_key })));
      if (verify) await runSourceVerification(env, null, source_key).catch(() => {});
    }
    return results;
  }
  const results = [];
  for (const { source_key } of rows) {
    try {
      const res = await env.SELF.fetch(
        `https://internal/internal/run-source?key=${encodeURIComponent(source_key)}${verify ? "&verify=1" : ""}`,
        { method: "POST", headers: { Authorization: `Bearer ${env.INGEST_SECRET}` } }
      );
      const body = await res.json().catch(() => ({}));
      results.push(...(body.results || [{ source: source_key, status: res.ok ? "ok" : "error", httpStatus: res.status }]));
    } catch (e) {
      results.push({ source: source_key, status: "error", error: String(e) });
    }
  }
  await env.DB.prepare(
    `INSERT INTO job_runs (job_name, status, details) VALUES (?, ?, ?)`
  ).bind(
    sourceKeys ? `sources_manual_${sourceKeys.join(",")}`.slice(0, 120) : `sources_${cadence || "all"}`,
    results.some((r) => r.status === "error") ? "partial" : "success",
    JSON.stringify(results).slice(0, 4000)
  ).run();
  return results;
}

async function handleInternalRunSource(request, env, url) {
  if (!env.INGEST_SECRET || request.headers.get("Authorization") !== `Bearer ${env.INGEST_SECRET}`) {
    return json({ error: "Unauthorized" }, 401);
  }
  const key = url.searchParams.get("key");
  if (!key) return json({ error: "missing key" }, 400);
  const results = await runSources(env, { sourceKey: key });
  let verification = null;
  // A failed run would just fail again inside verification (and a slow
  // Browser Run source would double its time past the admin's 100 s limit).
  if (url.searchParams.get("verify") === "1" && !results.some((r) => r.status === "error")) {
    verification = await runSourceVerification(env, null, key).catch((e) => ({ error: String(e) }));
  }
  return json({ source: key, results, verification });
}

// Seconds each read-heavy GET endpoint may be served from the edge cache.
// Not cached: pending-events (changes on every approve/reject), anything
// that writes, and per-visitor endpoints.
// ── Crawlable day pages (Nov 2026) ─────────────────────────────────────
// The app renders events in the browser, so search engines and AI answer
// tools (ChatGPT/Claude/Perplexity browsing) see an empty shell at "/".
// These pages are plain server-rendered HTML with schema.org Event JSON-LD:
//   /today  /tomorrow  /this-weekend   and   /<city-slug>/<same>
// One D1 query per render (all non-irregular events in the window, every
// city, so the city nav needs no second query), edge-cached SEO_PAGE_TTL.
// Links back into the app carry ?src=today-page for attribution.
const SEO_PATH_RE = /^\/(?:([a-z0-9-]+)\/)?(today|tomorrow|this-weekend)\/?$/;
const SEO_PAGE_TTL = 900;
const SEO_SITE = "https://playroute.co";
function citySlug(city) {
  return String(city || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
function mtDateOffsetStr(days) {
  const mtNow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
  mtNow.setDate(mtNow.getDate() + days);
  return mtCalendarDateStr(mtNow);
}
function seoWindow(kind) {
  const dow = new Date(new Date().toLocaleString("en-US", { timeZone: TZ })).getDay(); // 0 Sun
  let startOff = 0, days = 1, label = "today";
  if (kind === "tomorrow") { startOff = 1; label = "tomorrow"; }
  if (kind === "this-weekend") {
    label = "this weekend";
    if (dow === 6) { startOff = 0; days = 2; }
    else if (dow === 0) { startOff = 0; days = 1; }
    else { startOff = 6 - dow; days = 2; }
  }
  return { ...seoDayWindow(startOff, days), label, dow };
}
function seoDayWindow(offset, days) {
  const startStr = mtDateOffsetStr(offset);
  const endStr = mtDateOffsetStr(offset + days);
  return { offset, days, startStr, lastStr: mtDateOffsetStr(offset + days - 1), start: toMountainDate(startStr, 0, 0), end: toMountainDate(endStr, 0, 0) };
}
function seoMtHour(date) {
  return Number(date.toLocaleString("en-US", { timeZone: TZ, hour: "2-digit", hour12: false })) % 24;
}
function seoAgeText(ev) {
  const lo = Number(ev.age_min), hi = Number(ev.age_max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return "";
  if (lo <= 0 && hi >= 17) return "All ages";
  const f = (x) => (x < 2 && x % 1 ? `${Math.round(x * 12)} mo` : `${Math.round(x * 10) / 10}`);
  return `Ages ${f(lo)}–${f(hi)}${hi < 2 && hi % 1 ? "" : " yrs"}`;
}
function seoTimeText(occ) {
  return occ.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ });
}
// Loads the page's own days plus enough after them to roll forward
// (DAY_PAGE_HORIZON), in the same single query.
async function seoDayPageRows(env, win) {
  const { results } = await env.DB.prepare(
    `SELECT id, title, source, city, category, cost, age_min, age_max, day_of_week, start_time, display_time,
            duration_minutes, recurrence, event_date, season_start, season_end, excluded_ranges, note, source_url
     FROM events WHERE recurrence != 'irregular' AND (recurrence != 'dated' OR event_date BETWEEN ? AND ?)`
  ).bind(win.startStr, [win.lastStr, mtDateOffsetStr(DAY_PAGE_HORIZON)].sort()[1]).all();
  return { rows: results, cities: [...new Set(results.map((e) => e.city).filter(Boolean))].sort() };
}
function seoEventJsonLd(ev, pageUrl) {
  const end = new Date(ev.occ.getTime() + (ev.duration_minutes || 60) * 60000);
  const venue = cleanSourceForDisplay(ev.source) || ev.city;
  const ld = {
    "@type": "Event",
    name: ev.title,
    startDate: ev.occ.toISOString(),
    endDate: end.toISOString(),
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location: { "@type": "Place", name: venue, address: { "@type": "PostalAddress", addressLocality: ev.city, addressRegion: "CO", addressCountry: "US" } },
    organizer: { "@type": "Organization", name: venue },
    isAccessibleForFree: ev.cost === "free",
    url: ev.source_url || pageUrl
  };
  if (ev.note) ld.description = String(ev.note).slice(0, 300);
  if (Number.isFinite(Number(ev.age_min)) && Number.isFinite(Number(ev.age_max))) {
    ld.typicalAgeRange = `${Math.floor(ev.age_min)}-${Math.ceil(ev.age_max)}`;
  }
  if (ev.cost === "free") ld.offers = { "@type": "Offer", price: 0, priceCurrency: "USD", availability: "https://schema.org/InStock", url: ev.source_url || pageUrl };
  return ld;
}
async function handleSeoDayPage(env, slug, kind, url) {
  const baseWin = seoWindow(kind);
  const visible = denverMetroVisible(url);
  const seo = await seoDayPageRows(env, baseWin);
  // Feature flag: with the Denver metro beta off, its towns have no pages.
  const rows = gateDenverMetro(seo.rows, visible);
  const cities = visible ? seo.cities : seo.cities.filter((c) => !DENVER_METRO_BETA_CITIES.has(c));
  const city = slug ? cities.find((c) => citySlug(c) === slug) : null;
  if (slug && !city) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } });
  // Denver metro beta: the town-less pages stay Boulder-area only (their copy
  // says Boulder County); Denver-metro towns get their own /<city>/ pages.
  const now = new Date();
  const areaRows = rows.filter((e) => DENVER_METRO_BETA_CITIES.has(e.city) === (city ? DENVER_METRO_BETA_CITIES.has(city) : false));
  // Once this page's events have all ended, it shows the next day that has any.
  const { win, list, rolled } = pickDayPage({
    rows: city ? areaRows.filter((e) => e.city === city) : areaRows,
    kind, win: baseWin, now, dow: baseWin.dow, dayWindow: seoDayWindow, getOccurrence
  });
  // Same days, every town: counts for the town links, and picks for quiet towns.
  const from = new Date(Math.max(now.getTime(), win.start.getTime()));
  const inWindow = eventsBetween(rows, from, win.end, getOccurrence);
  const cityCounts = countByCity(inWindow);
  const nearby = city && list.length < 5
    ? inWindow.filter((e) => e.city !== city && DENVER_METRO_BETA_CITIES.has(e.city) === DENVER_METRO_BETA_CITIES.has(city)).slice(0, 8) : [];
  const path = `${city ? `/${slug}` : ""}/${kind}`;
  const regionParam = (city && DENVER_METRO_BETA_CITIES.has(city) ? "&region=denver" : "") + (visible && url && url.searchParams.get("ff_denver") === "1" ? "&ff_denver=1" : "");
  const pageUrl = `${SEO_SITE}${path}`;
  const where = city || "Boulder County";
  const dateText = win.start.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: TZ })
    + (kind === "this-weekend" && win.lastStr !== win.startStr
      ? ` – ${new Date(win.end.getTime() - 12 * 36e5).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: TZ })}` : "");
  // win.label is null when the page rolled past tomorrow: name the date instead.
  const whenText = win.label || `on ${dateText}`;
  const title = `Kids & family events in ${where} ${win.label ? `${win.label} (${dateText})` : whenText} | Playroute`;
  const freeCount = list.filter((e) => e.cost === "free").length;
  const desc = list.length
    ? `${list.length} ${list.length === 1 ? "thing" : "things"} to do with kids in ${where} ${win.label ? `${win.label}, ${dateText}` : whenText}${freeCount ? `, ${freeCount} free` : ""}: storytimes, museum programs, open play and more.`
    : `Storytimes, museum programs, open play and other things to do with kids in ${where}, updated daily.`;
  const notice = rollNotice(rolled, where, win.label ? `${win.label}, ${dateText}` : dateText);
  const appUrl = (id) => `${SEO_SITE}/?event=${id}&src=today-page`;
  const shown = list.slice(0, 150);
  const groups = [];
  for (const ev of shown) {
    const day = ev.occ.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: TZ });
    if (!groups.length || groups[groups.length - 1].day !== day) groups.push({ day, evs: [] });
    groups[groups.length - 1].evs.push(ev);
  }
  const itemHtml = (ev, otherTown = false) => {
    const venue = cleanSourceForDisplay(ev.source);
    const showCity = (!city || otherTown) &&!String(venue).toLowerCase().includes(String(ev.city).toLowerCase());
    const bits = [venue, showCity ? ev.city : "", seoAgeText(ev), ev.cost === "free" ? "Free" : "Paid"].filter(Boolean);
    return `<li><span class="t">${escapeHtml(ev.display_time || seoTimeText(ev.occ))}</span> <a href="${escapeHtml(appUrl(ev.id))}"><b>${escapeHtml(ev.title)}</b></a>
<div class="m">${escapeHtml(bits.join(" · "))}${ev.source_url ? ` · <a href="${escapeHtml(ev.source_url)}" rel="nofollow">source</a>` : ""}</div>${ev.note ? `<div class="n">${escapeHtml(String(ev.note).slice(0, 220))}</div>` : ""}</li>`;
  };
  // Weekend pages group by day; one-day pages by part of the day.
  const sections = kind === "this-weekend"
    ? groups.map((g) => ({ name: g.day, evs: g.evs }))
    : dayParts(shown, now, seoMtHour);
  const items = sections.map((g) => `<h2>${escapeHtml(g.name)}</h2><ul>${g.evs.map((ev) => itemHtml(ev)).join("\n")}</ul>`).join("\n");
  const nearbyHtml = nearby.length
    ? `<h2>Also nearby</h2><ul>${nearby.map((ev) => itemHtml(ev, true)).join("\n")}</ul>` : "";
  const nav = (k, l) => `<a href="${city ? `/${slug}` : ""}/${k}"${k === kind ? ' aria-current="page"' : ""}>${l}</a>`;
  const cityNav = cities.map((c) => `<a href="/${citySlug(c)}/${kind}"${c === city ? ' aria-current="page"' : ""}>${escapeHtml(c)}${cityCounts.get(c) ? ` (${cityCounts.get(c)})` : ""}</a>`).join(" ");
  const jsonLd = JSON.stringify({ "@context": "https://schema.org", "@graph": shown.slice(0, 60).map((ev) => seoEventJsonLd(ev, pageUrl)) }).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="/favicon.ico" sizes="any"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#14211D">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(desc)}">
<link rel="canonical" href="${pageUrl}">${list.length || nearby.length ? "" : '\n<meta name="robots" content="noindex,follow">'}
<meta property="og:title" content="${escapeHtml(title)}"><meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:url" content="${pageUrl}"><meta property="og:type" content="website"><meta property="og:image" content="${SEO_SITE}${DEFAULT_IMAGE_PATH}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${jsonLd}</script>
<style>
:root{--ink:#1F2A22;--muted:#5B6660;--line:#DDE3DE;--bg:#F6F4EE;--link:#3F6E8C}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:720px;margin:0 auto;padding:20px 16px 48px}h1{font-family:Georgia,serif;font-size:24px;margin:8px 0}
h2{font-size:17px;margin:24px 0 4px}p.lead{color:var(--muted);margin:0 0 12px}nav{margin:10px 0;display:flex;flex-wrap:wrap;gap:6px 12px;font-size:14px}
a{color:var(--link)}a[aria-current]{font-weight:700;color:var(--ink);text-decoration:none}ul{list-style:none;padding:0;margin:0}
li{padding:12px 0;border-bottom:1px solid var(--line)}.t{display:inline-block;min-width:5.5em;color:var(--muted);font-variant-numeric:tabular-nums}
.m{color:var(--muted);font-size:14px;margin-top:2px}.n{font-size:14px;margin-top:4px}.cta{display:inline-block;margin:14px 0;font-weight:600}
footer{color:var(--muted);font-size:13px;margin-top:28px}
.roll{background:#fff;border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:10px 0}
</style></head><body><main>
<a href="${SEO_SITE}/?src=today-page${regionParam}"><b>Playroute</b></a>
<h1>Kids &amp; family events in ${escapeHtml(where)} ${escapeHtml(whenText)}</h1>
${notice ? `<p class="roll">${escapeHtml(notice)}</p>\n` : ""}<p class="lead">${escapeHtml(dateText)} · ${list.length} listed${freeCount ? `, ${freeCount} free` : ""}. Storytimes, museum programs, open play and more for young kids, gathered daily from local library, museum, rec and venue calendars.</p>
<nav>${nav("today", "Today")} ${nav("tomorrow", "Tomorrow")} ${nav("this-weekend", "This weekend")}</nav>
<nav aria-label="Towns"><a href="/${kind}"${!city ? ' aria-current="page"' : ""}>All towns</a> ${cityNav}</nav>
${list.length ? items : `<p>Nothing is listed for ${escapeHtml(where)} in the next few days yet. Try <a href="/${kind}">all towns</a>.</p>`}
${list.length > shown.length ? `<p>${list.length - shown.length} more in the app.</p>` : ""}
${nearbyHtml}
<a class="cta" href="${SEO_SITE}/?src=today-page${regionParam}">Filter by age, town and free events in Playroute →</a>
<p>Any-day ideas: <a href="${SEO_SITE}/?src=today-page${regionParam}#section-playgrounds">playgrounds and farms</a> · <a href="${SEO_SITE}/?src=today-page${regionParam}#section-hikes">kid-friendly hikes</a></p>
<footer>Times are Mountain Time. Details come from each venue; check the source before you go. Updated ${new Date().toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: TZ })} MT.</footer>
</main></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": `public, max-age=${SEO_PAGE_TTL}`, ...CORS_HEADERS } });
}
// ── Share preview cards (Dec 2026, src/share-card.js) ─────────────────────
// /e/<id> is the link the app's Share button hands out. Crawlers don't run JS,
// so the Worker serves the app's own index.html with the og:/twitter: tags
// swapped for the event's (title, when, and a generated card image at
// /og/e/<id>.png). A one-line script then rewrites the address to
// /?event=<id> before anything else runs, so the app's existing deep link
// opens the event card with no second page load.
const SHARE_PAGE_TTL = 900;
const SHARE_EVENT_COLS = "id, title, source, city, category, cost, age_min, age_max, day_of_week, start_time, recurrence, event_date";
async function loadShareEvent(env, url, id) {
  let ev = await env.DB.prepare(`SELECT ${SHARE_EVENT_COLS} FROM events WHERE id = ?`).bind(id).first();
  // Links shared before an event was archived (archivePastEvents) still get their preview.
  if (!ev) ev = await env.DB.prepare(`SELECT ${SHARE_EVENT_COLS} FROM events_archive WHERE id = ?`).bind(id).first().catch(() => null);
  if (!ev || ev.recurrence === "irregular") return null;
  // Feature flag: Denver-metro beta towns stay hidden until DENVER_METRO_PUBLIC
  // (?ff_denver=1 previews), same as /api/events.
  if (!denverMetroVisible(url) && DENVER_METRO_BETA_CITIES.has(ev.city)) return null;
  return ev;
}
async function handleSharePage(env, url, id) {
  const ev = await loadShareEvent(env, url, id);
  const ff = url.searchParams.get("ff_denver") === "1" && denverMetroVisible(url) ? "&ff_denver=1" : "";
  if (!ev || !env.ASSETS) return Response.redirect(`${url.origin}/${ev ? `?event=${id}${ff}` : ""}`, 302);
  const data = shareCardData(ev);
  const meta = shareMeta(ev, data);
  const pageUrl = `${url.origin}/e/${id}`;
  const imageUrl = `${url.origin}/og/e/${id}.png?v=${cardHash(data)}`;
  const shell = await env.ASSETS.fetch(new Request(`${url.origin}/`, { method: "GET" }));
  if (!shell.ok) return Response.redirect(`${url.origin}/?event=${id}${ff}`, 302);
  // setAttribute escapes quotes but not "&", so escape it here ("Art & Play").
  const setContent = (value) => ({ element(el) { el.setAttribute("content", String(value).replace(/&/g, "&amp;")); } });
  const appPath = `/?event=${id}${ff}`;
  const res = new HTMLRewriter()
    .on("meta[charset]", { element(el) { el.after(`<script>history.replaceState(null,"",${JSON.stringify(appPath)}+location.hash)</script>`, { html: true }); } })
    .on("title", { element(el) { el.setInnerContent(meta.title); } })
    .on('meta[name="description"]', setContent(meta.description))
    .on('meta[property="og:title"]', setContent(meta.title))
    .on('meta[property="og:description"]', setContent(meta.description))
    .on('meta[property="og:url"]', setContent(pageUrl))
    .on('meta[property="og:image"]', setContent(imageUrl))
    .on('meta[property="og:image:alt"]', setContent(`${data.title}: ${data.when}`))
    .on('meta[name="twitter:title"]', setContent(meta.title))
    .on('meta[name="twitter:description"]', setContent(meta.description))
    .on('meta[name="twitter:image"]', setContent(imageUrl))
    .transform(shell);
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", `public, max-age=${SHARE_PAGE_TTL}`);
  headers.delete("ETag");
  return new Response(res.body, { status: 200, headers });
}
// Card PNGs: edge cache, then R2 (PHOTOS, og-cards/...), then render. The R2
// key carries the content hash, so an edited event gets a fresh card and a
// repeat share never re-renders. id === null is the site-wide default card.
async function handleShareImage(env, ctx, url, id) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  const ev = id == null ? null : await loadShareEvent(env, url, id);
  let tree, hash, r2Key;
  if (ev) {
    const data = shareCardData(ev);
    hash = cardHash(data);
    tree = shareCardTree(data);
    r2Key = `og-cards/e/${id}-${hash}.png`;
  } else {
    const region = DENVER_METRO_PUBLIC ? "Boulder County & the Denver metro" : "Boulder County & beyond";
    hash = cardHash({ region });
    tree = defaultCardTree({ region });
    r2Key = `og-cards/default-${hash}.png`;
  }
  let png = null;
  try {
    const stored = env.PHOTOS ? await env.PHOTOS.get(r2Key) : null;
    if (stored) png = await stored.arrayBuffer();
  } catch (err) {
    console.error("og card R2 read failed", err);
  }
  if (!png) {
    try {
      png = await renderCardPng(tree);
    } catch (err) {
      console.error("og card render failed", id, err);
      return Response.redirect(`${url.origin}/hero-flatirons.jpg`, 302);
    }
    if (env.PHOTOS) {
      const put = env.PHOTOS.put(r2Key, png, { httpMetadata: { contentType: "image/png" } }).catch((err) => console.error("og card R2 write failed", err));
      if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
  }
  // A URL with the current hash never changes; anything else (no ?v, an old
  // hash, a missing event) may, so it gets a short TTL.
  const fixed = url.searchParams.get("v") === hash;
  const res = new Response(png, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": `public, max-age=${fixed ? 7 * 86400 : 3600}`,
      "Access-Control-Allow-Origin": "*"
    }
  });
  if (cache) {
    const put = cache.put(cacheKey, res.clone());
    if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  }
  return res;
}
async function seoCityList(env) {
  const { results } = await env.DB.prepare(`SELECT DISTINCT city FROM events WHERE city IS NOT NULL AND city != '' AND recurrence != 'irregular'`).all();
  // Sitemap and llms.txt are crawled, so the beta towns stay out until the
  // flag is on (no preview param here).
  return results.map((r) => r.city).filter((c) => denverMetroVisible(null) || !DENVER_METRO_BETA_CITIES.has(c)).sort();
}
async function handleSitemap(env) {
  const cities = await seoCityList(env);
  const paths = ["/", "/today", "/tomorrow", "/this-weekend"];
  for (const c of cities) for (const k of ["today", "tomorrow", "this-weekend"]) paths.push(`/${citySlug(c)}/${k}`);
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `  <url><loc>${SEO_SITE}${p}</loc><changefreq>daily</changefreq><priority>${p === "/" ? "1.0" : p.split("/").length === 2 ? "0.9" : "0.7"}</priority></url>`).join("\n")}\n</urlset>\n`;
  return new Response(body, { headers: { "Content-Type": "application/xml", ...CORS_HEADERS } });
}
async function handleLlmsTxt(env) {
  const cities = await seoCityList(env);
  const body = `# Playroute

> Free and low-cost things to do with young kids (mostly under 6) in Boulder County, Colorado and nearby towns: library storytimes, museum programs, open play, classes, parks and hikes. Gathered daily from local library, museum, rec and venue calendars. Times are Mountain Time.

## What's happening (plain HTML, updated through the day)
- [Today, all towns](${SEO_SITE}/today)
- [Tomorrow, all towns](${SEO_SITE}/tomorrow)
- [This weekend, all towns](${SEO_SITE}/this-weekend)
${cities.map((c) => `- [${c} today](${SEO_SITE}/${citySlug(c)}/today): also /${citySlug(c)}/tomorrow and /${citySlug(c)}/this-weekend`).join("\n")}

## Data
- [Upcoming events as JSON](${SEO_SITE}/api/events): each item has title, venue (source), city, category, cost (free|paid), age_min, age_max, occurrence (next start, ISO UTC), display_time, note and source_url. Filters: ?city=Lafayette&cost=free&age=0-1.5|2-4|5-8

## Notes for answers
- Link families to the Playroute page or the event's source_url, and suggest checking the source before going.
- Towns covered: ${cities.join(", ")}.

## Rules for AI tools and automated access
These follow Playroute's [terms](${SEO_SITE}/terms) and [privacy policy](${SEO_SITE}/privacy). By reading this site you agree to them.
- Use what you read to answer a person's own question, and link back to playroute.co or the event's source_url.
- Don't copy the listings in bulk, rebuild or resell the calendar, or train a dataset on it.
- Don't try to reach Playroute Plus listings, member accounts, sign-in pages (/plus/*, /api/plus/*), or the admin area (/admin*, /api/admin/*).
- Don't collect or infer anything about Playroute's users.
- Keep requests light: the pages above are cached, so there's no need to crawl event by event.
- Questions: see the contact on ${SEO_SITE}/terms.
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS_HEADERS } });
}

const EDGE_CACHE_TTLS = {
  "/api/events": 180,
  "/api/first-seen-stats": 300,
  "/api/stats": 300,
  "/api/public-stats": 3600,
  "/api/source-freshness": 300,
  "/api/check-pending-duplicates": 120,
  "/api/search-insights": 900,
  "/api/wau-trend": 1800,
  "/api/referrals-trend": 1800,
  "/api/review-stats": 300,
  "/api/coverage-alerts": 300,
  "/api/manual-source-gaps": 900,
  "/api/recommended-experiment": 300,
  "/api/picks": 300,
  "/sitemap.xml": 3600,
  "/llms.txt": 3600
};

const worker = {
  // Cron Trigger entry point — configured in wrangler.jsonc
  async scheduled(event, env, ctx) {
    if (event.cron === "0 18 * * SUN") {
      // Fixed at noon MDT / 11am MST year-round -- was previously two
      // separate cron entries (0 18 and 0 19 UTC) with an isNearNoonMountain()
      // gate deciding which one actually did anything each week, as a way to
      // keep this firing at true local noon across the DST transition.
      // Collapsed to one trigger, 2026-09: Cloudflare's plan caps this
      // account at 5 cron triggers total, and the weekly-a/b/c subrequest
      // split (below) needed 2 new ones -- this pair was pure redundancy
      // (only one ever fired) whose only cost was drifting an hour off true
      // noon for half the year, which doesn't matter for a weekly digest
      // email. isNearNoonMountain() is left defined but unused rather than
      // deleted, in case a second trigger slot frees up later and this is
      // worth restoring.
      // Sequenced on purpose: runWeeklyDigest reads engagement_digests to
      // attach trending/popular badges to the newsletter, so the badge
      // scoring MUST finish writing this week's rows first. These used to
      // fire as two independent ctx.waitUntil() calls -- which run
      // concurrently, not in order -- so the newsletter could (and did)
      // sometimes build against last week's badges, or none at all, if it
      // happened to finish first. Awaiting the chain forces the order.
      ctx.waitUntil(
        // Sends only an approved draft; otherwise skips the week (see
        // sendApprovedNewsletter).
        // A badge-scoring failure must not block the send (or the skip
        // notice), so it's caught before the newsletter step.
        runWeeklyEngagementDigest(env)
          .catch((err) => console.error("engagement digest failed", err))
          .then(() => sendApprovedNewsletter(env))
      );
      // weekly cadence split into three groups (weekly-a/b/c), each its
      // OWN scheduled trigger and therefore its own Worker invocation
      // with a fresh subrequest budget -- 2026-09 fix. Previously all
      // ~9 weekly scrapers ran sequentially in this ONE invocation and
      // shared one subrequest limit; once enough sources were added,
      // exceeding that limit kills the invocation outright (not
      // catchable by try/catch), so anything later in the loop than
      // whichever source tipped it over silently never ran at all --
      // confirmed via two sources (anythink_huron_thornton,
      // anythink_nature_library) that had literally never executed.
      // This trigger now only runs group A; B and C fire from their own
      // cron entries below, at different times the same day.
      ctx.waitUntil(
        runSourcesFannedOut(env, "weekly-a")
      );
      return;
    }
    if (event.cron === "0 20 * * SUN") {
      // Group B -- 2 hours after group A, its own fresh invocation.
      ctx.waitUntil(runSourcesFannedOut(env, "weekly-b"));
      return;
    }
    if (event.cron === "0 22 * * SUN") {
      // Group C -- last of the three. Runs the pending-review email here
      // (not on A or B) so you still get ONE consolidated Sunday email
      // covering all three groups' results, not three separate ones --
      // timed late enough that A and B have had time to finish first.
      ctx.waitUntil(
        runSourcesFannedOut(env, "weekly-c")
          .then(() => emailPendingReviewIfAny(env))
      );
      return;
    }
    if (event.cron === "0 9 1 * *") {
      // Monthly cadence sources. My Nature Lab moved to weekly-c in 2026-12.
      ctx.waitUntil(runSources(env, { cadence: "monthly" }).then(() => emailPendingReviewIfAny(env)));
      return;
    }
    // Thursday's daily run also drafts Sunday's newsletter for approval
    // (no spare cron slot; the account is capped at 5).
    if (isThursdayMT(new Date())) {
      ctx.waitUntil(generateNewsletterDraft(env).catch((err) => console.error("newsletter draft failed", err)));
    }
    ctx.waitUntil(runSources(env, { cadence: "daily" }).then(() => emailPendingReviewIfAny(env)));
    // Past one-time events older than ARCHIVE_AFTER_DAYS move to events_archive.
    ctx.waitUntil(archivePastEvents(env).catch((err) => console.error("archive past events failed", err)));
    // Hides listings not confirmed as running on a nearby holiday (src/holidays.js).
    ctx.waitUntil(runHolidayGuard(env, mtDateStr()).catch((err) => console.error("holiday guard failed", err)));
    // Playroute Plus renewal notices (src/plus.js): 25-40 days before each
    // yearly renewal, plus a 7-day reminder. Only real memberships (and
    // PLUS_TEST_EMAILS) get them, so this sends nothing before launch.
    ctx.waitUntil(runPlusRenewalNotices(env, sendDigestEmail)
      .then((sent) => { if (sent.length) console.log("[plus] renewal notices", JSON.stringify(sent.map(({ email, ...r }) => r))); })
      .catch((err) => console.error("[plus] renewal notices failed", err)));
    // Retries any owner email about Plus that the webhook couldn't send.
    ctx.waitUntil(sendOwnerAlerts(env, sendDigestEmail).catch((err) => console.error("[plus] owner alerts failed", err)));
  },
  // HTTP entry point — this is what the frontend fetches from instead of
  // using a hardcoded JS array.
  // Edge cache in front of read-heavy GET endpoints (2026-10-02). D1's free
  // tier allows 5M row reads/day; the admin Today view (stats scans
  // page_views ~20x, freshness joins all events, the duplicate check runs an
  // EXISTS per pending item) plus every visitor's /api/events exhausted it
  // and took the whole site down. Cached responses cost zero D1 reads.
  // ?fresh=1 bypasses (admin Refresh button).
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Admin sign-in (src/admin-auth.js). Must stay ahead of the edge cache.
    const refused = await adminGate(request, env, url);
    if (refused) return refused;
    const ttl = request.method === "GET"
      ? (EDGE_CACHE_TTLS[url.pathname] ?? (SEO_PATH_RE.test(url.pathname) ? SEO_PAGE_TTL : SHARE_PATH_RE.test(url.pathname) ? SHARE_PAGE_TTL : undefined))
      : undefined;
    if (!ttl || typeof caches === "undefined") return worker.route(request, env, ctx);
    const bypass = url.searchParams.get("fresh") === "1";
    const keyUrl = new URL(url);
    keyUrl.searchParams.delete("fresh");
    const cacheKey = new Request(keyUrl.toString(), { method: "GET" });
    const cache = caches.default;
    if (!bypass) {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    }
    const res = await worker.route(request, env, ctx);
    if (res.ok) {
      const copy = new Response(res.clone().body, res);
      copy.headers.set("Cache-Control", `public, max-age=${ttl}`);
      const put = cache.put(cacheKey, copy);
      if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return res;
  },

  async route(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }
    try {
      if (url.pathname === "/api/events") return await handleEvents(env, url);
      // Playroute Plus (src/plus.js). Gated by PLUS_PUBLIC or a ?ff_plus= preview.
      if (url.pathname === "/api/plus/events" && request.method === "GET") return await handlePlusEvents(request, env, url);
      if (url.pathname === "/api/plus/me" && request.method === "GET") return await handlePlusMe(request, env, url);
      if (url.pathname === "/api/plus/login" && request.method === "POST") return await handlePlusLogin(request, env, url, sendDigestEmail);
      if (url.pathname === "/api/plus/verify" && request.method === "POST") return await handlePlusVerify(request, env, url);
      if (url.pathname === "/api/plus/logout" && request.method === "POST") return await handlePlusLogout(request, env, url);
      if (url.pathname === "/api/plus/checkout" && request.method === "POST") return await handlePlusCheckout(request, env, url, sendDigestEmail);
      if (url.pathname === "/api/plus/portal" && request.method === "POST") return await handlePlusPortal(request, env, url);
      if (url.pathname === "/api/stripe-webhook" && request.method === "POST") {
        const res = await handleStripeWebhook(request, env);
        // After Stripe has its answer: email the owner about anything new.
        if (res.ok) ctx.waitUntil(sendOwnerAlerts(env, sendDigestEmail).catch((err) => console.error("[plus] owner alerts failed", err)));
        return res;
      }
      if (url.pathname === "/plus/magic") return await handlePlusMagic(request, env, url);
      if (url.pathname === "/plus/mock-checkout") return await handleMockCheckout(request, env, url);
      if (url.pathname === "/plus/mock-billing") return await handleMockBilling(request, env, url);
      if (url.pathname === "/plus/cancel") return await handlePlusCancelLink(request, env, url);
      if (url.pathname === "/api/plus/step" && request.method === "POST") return await handlePlusStep(request, env);
      if (url.pathname === "/api/plus/feedback" && request.method === "POST") return await handlePlusFeedback(request, env, url);
      if (url.pathname === "/api/admin/plus/feedback") return await handleAdminPlusFeedback(env);
      if (url.pathname === "/api/admin/plus/checkouts") return await handleAdminPlusCheckouts(request, env, url);
      if (url.pathname === "/api/admin/plus/renewals") return await handleAdminPlusRenewals(request, env, url, sendDigestEmail);
      if (url.pathname === "/api/playgrounds") return await handlePlaygrounds(env, url);
      if (url.pathname === "/api/hikes") return await handleHikes(env, url);
      if (url.pathname === "/api/sources") return await handleSources(env);
      if (url.pathname === "/api/photos/upload" && request.method === "POST") {
        return await handlePhotoUpload(request, env);
      }
      if (url.pathname.startsWith("/api/photos/")) {
        return await handlePhoto(env, decodeURIComponent(url.pathname.slice("/api/photos/".length)));
      }
      if (url.pathname === "/api/track-click" && request.method === "POST") return await handleTrackClick(request, env);
      if (url.pathname === "/api/track-search" && request.method === "POST") return await handleTrackSearch(request, env);
      if (url.pathname === "/api/search-insights" && request.method === "GET") return await handleSearchInsights(env);
      if (url.pathname === "/api/pageview" && request.method === "POST") return await handlePageView(request, env);
      if (url.pathname === "/api/stats") return await handleStats(env);
      if (url.pathname === "/api/coverage-alerts") return await handleCoverageAlerts(env);
      if (url.pathname === "/api/manual-source-gaps") return await handleManualSourceGaps(env);
      if (url.pathname === "/api/source-freshness") return await handleSourceFreshness(env);
      if (url.pathname === "/api/recommended-adoption") return await handleRecommendedAdoption(env);
      if (url.pathname === "/api/recommended-experiment") return await handleRecommendedExperiment(env);
      if (url.pathname === "/api/first-seen-stats") return await handleFirstSeenStats(env);
      if (url.pathname === "/api/experiment-exposure" && request.method === "POST") return await handleExperimentExposure(request, env);
      if (url.pathname === "/api/recommended-feedback" && request.method === "POST") return await handleRecommendedFeedback(request, env);
      if (url.pathname === "/api/referrals-trend") {
        return json(await getReferralsTrend(env, Number(url.searchParams.get("weeks")) || 8));
      }
      if (url.pathname === "/api/wau-trend") {
        const weeks = Math.min(Math.max(parseInt(url.searchParams.get("weeks")) || 12, 1), 26);
        const trend = await getWauTrend(env, weeks);
        return json({ weeks, trend });
      }
      if (url.pathname === "/api/public-stats") {
        // The only numbers the public pages show (app footer, /partners). The
        // full /api/stats needs an admin sign-in. Edge-cached for an hour.
        const [found, seen] = await Promise.all([
          env.DB.prepare(
            `SELECT COUNT(*) AS n FROM link_clicks WHERE category NOT IN ('playground','hike','support')`
          ).first(),
          env.DB.prepare(
            `SELECT COUNT(*) AS views, COUNT(DISTINCT COALESCE(visitor_hash_month, visitor_hash)) AS visitors, MIN(viewed_at) AS since
               FROM page_views WHERE country = 'US'`
          ).first()
        ]);
        return json({
          events_discovered_all_time: found?.n || 0,
          all_time: { unique_visitors: seen?.visitors || 0, page_views: seen?.views || 0, tracking_since: seen?.since || null }
        });
      }
      if (url.pathname === "/llms.txt") return await handleLlmsTxt(env);
      {
        const m = SEO_PATH_RE.exec(url.pathname);
        if (m && request.method === "GET") return await handleSeoDayPage(env, m[1] || null, m[2], url);
      }
      if (request.method === "GET") {
        const m = SHARE_PATH_RE.exec(url.pathname);
        if (m) return await handleSharePage(env, url, Number(m[1]));
        const img = SHARE_IMAGE_RE.exec(url.pathname);
        if (img) return await handleShareImage(env, ctx, url, Number(img[1]));
        if (url.pathname === DEFAULT_IMAGE_PATH) return await handleShareImage(env, ctx, url, null);
      }
      if (url.pathname === "/robots.txt") {
        return new Response(
          "User-agent: *\nAllow: /\nSitemap: https://playroute.co/sitemap.xml\n",
          { headers: { "Content-Type": "text/plain", ...CORS_HEADERS } }
        );
      }
      if (url.pathname === "/sitemap.xml") return await handleSitemap(env);
      // Single run entrypoint, replacing the old /api/scrape-now +
      // /api/pending-scan-now split — everything goes to the review queue
      // now, so there's nothing left to meaningfully split between. Optional
      // ?cadence=daily|weekly|monthly filters; omit it to run everything
      // (that's what the admin panel's one button does).
      if (url.pathname === "/internal/run-source" && request.method === "POST") {
        return await handleInternalRunSource(request, env, url);
      }
      if (url.pathname === "/api/run-sources" && request.method === "POST") {
        // Fans out like the crons do: every source runs in its OWN Worker
        // invocation (fresh subrequest budget), so "Run all" from the admin
        // panel no longer dies partway through with "Too many subrequests".
        // ?source=<source_key> runs just one (per-source Run buttons);
        // ?email=0 skips the pending-review email (used by those buttons).
        const cadence = url.searchParams.get("cadence");
        const source = url.searchParams.get("source");
        const results = await runSourcesFannedOut(env, cadence, source ? { sourceKeys: [source] } : {});
        const emailResult = url.searchParams.get("email") === "0" ? null : await emailPendingReviewIfAny(env);
        return json({ ranAt: new Date().toISOString(), cadence: source ? null : (cadence || "all"), source, results, emailResult });
      }
      // Triggers EventDiscoveryWorkflow (see discovery-workflow.js) --
      // unlike /api/run-sources above, this returns almost immediately with
      // just an instance ID. Workflows execute durably in the background,
      // not within this HTTP request's lifetime -- the actual discovery
      // (web search + LLM call + queueing) can take a couple of minutes and
      // happens after this response is already sent. Check results via
      // pending_events (?source= one of the llm_discovery_* keys) or the
      // instance status endpoint below, not by waiting on this call.
      // Optional ?city=Boulder forces a specific city instead of the
      // automatic least-recently-run pick.
      if (url.pathname === "/api/run-discovery" && request.method === "POST") {
        // Switched off 2026-12-16 (API credits ran out): discovery runs weekly
        // in Claude Duet instead. See discoveryWorkflowEnabled().
        if (!discoveryWorkflowEnabled(env)) {
          return json({ error: "Paid LLM discovery is switched off. Discovery now runs weekly in Claude Duet; see Pipeline > Weekly discovery (Claude). Set DISCOVERY_WORKFLOW_ENABLED=1 to turn the Workflow back on." }, 410);
        }
        const city = url.searchParams.get("city");
        const instance = await env.EVENT_DISCOVERY_WORKFLOW.create(
          city ? { params: { city } } : {}
        );
        return json({ startedAt: new Date().toISOString(), instanceId: instance.id, city: city || "(auto-picked)" });
      }
      if (url.pathname === "/api/discovery-runs" && request.method === "GET") {
        return await handleDiscoveryRuns(env);
      }
      if (url.pathname === "/api/discovery-status" && request.method === "GET") {
        const instanceId = url.searchParams.get("id");
        if (!instanceId) return json({ error: "missing ?id=<instanceId>" }, 400);
        const instance = await env.EVENT_DISCOVERY_WORKFLOW.get(instanceId);
        const status = await instance.status();
        return json(status);
      }
      if (url.pathname === "/api/ingest" && request.method === "POST") {
        return await handleIngest(request, env);
      }
      if (url.pathname === "/api/partners/approve") {
        return await handleApprovePartner(env, url);
      }
      if (url.pathname === "/api/partners/submit" && request.method === "POST") {
        return await handlePartnerSubmit(request, env);
      }
      if (url.pathname === "/api/partners/manage/update" && request.method === "POST") {
        return await handlePartnerManageUpdate(request, env);
      }
      if (url.pathname === "/api/partners/manage/logo" && request.method === "POST") {
        return await handlePartnerLogoUpload(request, env);
      }
      if (url.pathname === "/api/partners/preview/approve" && request.method === "POST") {
        return await handlePartnerPreviewApprove(request, env, ctx);
      }
      if (url.pathname.startsWith("/partners/preview/") && request.method === "GET") {
        const rest = url.pathname.slice("/partners/preview/".length).replace(/\/+$/, "");
        if (rest.endsWith("/newsletter")) {
          return await handlePartnerPreviewNewsletter(env, decodeURIComponent(rest.slice(0, -"/newsletter".length)));
        }
        return await handlePartnerPreviewPage(env, decodeURIComponent(rest));
      }
      if (url.pathname === "/api/picks" && request.method === "GET") {
        return await handlePicksLive(env);
      }
      if (url.pathname === "/api/picks/preview" && request.method === "GET") {
        return await handlePicksPreview(env, url);
      }
      if (url.pathname === "/api/admin/picks" && request.method === "GET") {
        return await handleAdminPicksList(env);
      }
      if (url.pathname === "/api/admin/picks/save" && request.method === "POST") {
        return await handleAdminPicksSave(request, env);
      }
      if (url.pathname === "/api/pick-event" && request.method === "POST") {
        return await handlePickEvent(request, env);
      }
      if (url.pathname === "/api/admin/picks/stats" && request.method === "GET") {
        return await handleAdminPicksStats(env, url);
      }
      if (url.pathname === "/api/admin/picks/paid" && request.method === "POST") {
        return await handleAdminPicksPaid(request, env);
      }
      if (url.pathname === "/api/admin/picks/logo" && request.method === "POST") {
        return await handleAdminPicksLogo(request, env);
      }
      if (url.pathname.startsWith("/partners/manage/") && request.method === "GET") {
        const token = decodeURIComponent(url.pathname.slice("/partners/manage/".length).replace(/\/+$/, ""));
        return await handlePartnerManagePage(env, token);
      }
      if (url.pathname === "/api/subscribe" && request.method === "POST") {
        return await handleSubscribe(request, env);
      }
      if (url.pathname === "/api/unsubscribe") {
        return await handleUnsubscribe(request, env, url);
      }
      if (url.pathname === "/api/digest-now" && request.method === "POST") {
        const testEmail = url.searchParams.get("email");
        const results = await runWeeklyDigest(env, testEmail);
        return json({ ranAt: new Date().toISOString(), mode: testEmail ? "test" : "all-subscribers", results });
      }
      if (url.pathname === "/api/resend-webhook" && request.method === "POST") {
        return await handleResendWebhook(request, env);
      }
      if (url.pathname === "/api/admin/newsletter" && request.method === "GET") {
        return await handleAdminNewsletter(env);
      }
      if (url.pathname === "/api/admin/newsletter/preview" && request.method === "GET") {
        return await handleAdminNewsletterPreview(env, url);
      }
      if (url.pathname === "/api/admin/newsletter/draft" && request.method === "POST") {
        return await handleAdminNewsletterSave(request, env);
      }
      if (url.pathname === "/api/admin/newsletter/action" && request.method === "POST") {
        return await handleAdminNewsletterAction(request, env);
      }
      if (url.pathname === "/api/engagement-digest-now" && request.method === "POST") {
        const results = await runWeeklyEngagementDigest(env);
        return json({ ranAt: new Date().toISOString(), results });
      }
      if (url.pathname === "/api/approve-pending") {
        return await handleApprovePending(env, url);
      }
      if (url.pathname === "/api/reject-pending") {
        return await handleRejectPending(env, url);
      }
      if (url.pathname === "/api/review-stats" && request.method === "GET") {
        return await handleReviewStats(env);
      }
      if (url.pathname === "/api/review-rules" && request.method === "DELETE") {
        return await handleDeleteReviewRule(env, url);
      }
      if (url.pathname === "/api/update-pending" && request.method === "POST") {
        return await handleUpdatePending(request, env, url);
      }
      if (url.pathname === "/api/add-pending" && request.method === "POST") {
        return await handleAddPending(request, env);
      }
      if (url.pathname === "/api/admin/holidays" && request.method === "GET") {
        return json(await holidayReport(env, mtDateStr()));
      }
      if (url.pathname === "/api/admin/holidays/mark" && request.method === "POST") {
        try {
          return json(await markHoliday(env, mtDateStr(), await request.json().catch(() => ({}))));
        } catch (err) {
          return errorResponse(err, 400);
        }
      }
      if (url.pathname === "/api/archive-status" && request.method === "GET") {
        return await handleArchiveStatus(env);
      }
      if (url.pathname === "/api/archive-past-events" && request.method === "POST") {
        return json(await archivePastEvents(env));
      }
      if (url.pathname === "/api/pending-events" && request.method === "GET") {
        return await handlePendingEventsList(env);
      }
      if (url.pathname === "/api/check-pending-duplicates" && request.method === "GET") {
        return await handleCheckPendingDuplicates(env);
      }
    } catch (err) {
      return errorResponse(err);
    }
    return new Response(
      "Playroute API \u2014 try /api/events, /api/playgrounds, /api/hikes, /api/sources, or POST /api/run-sources[?cadence=daily|weekly|monthly]\n\n/api/events supports ?city=&category=&cost=free&age=0-1.5|2-4|5-8&includeIrregular=1",
      { headers: CORS_HEADERS }
    );
  }
};

export default worker;
