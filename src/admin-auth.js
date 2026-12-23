// Admin sign-in (Dec 2026). One password, the ADMIN_TOKEN Worker secret.
//
// Before this, every admin endpoint except Plus renewals answered anyone:
// /api/pending-events handed out the approval_token of each queued item, and
// approving a "cancelled" flag deletes a live event.
//
// The gate runs at the top of worker.fetch, BEFORE the edge cache, so a cached
// admin response can't be served to a signed-out visitor. Signing in sets an
// HttpOnly cookie holding an HMAC made with ADMIN_TOKEN: nothing is stored in D1,
// and changing the secret signs every device out. The page's own fetch() calls
// and the newsletter preview iframe send the cookie by themselves.
// Scripts can send the X-Admin-Token header instead.
//
// No ADMIN_TOKEN set = locked for everyone (503), never open.

export const ADMIN_COOKIE = "pr_admin";
const COOKIE_MAX_AGE = 180 * 24 * 60 * 60;

// Everything under /api/admin/ is gated. These admin endpoints live outside that
// prefix. A new admin endpoint belongs under /api/admin/, or in this list.
export const ADMIN_PATHS = new Set([
  "/api/pending-events", "/api/check-pending-duplicates",
  "/api/approve-pending", "/api/reject-pending", "/api/update-pending", "/api/add-pending",
  "/api/review-stats", "/api/review-rules",
  "/api/run-sources", "/api/run-discovery", "/api/discovery-runs", "/api/discovery-status",
  "/api/sources", "/api/source-freshness", "/api/coverage-alerts", "/api/manual-source-gaps",
  "/api/archive-status", "/api/archive-past-events",
  "/api/digest-now", "/api/engagement-digest-now",
  "/api/stats", "/api/search-insights", "/api/first-seen-stats", "/api/wau-trend", "/api/referrals-trend",
  "/api/recommended-adoption", "/api/recommended-experiment",
  "/api/photos/upload", "/api/partners/approve"
]);
// Tapped from emails, so a signed-out tap goes to the sign-in screen and then
// carries on. (It also stops email link scanners from approving things.)
const EMAIL_LINK_PATHS = new Set(["/api/approve-pending", "/api/reject-pending", "/api/partners/approve"]);

export function isAdminPath(pathname) {
  return pathname.startsWith("/api/admin/") || ADMIN_PATHS.has(pathname);
}

function sameText(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < b.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export async function adminCookieValue(secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode("playroute-admin-session-v1"));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function cookieFrom(request) {
  for (const part of (request.headers.get("Cookie") || "").split(/;\s*/)) {
    if (part.startsWith(`${ADMIN_COOKIE}=`)) return part.slice(ADMIN_COOKIE.length + 1);
  }
  return "";
}

export async function adminAuthorized(request, env) {
  const secret = env.ADMIN_TOKEN || "";
  if (!secret) return false;
  if (sameText(request.headers.get("X-Admin-Token") || "", secret)) return true;
  const got = cookieFrom(request);
  return got ? sameText(got, await adminCookieValue(secret)) : false;
}

const reply = (data, status, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
const cookieHeader = (value, maxAge) =>
  `${ADMIN_COOKIE}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;

// Returns a Response when the request stops here (sign-in, sign-out, refused),
// or null when it may go on to the cache and routes.
export async function adminGate(request, env, url, { failDelayMs = 1000 } = {}) {
  if (request.method === "OPTIONS" || !isAdminPath(url.pathname)) return null;
  if (!env.ADMIN_TOKEN) {
    return reply({ error: "Admin is locked: set the ADMIN_TOKEN Worker secret in Cloudflare.", admin: "not_configured" }, 503);
  }
  if (url.pathname === "/api/admin/logout" && request.method === "POST") {
    return reply({ ok: true }, 200, { "Set-Cookie": cookieHeader("", 0) });
  }
  if (url.pathname === "/api/admin/login" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    if (!sameText(String((body && body.password) || ""), env.ADMIN_TOKEN)) {
      // Slows guessing. The real protection is a long random password.
      await new Promise((done) => setTimeout(done, failDelayMs));
      return reply({ error: "That password isn't right.", admin: "sign_in" }, 401);
    }
    return reply({ ok: true }, 200, { "Set-Cookie": cookieHeader(await adminCookieValue(env.ADMIN_TOKEN), COOKIE_MAX_AGE) });
  }
  if (await adminAuthorized(request, env)) return null;
  const wantsPage = request.method === "GET" && (request.headers.get("Accept") || "").includes("text/html");
  if (wantsPage && EMAIL_LINK_PATHS.has(url.pathname)) {
    return new Response(null, {
      status: 302,
      headers: { Location: `/admin?next=${encodeURIComponent(url.pathname + url.search)}`, "Cache-Control": "no-store" }
    });
  }
  return reply({ error: "Admin sign-in needed", admin: "sign_in" }, 401);
}
