import { test } from "node:test";
import assert from "node:assert/strict";
import {
  plusMode, gateOn, returnQS, splitFreeWindow, entitlementActive, normalizeEmail,
  verifyStripeSignature, stripeForm, subscriptionFields, readCookie, sessionCookie,
  parseDbTime, randomCode, isTester
} from "../src/plus.js";
import { occurrenceWithinDays } from "../src/scrape-horizon.js";

const u = (q) => new URL("https://playroute.co/" + q);

test("mode: off unless a preview param or the public flag", () => {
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
