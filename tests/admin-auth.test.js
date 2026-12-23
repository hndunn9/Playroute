import test from "node:test";
import assert from "node:assert/strict";
import { adminGate, adminAuthorized, adminCookieValue, isAdminPath, ADMIN_PATHS } from "../src/admin-auth.js";

const env = { ADMIN_TOKEN: "correct horse battery" };
const go = (path, init = {}, e = env) => {
  const url = new URL(path, "https://playroute.co");
  return adminGate(new Request(url, init), e, url, { failDelayMs: 0 });
};

test("public endpoints are never gated", async () => {
  for (const p of ["/api/events", "/api/playgrounds", "/api/hikes", "/api/picks", "/api/pick-event", "/api/pageview", "/api/public-stats",
    "/api/subscribe", "/api/unsubscribe", "/api/track-click", "/api/track-search", "/api/recommended-feedback", "/api/experiment-exposure",
    "/api/partners/submit", "/api/partners/preview/approve", "/api/partners/manage/update", "/api/resend-webhook", "/api/stripe-webhook",
    "/api/photos/x.jpg", "/api/plus/me", "/internal/run-source", "/api/ingest", "/today", "/"]) {
    assert.equal(await go(p), null, p);
  }
});

test("every admin endpoint refuses a signed-out request", async () => {
  for (const p of [...ADMIN_PATHS, "/api/admin/newsletter", "/api/admin/picks/save", "/api/admin/plus/renewals"]) {
    for (const method of ["GET", "POST", "DELETE"]) assert.equal((await go(p, { method })).status, 401, `${method} ${p}`);
  }
});

test("no secret set locks everyone out, even with an empty key", async () => {
  assert.equal((await go("/api/pending-events", {}, {})).status, 503);
  assert.equal((await go("/api/admin/login", { method: "POST", body: '{"password":""}' }, {})).status, 503);
  assert.equal(await adminAuthorized(new Request("https://x/", { headers: { "X-Admin-Token": "" } }), {}), false);
});

test("wrong password is refused; the right one sets a cookie that works", async () => {
  const bad = await go("/api/admin/login", { method: "POST", body: '{"password":"nope"}' });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get("Set-Cookie"), null);
  const ok = await go("/api/admin/login", { method: "POST", body: JSON.stringify({ password: env.ADMIN_TOKEN }) });
  assert.equal(ok.status, 200);
  const set = ok.headers.get("Set-Cookie");
  assert.match(set, /HttpOnly; Secure; SameSite=Lax/);
  assert.ok(!set.includes(env.ADMIN_TOKEN));
  const Cookie = set.split(";")[0];
  assert.equal(await go("/api/pending-events", { headers: { Cookie } }), null);
  assert.equal((await go("/api/pending-events", { headers: { Cookie } }, { ADMIN_TOKEN: "changed" })).status, 401, "a new secret signs devices out");
  assert.equal((await go("/api/pending-events", { headers: { Cookie: "pr_admin=" } })).status, 401);
});

test("X-Admin-Token works for scripts", async () => {
  assert.equal(await go("/api/run-sources", { method: "POST", headers: { "X-Admin-Token": env.ADMIN_TOKEN } }), null);
});

test("signed-out email links go to sign-in and carry on; other pages don't redirect", async () => {
  const r = await go("/api/approve-pending?token=abc", { headers: { Accept: "text/html" } });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), "/admin?next=%2Fapi%2Fapprove-pending%3Ftoken%3Dabc");
  assert.equal((await go("/api/pending-events", { headers: { Accept: "text/html" } })).status, 401);
});

test("admin path matching", () => {
  assert.equal(isAdminPath("/api/admin/anything-new"), true);
  assert.equal(isAdminPath("/api/partners/submit"), false);
});

test("cookie value depends on the secret", async () => {
  assert.notEqual(await adminCookieValue("a"), await adminCookieValue("b"));
});
