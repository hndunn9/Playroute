import { adminAuthorized } from "./admin-auth.js";
import { DENVER_METRO_BETA_CITIES } from "./denver-sources.js";
import { noticePhase, PLUS_START_DATE } from "./plus-notice.js";
import { householdsOn, householdSummary, householdOwnerView, householdAdmin, inviteBlocked, inviteEmail, memberState,
  DEVICES_PER_PERSON, HOUSEHOLD_SEATS, INVITE_DAYS, INVITES_PER_DAY, RESEND_GAP_MIN, RESENDS_MAX } from "./plus-household.js";
export { householdsOn };
// Playroute Plus: free = today and tomorrow, Plus ($20/year) = everything ahead.
//
// Feature-flagged. While PLUS_PUBLIC is false nothing changes for visitors;
// three preview modes turn the gate on for one page load:
//   ?ff_plus=free  -> the free tier as a non-member sees it (gate on, never entitled)
//   ?ff_plus=plus  -> the paid tier as a member sees it (no sign-in needed)
//   ?ff_plus=1     -> the real flow: email code sign-in, checkout, member view
// In preview, checkout uses the built-in test checkout (/plus/mock-checkout)
// unless STRIPE_SECRET_KEY is set and the client asks for Stripe. Nothing is
// charged in mock mode. Mock and Stripe test-mode memberships only count in
// preview or for emails listed in the PLUS_TEST_EMAILS secret, so a test
// purchase made before launch can't become a free membership after it.
// Launch = flip PLUS_PUBLIC here and FEATURE_PLUS_ENABLED in public/index.html.
// That alone locks nothing: the PLUS_ROLLOUT Worker variable decides who gets
// the free-window limit (see plusRollout), so it can be raised or stopped from the
// Cloudflare dashboard without a deploy.
//
// Secrets (only for real Stripe): STRIPE_SECRET_KEY (sk_test_... to test),
// STRIPE_WEBHOOK_SECRET (whsec_...), STRIPE_PRICE_ID (the $20/year price).
// Optional: PLUS_TEST_EMAILS (comma list allowed to use test checkout after launch).
// Email codes go out through the existing Resend setup (RESEND_API_KEY, DIGEST_FROM).

export const PLUS_PUBLIC = true;
export const PLUS_FREE_DAYS = 1; // days past today that stay free: 1 = today and tomorrow (owner, 2026-12-22)
export const PLUS_PRICE_LABEL = "$20/year";
// Shown before purchase (Colorado requires the renewal terms up front).
export const RENEWAL_TERMS = "Renews automatically every year at $20 until you cancel. We'll email you 25 to 40 days before each renewal, and you can turn off renewal online in one step anytime.";
export const PLUS_COOKIE = "pr_sess";
export const SESSION_DAYS = 400; // Chrome caps cookie lifetime at 400 days
export const SESSION_RENEW_DAYS = 30; // re-extend at most once a month (one write)
export const CODE_TTL_MIN = 15;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_HOUR = 5;          // per address
export const CODES_PER_HOUR_IP = 20;      // per connection (phones share addresses, so not too low)
export const CODES_PER_HOUR_TOTAL = 300;  // whole site: caps the email bill if someone scripts it

const DAY_MS = 864e5;

// D1 datetime() gives "YYYY-MM-DD HH:MM:SS" (UTC, no zone); webhooks store ISO.
export function parseDbTime(s) {
  if (!s) return NaN;
  const t = String(s);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : t.replace(" ", "T") + "Z");
}
const PREVIEW_MODES = { free: "preview-free", plus: "preview-plus", "1": "preview-live" };

// "off" | "live" | "preview-free" | "preview-plus" | "preview-live"
export function plusMode(url, publicFlag = PLUS_PUBLIC) {
  if (publicFlag) return "live";
  return PREVIEW_MODES[url.searchParams.get("ff_plus")] || "off";
}
export const isPreview = (mode) => mode.startsWith("preview-");
export const gateOn = (mode) => mode !== "off";

// Is real Stripe fully set up? Needs a live key, the price and the webhook secret.
export function stripeReady(env) {
  return /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || "") && !!env.STRIPE_PRICE_ID && !!env.STRIPE_WEBHOOK_SECRET;
}
// Admin-only: which part of the live Stripe setup passes, without showing any value.
// Explains a "sign-ups are paused" message (plusRollout stage "off").
export function plusSetupCheck(env) {
  const raw = (k) => (env[k] == null ? "" : String(env[k]));
  const kind = (v) => {
    const t = v.trim();
    if (!t) return "missing";
    if (/^(sk|rk)_live_/.test(t)) return "live";
    if (/^(sk|rk)_test_/.test(t)) return "test";
    if (/^pk_/.test(t)) return "publishable";
    return "unrecognized";
  };
  const spaces = (v) => v !== v.trim();
  const key = raw("STRIPE_SECRET_KEY"), price = raw("STRIPE_PRICE_ID"), hook = raw("STRIPE_WEBHOOK_SECRET");
  const checks = {
    secret_key: { state: kind(key), extra_spaces: spaces(key) },
    price_id: { state: !price.trim() ? "missing" : /^price_/.test(price.trim()) ? "ok" : /^prod_/.test(price.trim()) ? "product_id" : "unrecognized", extra_spaces: spaces(price) },
    webhook_secret: { state: !hook.trim() ? "missing" : /^whsec_/.test(hook.trim()) ? "ok" : "unrecognized", extra_spaces: spaces(hook) },
    rollout: String(env.PLUS_ROLLOUT ?? "(unset)")
  };
  const mode = PLUS_PUBLIC ? "live" : "off";
  return { plus_public: PLUS_PUBLIC, stripe_ready: stripeReady(env), rollout: plusRollout(env, mode), checks };
}

// Who gets the free-window limit once PLUS_PUBLIC is on. PLUS_ROLLOUT (Worker var):
//   unset / "off"  nobody, and new checkouts are closed (the stop switch; members keep Plus)
//   "1".."100"     that share of NEW visitors; everyone who had already used Playroute keeps it all
//   "all"          everyone, but only from PLUS_START_DATE (src/plus-notice.js). For its first
//                  30 days ("grace") the app trims, so late readers of the notice get their 14 days
// Stripe not ready = off, so events are never locked with no way to pay.
export function plusRollout(env, mode, nowMs = Date.now(), start = PLUS_START_DATE) {
  if (isPreview(mode)) return { stage: "all", pct: 100 };
  const v = String(env.PLUS_ROLLOUT ?? "").trim().toLowerCase();
  if (mode !== "live" || !stripeReady(env)) return { stage: "off", pct: 0 };
  if (v === "all") {
    const phase = noticePhase(nowMs, start);
    if (phase === "started") return { stage: "all", pct: 100 };
    return phase === "grace" ? { stage: "grace", pct: 100 } : { stage: "off", pct: 0 };
  }
  const n = /^\d{1,3}%?$/.test(v) ? parseInt(v, 10) : 0;
  return n > 0 ? { stage: "pilot", pct: Math.min(n, 100) } : { stage: "off", pct: 0 };
}
// Live, /api/events always stays whole (one shared cached copy) and the app trims
// it, because who is limited depends on the browser: new visitors get a free first
// week, earlier ones their 14 days' notice. Only previews trim on the server.
export function serverGates(env, mode) {
  return isPreview(mode);
}

// Query string to carry the preview through redirects ("" when live).
export function returnQS(mode) {
  return isPreview(mode) ? "ff_plus=1&" : "";
}

// Split computed events into the free window and the Plus-only rest.
// withinDays(occDate, now, days) is occurrenceWithinDays (Mountain days).
export function splitFreeWindow(list, now, withinDays, days = PLUS_FREE_DAYS, keepId = null) {
  const free = [], locked = [];
  for (const ev of list) {
    const keep = (keepId != null && String(ev.id) === String(keepId)) || withinDays(new Date(ev.occurrence), now, days);
    (keep ? free : locked).push(ev);
  }
  return { free, locked };
}

// Up to 3 locked events for the upsell: one per title (a weekly storytime
// shouldn't fill all three), soonest first. Short date like "Mon, Dec 21".
export function plusLockedSample(locked, n = 3) {
  const seen = new Set(), out = [];
  for (const ev of locked) {
    const key = String(ev.title || "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const d = new Date(ev.occurrence);
    out.push({
      t: String(ev.title).slice(0, 70),
      d: isNaN(d) ? "" : d.toLocaleDateString("en-US", { timeZone: "America/Denver", weekday: "short", month: "short", day: "numeric" }),
      c: ev.city || ""
    });
    if (out.length >= n) break;
  }
  return out;
}

// What's locked, per area, so a Boulder family isn't shown Denver's count.
export function plusLockedByArea(locked) {
  const one = (rows) => ({ n: rows.length, from: rows[0]?.occurrence || "", sample: plusLockedSample(rows) });
  const denver = locked.filter((e) => DENVER_METRO_BETA_CITIES.has(e.city));
  const boulder = locked.filter((e) => !DENVER_METRO_BETA_CITIES.has(e.city));
  return { boulder: one(boulder), denver: one(denver), all: one(locked) };
}

export function testEmails(env) {
  return String(env.PLUS_TEST_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}
export function isTester(env, email) {
  return !!email && testEmails(env).includes(String(email).toLowerCase());
}

// Does this entitlement row grant Plus right now, in this mode?
export function entitlementActive(row, { mode, tester = false, nowMs = Date.now() } = {}) {
  if (mode === "preview-plus") return true;
  if (mode === "preview-free" || mode === "off") return false;
  if (!row || !row.status) return false;
  if (!["active", "trialing", "past_due"].includes(row.status)) return false;
  if ((row.source === "mock" || row.source === "stripe_test") && !(isPreview(mode) || tester)) return false;
  // Three days' grace past the period end covers a late renewal webhook.
  if (row.current_period_end && parseDbTime(row.current_period_end) + 3 * DAY_MS < nowMs) return false;
  return true;
}

export function normalizeEmail(raw) {
  const e = String(raw || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254 ? e : null;
}

export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function randomToken(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function randomCode() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(n).padStart(6, "0");
}

export function readCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}
export function sessionCookie(token, days = SESSION_DAYS) {
  return `${PLUS_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${days * 86400}; HttpOnly; Secure; SameSite=Lax`;
}
export function clearSessionCookie() {
  return `${PLUS_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

// Stripe-Signature: "t=169...,v1=hex[,v1=hex]". Signed payload is `${t}.${body}`.
export async function verifyStripeSignature(secret, header, body, nowMs = Date.now(), toleranceSec = 300) {
  if (!secret || !header) return false;
  const parts = Object.create(null);
  const sigs = [];
  for (const kv of String(header).split(",")) {
    const [k, v] = kv.split("=");
    if (k === "v1") sigs.push(v); else parts[k] = v;
  }
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(nowMs / 1000 - t) > toleranceSec || !sigs.length) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((sig) => {
    if (!sig || sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
}

// Stripe takes form-encoded nested keys: line_items[0][price]=...
export function stripeForm(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") stripeForm(v, key, out); else out.append(key, String(v));
  }
  return out;
}

// Stripe subscription status -> stored status. Period end moved onto the
// subscription item in newer API versions; read either place.
export function subscriptionFields(sub) {
  const end = sub.current_period_end || sub.items?.data?.[0]?.current_period_end || null;
  return {
    status: sub.status === "incomplete_expired" || sub.status === "unpaid" ? "canceled" : sub.status,
    current_period_end: end ? new Date(end * 1000).toISOString() : null,
    stripe_subscription_id: sub.id,
    customer: typeof sub.customer === "string" ? sub.customer : sub.customer?.id,
    // Stripe records a scheduled cancel as this flag or, in newer billing, as an end date.
    cancel_at_period_end: sub.cancel_at_period_end || sub.cancel_at ? 1 : 0,
    renewal_amount_cents: sub.items?.data?.[0]?.price?.unit_amount ?? null
  };
}

// ---------- Renewal notices ----------
// Colorado (C.R.S. 6-1-732): for a yearly auto-renewal, a notice 25 to 40
// days before each renewal, saying it renews, when, for how much, and how to
// cancel online. We send it once the renewal is 38 days out (a couple of
// days' margin for a missed cron), plus an extra courtesy reminder 7 days out.
// A notice that couldn't go out in the window still sends (late is better
// than never) and is flagged late in admin.
export const PLUS_SITE = "https://playroute.co";
export const NOTICE_WINDOW = { from: 25, to: 40, sendAt: 38 };
export const REMINDER_DAYS = 7; // set to null to drop the courtesy reminder
export const DEFAULT_PRICE_CENTS = 2000;

export function daysUntil(iso, nowMs = Date.now()) {
  return Math.ceil((parseDbTime(iso) - nowMs) / DAY_MS);
}

// Which notice (if any) is due for one membership. sent = Set of kinds
// already sent for this period.
export function noticeDue(daysLeft, sent) {
  if (!(daysLeft >= 1)) return null;
  if (!sent.has("annual_notice") && daysLeft <= NOTICE_WINDOW.sendAt) {
    return { kind: "annual_notice", late: daysLeft < NOTICE_WINDOW.from };
  }
  if (REMINDER_DAYS && !sent.has("reminder_7") && sent.has("annual_notice") && daysLeft <= REMINDER_DAYS) {
    return { kind: "reminder_7", late: false };
  }
  return null;
}

// Only real memberships get notices automatically; test/mock ones only for
// PLUS_TEST_EMAILS (so you can watch the whole cycle on your own account).
export function noticeEligible(row, env) {
  if (!row || !["active", "trialing", "past_due"].includes(row.status)) return false;
  if (row.cancel_at_period_end) return false;
  return row.source === "stripe" || isTester(env, row.email);
}

export function fmtMoney(cents) {
  return `$${(Number(cents ?? DEFAULT_PRICE_CENTS) / 100).toFixed(2)}`;
}
export function fmtLongDate(iso) {
  const t = parseDbTime(iso);
  return isNaN(t) ? "" : new Date(t).toLocaleDateString("en-US", { timeZone: "America/Denver", month: "long", day: "numeric", year: "numeric" });
}

export function renewalEmail({ kind, periodEnd, amountCents, cancelUrl, manageUrl }) {
  const date = fmtLongDate(periodEnd);
  const amount = fmtMoney(amountCents);
  const subject = kind === "reminder_7"
    ? `Reminder: Playroute Plus renews in 7 days (${date})`
    : `Your Playroute Plus membership renews on ${date}`;
  const lead = kind === "reminder_7" ? "A quick reminder:" : "A heads-up before your renewal:";
  const text = `${lead} your Playroute Plus membership renews automatically on ${date} for ${amount} (one year), charged to the card on file.

To keep Plus, you don't need to do anything.

To turn off auto-renewal (one step, no sign-in), open:
${cancelUrl}
You'll keep Plus until ${date} and won't be charged again.

Manage billing: ${manageUrl}
Questions? Just reply to this email.

Playroute, Boulder County`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:460px;margin:0 auto;padding:16px;color:#1E2622;font-size:15px;line-height:1.5">
<p>${lead} your <b>Playroute Plus</b> membership renews automatically on <b>${htmlEsc(date)}</b> for <b>${htmlEsc(amount)}</b> (one year), charged to the card on file.</p>
<p>To keep Plus, you don't need to do anything.</p>
<p><a href="${htmlEsc(cancelUrl)}" style="display:inline-block;padding:10px 18px;border:1px solid #46707E;border-radius:100px;color:#46707E;font-weight:600;text-decoration:none">Turn off auto-renewal</a></p>
<p style="font-size:13px;color:#5B6560">One step, no sign-in. You'll keep Plus until ${htmlEsc(date)} and won't be charged again. <a href="${htmlEsc(manageUrl)}" style="color:#46707E">Manage billing</a>. Questions? Just reply.</p>
<p style="font-size:12px;color:#5B6560">Playroute, Boulder County</p></div>`;
  return { subject, text, html };
}

// Daily cron (and admin "Send due now"). One query over memberships ending in
// the next 40 days with the notices already sent; one write + one email per
// notice. force/userId/kind let admin send one on demand (testing).
export async function runPlusRenewalNotices(env, sendEmail, { userId = null, kind = null, dryRun = false, nowMs = Date.now() } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT e.user_id, u.email, e.status, e.source, e.current_period_end, e.cancel_at_period_end, e.renewal_amount_cents,
            (SELECT group_concat(n.kind) FROM plus_renewal_notices n
              WHERE n.user_id = e.user_id AND n.period_end = e.current_period_end) AS sent_kinds
       FROM plus_entitlements e JOIN plus_users u ON u.id = e.user_id
      WHERE e.current_period_end IS NOT NULL
        AND ${userId ? "e.user_id = ?" : "e.current_period_end <= datetime('now', '+41 days') AND e.current_period_end > datetime('now')"}`
  ).bind(...(userId ? [userId] : [])).all();
  const out = [];
  for (const r of results) {
    const sent = new Set(String(r.sent_kinds || "").split(",").filter(Boolean));
    const left = daysUntil(r.current_period_end, nowMs);
    const due = userId && kind ? { kind, late: false } : (noticeEligible(r, env) ? noticeDue(left, sent) : null);
    if (!due) continue;
    const item = { user_id: r.user_id, email: r.email, kind: due.kind, late: due.late, days_left: left, period_end: r.current_period_end };
    if (dryRun) { out.push(item); continue; }
    const token = randomToken(24);
    const ins = await env.DB.prepare(
      `INSERT INTO plus_renewal_notices (user_id, period_end, kind, sent_at, days_left, late, cancel_token_hash)
       VALUES (?, ?, ?, datetime('now'), ?, ?, ?)
       ON CONFLICT(user_id, period_end, kind) DO UPDATE SET sent_at = excluded.sent_at, cancel_token_hash = excluded.cancel_token_hash`
    ).bind(r.user_id, r.current_period_end, due.kind, left, due.late ? 1 : 0, await sha256Hex(token)).run();
    if (!ins.meta?.changes) continue;
    const mail = renewalEmail({
      kind: due.kind, periodEnd: r.current_period_end, amountCents: r.renewal_amount_cents,
      cancelUrl: `${PLUS_SITE}/plus/cancel?t=${encodeURIComponent(token)}`,
      manageUrl: `${PLUS_SITE}/?plus=account`
    });
    try {
      await sendEmail(env, r.email, mail.html, mail.text, mail.subject);
      out.push({ ...item, sent: true });
    } catch (err) {
      // Undo the record so tomorrow's run retries.
      await env.DB.prepare(`DELETE FROM plus_renewal_notices WHERE user_id = ? AND period_end = ? AND kind = ?`).bind(r.user_id, r.current_period_end, due.kind).run();
      out.push({ ...item, sent: false, error: String(err.message || err) });
    }
  }
  return out;
}

async function setAutoRenew(env, userId, on, ent) {
  if (ent.source !== "mock" && ent.stripe_subscription_id && env.STRIPE_SECRET_KEY) {
    await stripeApi(env, `subscriptions/${encodeURIComponent(ent.stripe_subscription_id)}`, { cancel_at_period_end: on ? "false" : "true" });
  }
  await env.DB.prepare(`UPDATE plus_entitlements SET cancel_at_period_end = ?, updated_at = datetime('now') WHERE user_id = ?`).bind(on ? 0 : 1, userId).run();
}

// One-step "turn off auto-renewal" from the notice email (no sign-in). The
// link works until that period ends. GET shows the button, POST does it.
export async function handlePlusCancelLink(request, env, url) {
  const t = url.searchParams.get("t") || "";
  const row = t ? await env.DB.prepare(
    `SELECT n.user_id, e.status, e.source, e.current_period_end, e.cancel_at_period_end, e.stripe_subscription_id
       FROM plus_renewal_notices n JOIN plus_entitlements e ON e.user_id = n.user_id AND e.current_period_end = n.period_end
      WHERE n.cancel_token_hash = ? AND n.period_end > datetime('now')`
  ).bind(await sha256Hex(t)).first() : null;
  if (!row) {
    return page("Link expired", `<h1>This link has expired</h1><p>Sign in to Playroute and open your membership to manage billing.</p><a class="btn" href="/?plus=account">Open Playroute</a>`, 400);
  }
  const date = fmtLongDate(row.current_period_end);
  if (request.method === "POST" && !row.cancel_at_period_end) {
    try { await setAutoRenew(env, row.user_id, false, row); }
    catch (err) { return page("Something went wrong", `<h1>That didn't go through</h1><p class="err">${htmlEsc(err.message)}</p><p>Reply to the renewal email and we'll turn it off for you.</p>`, 502); }
    return page("Auto-renewal is off", `<h1>Auto-renewal is off</h1><p>You won't be charged again. You keep Playroute Plus until <b>${htmlEsc(date)}</b>.</p><a class="btn alt" href="/?plus=account">Back to Playroute</a>`);
  }
  if (row.cancel_at_period_end) {
    return page("Auto-renewal is off", `<h1>Auto-renewal is already off</h1><p>You keep Playroute Plus until <b>${htmlEsc(date)}</b> and won't be charged again.</p><a class="btn alt" href="/?plus=account">Back to Playroute</a>`);
  }
  return page("Turn off auto-renewal", `<h1>Turn off auto-renewal?</h1>
<p>Your Playroute Plus membership is set to renew on <b>${htmlEsc(date)}</b>. If you turn this off, you keep Plus until then and won't be charged again.</p>
<form method="post"><button type="submit">Turn off auto-renewal</button></form><a class="btn alt" href="/">Keep my membership</a>`);
}

// ---------- Admin: renewals ----------
// Member emails. The admin gate (src/admin-auth.js) already covers /api/admin/*;
// checked again here so a routing change can't expose them.
export { adminAuthorized };

export function summarizeMemberships(rows, nowMs = Date.now()) {
  const s = { active: 0, active_test: 0, auto_renew_off: 0, past_due: 0, renewing_30: 0, renewing_30_cents: 0, notices_due: 0, notices_late: 0 };
  for (const r of rows) {
    const live = r.source === "stripe";
    const on = ["active", "trialing", "past_due"].includes(r.status);
    if (on) live ? s.active++ : s.active_test++;
    if (r.status === "past_due") s.past_due++;
    if (on && r.cancel_at_period_end) s.auto_renew_off++;
    const left = daysUntil(r.current_period_end, nowMs);
    if (on && live && !r.cancel_at_period_end && left >= 0 && left <= 30) {
      s.renewing_30++; s.renewing_30_cents += Number(r.renewal_amount_cents ?? DEFAULT_PRICE_CENTS);
    }
    if (r.notice_state === "due") s.notices_due++;
    if (r.notice_state === "late") s.notices_late++;
  }
  return s;
}

// Everyone who was sent to Stripe's checkout page, one row per person, newest first.
// "left" = didn't pay and the page is over an hour old (or closed): an abandoned checkout.
export const CHECKOUT_LEFT_AFTER_MIN = 60;
export function summarizeCheckouts(sessions, { emails = {}, tester = () => false, now = Date.now() } = {}) {
  const people = new Map();
  for (const cs of [...sessions].sort((a, b) => a.created - b.created)) {
    // Ko-fi shares this Stripe account; only Playroute's checkouts return to plus=welcome.
    if (cs.mode !== "subscription" || !String(cs.success_url || "").includes("plus=welcome")) continue;
    const customer = typeof cs.customer === "string" ? cs.customer : cs.customer?.id;
    const email = normalizeEmail(cs.customer_details?.email || cs.customer_email || emails[customer]) || null;
    const key = email || customer || cs.id;
    const p = people.get(key) || { email, tries: 0, first_at: cs.created, paid: false };
    p.tries++;
    p.last_at = cs.created;
    p.paid = p.paid || (cs.status === "complete" && cs.payment_status !== "unpaid");
    p.open = cs.status === "open" && now / 1000 - cs.created < CHECKOUT_LEFT_AFTER_MIN * 60;
    p.test = !cs.livemode || tester(email);
    people.set(key, p);
  }
  const rows = [...people.values()].map(({ paid, open, ...p }) => ({ ...p, state: paid ? "paid" : open ? "open" : "left" }))
    .sort((a, b) => b.last_at - a.last_at);
  const real = rows.filter((r) => !r.test), n = (s) => real.filter((r) => r.state === s).length;
  return { summary: { started: real.length, paid: n("paid"), left: n("left"), open: n("open"), tests: rows.length - real.length }, rows };
}

// Read straight from Stripe, which keeps every checkout and how it ended, so
// nothing depends on the visitor's browser reporting back. Shows emails.
export async function handleAdminPlusCheckouts(request, env, url) {
  if (!env.ADMIN_TOKEN) return pj({ error: "Set the ADMIN_TOKEN Worker secret to view checkouts." }, 503);
  if (!(await adminAuthorized(request, env))) return pj({ error: "Admin key required" }, 401);
  if (!env.STRIPE_SECRET_KEY) return pj({ error: "STRIPE_SECRET_KEY isn't set in Cloudflare." }, 503);
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365);
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const sessions = [];
  let more = true;
  try {
    for (let page = 0; more && page < 5; page++) {
      const r = await stripeApi(env, "checkout/sessions", { limit: 100, created: { gte: since }, ...(page ? { starting_after: sessions.at(-1).id } : {}) }, { method: "GET" });
      sessions.push(...(r.data || []));
      more = !!r.has_more && !!r.data?.length;
    }
  } catch (err) { return pj({ error: err.message }, 502); }
  const { results } = await env.DB.prepare(`SELECT email, stripe_customer_id AS c FROM plus_users WHERE stripe_customer_id IS NOT NULL`).all();
  const emails = Object.fromEntries(results.map((r) => [r.c, r.email]));
  return pj({ days, truncated: more, ...summarizeCheckouts(sessions, { emails, tester: (e) => isTester(env, e) }) });
}

export async function handleAdminPlusRenewals(request, env, url, sendEmail) {
  if (!env.ADMIN_TOKEN) return pj({ error: "Set the ADMIN_TOKEN Worker secret to view memberships." }, 503);
  if (!(await adminAuthorized(request, env))) return pj({ error: "Admin key required" }, 401);
  if (request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    if (body.action === "send_due") return pj({ results: await runPlusRenewalNotices(env, sendEmail) });
    if (body.action === "send_one" && body.user_id) {
      const kind = body.kind === "reminder_7" ? "reminder_7" : "annual_notice";
      return pj({ results: await runPlusRenewalNotices(env, sendEmail, { userId: Number(body.user_id), kind }) });
    }
    // Test memberships only: move the renewal date so the notices can be tried now.
    if (body.action === "simulate_renewal" && body.user_id) {
      const days = Math.min(Math.max(Number(body.days) || 30, 1), 365);
      const r = await env.DB.prepare(
        `UPDATE plus_entitlements SET current_period_end = datetime('now', ?), cancel_at_period_end = 0, status = 'active', updated_at = datetime('now')
          WHERE user_id = ? AND source IN ('mock','stripe_test')`
      ).bind(`+${days} days`, Number(body.user_id)).run();
      return pj({ ok: !!r.meta?.changes, note: r.meta?.changes ? null : "Only test memberships can be moved." });
    }
    return pj({ error: "Unknown action" }, 400);
  }
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 60, 1), 400);
  const { results } = await env.DB.prepare(
    `SELECT e.user_id, u.email, e.status, e.source, e.current_period_end, e.cancel_at_period_end, e.renewal_amount_cents, e.updated_at,
            (SELECT group_concat(n.kind || '@' || n.sent_at || '@' || n.late, '|') FROM plus_renewal_notices n
              WHERE n.user_id = e.user_id AND n.period_end = e.current_period_end) AS notices
       FROM plus_entitlements e JOIN plus_users u ON u.id = e.user_id
      ORDER BY e.current_period_end`
  ).all();
  const now = Date.now();
  const rows = results.map((r) => {
    const notices = Object.fromEntries(String(r.notices || "").split("|").filter(Boolean).map((x) => {
      const [kind, sent_at, late] = x.split("@"); return [kind, { sent_at, late: late === "1" }];
    }));
    const left = daysUntil(r.current_period_end, now);
    const eligible = noticeEligible(r, env);
    const due = eligible ? noticeDue(left, new Set(Object.keys(notices))) : null;
    const notice_state = !eligible ? "n/a" : notices.annual_notice ? "sent" : due ? (due.late ? "late" : "due") : left > NOTICE_WINDOW.to ? "scheduled" : "n/a";
    const notice_on = r.current_period_end ? new Date(parseDbTime(r.current_period_end) - NOTICE_WINDOW.sendAt * DAY_MS).toISOString() : null;
    return { ...r, notices, days_left: left, notice_state, notice_on };
  });
  // Household size and sharing flags next to each payer (flags only: the owner decides).
  const hhOn = householdsOn(PLUS_PUBLIC ? "live" : "off", env);
  const { households, households_note } = hhOn ? await loadHouseholdAdmin(env) : { households: null };
  if (households) for (const r of rows) r.household = households[r.user_id] || { size: 1, max: 3, invited: 0, year_people: 0, swaps_used: 0, signins_30d: 0, signed_out_30d: 0, flags: [] };
  const summary = summarizeMemberships(rows, now);
  if (households) summary.households_flagged = rows.filter((r) => r.household?.flags.length).length;
  return pj({
    summary,
    households_on: hhOn, households_note: households_note || null,
    setup: plusSetupCheck(env),
    window: NOTICE_WINDOW, reminder_days: REMINDER_DAYS,
    upcoming: rows.filter((r) => r.days_left >= -7 && r.days_left <= days),
    total: rows.length
  });
}

// ---------- Responses ----------
function pj(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
}
function htmlEsc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function page(title, body, status = 200, headers = {}) {
  // Small standalone pages (magic-link confirm, test checkout, test billing).
  // Not public/index.html, so plain colors are fine here; they echo the app's.
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${htmlEsc(title)}</title><style>
body{margin:0;font-family:system-ui,-apple-system,"DM Sans",sans-serif;background:#F4F5F0;color:#1E2622;}
main{max-width:420px;margin:0 auto;padding:28px 20px;}
h1{font-family:Georgia,"Playfair Display",serif;font-size:24px;margin:0 0 8px;}
p{line-height:1.5;color:#5B6560;margin:0 0 14px;}
.card{background:#ECEEE8;border:1px solid #D7DBD3;border-radius:14px;padding:16px;margin:16px 0;}
.row{display:flex;justify-content:space-between;margin:6px 0;color:#1E2622;}
.test{display:block;font-size:12px;color:#5B6560;margin-bottom:10px;}
button,.btn{display:block;width:100%;box-sizing:border-box;min-height:48px;margin:10px 0;border-radius:100px;border:1px solid #46707E;background:#46707E;color:#fff;font-size:16px;font-weight:600;cursor:pointer;text-align:center;text-decoration:none;line-height:46px;}
button.alt,.btn.alt{background:transparent;color:#46707E;}
.err{color:#B2555A;font-weight:600;}
</style></head><body><main>${body}</main></body></html>`, {
    status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", ...headers }
  });
}
function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", ...headers } });
}

// ---------- Sessions ----------
// One indexed lookup (primary key) per request that carries the cookie;
// visitors without the cookie cost no reads.
// Household members (src/plus-household.js) get Plus from the payer's membership.
// Only joined while households are on, so live pages read nothing new until then.
const HH_COLS = `, hm.id AS h_row_id, hm.owner_user_id AS h_owner_id, ho.email AS h_owner_email,
            he.status AS h_status, he.source AS h_source, he.current_period_end AS h_period_end`;
const hhJoins = (col) => `
       LEFT JOIN plus_household_members hm ON hm.member_user_id = ${col} AND hm.removed_at IS NULL AND hm.joined_at IS NOT NULL
       LEFT JOIN plus_entitlements he ON he.user_id = hm.owner_user_id
       LEFT JOIN plus_users ho ON ho.id = hm.owner_user_id`;

// mode: pass it wherever access matters, so a household member counts as one.
export async function getPlusSession(request, env, mode = null) {
  const token = readCookie(request, PLUS_COOKIE);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const hh = householdsOn(mode, env);
  const row = await env.DB.prepare(
    `SELECT s.token_hash, s.user_id, s.renewed_at, u.email, u.stripe_customer_id,
            e.status, e.source, e.current_period_end, e.cancel_at_period_end, e.stripe_subscription_id${hh ? HH_COLS : ""}
       FROM plus_sessions s JOIN plus_users u ON u.id = s.user_id
       LEFT JOIN plus_entitlements e ON e.user_id = s.user_id${hh ? hhJoins("s.user_id") : ""}
      WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  ).bind(hash).first();
  if (!row) return null;
  let setCookie = null;
  if (!row.renewed_at || parseDbTime(row.renewed_at) < Date.now() - SESSION_RENEW_DAYS * DAY_MS) {
    await env.DB.prepare(
      `UPDATE plus_sessions SET renewed_at = datetime('now'), expires_at = datetime('now', ?) WHERE token_hash = ?`
    ).bind(`+${SESSION_DAYS} days`, hash).run();
    setCookie = sessionCookie(token);
  }
  return { ...row, token, setCookie };
}

// With households on, each person keeps at most DEVICES_PER_PERSON sign-ins: the
// new one stays and the oldest go. Every new sign-in is logged (plus_signins) for
// the admin churn flag.
async function createSession(env, userId, request, mode = null) {
  const token = randomToken();
  await env.DB.prepare(
    `INSERT INTO plus_sessions (token_hash, user_id, created_at, renewed_at, expires_at, user_agent)
     VALUES (?, ?, datetime('now'), datetime('now'), datetime('now', ?), ?)`
  ).bind(await sha256Hex(token), userId, `+${SESSION_DAYS} days`, (request.headers.get("User-Agent") || "").slice(0, 200)).run();
  if (householdsOn(mode, env)) {
    const out = await env.DB.prepare(
      `DELETE FROM plus_sessions WHERE user_id = ?1 AND token_hash NOT IN
         (SELECT token_hash FROM plus_sessions WHERE user_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2)`
    ).bind(userId, DEVICES_PER_PERSON).run();
    await env.DB.prepare(`INSERT INTO plus_signins (user_id, created_at, signed_out_devices) VALUES (?, datetime('now'), ?)`)
      .bind(userId, out.meta?.changes || 0).run();
    await env.DB.prepare(`DELETE FROM plus_signins WHERE user_id = ? AND created_at < datetime('now','-90 days')`).bind(userId).run();
  }
  return sessionCookie(token);
}

// A signed-in person's own membership plus, with households on, the payer's
// membership of the household they're in. Same shape as getPlusSession.
async function loadUserState(env, userId, mode) {
  const hh = householdsOn(mode, env);
  return env.DB.prepare(
    `SELECT u.id AS user_id, u.email, u.stripe_customer_id, e.status, e.source, e.current_period_end, e.cancel_at_period_end${hh ? HH_COLS : ""}
       FROM plus_users u LEFT JOIN plus_entitlements e ON e.user_id = u.id${hh ? hhJoins("u.id") : ""}
      WHERE u.id = ?`
  ).bind(userId).first();
}

// "own" (this person pays, or a preview member), "household" (the payer of their
// household does) or null. Use this, not entitlementActive, to decide access.
export function plusAccess(sess, { mode, env = {}, nowMs = Date.now() } = {}) {
  if (entitlementActive(sess, { mode, tester: isTester(env, sess?.email), nowMs })) return "own";
  if (!sess?.h_owner_id || !householdsOn(mode, env)) return null;
  const payer = { status: sess.h_status, source: sess.h_source, current_period_end: sess.h_period_end };
  return entitlementActive(payer, { mode, tester: isTester(env, sess.h_owner_email), nowMs }) ? "household" : null;
}

async function upsertUser(env, email) {
  await env.DB.prepare(`INSERT INTO plus_users (email, created_at) VALUES (?, datetime('now')) ON CONFLICT(email) DO NOTHING`).bind(email).run();
  return env.DB.prepare(`SELECT id, email, stripe_customer_id FROM plus_users WHERE email = ?`).bind(email).first();
}

// A preview must never charge a real card, even with the live key in place.
function testKey(env) { return /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY || ""); }

function mePayload(mode, sess, env) {
  const tester = isTester(env, sess?.email);
  const access = plusAccess(sess, { mode, env });
  const shared = access === "household";
  const plus = !!access;
  const rollout = plusRollout(env, mode);
  const checkout = isPreview(mode) || tester ? (testKey(env) ? "mock_or_stripe" : "mock") : rollout.stage !== "off" ? "stripe" : "unavailable";
  return {
    mode, gate: gateOn(mode), price: PLUS_PRICE_LABEL, free_days: PLUS_FREE_DAYS,
    signed_in: !!sess || mode === "preview-plus",
    email: sess?.email || null,
    plus,
    status: mode === "preview-plus" ? "active" : shared ? "active" : sess?.status || null,
    renews: mode === "preview-plus" || shared ? null : sess?.current_period_end || null,
    auto_renew: mode === "preview-plus" ? true : !sess?.cancel_at_period_end,
    terms: RENEWAL_TERMS,
    source: shared ? "household" : sess?.source || null,
    // Households: "owner" pays and manages it, "member" gets Plus from shared_by.
    households: householdsOn(mode, env),
    household_role: !householdsOn(mode, env) ? null : shared ? "member" : access === "own" && mode !== "preview-plus" ? "owner" : null,
    shared_by: shared ? sess.h_owner_email : null,
    checkout,
    rollout
  };
}

// ---------- Handlers ----------
export async function handlePlusMe(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode)) return pj({ mode, gate: false });
  let sess = mode === "preview-plus" ? null : await getPlusSession(request, env, mode);
  // Back from Stripe: ask Stripe directly instead of waiting for the webhook.
  const cs = url.searchParams.get("checkout");
  let confirm;
  if (cs && /^cs_[A-Za-z0-9_]+$/.test(cs)) {
    const claim = sess ? null : readCookie(request, CLAIM_COOKIE);
    confirm = !sess && !claim ? "signed_out" : "pending";
    if (claim && env.STRIPE_SECRET_KEY) {
      try {
        const r = await claimCheckout(env, cs, claim, request, mode);
        if (r.cookie) {
          const res = pj({ ...mePayload(mode, await loadUserState(env, r.user.id, mode), env), confirm: "ok" }, 200, { "Set-Cookie": r.cookie });
          res.headers.append("Set-Cookie", claimCookie("", 0));
          return res;
        }
        confirm = r.state;
      } catch (err) { console.error("[plus] checkout claim failed", err); }
    }
    if (sess && entitlementActive(sess, { mode, tester: isTester(env, sess.email) })) confirm = "ok";
    else if (sess && env.STRIPE_SECRET_KEY) {
      try {
        if (await confirmCheckout(env, cs, sess.user_id)) { confirm = "ok"; sess = await getPlusSession(request, env, mode); }
      } catch (err) { console.error("[plus] checkout confirm failed", err); }
    }
  }
  return pj({ ...mePayload(mode, sess, env), ...(confirm ? { confirm } : {}) }, 200, sess?.setCookie ? { "Set-Cookie": sess.setCookie } : {});
}

// Email code + sign-in link. Rate-limited per address (indexed on email).
export async function handlePlusLogin(request, env, url, sendEmail) {
  const mode = plusMode(url);
  if (!gateOn(mode)) return pj({ error: "Not available" }, 404);
  const body = await request.json().catch(() => ({}));
  const email = normalizeEmail(body.email);
  if (!email) return pj({ error: "Enter a valid email address." }, 400);
  const recent = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM plus_login_codes WHERE email = ? AND created_at > datetime('now','-1 hour')`
  ).bind(email).first();
  if ((recent?.n || 0) >= CODES_PER_HOUR) return pj({ error: "Too many codes requested. Try again in an hour." }, 429);
  // Per connection and site-wide, or one script could email codes to strangers.
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const ipHash = ip ? await sha256Hex(`${new Date().toISOString().slice(0, 10)}:${ip}`) : null;
  const load = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM plus_login_codes WHERE ip_hash = ? AND created_at > datetime('now','-1 hour')) AS ip,
            (SELECT COUNT(*) FROM plus_login_codes WHERE created_at > datetime('now','-1 hour')) AS total`
  ).bind(ipHash).first();
  if ((load?.ip || 0) >= CODES_PER_HOUR_IP || (load?.total || 0) >= CODES_PER_HOUR_TOTAL) {
    return pj({ error: "Too many codes requested. Try again in an hour." }, 429);
  }
  await env.DB.prepare(`DELETE FROM plus_login_codes WHERE created_at < datetime('now','-2 days')`).run();
  const code = randomCode();
  const magic = randomToken(24);
  await env.DB.prepare(
    `INSERT INTO plus_login_codes (email, code_hash, magic_hash, created_at, expires_at, attempts, ip_hash)
     VALUES (?, ?, ?, datetime('now'), datetime('now', ?), 0, ?)`
  ).bind(email, await sha256Hex(email + ":" + code), await sha256Hex(magic), `+${CODE_TTL_MIN} minutes`, ipHash).run();
  const link = `${url.origin}/plus/magic?${returnQS(mode)}t=${encodeURIComponent(magic)}`;
  const text = `Your Playroute sign-in code is ${code}\n\nOr open this link on the device you want to use:\n${link}\n\nThe code expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, ignore this email.`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:0 auto;padding:16px;color:#1E2622">
<p style="font-size:15px">Your Playroute sign-in code:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0 16px">${code}</p>
<p style="font-size:15px">Or <a href="${htmlEsc(link)}" style="color:#46707E;font-weight:600">sign in with one tap</a> on the device you want to use.</p>
<p style="font-size:13px;color:#5B6560">The code expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
  try { await sendEmail(env, email, html, text, `${code} is your Playroute sign-in code`); }
  catch (err) {
    console.error("[plus] sign-in email failed", err);
    return pj({ error: "We couldn't send that email. Check the address and try again." }, 502);
  }
  return pj({ ok: true, email });
}

async function consumeLogin(env, row, mode = null) {
  await env.DB.prepare(`UPDATE plus_login_codes SET used_at = datetime('now') WHERE id = ?`).bind(row.id).run();
  const user = await upsertUser(env, row.email);
  // Signing in with a code or link proves the address, so an open invite to it
  // joins too (same as pressing Join in the invite email).
  if (householdsOn(mode, env)) {
    const inv = await env.DB.prepare(
      `SELECT id, owner_user_id, email, invite_expires_at FROM plus_household_members
        WHERE email = ? AND joined_at IS NULL AND removed_at IS NULL AND invite_expires_at > datetime('now') ORDER BY id DESC LIMIT 1`
    ).bind(user.email).first();
    if (inv) {
      try { await joinHousehold(env, user, inv, mode); }
      catch (err) { console.error("[plus] household join on sign-in failed", err); }
    }
  }
  return user;
}

export async function handlePlusVerify(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode)) return pj({ error: "Not available" }, 404);
  const body = await request.json().catch(() => ({}));
  const email = normalizeEmail(body.email);
  const code = String(body.code || "").replace(/\D/g, "");
  if (!email || code.length !== 6) return pj({ error: "Enter the 6-digit code from the email." }, 400);
  const row = await env.DB.prepare(
    `SELECT id, email, code_hash, attempts FROM plus_login_codes
      WHERE email = ? AND used_at IS NULL AND expires_at > datetime('now') ORDER BY id DESC LIMIT 1`
  ).bind(email).first();
  if (!row) return pj({ error: "That code has expired. Send a new one." }, 400);
  if (row.attempts >= CODE_MAX_ATTEMPTS) return pj({ error: "Too many tries. Send a new code." }, 429);
  if (row.code_hash !== await sha256Hex(email + ":" + code)) {
    await env.DB.prepare(`UPDATE plus_login_codes SET attempts = attempts + 1 WHERE id = ?`).bind(row.id).run();
    return pj({ error: "That code doesn't match. Check the latest email." }, 400);
  }
  const user = await consumeLogin(env, row, mode);
  const cookie = await createSession(env, user.id, request, mode);
  return pj(mePayload(mode, await loadUserState(env, user.id, mode), env), 200, { "Set-Cookie": cookie });
}

// GET shows a button, POST signs in: email link scanners follow GETs and
// would otherwise use up the link before the parent taps it.
export async function handlePlusMagic(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode)) return page("Not available", `<h1>Not available</h1>`, 404);
  const t = url.searchParams.get("t") || "";
  if (request.method === "GET") {
    return page("Sign in to Playroute", `<h1>Sign in to Playroute</h1><p>Tap below to finish signing in on this device.</p>
<form method="post"><button type="submit">Sign in</button></form>`);
  }
  const row = await env.DB.prepare(
    `SELECT id, email FROM plus_login_codes WHERE magic_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`
  ).bind(await sha256Hex(t)).first();
  if (!row) {
    return page("Link expired", `<h1>That link has expired</h1><p>Sign-in links work once, for ${CODE_TTL_MIN} minutes. Request a new one from Playroute.</p>
<a class="btn" href="/?${returnQS(mode)}plus=signin">Back to Playroute</a>`, 400);
  }
  const user = await consumeLogin(env, row, mode);
  const cookie = await createSession(env, user.id, request, mode);
  return redirect(`/?${returnQS(mode)}plus=signed-in`, { "Set-Cookie": cookie });
}

export async function handlePlusLogout(request, env, url) {
  const token = readCookie(request, PLUS_COOKIE);
  if (token) await env.DB.prepare(`DELETE FROM plus_sessions WHERE token_hash = ?`).bind(await sha256Hex(token)).run();
  return pj({ ok: true, mode: plusMode(url) }, 200, { "Set-Cookie": clearSessionCookie() });
}

function mockAllowed(mode, env, sess) {
  return isPreview(mode) || isTester(env, sess?.email);
}

async function stripeApi(env, path, params, { method = "POST", idempotencyKey, version } = {}) {
  const form = stripeForm(params || {});
  const qs = method === "GET" && [...form].length ? `?${form}` : "";
  const res = await fetch(`https://api.stripe.com/v1/${path}${qs}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(version ? { "Stripe-Version": version } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
    },
    ...(method === "POST" ? { body: form } : {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Stripe ${path.split("/")[0]}: ${data?.error?.message || res.status}`);
    err.code = data?.error?.code || null;
    throw err;
  }
  return data;
}

const LIVE_STATUSES = ["active", "trialing", "past_due"];

// Write what Stripe says about one subscription. `fresh` = just read from
// Stripe, so it always wins; a webhook's own copy only applies in order.
async function applySubscription(env, userId, fields, source, created, fresh) {
  const cur = await env.DB.prepare(`SELECT status, source, stripe_subscription_id, current_period_end FROM plus_entitlements WHERE user_id = ?`).bind(userId).first();
  const inUse = entitlementActive(cur, { mode: "live", tester: true }); // status and dates: a stale row can't block a new purchase
  // A second subscription must not switch off, or replace, the one in use.
  if (cur?.source === source && cur.stripe_subscription_id && fields.stripe_subscription_id
      && cur.stripe_subscription_id !== fields.stripe_subscription_id && inUse) {
    if (LIVE_STATUSES.includes(fields.status)) console.error(`[plus] user ${userId} has two live subscriptions: ${cur.stripe_subscription_id} and ${fields.stripe_subscription_id}`);
    return;
  }
  // A test-mode purchase never replaces a real membership.
  if (cur?.source === "stripe" && source !== "stripe" && inUse) return;
  await env.DB.prepare(
    `INSERT INTO plus_entitlements (user_id, status, source, current_period_end, stripe_subscription_id, stripe_event_created, cancel_at_period_end, renewal_amount_cents, updated_at)
     VALUES (?1, ?2, ?3, COALESCE(?4, datetime('now','+366 days')), ?5, ?6, COALESCE(?7, 0), ?8, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET status = excluded.status, source = excluded.source,
       current_period_end = COALESCE(?4, plus_entitlements.current_period_end),
       stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, plus_entitlements.stripe_subscription_id),
       cancel_at_period_end = COALESCE(?7, plus_entitlements.cancel_at_period_end),
       renewal_amount_cents = COALESCE(excluded.renewal_amount_cents, plus_entitlements.renewal_amount_cents),
       stripe_event_created = MAX(COALESCE(plus_entitlements.stripe_event_created, 0), excluded.stripe_event_created), updated_at = excluded.updated_at
     WHERE ?9 = 1 OR COALESCE(plus_entitlements.stripe_event_created, 0) <= excluded.stripe_event_created`
  ).bind(userId, fields.status, source, fields.current_period_end ?? null, fields.stripe_subscription_id ?? null, created || 0,
    fields.cancel_at_period_end ?? null, fields.renewal_amount_cents ?? null, fresh ? 1 : 0).run();
}

async function readSubscription(env, id) {
  return subscriptionFields(await stripeApi(env, `subscriptions/${encodeURIComponent(id)}`, null, { method: "GET" }));
}

// The success page's own check: did this person's checkout go through?
async function confirmCheckout(env, id, userId) {
  const cs = await stripeApi(env, `checkout/sessions/${encodeURIComponent(id)}`, null, { method: "GET" });
  if (String(cs.client_reference_id) !== String(userId)) return false;
  if (cs.status !== "complete" || cs.payment_status === "unpaid" || !cs.subscription) return false;
  const fields = await readSubscription(env, typeof cs.subscription === "string" ? cs.subscription : cs.subscription.id);
  if (!LIVE_STATUSES.includes(fields.status)) return false;
  if (fields.customer) await env.DB.prepare(`UPDATE plus_users SET stripe_customer_id = ? WHERE id = ?`).bind(fields.customer, userId).run();
  await applySubscription(env, userId, fields, cs.livemode ? "stripe" : "stripe_test", 0, true);
  return true;
}

// A full refund ends the membership: cancel at Stripe now, so it can't renew.
// The Stripe account is shared with Ko-fi, so this acts only on subscriptions
// Playroute made (metadata.user_id), and only when the refunded payment is the
// one paying for the current year. Partial refunds change nothing.
const INVOICE_API = "2025-03-31.basil"; // charge -> invoice link moved here; pinned so an account upgrade can't break it
async function endRefundedMembership(env, charge, source) {
  if (!charge.refunded) return { ignored: "partial refund" };
  const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (!pi) return { ignored: "not a Plus payment" };
  const get = (path, params) => stripeApi(env, path, params, { method: "GET", version: INVOICE_API });
  const link = (await get("invoice_payments", { payment: { type: "payment_intent", payment_intent: pi }, limit: 1 })).data?.[0];
  const invoiceId = typeof link?.invoice === "string" ? link.invoice : link?.invoice?.id;
  if (!invoiceId) return { ignored: "not a Plus payment" };
  const invoice = await get(`invoices/${encodeURIComponent(invoiceId)}`);
  const s = invoice.parent?.subscription_details?.subscription;
  const subId = typeof s === "string" ? s : s?.id;
  if (!subId) return { ignored: "not a Plus payment" };
  let sub = await get(`subscriptions/${encodeURIComponent(subId)}`);
  const userId = Number(sub.metadata?.user_id) || null;
  const known = userId && await env.DB.prepare(`SELECT id FROM plus_users WHERE id = ?`).bind(userId).first();
  if (!known) return { ignored: "not a Plus payment" };
  const latest = typeof sub.latest_invoice === "string" ? sub.latest_invoice : sub.latest_invoice?.id;
  if (latest !== invoiceId) return { ignored: "refund of an earlier year" };
  // Lets the owner's email say "refunded", not just "ended" (src/plus-owner-alerts.js).
  // Saved before the cancel, whose own webhook can arrive first.
  await env.DB.prepare(
    `INSERT INTO plus_stripe_events (id, type, created, received_at) VALUES (?, 'owner_alert', 0, datetime('now')) ON CONFLICT(id) DO NOTHING`
  ).bind(`owner:refund-marker:${subId}`).run();
  if (!["canceled", "incomplete_expired"].includes(sub.status)) {
    sub = await stripeApi(env, `subscriptions/${encodeURIComponent(subId)}`, null, { method: "DELETE" });
  }
  await applySubscription(env, userId, { ...subscriptionFields(sub), status: "canceled" }, source, 0, true);
  return { refunded: true };
}

// One Stripe customer per member. An id saved under the other mode's key (test
// vs live) doesn't exist for this one, so it's replaced.
async function ensureCustomer(env, sess) {
  if (sess.stripe_customer_id) {
    try {
      const c = await stripeApi(env, `customers/${encodeURIComponent(sess.stripe_customer_id)}`, null, { method: "GET" });
      if (!c.deleted) return c.id;
    } catch (err) { if (err.code !== "resource_missing") throw err; }
  }
  const c = await stripeApi(env, "customers", { email: sess.email, metadata: { user_id: String(sess.user_id) } },
    { idempotencyKey: `plus-customer-${sess.user_id}-${sess.stripe_customer_id || "new"}` });
  await env.DB.prepare(`UPDATE plus_users SET stripe_customer_id = ? WHERE id = ?`).bind(c.id, sess.user_id).run();
  return c.id;
}

// ---------- Pay first ----------
// A new member types an email, pays, and comes back signed in, with no code.
// That email is unverified, so it can never open an account that already has
// billing or a membership: those get a code instead (needs: "code"). What proves
// "I'm the one who paid" is a random claim in an HttpOnly cookie; Stripe only
// ever sees its hash (client_reference_id "claim_<hash>").
export const CLAIM_COOKIE = "pr_claim";
const CLAIM_PREFIX = "claim_";
function claimCookie(v, maxAge = 86400) { return `${CLAIM_COOKIE}=${encodeURIComponent(v)}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=Lax`; }
const isClaim = (cs) => String(cs?.client_reference_id || "").startsWith(CLAIM_PREFIX);

async function payFirst(request, env, url, mode, body, sendEmail) {
  const email = normalizeEmail(body.email);
  if (!email) return pj({ error: "Enter a valid email address." }, 400);
  if (!isPreview(mode) && plusRollout(env, mode).stage === "off") return pj({ error: "Plus sign-ups are paused right now. You haven't been charged." }, 503);
  const known = await env.DB.prepare(
    `SELECT u.id, u.stripe_customer_id, e.status FROM plus_users u LEFT JOIN plus_entitlements e ON e.user_id = u.id WHERE u.email = ?`
  ).bind(email).first();
  const realStripe = isPreview(mode) ? testKey(env) && body.kind === "stripe" : true;
  // Invited to (or already in) a household: they don't pay, they sign in.
  const inHousehold = householdsOn(mode, env) && !!(await env.DB.prepare(
    `SELECT 1 AS x FROM plus_household_members WHERE email = ? AND removed_at IS NULL
        AND (joined_at IS NOT NULL OR invite_expires_at > datetime('now')) LIMIT 1`
  ).bind(email).first());
  const hasAccount = !!(known?.stripe_customer_id || known?.status) || inHousehold;
  // Test emails can use the free test checkout, so they must prove who they are too.
  if (hasAccount || isTester(env, email) || !realStripe) {
    const r = await handlePlusLogin(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify({ email }) }), env, url, sendEmail);
    return r.ok ? pj({ needs: "code", email, known: hasAccount }) : r;
  }
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) return pj({ error: "Checkout isn't set up yet." }, 503);
  try {
    const qs = returnQS(mode), kind = testKey(env) ? "stripe_test" : "stripe";
    // Same browser, second tab or a second tap: back to the same checkout.
    const [oldToken, oldCs] = String(readCookie(request, CLAIM_COOKIE) || "").split(".");
    if (oldToken && oldCs) {
      const cs = await stripeApi(env, `checkout/sessions/${encodeURIComponent(oldCs)}`, null, { method: "GET" }).catch(() => null);
      if (cs && cs.client_reference_id === CLAIM_PREFIX + await sha256Hex(oldToken)) {
        if (cs.status === "complete") return pj({ url: `/?${qs}plus=welcome&checkout=${cs.id}`, kind });
        if (cs.status === "open" && cs.url && normalizeEmail(cs.customer_email) === email) return pj({ url: cs.url, kind });
        // They changed the email: close the old page so only one can be paid.
        if (cs.status === "open") await stripeApi(env, `checkout/sessions/${encodeURIComponent(cs.id)}/expire`, {});
      }
    }
    const token = randomToken(24);
    const session = await stripeApi(env, "checkout/sessions", {
      mode: "subscription",
      payment_method_types: ["card"],
      line_items: [{ price: env.STRIPE_PRICE_ID, quantity: 1 }],
      success_url: `${url.origin}/?${qs}plus=welcome&checkout={CHECKOUT_SESSION_ID}`,
      cancel_url: `${url.origin}/?${qs}plus=canceled`,
      client_reference_id: CLAIM_PREFIX + await sha256Hex(token),
      customer_email: email,
      allow_promotion_codes: "true"
    });
    return pj({ url: session.url, kind }, 200, { "Set-Cookie": claimCookie(`${token}.${session.id}`) });
  } catch (err) {
    console.error("[plus] pay-first checkout failed", err);
    return pj({ error: "Checkout didn't open. You haven't been charged. Try again in a minute." }, 502);
  }
}

// Attach a paid pay-first checkout to an account. Runs from the success page or
// the webhook, whichever is first, and is safe to run twice.
async function adoptCheckout(env, cs, created = 0) {
  if (!isClaim(cs) || cs.payment_status === "unpaid" || !cs.subscription) return { state: "pending" };
  const email = normalizeEmail(cs.customer_details?.email || cs.customer_email);
  if (!email) return { state: "pending" };
  const customer = typeof cs.customer === "string" ? cs.customer : cs.customer?.id;
  const subId = typeof cs.subscription === "string" ? cs.subscription : cs.subscription.id;
  const user = await upsertUser(env, email);
  const tag = { metadata: { user_id: String(user.id) } }; // how later webhooks, renewals and refunds find the member
  if (user.stripe_customer_id !== customer) {
    const cur = await env.DB.prepare(`SELECT status, source, current_period_end FROM plus_entitlements WHERE user_id = ?`).bind(user.id).first();
    if (user.stripe_customer_id || entitlementActive(cur, { mode: "live", tester: true })) {
      // Someone joined with this address on another device in the meantime.
      console.error(`[plus] second payment for user ${user.id}: ${subId}`);
      await stripeApi(env, `subscriptions/${encodeURIComponent(subId)}`, tag);
      await env.DB.prepare(
        `INSERT INTO plus_feedback (created_at, message, source) SELECT datetime('now'), ?1, 'alert'
          WHERE NOT EXISTS (SELECT 1 FROM plus_feedback WHERE source = 'alert' AND message = ?1)`
      ).bind(`A member paid twice. Refund this one in full in Stripe: ${subId}`).run();
      return { state: "exists" };
    }
    // First time this address has paid: end any sign-ins made before it.
    await env.DB.prepare(`DELETE FROM plus_sessions WHERE user_id = ?`).bind(user.id).run();
    await env.DB.prepare(`UPDATE plus_users SET stripe_customer_id = ? WHERE id = ?`).bind(customer, user.id).run();
  }
  const fields = subscriptionFields(await stripeApi(env, `subscriptions/${encodeURIComponent(subId)}`, tag));
  const source = cs.livemode ? "stripe" : "stripe_test";
  await applySubscription(env, user.id, fields, source, created, true);
  try { await subscribeMemberToNewsletter(env, user.id, source); }
  catch (err) { console.error("[plus] newsletter add failed", err); }
  return { state: LIVE_STATUSES.includes(fields.status) ? "ok" : "pending", user: { ...user, stripe_customer_id: customer } };
}

async function claimCheckout(env, id, cookie, request, mode = null) {
  const token = cookie.split(".")[0];
  const cs = await stripeApi(env, `checkout/sessions/${encodeURIComponent(id)}`, null, { method: "GET" });
  if (!token || cs.client_reference_id !== CLAIM_PREFIX + await sha256Hex(token)) return { state: "signed_out" };
  if (cs.status !== "complete") return { state: "pending" };
  const r = await adoptCheckout(env, cs);
  if (r.state !== "ok") return r;
  return { ...r, cookie: await createSession(env, r.user.id, request, mode) };
}

export async function handlePlusCheckout(request, env, url, sendEmail) {
  const mode = plusMode(url);
  if (!gateOn(mode) || mode === "preview-plus") return pj({ error: "Not available" }, 404);
  const sess = await getPlusSession(request, env, mode);
  if (!sess) return payFirst(request, env, url, mode, await request.json().catch(() => ({})), sendEmail);
  if (plusAccess(sess, { mode, env })) return pj({ url: `/?${returnQS(mode)}plus=already` });
  const body = await request.json().catch(() => ({}));
  const useMock = mockAllowed(mode, env, sess) && (body.kind !== "stripe" || !testKey(env));
  if (useMock) return pj({ url: `/plus/mock-checkout?${returnQS(mode)}`, kind: "mock" });
  if (!isPreview(mode) && plusRollout(env, mode).stage === "off") return pj({ error: "Plus sign-ups are paused right now. You haven't been charged." }, 503);
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) return pj({ error: "Checkout isn't set up yet." }, 503);
  try { return pj(await openCheckout(env, url, mode, sess)); }
  catch (err) {
    console.error("[plus] checkout failed", err);
    return pj({ error: "Checkout didn't open. You haven't been charged. Try again in a minute." }, 502);
  }
}

async function openCheckout(env, url, mode, sess) {
  const qs = returnQS(mode);
  const kind = testKey(env) ? "stripe_test" : "stripe";
  const customer = await ensureCustomer(env, sess);
  // Already paying (another device, or the webhook is still on its way)?
  const subs = await stripeApi(env, "subscriptions", { customer, status: "all", limit: 10 }, { method: "GET" });
  const live = (subs.data || []).find((s) => LIVE_STATUSES.includes(s.status));
  if (live) {
    await applySubscription(env, sess.user_id, subscriptionFields(live), kind, 0, true);
    return { url: `/?${qs}plus=already` };
  }
  // A checkout already open in another tab: reuse it, so only one can be paid.
  const success = `${url.origin}/?${qs}plus=welcome&checkout={CHECKOUT_SESSION_ID}`;
  const open = await stripeApi(env, "checkout/sessions", { customer, status: "open", limit: 5 }, { method: "GET" });
  const reuse = (open.data || []).find((c) => c.url && c.success_url === success);
  if (reuse) return { url: reuse.url, kind };
  const session = await stripeApi(env, "checkout/sessions", {
    mode: "subscription",
    payment_method_types: ["card"], // cards and Apple/Google Pay: paid on the spot, no days-long bank debits
    line_items: [{ price: env.STRIPE_PRICE_ID, quantity: 1 }],
    success_url: success,
    cancel_url: `${url.origin}/?${qs}plus=canceled`,
    client_reference_id: String(sess.user_id),
    customer,
    allow_promotion_codes: "true",
    metadata: { user_id: String(sess.user_id) },
    subscription_data: { metadata: { user_id: String(sess.user_id) } }
  }, { idempotencyKey: `plus-checkout-${customer}-${mode}-${(subs.data || []).length}-${Math.floor(Date.now() / 6e4)}` });
  return { url: session.url, kind };
}

// Plus includes the Sunday email (said at checkout and in /privacy). A new
// member's address joins `subscribers` automatically. ON CONFLICT DO NOTHING:
// an existing subscriber is untouched, and someone who unsubscribed earlier
// stays unsubscribed (never re-activated). Real Stripe members always; test
// and mock purchases only for PLUS_TEST_EMAILS, so preview runs stay out.
export async function subscribeMemberToNewsletter(env, userId, source) {
  const row = await env.DB.prepare(`SELECT email FROM plus_users WHERE id = ?`).bind(userId).first();
  if (!row?.email) return false;
  if (source !== "stripe" && !isTester(env, row.email)) return false;
  const r = await env.DB.prepare(
    `INSERT INTO subscribers (email, active) VALUES (?, 1) ON CONFLICT(email) DO NOTHING`
  ).bind(row.email).run();
  return !!r.meta?.changes;
}

async function grantMock(env, userId, status) {
  await env.DB.prepare(
    `INSERT INTO plus_entitlements (user_id, status, source, current_period_end, updated_at)
     VALUES (?, ?, 'mock', datetime('now','+365 days'), datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET status = excluded.status, source = 'mock',
       current_period_end = CASE WHEN excluded.status = 'active' THEN excluded.current_period_end ELSE plus_entitlements.current_period_end END,
       updated_at = excluded.updated_at`
  ).bind(userId, status).run();
}

// Playroute's own test checkout: walks the same success/cancel/decline paths
// as Stripe Checkout with no card form and no charge.
export async function handleMockCheckout(request, env, url) {
  const mode = plusMode(url);
  const sess = gateOn(mode) ? await getPlusSession(request, env) : null;
  // The test pages never touch a real membership.
  if (!sess || sess.source === "stripe" || !mockAllowed(mode, env, sess)) return page("Not available", `<h1>Not available</h1><p>Sign in from a Plus preview first.</p>`, 404);
  const qs = returnQS(mode);
  let note = "";
  if (request.method === "POST") {
    const form = await request.formData();
    const action = form.get("action");
    if (action === "pay") {
      await grantMock(env, sess.user_id, "active");
      await subscribeMemberToNewsletter(env, sess.user_id, "mock");
      return redirect(`/?${qs}plus=welcome`);
    }
    if (action === "cancel") return redirect(`/?${qs}plus=canceled`);
    note = `<p class="err" role="alert">Your card was declined. (Simulated. Nothing was charged.)</p>`;
  }
  return page("Test checkout", `<span class="test">Test checkout · no charge</span>
<h1>Playroute Plus</h1><p>This page stands in for Stripe Checkout while Plus is in preview. No card is collected.</p>
<div class="card"><div class="row"><span>Plus, billed yearly</span><b>${PLUS_PRICE_LABEL}</b></div><div class="row"><span>Account</span><span>${htmlEsc(sess.email)}</span></div></div>
<p>${RENEWAL_TERMS}</p>
${note}<form method="post">
<button name="action" value="pay">Complete test purchase</button>
<button class="alt" name="action" value="decline">Simulate a declined card</button>
<button class="alt" name="action" value="cancel">Cancel and go back</button></form>`);
}

export async function handlePlusPortal(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode) || mode === "preview-plus") return pj({ error: "Not available" }, 404);
  const sess = await getPlusSession(request, env, mode);
  if (!sess) return pj({ error: "Sign in first." }, 401);
  if (plusAccess(sess, { mode, env }) === "household") return pj({ error: `Billing is managed by ${sess.h_owner_email}, who pays for your household.` }, 403);
  if (sess.source === "mock" || !sess.source) return pj({ url: `/plus/mock-billing?${returnQS(mode)}` });
  try {
    const portal = await stripeApi(env, "billing_portal/sessions", {
      customer: sess.stripe_customer_id, return_url: `${url.origin}/?${returnQS(mode)}plus=account`
    });
    return pj({ url: portal.url });
  } catch (err) {
    console.error("[plus] billing portal failed", err);
    return pj({ error: "Billing didn't open. Try again in a minute." }, 502);
  }
}

export async function handleMockBilling(request, env, url) {
  const mode = plusMode(url);
  const sess = gateOn(mode) ? await getPlusSession(request, env) : null;
  // The test pages never touch a real membership.
  if (!sess || sess.source === "stripe" || !mockAllowed(mode, env, sess)) return page("Not available", `<h1>Not available</h1>`, 404);
  const qs = returnQS(mode);
  if (request.method === "POST") {
    const action = (await request.formData()).get("action");
    if (action === "autorenew_off") await setAutoRenew(env, sess.user_id, false, sess);
    if (action === "autorenew_on") await setAutoRenew(env, sess.user_id, true, sess);
    if (action === "end_now") await grantMock(env, sess.user_id, "canceled");
    if (action === "restart") { await grantMock(env, sess.user_id, "active"); await setAutoRenew(env, sess.user_id, true, sess); }
    return redirect(`/?${qs}plus=account`);
  }
  const active = sess.status === "active";
  const renewOn = active && !sess.cancel_at_period_end;
  return page("Test billing", `<span class="test">Test billing · no charge</span>
<h1>Your membership</h1><div class="card"><div class="row"><span>Status</span><b>${active ? "Active" : htmlEsc(sess.status || "None")}</b></div>
<div class="row"><span>${renewOn ? "Renews" : "Ends"}</span><span>${sess.current_period_end ? htmlEsc(fmtLongDate(sess.current_period_end)) : "n/a"}</span></div>
<div class="row"><span>Auto-renewal</span><span>${renewOn ? "On" : "Off"}</span></div>
<div class="row"><span>Account</span><span>${htmlEsc(sess.email)}</span></div></div>
<form method="post">${!active ? `<button name="action" value="restart">Restart test membership</button>`
  : renewOn ? `<button class="alt" name="action" value="autorenew_off">Turn off auto-renewal</button>`
  : `<button name="action" value="autorenew_on">Turn auto-renewal back on</button>`}
${active ? `<button class="alt" name="action" value="end_now">End test membership now</button>` : ""}</form>
<a class="btn alt" href="/?${qs}plus=account">Back to Playroute</a>`);
}

// Stripe webhook. The event is recorded only AFTER it's applied: if D1 or
// Stripe hiccups we return an error, Stripe retries, and the retry counts.
// Order doesn't matter: we read the subscription's current state from Stripe
// rather than trusting the event's copy (used only when no key matches).
export async function handleStripeWebhook(request, env) {
  const body = await request.text();
  if (!env.STRIPE_WEBHOOK_SECRET) return pj({ error: "STRIPE_WEBHOOK_SECRET isn't set" }, 503);
  if (!await verifyStripeSignature(env.STRIPE_WEBHOOK_SECRET, request.headers.get("Stripe-Signature"), body)) {
    return pj({ error: "bad signature" }, 400);
  }
  const evt = JSON.parse(body);
  if (await env.DB.prepare(`SELECT 1 AS seen FROM plus_stripe_events WHERE id = ?`).bind(evt.id).first()) return pj({ ok: true, duplicate: true });
  let result;
  try { result = await applyStripeEvent(env, evt); }
  catch (err) {
    console.error(`[plus] webhook ${evt.type} ${evt.id} failed, Stripe will retry`, err);
    return pj({ error: "not applied, retry" }, 500);
  }
  await env.DB.prepare(
    `INSERT INTO plus_stripe_events (id, type, created, received_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(id) DO NOTHING`
  ).bind(evt.id, evt.type, evt.created || 0).run();
  return pj({ ok: true, ...result });
}

async function applyStripeEvent(env, evt) {
  const source = evt.livemode ? "stripe" : "stripe_test";
  const obj = evt.data?.object || {};
  const checkoutDone = evt.type === "checkout.session.completed" || evt.type === "checkout.session.async_payment_succeeded";
  const keyMatches = /^(sk|rk)_/.test(env.STRIPE_SECRET_KEY || "") && testKey(env) === !evt.livemode;
  if (evt.type === "charge.refunded" && keyMatches) return endRefundedMembership(env, obj, source);
  if (!checkoutDone && !evt.type.startsWith("customer.subscription.")) return { ignored: evt.type };
  // Not paid yet (a bank debit): access comes with async_payment_succeeded.
  if (checkoutDone && obj.payment_status === "unpaid") return { unpaid: true };
  if (checkoutDone && isClaim(obj)) return keyMatches ? { adopted: (await adoptCheckout(env, obj, evt.created)).state } : { unmatched: true };
  const subId = checkoutDone ? (typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id) : obj.id;
  let fields, fresh = false;
  if (subId && keyMatches) { fields = await readSubscription(env, subId); fresh = true; }
  else if (checkoutDone) fields = { status: "active", current_period_end: null, stripe_subscription_id: subId || null, customer: obj.customer };
  else fields = subscriptionFields(obj);
  if (evt.type === "customer.subscription.deleted") fields.status = "canceled";
  let userId = Number((checkoutDone && obj.client_reference_id) || obj.metadata?.user_id) || null;
  if (!userId && fields.customer) {
    const u = await env.DB.prepare(`SELECT id FROM plus_users WHERE stripe_customer_id = ?`).bind(fields.customer).first();
    userId = u?.id || null;
  }
  if (!userId) return { unmatched: true };
  if (fields.customer) {
    await env.DB.prepare(`UPDATE plus_users SET stripe_customer_id = ? WHERE id = ? AND (stripe_customer_id IS NULL OR ? = 1)`).bind(fields.customer, userId, checkoutDone ? 1 : 0).run();
  }
  await applySubscription(env, userId, fields, source, evt.created, fresh);
  if (checkoutDone) {
    try { await subscribeMemberToNewsletter(env, userId, source); }
    catch (err) { console.error("[plus] newsletter add failed", err); } // never fail the webhook over it
  }
  return {};
}

// ---------- Households (src/plus-household.js) ----------
// The payer invites by email; each person signs in with their own emailed link
// or code. Member access always comes from the payer's membership row.

async function householdRows(env, ownerId) {
  const { results } = await env.DB.prepare(
    `SELECT id, owner_user_id, email, member_user_id, invited_at, invite_expires_at, sent_count, last_sent_at, joined_at, removed_at
       FROM plus_household_members
      WHERE owner_user_id = ? AND (removed_at IS NULL OR joined_at > datetime('now','-366 days'))
      ORDER BY id`
  ).bind(ownerId).all();
  return results;
}

// Join one invite. Safe to run twice. States: ok | own (they pay for their own
// Plus) | elsewhere (already in another household) | payer (the payer's
// membership isn't active) | full | gone (cancelled, used or expired).
async function joinHousehold(env, user, inv, mode) {
  if (!inv || normalizeEmail(inv.email) !== normalizeEmail(user.email) || inv.owner_user_id === user.id) return { state: "gone" };
  if (memberState(inv) === "joined" && inv.member_user_id === user.id) return { state: "ok" };
  if (memberState(inv) !== "invited") return { state: "gone" };
  const me = await loadUserState(env, user.id, mode);
  if (entitlementActive(me, { mode, tester: isTester(env, user.email) })) return { state: "own" };
  if (me?.h_owner_id) return { state: me.h_owner_id === inv.owner_user_id ? "ok" : "elsewhere" };
  const payer = await loadUserState(env, inv.owner_user_id, mode);
  if (!entitlementActive(payer, { mode, tester: isTester(env, payer?.email) })) return { state: "payer" };
  const s = householdSummary(await householdRows(env, inv.owner_user_id));
  if (s.joined.length >= HOUSEHOLD_SEATS) return { state: "full" };
  const r = await env.DB.prepare(
    `UPDATE plus_household_members SET member_user_id = ?, joined_at = datetime('now'), invite_token_hash = NULL
      WHERE id = ? AND joined_at IS NULL AND removed_at IS NULL`
  ).bind(user.id, inv.id).run();
  return { state: r.meta?.changes ? "ok" : "gone" };
}

async function sendInvite(env, url, mode, owner, row, sendEmail) {
  const token = randomToken(24);
  await env.DB.prepare(
    `UPDATE plus_household_members SET invite_token_hash = ?, invite_expires_at = datetime('now', ?), last_sent_at = datetime('now'),
            sent_count = sent_count + ? WHERE id = ?`
  ).bind(await sha256Hex(token), `+${INVITE_DAYS} days`, row.fresh ? 0 : 1, row.id).run();
  const expires = new Date(Date.now() + INVITE_DAYS * DAY_MS).toISOString();
  const mail = inviteEmail({ ownerEmail: owner.email, joinUrl: `${url.origin}/plus/join?${returnQS(mode)}t=${encodeURIComponent(token)}`, expiresAt: expires });
  await sendEmail(env, row.email, mail.html, mail.text, mail.subject);
}

// GET: the signed-in person's household. POST {action}: invite | resend | cancel
// | remove (payer) and leave (member). Private, never cached.
export async function handlePlusHousehold(request, env, url, sendEmail) {
  const mode = plusMode(url);
  if (!householdsOn(mode, env) || mode === "preview-plus") return pj({ error: "Not available" }, 404);
  const sess = await getPlusSession(request, env, mode);
  if (!sess) return pj({ error: "Sign in first." }, 401);
  const access = plusAccess(sess, { mode, env });
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  const headers = sess.setCookie ? { "Set-Cookie": sess.setCookie } : {};
  if (access === "household" || (!access && sess.h_owner_id)) {
    if (body.action === "leave") {
      await env.DB.prepare(`UPDATE plus_household_members SET removed_at = datetime('now'), removed_by = 'member' WHERE id = ? AND removed_at IS NULL`).bind(sess.h_row_id).run();
      return pj({ role: null, left: true }, 200, headers);
    }
    if (request.method === "POST") return pj({ error: "Only the person who pays can change the household." }, 403, headers);
    return pj({ role: "member", owner: sess.h_owner_email, active: access === "household" }, 200, headers);
  }
  if (access !== "own") {
    if (request.method === "POST") return pj({ error: "Join Plus to share it with your household." }, 403, headers);
    return pj({ role: null }, 200, headers);
  }
  const owner = { id: sess.user_id, email: sess.email };
  const view = async (extra = {}) => pj({ ...householdOwnerView(await householdRows(env, owner.id), owner.email), ...extra }, 200, headers);
  if (request.method !== "POST") return view();

  const rows = await householdRows(env, owner.id);
  const row = body.id != null ? rows.find((r) => r.id === Number(body.id)) : null;
  const fail = (error, status = 400, extra = {}) => pj({ error, ...extra }, status, headers);

  if (body.action === "invite") {
    const email = normalizeEmail(body.email);
    if (!email) return fail("Enter a valid email address.");
    if (email === owner.email) return fail("That's your own email. Add someone else in your household.");
    const blocked = inviteBlocked(rows, email);
    if (blocked) return fail(blocked.error, 409, { code: blocked.code, next_change_on: blocked.next_change_on || null });
    const recent = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM plus_household_members WHERE owner_user_id = ? AND invited_at > datetime('now','-1 day')`
    ).bind(owner.id).first();
    if ((recent?.n || 0) >= INVITES_PER_DAY) return fail("That's a lot of invites for one day. Try again tomorrow.", 429);
    // Someone who pays for their own Plus, or is in another household, can't be
    // added. One message for both, so this can't be used to look up strangers.
    const other = await env.DB.prepare(
      `SELECT u.id, e.status, e.source, e.current_period_end,
              (SELECT 1 FROM plus_household_members m WHERE m.member_user_id = u.id AND m.removed_at IS NULL AND m.owner_user_id != ?) AS elsewhere
         FROM plus_users u LEFT JOIN plus_entitlements e ON e.user_id = u.id WHERE u.email = ?`
    ).bind(owner.id, email).first();
    if (other && (other.elsewhere || entitlementActive(other, { mode, tester: isTester(env, email) }))) {
      return fail("That email can't be added to your household. It may already have Plus of its own.", 409, { code: "unavailable" });
    }
    const ins = await env.DB.prepare(
      `INSERT INTO plus_household_members (owner_user_id, email, invited_at, sent_count) VALUES (?, ?, datetime('now'), 1)`
    ).bind(owner.id, email).run();
    const id = Number(ins.meta?.last_row_id) || (await env.DB.prepare(`SELECT MAX(id) AS id FROM plus_household_members WHERE owner_user_id = ?`).bind(owner.id).first()).id;
    try { await sendInvite(env, url, mode, owner, { id, email, fresh: true }, sendEmail); }
    catch (err) {
      console.error("[plus] household invite email failed", err);
      await env.DB.prepare(`DELETE FROM plus_household_members WHERE id = ?`).bind(id).run();
      return fail("We couldn't send that invite. Check the address and try again.", 502);
    }
    return view({ sent: email });
  }
  if (!row) return fail("That person isn't in your household anymore.", 404);
  const state = memberState(row);
  if (body.action === "resend") {
    if (state !== "invited" && state !== "expired") return fail("Only an open invite can be sent again.");
    if (row.last_sent_at && parseDbTime(row.last_sent_at) > Date.now() - RESEND_GAP_MIN * 6e4) return fail("We just sent it. Give it a few minutes, and check spam too.", 429);
    if (row.sent_count >= RESENDS_MAX) return fail("This invite has been sent several times already. Cancel it and check the address.", 429);
    if (state === "expired") {
      const blocked = inviteBlocked(rows, row.email, Date.now(), row.id);
      if (blocked) return fail(blocked.error, 409, { code: blocked.code, next_change_on: blocked.next_change_on || null });
    }
    try { await sendInvite(env, url, mode, owner, row, sendEmail); }
    catch (err) { console.error("[plus] household resend failed", err); return fail("We couldn't send that invite. Try again in a minute.", 502); }
    return view({ sent: row.email });
  }
  if (body.action === "cancel" || body.action === "remove") {
    if (state === "removed") return view();
    if (body.action === "cancel" && state === "joined") return fail("That person already joined. Remove them instead.");
    await env.DB.prepare(
      `UPDATE plus_household_members SET removed_at = datetime('now'), removed_by = 'owner', invite_token_hash = NULL WHERE id = ? AND removed_at IS NULL`
    ).bind(row.id).run();
    return view({ removed: row.email });
  }
  return fail("Unknown action");
}

// The invite email's "Join" link. GET shows a button and POST joins and signs
// in (email scanners open links; the token works once, for INVITE_DAYS).
export async function handlePlusJoin(request, env, url) {
  const mode = plusMode(url);
  if (!householdsOn(mode, env)) return page("Not available", `<h1>Not available</h1>`, 404);
  const qs = returnQS(mode);
  const t = url.searchParams.get("t") || "";
  const inv = t ? await env.DB.prepare(
    `SELECT m.id, m.owner_user_id, m.email, m.member_user_id, m.invite_expires_at, m.joined_at, m.removed_at, o.email AS owner_email
       FROM plus_household_members m JOIN plus_users o ON o.id = m.owner_user_id WHERE m.invite_token_hash = ?`
  ).bind(await sha256Hex(t)).first() : null;
  const expired = () => page("Invite expired", `<h1>This invite has expired</h1><p>Invite links work once, for ${INVITE_DAYS} days. Ask the person who invited you to send a new one from their Playroute account.</p>
<a class="btn alt" href="/?${qs}plus=signin">Sign in to Playroute</a>`, 400);
  if (!inv || memberState(inv) !== "invited") return expired();
  if (request.method !== "POST") {
    return page("Join a Playroute Plus household", `<h1>Join ${htmlEsc(inv.owner_email)}'s household</h1>
<p>${htmlEsc(inv.owner_email)} is sharing Playroute Plus with you. You'll see every upcoming family event, not just today and tomorrow. There's nothing to pay.</p>
<div class="card"><div class="row"><span>Signing in as</span><b>${htmlEsc(inv.email)}</b></div></div>
<form method="post"><button type="submit">Join household</button></form>
<p>You'll stay signed in on this device. Later, sign in on up to ${DEVICES_PER_PERSON} devices with a code sent to this address.</p>`);
  }
  const user = await upsertUser(env, inv.email);
  const r = await joinHousehold(env, user, inv, mode);
  const msg = {
    own: ["You already have Plus", `<p>${htmlEsc(inv.email)} pays for its own Playroute Plus, so there's nothing to join. Sign in to see your events.</p>`],
    elsewhere: ["Already in a household", `<p>${htmlEsc(inv.email)} is already part of another Playroute Plus household. Leave that one from your account first, then ask for a new invite.</p>`],
    payer: ["Not available right now", `<p>${htmlEsc(inv.owner_email)}'s Plus membership isn't active right now, so the household can't be joined.</p>`],
    full: ["This household is full", `<p>${htmlEsc(inv.owner_email)}'s household already has 3 people. Ask them to make room.</p>`]
  }[r.state];
  if (r.state === "gone") return expired();
  // The link proved the address, so it signs in either way.
  const cookie = await createSession(env, user.id, request, mode);
  if (msg) return page(msg[0], `<h1>${msg[0]}</h1>${msg[1]}<a class="btn" href="/?${qs}plus=account">Open Playroute</a>`, 200, { "Set-Cookie": cookie });
  return redirect(`/?${qs}plus=joined`, { "Set-Cookie": cookie });
}

// Admin: household size and flags per payer, keyed by user_id. Null (with the
// reason) if the household tables aren't there yet, so renewals still load.
export async function loadHouseholdAdmin(env) {
  try {
    const { results: rows } = await env.DB.prepare(
      `SELECT id, owner_user_id, email, member_user_id, invited_at, invite_expires_at, joined_at, removed_at
         FROM plus_household_members WHERE removed_at IS NULL OR joined_at > datetime('now','-366 days')`
    ).all();
    const { results: signins } = await env.DB.prepare(
      `SELECT COALESCE(hm.owner_user_id, s.user_id) AS owner, COUNT(*) AS n, SUM(s.signed_out_devices) AS signed_out
         FROM plus_signins s
         LEFT JOIN plus_household_members hm ON hm.member_user_id = s.user_id AND hm.removed_at IS NULL AND hm.joined_at IS NOT NULL
        WHERE s.created_at > datetime('now','-30 days') GROUP BY COALESCE(hm.owner_user_id, s.user_id)`
    ).all();
    return { households: householdAdmin(rows, signins) };
  } catch (err) {
    if (/no such table/i.test(String(err.message))) return { households: null, households_note: "Run migrations/2027-01-02-plus-households.sql to see households." };
    throw err;
  }
}
