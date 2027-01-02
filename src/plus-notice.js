// Advance notice before Playroute Plus limits the free calendar, and a place
// for families to say what they think of it (owner, 2026-12-22: current
// families are limited too, but only after plenty of warning).
//
// PLUS_START_DATE null = no notice anywhere, and PLUS_ROLLOUT=all does nothing.
// Set it here AND in public/index.html (a test checks they match) and:
//   until that day   a dated card in the app and a strip in the Sunday email
//   first 30 days    PLUS_ROLLOUT=all limits each earlier visitor only once
//                    they've had PLUS_NOTICE_DAYS since first seeing the card
//   after that       everyone
import { sha256Hex } from "./plus.js";

export const PLUS_START_DATE = null; // "YYYY-MM-DD", Mountain time
export const PLUS_NOTICE_DAYS = 14;  // the least warning any earlier visitor gets
export const PLUS_GRACE_DAYS = 30;   // how long latecomers can still get that warning

const DAY_MS = 864e5;
const mtDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Denver" });
const addDays = (day, n) => new Date(Date.parse(day + "T12:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);

// "none" (no date) | "before" | "grace" | "started"
export function noticePhase(nowMs = Date.now(), start = PLUS_START_DATE) {
  if (!start) return "none";
  const today = mtDay(nowMs);
  if (today < start) return "before";
  return today < addDays(start, PLUS_GRACE_DAYS) ? "grace" : "started";
}

export function startDateLabel(start = PLUS_START_DATE) {
  return start ? new Date(start + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }) : "";
}

// Strip near the top of the Sunday email. "" once Plus has started.
const NOTICE_LINK = "https://playroute.co/?src=newsletter&plus=notice";
export function digestPlusNoticeHtml(nowMs = Date.now(), start = PLUS_START_DATE) {
  if (noticePhase(nowMs, start) !== "before") return "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:8px 24px 10px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #D3D8C8;border-radius:12px;"><tr><td style="padding:14px 16px;font-family:-apple-system,sans-serif;">
        <div style="font-size:14.5px;font-weight:700;color:#1F2A22;">Playroute is changing on ${startDateLabel(start)}</div>
        <div style="font-size:13px;line-height:1.5;color:#6B7268;margin-top:4px;">Today and tomorrow stay free in the app. Seeing further ahead will be part of Playroute Plus, $20 a year for up to 3 people in your household. This email stays free.</div>
        <a href="${NOTICE_LINK}" style="display:inline-block;margin-top:8px;font-size:13px;font-weight:700;color:#A8623A;">Read more and tell us what you think</a>
      </td></tr></table>
    </td></tr></table>`;
}
export function digestPlusNoticeText(nowMs = Date.now(), start = PLUS_START_DATE) {
  if (noticePhase(nowMs, start) !== "before") return [];
  return [`PLAYROUTE IS CHANGING ON ${startDateLabel(start).toUpperCase()}`,
    "Today and tomorrow stay free in the app. Seeing further ahead will be part of Playroute Plus, $20 a year for up to 3 people in your household. This email stays free.",
    `Read more and tell us what you think: ${NOTICE_LINK}`, ""];
}

// ---------- Feedback ----------
// Only answers the owner acts on (2026-12-22): no price or free-weekend options, which
// would imply those are up for a vote. People can still write that in the note.
export const FEEDBACK_CHOICES = { yes: "Yes", no: "No" };
const PER_HOUR = 5, PER_DAY_TOTAL = 300;
const out = (data, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function handlePlusFeedback(request, env, url) {
  const body = await request.json().catch(() => ({}));
  const choice = Object.hasOwn(FEEDBACK_CHOICES, body.choice) ? body.choice : null;
  const message = String(body.message || "").trim().slice(0, 2000) || null;
  const rawEmail = String(body.email || "").trim().toLowerCase();
  if (!choice && !message) return out({ error: "Pick an answer or write a few words first." }, 400);
  if (rawEmail && !(rawEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail))) return out({ error: "That email address doesn't look right. You can leave it blank." }, 400);
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const ipHash = ip ? await sha256Hex(`${new Date().toISOString().slice(0, 10)}:${ip}`) : null;
  const load = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM plus_feedback WHERE ip_hash = ? AND created_at > datetime('now','-1 hour')) AS ip,
            (SELECT COUNT(*) FROM plus_feedback WHERE created_at > datetime('now','-1 day')) AS total`
  ).bind(ipHash).first();
  if ((load?.ip || 0) >= PER_HOUR || (load?.total || 0) >= PER_DAY_TOTAL) return out({ error: "That's a lot of notes at once. Try again in an hour." }, 429);
  await env.DB.prepare(`UPDATE plus_feedback SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND created_at < datetime('now','-2 days')`).run();
  await env.DB.prepare(
    `INSERT INTO plus_feedback (created_at, choice, message, email, source, ip_hash) VALUES (datetime('now'), ?, ?, ?, ?, ?)`
  ).bind(choice, message, rawEmail || null, url.searchParams.has("ff_plus_notice") ? "preview" : "app", ipHash).run();
  return out({ ok: true });
}

// ---------- Pilot groups ----------
// D1 plus_funnel: the first time a browser (the pr_fs first-seen id, no personal
// data) reached each step, and its group. "assigned" comes with the pageview.
export const PLUS_GROUPS = ["limited", "open", "regular"];
const STEPS = ["notice", "details", "gate", "sheet", "checkout", "paid"];
export async function recordPlusStep(env, fsId, group, step) {
  if (!fsId || !PLUS_GROUPS.includes(group)) return;
  try {
    await env.DB.prepare(`INSERT INTO plus_funnel (fs_id, arm, step) VALUES (?, ?, ?) ON CONFLICT(fs_id, step) DO NOTHING`).bind(fsId, group, step).run();
  } catch (e) { console.warn("[plus] step skipped:", e && e.message); }
}
export async function handlePlusStep(request, env) {
  const body = await request.json().catch(() => ({}));
  const fsId = /(?:^|;\s*)pr_fs=([a-f0-9]{32})\./.exec(request.headers.get("Cookie") || "")?.[1];
  if (STEPS.includes(body.step)) await recordPlusStep(env, fsId, body.group, body.step);
  return new Response(null, { status: 204 });
}
// Came back = visited again after their free first week, counted only for people
// first seen 14+ days ago, so everyone counted had a week to do it.
export async function pilotStats(env) {
  const { results: groups } = await env.DB.prepare(
    `SELECT f.arm AS grp, COUNT(*) AS visitors, SUM(v.first_seen <= date('now','-14 days')) AS week_old,
            SUM(v.first_seen <= date('now','-14 days') AND v.last_seen >= date(v.first_seen,'+7 days')) AS came_back
       FROM plus_funnel f JOIN visitor_first_seen v ON v.fs_id = f.fs_id WHERE f.step = 'assigned' GROUP BY f.arm`).all();
  const { results: steps } = await env.DB.prepare(`SELECT arm AS grp, step, COUNT(*) AS n FROM plus_funnel GROUP BY arm, step`).all();
  return { groups, steps };
}

// Admin > Growth. Emails in here: the /api/admin/ gate covers it.
export async function handleAdminPlusFeedback(env) {
  const { results: counts } = await env.DB.prepare(
    `SELECT choice, COUNT(*) AS n FROM plus_feedback WHERE source = 'app' GROUP BY choice`).all();
  const { results: notes } = await env.DB.prepare(
    `SELECT id, created_at, choice, message, email, source FROM plus_feedback ORDER BY id DESC LIMIT 100`).all();
  return out({ start: PLUS_START_DATE, phase: noticePhase(), choices: FEEDBACK_CHOICES, counts, notes, pilot: await pilotStats(env) });
}
