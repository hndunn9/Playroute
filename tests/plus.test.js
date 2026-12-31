import { test } from "node:test";
import assert from "node:assert/strict";
import {
  plusMode as plusModeReal, gateOn, returnQS, splitFreeWindow, entitlementActive, normalizeEmail,
  verifyStripeSignature, stripeForm, subscriptionFields, readCookie, sessionCookie,
  parseDbTime, randomCode, isTester
} from "../src/plus.js";
import { occurrenceWithinDays } from "../src/scrape-horizon.js";

const u = (q) => new URL("https://playroute.co/" + q);

test("mode: off unless a preview param or the public flag", () => {
  const plusMode = (url, on = false) => plusModeReal(url, on);
  assert.equal(plusMode(u("")), "off");
  assert.equal(plusMode(u("?ff_plus=free")), "preview-free");
  assert.equal(plusMode(u("?ff_plus=plus")), "preview-plus");
  assert.equal(plusMode(u("?ff_plus=1")), "preview-live");
  assert.equal(plusMode(u("?ff_plus=yes")), "off");
  // After launch, previews are ignored: ?ff_plus=plus can't unlock anything.
  assert.equal(plusMode(u("?ff_plus=plus"), true), "live");
  assert.equal(gateOn("off"), false);
  assert.equal(returnQS("preview-free"), "ff_plus=1&");
  assert.equal(returnQS("live"), "");
});

test("free window keeps the next 7 Mountain days plus a shared event", () => {
  const now = new Date("2026-12-13T17:00:00Z");
  const at = (d) => new Date(now.getTime() + d * 864e5).toISOString();
  const list = [{ id: 1, occurrence: at(0) }, { id: 2, occurrence: at(7) }, { id: 3, occurrence: at(9) }, { id: 4, occurrence: at(40) }];
  const { free, locked } = splitFreeWindow(list, now, occurrenceWithinDays, 7);
  assert.deepEqual(free.map((e) => e.id), [1, 2]);
  assert.deepEqual(locked.map((e) => e.id), [3, 4]);
  const shared = splitFreeWindow(list, now, occurrenceWithinDays, 7, "4");
  assert.deepEqual(shared.free.map((e) => e.id), [1, 2, 4]);
});

test("entitlements: mock/test only count in preview or for testers", () => {
  const future = new Date(Date.now() + 30 * 864e5).toISOString();
  const mock = { status: "active", source: "mock", current_period_end: future };
  const real = { status: "active", source: "stripe", current_period_end: future };
  assert.equal(entitlementActive(mock, { mode: "preview-live" }), true);
  assert.equal(entitlementActive(mock, { mode: "live" }), false);
  assert.equal(entitlementActive(mock, { mode: "live", tester: true }), true);
  assert.equal(entitlementActive({ ...mock, source: "stripe_test" }, { mode: "live" }), false);
  assert.equal(entitlementActive(real, { mode: "live" }), true);
  assert.equal(entitlementActive(real, { mode: "preview-free" }), false);
  assert.equal(entitlementActive(null, { mode: "preview-plus" }), true);
  assert.equal(entitlementActive({ ...real, status: "canceled" }, { mode: "live" }), false);
  assert.equal(entitlementActive({ ...real, status: "past_due" }, { mode: "live" }), true);
  const lapsed = { ...real, current_period_end: "2026-01-01 00:00:00" };
  assert.equal(entitlementActive(lapsed, { mode: "live", nowMs: Date.parse("2026-01-03T00:00:00Z") }), true, "3-day grace");
  assert.equal(entitlementActive(lapsed, { mode: "live", nowMs: Date.parse("2026-01-05T00:00:00Z") }), false);
});

test("D1 and ISO times parse as UTC", () => {
  assert.equal(parseDbTime("2026-12-13 12:00:00"), Date.parse("2026-12-13T12:00:00Z"));
  assert.equal(parseDbTime("2026-12-13T12:00:00.000Z"), Date.parse("2026-12-13T12:00:00Z"));
  assert.ok(Number.isNaN(parseDbTime(null)));
});

test("emails, codes, testers", () => {
  assert.equal(normalizeEmail("  Parent@Example.COM "), "parent@example.com");
  assert.equal(normalizeEmail("nope"), null);
  assert.equal(normalizeEmail("a@b"), null);
  assert.match(randomCode(), /^\d{6}$/);
  assert.equal(isTester({ PLUS_TEST_EMAILS: "a@x.co, B@y.co" }, "b@y.co"), true);
  assert.equal(isTester({}, "b@y.co"), false);
});

test("session cookie is HttpOnly, Secure, Lax, 400 days", () => {
  const c = sessionCookie("abc");
  assert.match(c, /^pr_sess=abc; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax$/);
  const req = new Request("https://playroute.co/", { headers: { Cookie: "a=1; pr_sess=tok%3D; b=2" } });
  assert.equal(readCookie(req, "pr_sess"), "tok=");
});

async function stripeSig(secret, t, body) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

test("Stripe signature: valid, tampered, stale", async () => {
  const secret = "whsec_test", body = '{"id":"evt_1"}', t = 1765650000;
  const sig = await stripeSig(secret, t, body);
  const now = t * 1000;
  assert.equal(await verifyStripeSignature(secret, `t=${t},v1=${sig}`, body, now), true);
  assert.equal(await verifyStripeSignature(secret, `t=${t},v1=deadbeef,v1=${sig}`, body, now), true, "any v1 may match");
  assert.equal(await verifyStripeSignature(secret, `t=${t},v1=${sig}`, body + " ", now), false);
  assert.equal(await verifyStripeSignature(secret, `t=${t},v1=${sig}`, body, now + 600000), false);
  assert.equal(await verifyStripeSignature("", `t=${t},v1=${sig}`, body, now), false);
});

test("Stripe form encoding and subscription mapping", () => {
  const f = stripeForm({ mode: "subscription", line_items: [{ price: "price_1", quantity: 1 }], metadata: { user_id: "7" }, skip: null });
  assert.equal(f.toString(), "mode=subscription&line_items%5B0%5D%5Bprice%5D=price_1&line_items%5B0%5D%5Bquantity%5D=1&metadata%5Buser_id%5D=7");
  const s = subscriptionFields({ id: "sub_1", status: "unpaid", customer: "cus_1", items: { data: [{ current_period_end: 1797000000 }] } });
  assert.equal(s.status, "canceled");
  assert.equal(s.customer, "cus_1");
  assert.equal(s.current_period_end, new Date(1797000000 * 1000).toISOString());
});

import { noticeDue, noticeEligible, daysUntil, renewalEmail, summarizeMemberships, adminAuthorized, NOTICE_WINDOW } from "../src/plus.js";

test("renewal notice timing follows the 25-40 day window, then a 7-day reminder", () => {
  const none = new Set();
  assert.equal(noticeDue(45, none), null);
  assert.equal(noticeDue(39, none), null);
  assert.deepEqual(noticeDue(38, none), { kind: "annual_notice", late: false });
  assert.ok(NOTICE_WINDOW.sendAt <= NOTICE_WINDOW.to && NOTICE_WINDOW.sendAt >= NOTICE_WINDOW.from);
  assert.deepEqual(noticeDue(25, none), { kind: "annual_notice", late: false });
  assert.deepEqual(noticeDue(10, none), { kind: "annual_notice", late: true }, "missed window still sends, flagged late");
  const notified = new Set(["annual_notice"]);
  assert.equal(noticeDue(20, notified), null);
  assert.deepEqual(noticeDue(7, notified), { kind: "reminder_7", late: false });
  assert.equal(noticeDue(5, new Set(["annual_notice", "reminder_7"])), null);
  assert.equal(noticeDue(0, none), null);
});

test("only real memberships (or testers) with auto-renew on get notices", () => {
  const env = { PLUS_TEST_EMAILS: "me@test.co" };
  assert.equal(noticeEligible({ status: "active", source: "stripe", cancel_at_period_end: 0, email: "a@b.co" }, env), true);
  assert.equal(noticeEligible({ status: "active", source: "stripe", cancel_at_period_end: 1, email: "a@b.co" }, env), false);
  assert.equal(noticeEligible({ status: "active", source: "mock", cancel_at_period_end: 0, email: "a@b.co" }, env), false);
  assert.equal(noticeEligible({ status: "active", source: "mock", cancel_at_period_end: 0, email: "me@test.co" }, env), true);
  assert.equal(noticeEligible({ status: "canceled", source: "stripe", cancel_at_period_end: 0, email: "a@b.co" }, env), false);
});

test("renewal email states date, amount, and a one-step cancel link", () => {
  const m = renewalEmail({ kind: "annual_notice", periodEnd: "2027-01-20 18:00:00", amountCents: 2000, cancelUrl: "https://playroute.co/plus/cancel?t=x", manageUrl: "https://playroute.co/?plus=account" });
  assert.match(m.subject, /renews on January 20, 2027/);
  for (const part of [m.text, m.html]) {
    assert.match(part, /\$20\.00/);
    assert.match(part, /plus\/cancel\?t=x/);
    assert.match(part, /January 20, 2027/);
  }
  assert.match(renewalEmail({ kind: "reminder_7", periodEnd: "2027-01-20", cancelUrl: "c", manageUrl: "m" }).subject, /in 7 days/);
});

test("days until renewal and the admin summary", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  assert.equal(daysUntil("2027-01-20 12:00:00", now), 38);
  const rows = [
    { source: "stripe", status: "active", cancel_at_period_end: 0, current_period_end: "2026-12-30 00:00:00", renewal_amount_cents: 2000, notice_state: "due" },
    { source: "stripe", status: "active", cancel_at_period_end: 1, current_period_end: "2026-12-20 00:00:00", notice_state: "n/a" },
    { source: "stripe", status: "past_due", cancel_at_period_end: 0, current_period_end: "2027-06-01 00:00:00", notice_state: "scheduled" },
    { source: "mock", status: "active", cancel_at_period_end: 0, current_period_end: "2026-12-20 00:00:00", notice_state: "n/a" }
  ];
  assert.deepEqual(summarizeMemberships(rows, now), { active: 3, active_test: 1, auto_renew_off: 1, past_due: 1, renewing_30: 1, renewing_30_cents: 2000, notices_due: 1, notices_late: 0 });
});

test("admin renewals need the ADMIN_TOKEN secret", async () => {
  const req = (h) => new Request("https://playroute.co/api/admin/plus/renewals", { headers: h });
  assert.equal(await adminAuthorized(req({ "X-Admin-Token": "s3cret" }), { ADMIN_TOKEN: "s3cret" }), true);
  assert.equal(await adminAuthorized(req({ "X-Admin-Token": "nope00" }), { ADMIN_TOKEN: "s3cret" }), false);
  assert.equal(await adminAuthorized(req({}), {}), false, "no secret set = locked");
});

import { subscribeMemberToNewsletter } from "../src/plus.js";

function fakeDb(subscribers, users) {
  return { prepare(sql) { return { bind(...a) { return {
    first: async () => /FROM plus_users/.test(sql) ? users[a[0]] || null : null,
    run: async () => {
      if (/INSERT INTO subscribers/.test(sql)) {
        if (subscribers.has(a[0])) return { meta: { changes: 0 } };
        subscribers.set(a[0], 1); return { meta: { changes: 1 } };
      }
      return { meta: { changes: 0 } };
    } }; } }; } };
}

test("new Plus members join the Sunday email; unsubscribers stay out", async () => {
  const subs = new Map([["left@x.co", 0], ["already@x.co", 1]]);
  const users = { 1: { email: "new@x.co" }, 2: { email: "left@x.co" }, 3: { email: "already@x.co" }, 4: { email: "tester@x.co" }, 5: { email: "preview@x.co" } };
  const env = { DB: fakeDb(subs, users), PLUS_TEST_EMAILS: "tester@x.co" };
  assert.equal(await subscribeMemberToNewsletter(env, 1, "stripe"), true);
  assert.equal(subs.get("new@x.co"), 1);
  assert.equal(await subscribeMemberToNewsletter(env, 2, "stripe"), false, "unsubscribed stays unsubscribed");
  assert.equal(subs.get("left@x.co"), 0);
  assert.equal(await subscribeMemberToNewsletter(env, 3, "stripe"), false, "already subscribed: no change");
  assert.equal(await subscribeMemberToNewsletter(env, 4, "mock"), true, "testers' test purchases count");
  assert.equal(await subscribeMemberToNewsletter(env, 5, "mock"), false, "other preview purchases don't");
});

import { plusSetupCheck as __setup } from "../src/plus.js";
test("plusSetupCheck names the failing piece without values", () => {
  const ok = __setup({ STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_PRICE_ID: "price_1", STRIPE_WEBHOOK_SECRET: "whsec_1", PLUS_ROLLOUT: "1" });
  assert.equal(ok.checks.secret_key.state, "live");
  assert.equal(ok.checks.price_id.state, "ok");
  const bad = __setup({ STRIPE_SECRET_KEY: " pk_live_abc", STRIPE_PRICE_ID: "prod_1", STRIPE_WEBHOOK_SECRET: "" });
  assert.equal(bad.stripe_ready, false);
  assert.equal(bad.checks.secret_key.state, "publishable");
  assert.equal(bad.checks.secret_key.extra_spaces, true);
  assert.equal(bad.checks.price_id.state, "product_id");
  assert.equal(bad.checks.webhook_secret.state, "missing");
  assert.ok(!JSON.stringify(bad).includes("abc"));
});
