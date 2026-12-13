// Playroute Plus: free = the next 7 days, Plus ($20/year) = everything ahead.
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
//
// Secrets (only for real Stripe): STRIPE_SECRET_KEY (sk_test_... to test),
// STRIPE_WEBHOOK_SECRET (whsec_...), STRIPE_PRICE_ID (the $20/year price).
// Optional: PLUS_TEST_EMAILS (comma list allowed to use test checkout after launch).
// Email codes go out through the existing Resend setup (RESEND_API_KEY, DIGEST_FROM).

export const PLUS_PUBLIC = false;
export const PLUS_FREE_DAYS = 7;
export const PLUS_PRICE_LABEL = "$20/year";
export const PLUS_COOKIE = "pr_sess";
export const SESSION_DAYS = 400; // Chrome caps cookie lifetime at 400 days
export const SESSION_RENEW_DAYS = 30; // re-extend at most once a month (one write)
export const CODE_TTL_MIN = 15;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_HOUR = 5;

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
    customer: typeof sub.customer === "string" ? sub.customer : sub.customer?.id
  };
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
.test{display:inline-block;background:#A88B3E;color:#fff;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;border-radius:100px;padding:4px 10px;margin-bottom:12px;}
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
export async function getPlusSession(request, env) {
  const token = readCookie(request, PLUS_COOKIE);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT s.token_hash, s.user_id, s.renewed_at, u.email, u.stripe_customer_id,
            e.status, e.source, e.current_period_end
       FROM plus_sessions s JOIN plus_users u ON u.id = s.user_id
       LEFT JOIN plus_entitlements e ON e.user_id = s.user_id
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

async function createSession(env, userId, request) {
  const token = randomToken();
  await env.DB.prepare(
    `INSERT INTO plus_sessions (token_hash, user_id, created_at, renewed_at, expires_at, user_agent)
     VALUES (?, ?, datetime('now'), datetime('now'), datetime('now', ?), ?)`
  ).bind(await sha256Hex(token), userId, `+${SESSION_DAYS} days`, (request.headers.get("User-Agent") || "").slice(0, 200)).run();
  return sessionCookie(token);
}

async function upsertUser(env, email) {
  await env.DB.prepare(`INSERT INTO plus_users (email, created_at) VALUES (?, datetime('now')) ON CONFLICT(email) DO NOTHING`).bind(email).run();
  return env.DB.prepare(`SELECT id, email, stripe_customer_id FROM plus_users WHERE email = ?`).bind(email).first();
}

function mePayload(mode, sess, env) {
  const tester = isTester(env, sess?.email);
  const plus = entitlementActive(sess, { mode, tester });
  const checkout = isPreview(mode) || tester ? (env.STRIPE_SECRET_KEY ? "mock_or_stripe" : "mock") : env.STRIPE_SECRET_KEY ? "stripe" : "unavailable";
  return {
    mode, gate: gateOn(mode), price: PLUS_PRICE_LABEL, free_days: PLUS_FREE_DAYS,
    signed_in: !!sess || mode === "preview-plus",
    email: sess?.email || null,
    plus,
    status: mode === "preview-plus" ? "active" : sess?.status || null,
    renews: mode === "preview-plus" ? null : sess?.current_period_end || null,
    source: sess?.source || null,
    checkout
  };
}

// ---------- Handlers ----------
export async function handlePlusMe(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode)) return pj({ mode, gate: false });
  const sess = mode === "preview-plus" ? null : await getPlusSession(request, env);
  return pj(mePayload(mode, sess, env), 200, sess?.setCookie ? { "Set-Cookie": sess.setCookie } : {});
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
  const code = randomCode();
  const magic = randomToken(24);
  await env.DB.prepare(
    `INSERT INTO plus_login_codes (email, code_hash, magic_hash, created_at, expires_at, attempts)
     VALUES (?, ?, ?, datetime('now'), datetime('now', ?), 0)`
  ).bind(email, await sha256Hex(email + ":" + code), await sha256Hex(magic), `+${CODE_TTL_MIN} minutes`).run();
  const link = `${url.origin}/plus/magic?${returnQS(mode)}t=${encodeURIComponent(magic)}`;
  const text = `Your Playroute sign-in code is ${code}\n\nOr open this link on the device you want to use:\n${link}\n\nThe code expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, ignore this email.`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:0 auto;padding:16px;color:#1E2622">
<p style="font-size:15px">Your Playroute sign-in code:</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:8px 0 16px">${code}</p>
<p style="font-size:15px">Or <a href="${htmlEsc(link)}" style="color:#46707E;font-weight:600">sign in with one tap</a> on the device you want to use.</p>
<p style="font-size:13px;color:#5B6560">The code expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, you can ignore this email.</p></div>`;
  await sendEmail(env, email, html, text, `${code} is your Playroute sign-in code`);
  return pj({ ok: true, email });
}

async function consumeLogin(env, row) {
  await env.DB.prepare(`UPDATE plus_login_codes SET used_at = datetime('now') WHERE id = ?`).bind(row.id).run();
  return upsertUser(env, row.email);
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
  const user = await consumeLogin(env, row);
  const cookie = await createSession(env, user.id, request);
  const ent = await env.DB.prepare(`SELECT status, source, current_period_end FROM plus_entitlements WHERE user_id = ?`).bind(user.id).first();
  return pj(mePayload(mode, { ...user, ...(ent || {}) }, env), 200, { "Set-Cookie": cookie });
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
  const user = await consumeLogin(env, row);
  const cookie = await createSession(env, user.id, request);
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

async function stripeApi(env, path, params) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: stripeForm(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Stripe ${path}: ${data?.error?.message || res.status}`);
  return data;
}

export async function handlePlusCheckout(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode) || mode === "preview-plus") return pj({ error: "Not available" }, 404);
  const sess = await getPlusSession(request, env);
  if (!sess) return pj({ error: "Sign in first." }, 401);
  if (entitlementActive(sess, { mode, tester: isTester(env, sess.email) })) return pj({ url: `/?${returnQS(mode)}plus=already` });
  const body = await request.json().catch(() => ({}));
  const useMock = mockAllowed(mode, env, sess) && (body.kind !== "stripe" || !env.STRIPE_SECRET_KEY);
  if (useMock) return pj({ url: `/plus/mock-checkout?${returnQS(mode)}`, kind: "mock" });
  if (!env.STRIPE_SECRET_KEY || !env.STRIPE_PRICE_ID) return pj({ error: "Checkout isn't set up yet." }, 503);
  const qs = returnQS(mode);
  const session = await stripeApi(env, "checkout/sessions", {
    mode: "subscription",
    line_items: [{ price: env.STRIPE_PRICE_ID, quantity: 1 }],
    success_url: `${url.origin}/?${qs}plus=welcome`,
    cancel_url: `${url.origin}/?${qs}plus=canceled`,
    client_reference_id: String(sess.user_id),
    ...(sess.stripe_customer_id ? { customer: sess.stripe_customer_id } : { customer_email: sess.email }),
    allow_promotion_codes: "true",
    metadata: { user_id: String(sess.user_id) },
    subscription_data: { metadata: { user_id: String(sess.user_id) } }
  });
  return pj({ url: session.url, kind: env.STRIPE_SECRET_KEY.startsWith("sk_test_") ? "stripe_test" : "stripe" });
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
  if (!sess || !mockAllowed(mode, env, sess)) return page("Not available", `<h1>Not available</h1><p>Sign in from a Plus preview first.</p>`, 404);
  const qs = returnQS(mode);
  let note = "";
  if (request.method === "POST") {
    const form = await request.formData();
    const action = form.get("action");
    if (action === "pay") {
      await grantMock(env, sess.user_id, "active");
      return redirect(`/?${qs}plus=welcome`);
    }
    if (action === "cancel") return redirect(`/?${qs}plus=canceled`);
    note = `<p class="err" role="alert">Your card was declined. (Simulated. Nothing was charged.)</p>`;
  }
  return page("Test checkout", `<span class="test">Test checkout · no charge</span>
<h1>Playroute Plus</h1><p>This page stands in for Stripe Checkout while Plus is in preview. No card is collected.</p>
<div class="card"><div class="row"><span>Plus, billed yearly</span><b>${PLUS_PRICE_LABEL}</b></div><div class="row"><span>Account</span><span>${htmlEsc(sess.email)}</span></div></div>
${note}<form method="post">
<button name="action" value="pay">Complete test purchase</button>
<button class="alt" name="action" value="decline">Simulate a declined card</button>
<button class="alt" name="action" value="cancel">Cancel and go back</button></form>`);
}

export async function handlePlusPortal(request, env, url) {
  const mode = plusMode(url);
  if (!gateOn(mode) || mode === "preview-plus") return pj({ error: "Not available" }, 404);
  const sess = await getPlusSession(request, env);
  if (!sess) return pj({ error: "Sign in first." }, 401);
  if (sess.source === "mock" || !sess.stripe_customer_id || !env.STRIPE_SECRET_KEY) {
    return pj({ url: `/plus/mock-billing?${returnQS(mode)}` });
  }
  const portal = await stripeApi(env, "billing_portal/sessions", {
    customer: sess.stripe_customer_id, return_url: `${url.origin}/?${returnQS(mode)}plus=account`
  });
  return pj({ url: portal.url });
}

export async function handleMockBilling(request, env, url) {
  const mode = plusMode(url);
  const sess = gateOn(mode) ? await getPlusSession(request, env) : null;
  if (!sess || !mockAllowed(mode, env, sess)) return page("Not available", `<h1>Not available</h1>`, 404);
  const qs = returnQS(mode);
  if (request.method === "POST") {
    const action = (await request.formData()).get("action");
    if (action === "cancel") await grantMock(env, sess.user_id, "canceled");
    if (action === "renew") await grantMock(env, sess.user_id, "active");
    return redirect(`/?${qs}plus=account`);
  }
  const active = sess.status === "active";
  return page("Test billing", `<span class="test">Test billing · no charge</span>
<h1>Your membership</h1><div class="card"><div class="row"><span>Status</span><b>${active ? "Active" : htmlEsc(sess.status || "None")}</b></div>
<div class="row"><span>Renews</span><span>${sess.current_period_end ? htmlEsc(sess.current_period_end.slice(0, 10)) : "n/a"}</span></div>
<div class="row"><span>Account</span><span>${htmlEsc(sess.email)}</span></div></div>
<form method="post">${active ? `<button class="alt" name="action" value="cancel">Cancel test membership</button>` : `<button name="action" value="renew">Restart test membership</button>`}</form>
<a class="btn alt" href="/?${qs}plus=account">Back to Playroute</a>`);
}

// Stripe webhook. Idempotent (event ids stored), and out-of-order safe:
// an event older than the last one applied to a user is ignored.
export async function handleStripeWebhook(request, env) {
  const body = await request.text();
  if (!env.STRIPE_WEBHOOK_SECRET) return pj({ error: "STRIPE_WEBHOOK_SECRET isn't set" }, 503);
  if (!await verifyStripeSignature(env.STRIPE_WEBHOOK_SECRET, request.headers.get("Stripe-Signature"), body)) {
    return pj({ error: "bad signature" }, 400);
  }
  const evt = JSON.parse(body);
  const ins = await env.DB.prepare(
    `INSERT INTO plus_stripe_events (id, type, created, received_at) VALUES (?, ?, ?, datetime('now')) ON CONFLICT(id) DO NOTHING`
  ).bind(evt.id, evt.type, evt.created || 0).run();
  if (!ins.meta?.changes) return pj({ ok: true, duplicate: true });
  const source = evt.livemode ? "stripe" : "stripe_test";
  const obj = evt.data?.object || {};
  let userId = null, fields = null;
  if (evt.type === "checkout.session.completed") {
    userId = Number(obj.client_reference_id || obj.metadata?.user_id) || null;
    fields = { status: "active", current_period_end: null, stripe_subscription_id: obj.subscription || null, customer: obj.customer };
  } else if (evt.type.startsWith("customer.subscription.")) {
    fields = subscriptionFields(obj);
    if (evt.type === "customer.subscription.deleted") fields.status = "canceled";
    userId = Number(obj.metadata?.user_id) || null;
  } else {
    return pj({ ok: true, ignored: evt.type });
  }
  if (!userId && fields.customer) {
    const u = await env.DB.prepare(`SELECT id FROM plus_users WHERE stripe_customer_id = ?`).bind(fields.customer).first();
    userId = u?.id || null;
  }
  if (!userId) return pj({ ok: true, unmatched: true });
  if (fields.customer) {
    await env.DB.prepare(`UPDATE plus_users SET stripe_customer_id = ? WHERE id = ? AND stripe_customer_id IS NULL`).bind(fields.customer, userId).run();
  }
  await env.DB.prepare(
    `INSERT INTO plus_entitlements (user_id, status, source, current_period_end, stripe_subscription_id, stripe_event_created, updated_at)
     VALUES (?, ?, ?, COALESCE(?, datetime('now','+366 days')), ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET status = excluded.status, source = excluded.source,
       current_period_end = COALESCE(?, plus_entitlements.current_period_end),
       stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, plus_entitlements.stripe_subscription_id),
       stripe_event_created = excluded.stripe_event_created, updated_at = excluded.updated_at
     WHERE COALESCE(plus_entitlements.stripe_event_created, 0) <= excluded.stripe_event_created`
  ).bind(userId, fields.status, source, fields.current_period_end, fields.stripe_subscription_id, evt.created || 0, fields.current_period_end).run();
  return pj({ ok: true });
}
