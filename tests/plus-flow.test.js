// The whole Plus flow against real SQL (node:sqlite) and a stand-in Stripe.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { fakeD1 } from "./helpers/d1.js";
import { fakeStripe } from "./helpers/stripe.js";
import * as P from "../src/plus.js";

const SITE = "https://playroute.co";
const Q = "?ff_plus=1";
// Before launch these run through the preview; after (PLUS_PUBLIC on) they run as the live site.
const LIVE = P.PLUS_PUBLIC, SOURCE = LIVE ? "stripe" : "stripe_test";

function setup(t, over = {}) {
  const stripe = fakeStripe(LIVE), mails = [];
  const real = globalThis.fetch;
  globalThis.fetch = stripe.fetch;
  t.after(() => { globalThis.fetch = real; });
  t.mock.method(console, "error", () => {});
  const env = {
    DB: fakeD1(["2026-12-13-playroute-plus.sql", "2026-12-13-plus-renewal-notices.sql", "2026-12-22-plus-login-limits.sql", "2026-12-22-plus-feedback.sql"],
      "CREATE TABLE subscribers (id INTEGER PRIMARY KEY, email TEXT UNIQUE, active INTEGER, unsubscribed_at TEXT);"),
    STRIPE_SECRET_KEY: LIVE ? "sk_live_x" : "sk_test_x", STRIPE_PRICE_ID: "price_1", STRIPE_WEBHOOK_SECRET: "whsec_t", PLUS_ROLLOUT: "50", ...over
  };
  const send = async (_e, to, _h, text) => { mails.push({ to, text }); };
  const req = (path, { cookie, body, ip = "1.1.1.1", method = "POST" } = {}) => [
    new Request(SITE + path, { method, headers: { "CF-Connecting-IP": ip, ...(cookie ? { Cookie: cookie } : {}) }, ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}) }), env, new URL(SITE + path)];
  const api = {
    env, stripe, mails,
    code: (email, ip) => P.handlePlusLogin(...req("/api/plus/login" + Q, { body: { email }, ip }), send),
    async signIn(email = "parent@example.com") {
      await api.code(email);
      const code = /code is (\d{6})/.exec(mails.at(-1).text)[1];
      const r = await P.handlePlusVerify(...req("/api/plus/verify" + Q, { body: { email, code } }));
      assert.equal(r.status, 200);
      return r.headers.get("Set-Cookie").split(";")[0];
    },
    checkout: async (cookie) => (await P.handlePlusCheckout(...req("/api/plus/checkout" + Q, { cookie, body: { kind: "stripe" } }))).json(),
    me: async (cookie, cs) => (await P.handlePlusMe(...req("/api/plus/me" + Q + (cs ? `&checkout=${cs}` : ""), { cookie, method: "GET" }))).json(),
    async hook(type, object, created = 100, id = `evt_${++stripe.n}`, livemode = LIVE) {
      const body = JSON.stringify({ id, type, created, livemode, data: { object } });
      const ts = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex");
      const r = await P.handleStripeWebhook(new Request(SITE + "/api/stripe-webhook", { method: "POST", body, headers: { "Stripe-Signature": `t=${ts},v1=${v1}` } }), env);
      return { status: r.status, ...(await r.json()) };
    },
    ent: () => ({ ...env.DB.raw.prepare("SELECT status, source, stripe_subscription_id AS sub FROM plus_entitlements").get() })
  };
  return api;
}
const csOf = (url) => url.split("/").pop();

test("paid: the success page confirms with Stripe even if the webhook never came", async (t) => {
  const a = setup(t), c = await a.signIn();
  const cs = csOf((await a.checkout(c)).url);
  assert.equal((await a.me(c, cs)).confirm, "pending"); // not paid yet
  a.stripe.pay(cs);
  const me = await a.me(c, cs);
  assert.equal(me.confirm, "ok");
  assert.equal(me.plus, true);
});

test("someone else's checkout id unlocks nothing; a signed-out browser is told to sign in", async (t) => {
  const a = setup(t), buyer = await a.signIn("a@example.com");
  const cs = csOf((await a.checkout(buyer)).url);
  a.stripe.pay(cs);
  const other = await a.signIn("b@example.com");
  const me = await a.me(other, cs);
  assert.equal(me.plus, false);
  assert.equal(me.confirm, "pending");
  assert.equal((await a.me(null, cs)).confirm, "signed_out");
});

test("a webhook that fails once is applied on Stripe's retry", async (t) => {
  const a = setup(t), c = await a.signIn();
  const cs = csOf((await a.checkout(c)).url);
  a.stripe.pay(cs);
  const obj = a.stripe.sessions[cs];
  a.env.DB.failNext = /INTO plus_entitlements/;
  assert.equal((await a.hook("checkout.session.completed", obj, 100, "evt_1")).status, 500);
  assert.equal((await a.hook("checkout.session.completed", obj, 100, "evt_1")).ok, true);
  assert.equal(a.ent().status, "active");
  assert.equal((await a.hook("checkout.session.completed", obj, 100, "evt_1")).duplicate, true);
  a.stripe.down = true;
  assert.equal((await a.hook("customer.subscription.updated", a.stripe.subs[obj.subscription], 101)).status, 500);
});

test("events in the wrong order end on what Stripe says now", async (t) => {
  const a = setup(t); await a.signIn();
  const now = a.stripe.sub("sub_a", "active", "cus_x", 1);
  await a.hook("customer.subscription.updated", now, 100);
  await a.hook("customer.subscription.created", { ...now, status: "incomplete" }, 100);
  assert.equal(a.ent().status, "active");
});

test("two tabs share one checkout, and a member can't buy twice", async (t) => {
  const a = setup(t), c = await a.signIn();
  const [one, two] = [await a.checkout(c), await a.checkout(c)];
  assert.equal(one.url, two.url);
  a.stripe.pay(csOf(one.url));
  // Webhook not in yet, but another device tries to buy: Stripe is asked first.
  assert.match((await a.checkout(c)).url, /plus=already/);
  assert.equal(Object.keys(a.stripe.subs).length, 1);
  assert.equal(a.ent().status, "active");
});

test("cancelling a duplicate subscription doesn't switch off the one in use", async (t) => {
  const a = setup(t); await a.signIn();
  await a.hook("customer.subscription.created", a.stripe.sub("sub_a", "active", "cus_x", 1), 100);
  await a.hook("customer.subscription.created", a.stripe.sub("sub_b", "active", "cus_x", 1), 101);
  await a.hook("customer.subscription.deleted", a.stripe.sub("sub_b", "canceled", "cus_x", 1), 102);
  assert.deepEqual(a.ent(), { status: "active", source: SOURCE, sub: "sub_a" });
});

test("cancelled, then joined again: the new subscription takes over", async (t) => {
  const a = setup(t), c = await a.signIn();
  a.stripe.pay(csOf((await a.checkout(c)).url));
  const first = Object.values(a.stripe.subs)[0];
  await a.hook("customer.subscription.updated", first, 100);
  first.status = "canceled";
  await a.hook("customer.subscription.deleted", first, 101);
  assert.equal((await a.me(c)).plus, false);
  // Same minute on purpose: the finished checkout must not be handed back.
  const cs = csOf((await a.checkout(c)).url);
  a.stripe.pay(cs);
  assert.equal((await a.me(c, cs)).plus, true);
  assert.notEqual(a.ent().sub, first.id);
});

test("a stale expired row can't block a new purchase", async (t) => {
  const a = setup(t), c = await a.signIn();
  a.env.DB.raw.exec("INSERT INTO plus_entitlements (user_id,status,source,current_period_end,stripe_subscription_id,updated_at) VALUES (1,'active','" + SOURCE + "','2025-01-01T00:00:00Z','sub_old','x')");
  const cs = csOf((await a.checkout(c)).url);
  a.stripe.pay(cs);
  assert.equal((await a.me(c, cs)).plus, true);
});

test("a customer id from the other Stripe mode is replaced", async (t) => {
  const a = setup(t), c = await a.signIn();
  a.env.DB.raw.exec("UPDATE plus_users SET stripe_customer_id = 'cus_gone'");
  assert.match((await a.checkout(c)).url, /checkout\.stripe\.com/);
});

test("Stripe down: a plain message, nothing charged", async (t) => {
  const a = setup(t), c = await a.signIn();
  a.stripe.down = true;
  assert.match((await a.checkout(c)).error, /haven't been charged/);
});

test("a failed renewal keeps access while Stripe retries, then ends", async (t) => {
  const a = setup(t), c = await a.signIn();
  const s = a.stripe.sub("sub_a", "past_due", "cus_x", 1);
  await a.hook("customer.subscription.updated", s, 100);
  const me = await a.me(c);
  assert.equal(me.plus, true);
  assert.equal(me.status, "past_due");
  s.status = "canceled";
  await a.hook("customer.subscription.deleted", s, 200);
  assert.equal((await a.me(c)).plus, false);
});

test("a bank debit that hasn't cleared grants nothing", async (t) => {
  const a = setup(t); await a.signIn();
  assert.equal((await a.hook("checkout.session.completed", { client_reference_id: "1", customer: "cus_x", subscription: "sub_a", payment_status: "unpaid" })).unpaid, true);
  assert.equal(a.ent().status, undefined);
});

test("a preview never charges a card once the live key is in", { skip: LIVE && "previews are off" }, async (t) => {
  const a = setup(t, { STRIPE_SECRET_KEY: "sk_live_x" }), c = await a.signIn();
  assert.equal((await a.me(c)).checkout, "mock");
  assert.equal((await a.checkout(c)).kind, "mock");
});

test("test pages can't touch a real membership", async (t) => {
  const a = setup(t), c = await a.signIn();
  a.env.DB.raw.exec("INSERT INTO plus_entitlements (user_id,status,source,current_period_end,stripe_subscription_id,updated_at) VALUES (1,'active','stripe','2099-01-01T00:00:00Z','sub_live','x')");
  const form = new Request(SITE + "/plus/mock-billing" + Q, { method: "POST", headers: { Cookie: c, "Content-Type": "application/x-www-form-urlencoded" }, body: "action=end_now" });
  assert.equal((await P.handleMockBilling(form, a.env, new URL(form.url))).status, 404);
  await a.hook("customer.subscription.updated", a.stripe.sub("sub_t", "canceled", "cus_x", 1), 100, undefined, false);
  assert.equal(a.ent().status, "active");
});

test("sign-in codes are limited per address, per connection and overall", async (t) => {
  const a = setup(t);
  for (let i = 0; i < 40; i++) await a.code(`v${i}@example.com`);
  assert.equal(a.mails.length, P.CODES_PER_HOUR_IP);
  assert.equal((await a.code("other@example.com", "2.2.2.2")).status, 200);
  for (let i = 0; i < 400; i++) await a.code(`w${i}@example.com`, `9.9.${i}.1`);
  assert.equal(a.mails.length, P.CODES_PER_HOUR_TOTAL);
});

test("a sign-in email that can't be sent says so", async (t) => {
  const a = setup(t);
  const url = new URL(SITE + "/api/plus/login" + Q);
  const r = await P.handlePlusLogin(new Request(url, { method: "POST", body: JSON.stringify({ email: "a@example.com" }) }), a.env, url, async () => { throw new Error("Resend 422"); });
  assert.equal(r.status, 502);
});

test("rollout: nothing locks unless live Stripe is ready and the variable says so", () => {
  const ready = { STRIPE_SECRET_KEY: "sk_live_x", STRIPE_PRICE_ID: "p", STRIPE_WEBHOOK_SECRET: "w" };
  const at = (env) => P.plusRollout(env, "live");
  assert.equal(at(ready).stage, "off");
  assert.equal(at({ ...ready, PLUS_ROLLOUT: "all", STRIPE_WEBHOOK_SECRET: "" }).stage, "off");
  assert.equal(at({ ...ready, PLUS_ROLLOUT: "all", STRIPE_SECRET_KEY: "sk_test_x" }).stage, "off");
  assert.deepEqual(at({ ...ready, PLUS_ROLLOUT: "10" }), { stage: "pilot", pct: 10 });
  assert.equal(at({ ...ready, PLUS_ROLLOUT: "banana" }).stage, "off");
  assert.equal(P.serverGates({ ...ready, PLUS_ROLLOUT: "all" }, "live"), false); // the app trims, per browser
  assert.equal(P.serverGates(ready, "off"), false);
  assert.equal(P.serverGates({}, "preview-free"), true);
});

test("locked counts are split by area", () => {
  const ev = (title, city) => ({ title, city, occurrence: "2027-01-10T17:00:00Z" });
  const a = P.plusLockedByArea([ev("A", "Erie"), ev("B", "Denver"), ev("C", "Boulder")]);
  assert.deepEqual([a.boulder.n, a.denver.n, a.all.n], [2, 1, 3]);
});

test("free means today and tomorrow, in Mountain time", async () => {
  const { occurrenceWithinDays } = await import("../src/scrape-horizon.js");
  const now = new Date("2026-12-23T05:30:00Z"); // Tue Dec 22, 10:30 PM in Colorado
  const list = ["2026-12-22T17:00:00Z", "2026-12-24T02:00:00Z", "2026-12-24T17:00:00Z", "2026-12-27T17:00:00Z"].map((occurrence, id) => ({ id, title: "E" + id, occurrence }));
  const { free, locked } = P.splitFreeWindow(list, now, occurrenceWithinDays);
  assert.deepEqual([free.map((e) => e.id), locked.map((e) => e.id)], [[0, 1], [2, 3]]);
});

// ---- Cancelling and refunds, on live-style memberships ----
const DAY = 864e5;
async function liveMember(t, daysLeft = 300) {
  const a = setup(t, { STRIPE_SECRET_KEY: "sk_live_x" }), c = await a.signIn();
  const s = a.stripe.sub("sub_a", "active", "cus_x", 1);
  s.items.data[0].current_period_end = Math.floor((Date.now() + daysLeft * DAY) / 1000);
  assert.equal((await a.hook("customer.subscription.created", s, 100, undefined, true)).status, 200);
  assert.equal((await a.me(c)).plus, true);
  return { a, c, s };
}
async function noticeLink(a) {
  const sent = [];
  await P.runPlusRenewalNotices(a.env, async (_e, to, html, text) => { sent.push(text + html); });
  const m = /\/plus\/cancel\?t=([A-Za-z0-9_-]+)/.exec(sent[0] || "");
  return { sent, url: m && new URL(SITE + m[0]) };
}
const press = (a, url, method) => P.handlePlusCancelLink(new Request(url, { method }), a.env, url);

test("cancel in Stripe's billing page: keeps Plus to the end date, then stops", async (t) => {
  for (const how of ["cancel_at_period_end", "cancel_at"]) await t.test(how, async (t2) => {
    const { a, c, s } = await liveMember(t2);
    // Stripe marks a scheduled cancel in either of these two ways.
    s[how] = how === "cancel_at" ? s.items.data[0].current_period_end : true;
    await a.hook("customer.subscription.updated", s, 200, undefined, true);
    let me = await a.me(c);
    assert.deepEqual([me.plus, me.auto_renew], [true, false]);
    assert.equal((await noticeLink(a)).sent.length, 0);
    s.status = "canceled";
    await a.hook("customer.subscription.deleted", s, 300, undefined, true);
    me = await a.me(c);
    assert.equal(me.plus, false);
  });
});

test("changing your mind in Stripe's billing page turns renewal back on", async (t) => {
  const { a, c, s } = await liveMember(t);
  s.cancel_at_period_end = true;
  await a.hook("customer.subscription.updated", s, 200, undefined, true);
  s.cancel_at_period_end = false;
  await a.hook("customer.subscription.updated", s, 201, undefined, true);
  assert.equal((await a.me(c)).auto_renew, true);
});

test("cancel from the renewal email: opening the link does nothing, pressing the button stops renewal at Stripe", async (t) => {
  const { a, c, s } = await liveMember(t, 36);
  const { sent, url } = await noticeLink(a);
  assert.equal(sent.length, 1);
  assert.ok(url);
  assert.equal((await press(a, url, "GET")).status, 200);
  assert.ok(!s.cancel_at_period_end);
  const done = await press(a, url, "POST");
  assert.match(await done.text(), /won't be charged again/);
  assert.equal(s.cancel_at_period_end, true);
  const me = await a.me(c);
  assert.deepEqual([me.plus, me.auto_renew], [true, false]);
  assert.match(await (await press(a, url, "POST")).text(), /already off/);
  assert.equal((await press(a, new URL(SITE + "/plus/cancel?t=wrong"), "POST")).status, 400);
});

test("email cancel while Stripe is down says it failed and changes nothing", async (t) => {
  const { a, c } = await liveMember(t, 36);
  const { url } = await noticeLink(a);
  a.stripe.down = true;
  assert.equal((await press(a, url, "POST")).status, 502);
  assert.equal((await a.me(c)).auto_renew, true);
});

test("a missed cancellation webhook still ends access after the paid period plus 3 days", async (t) => {
  const { a, c } = await liveMember(t, 300);
  const end = (d) => a.env.DB.raw.prepare("UPDATE plus_entitlements SET current_period_end = ?").run(new Date(Date.now() + d * DAY).toISOString());
  end(-2); assert.equal((await a.me(c)).plus, true);
  end(-4); assert.equal((await a.me(c)).plus, false);
});

const refund = (a, charge, id) => a.hook("charge.refunded", charge, 200, id, true);

test("a full refund ends the membership at Stripe and here, and the person can rejoin", async (t) => {
  const { a, c, s } = await liveMember(t);
  assert.equal((await refund(a, a.stripe.bill("sub_a", 1))).refunded, true);
  assert.equal(s.status, "canceled"); // so it can never renew
  assert.equal((await a.me(c)).plus, false);
  await a.hook("customer.subscription.deleted", s, 201, undefined, true); // Stripe's follow-up is harmless
  await a.hook("customer.subscription.created", a.stripe.sub("sub_b", "active", "cus_x", 1), 300, undefined, true);
  assert.equal((await a.me(c)).plus, true);
});

test("refund and cancel done together in Stripe also works", async (t) => {
  const { a, c, s } = await liveMember(t);
  const ch = a.stripe.bill("sub_a", 1);
  s.status = "canceled";
  assert.equal((await refund(a, ch)).status, 200);
  assert.equal((await a.me(c)).plus, false);
});

test("refunds that must not end a membership", async (t) => {
  const { a, c, s } = await liveMember(t);
  const lastYear = a.stripe.bill("sub_a", 1), thisYear = a.stripe.bill("sub_a", 2);
  assert.match((await refund(a, { ...thisYear, refunded: false })).ignored, /partial/);
  assert.match((await refund(a, lastYear)).ignored, /earlier year/);
  assert.match((await refund(a, { id: "ch_tip", payment_intent: "pi_tip", customer: "cus_x", refunded: true })).ignored, /not a Plus/);
  // A Ko-fi monthly supporter in the same Stripe account.
  const kofi = a.stripe.sub("sub_kofi", "active", "cus_k", "");
  assert.match((await refund(a, a.stripe.bill("sub_kofi", 9))).ignored, /not a Plus/);
  assert.equal(kofi.status, "active");
  assert.equal(s.status, "active");
  assert.equal((await a.me(c)).plus, true);
});

test("refunding an accidental second subscription leaves the first one working", async (t) => {
  const { a, c, s } = await liveMember(t);
  const extra = a.stripe.sub("sub_b", "active", "cus_x", 1);
  await refund(a, a.stripe.bill("sub_b", 5));
  assert.equal(extra.status, "canceled");
  assert.equal(s.status, "active");
  assert.equal((await a.me(c)).plus, true);
});

test("a refund that arrives while Stripe is down is retried", async (t) => {
  const { a, c } = await liveMember(t);
  const ch = a.stripe.bill("sub_a", 1);
  a.stripe.down = true;
  assert.equal((await refund(a, ch, "evt_r")).status, 500);
  a.stripe.down = false;
  assert.equal((await refund(a, ch, "evt_r")).refunded, true);
  assert.equal((await a.me(c)).plus, false);
});

test("everyone is limited only after a dated notice, then a 30-day tail for latecomers", () => {
  const env = { STRIPE_SECRET_KEY: "sk_live_x", STRIPE_PRICE_ID: "p", STRIPE_WEBHOOK_SECRET: "w", PLUS_ROLLOUT: "all" };
  const at = (iso, start = "2027-02-01") => P.plusRollout(env, "live", Date.parse(iso), start).stage;
  assert.equal(at("2027-06-01T12:00:00Z", null), "off"); // no date set: never
  assert.equal(at("2027-02-01T06:30:00Z"), "off"); // 11:30 PM Jan 31 in Colorado
  assert.equal(at("2027-02-01T07:30:00Z"), "grace");
  assert.equal(at("2027-03-02T12:00:00Z"), "grace");
  assert.equal(at("2027-03-03T12:00:00Z"), "all");
});

// ---- Pay first: email, pay, signed in, no code ----
function buyer(a, ip = "1.1.1.1") { // one browser, with its own cookies
  const jar = {};
  const keep = (r) => { for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(";")[0].split("="); if (/Max-Age=0/.test(c)) delete jar[k]; else jar[k] = v; } return r; };
  const h = () => ({ "CF-Connecting-IP": ip, Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ") });
  const send = async (_e, to, _h, text) => { a.mails.push({ to, text }); };
  return {
    jar,
    async join(email) {
      const url = new URL(SITE + "/api/plus/checkout" + Q);
      return keep(await P.handlePlusCheckout(new Request(url, { method: "POST", headers: h(), body: JSON.stringify({ email, kind: "stripe" }) }), a.env, url, send)).json();
    },
    async back(cs) {
      const url = new URL(SITE + "/api/plus/me" + Q + (cs ? `&checkout=${cs}` : ""));
      return keep(await P.handlePlusMe(new Request(url, { headers: h() }), a.env, url)).json();
    }
  };
}

test("pay first: signed in on return with no code, and still signed in later", async (t) => {
  const a = setup(t), b = buyer(a);
  const cs = csOf((await b.join("New@Example.com")).url);
  assert.equal((await b.back(cs)).confirm, "pending");
  a.stripe.pay(cs);
  const me = await b.back(cs);
  assert.deepEqual([me.confirm, me.plus, me.email], ["ok", true, "new@example.com"]);
  assert.equal(b.jar.pr_claim, undefined); // used up
  assert.equal((await b.back()).plus, true);
  assert.equal(a.mails.length, 0);
  // Renewals, cancels and refunds can find them.
  const sub = Object.values(a.stripe.subs)[0];
  assert.equal(sub.metadata.user_id, "1");
  sub.status = "canceled";
  await a.hook("customer.subscription.deleted", sub, 200);
  assert.equal((await b.back()).plus, false);
});

test("pay first works whichever arrives first, the webhook or the browser", async (t) => {
  const a = setup(t), b = buyer(a);
  const cs = csOf((await b.join("new@example.com")).url);
  a.stripe.pay(cs);
  assert.equal((await a.hook("checkout.session.completed", a.stripe.sessions[cs], 100)).adopted, "ok");
  assert.equal((await b.back(cs)).plus, true);
  await a.hook("checkout.session.completed", a.stripe.sessions[cs], 101); // again, late
  assert.equal((await b.back()).plus, true); // doesn't sign them out
  assert.equal(a.env.DB.raw.prepare("SELECT COUNT(*) n FROM subscribers").get().n, LIVE ? 1 : 0); // test money: not on the list
});

test("typing a member's email opens nothing: a code goes to the real owner", async (t) => {
  const a = setup(t), owner = buyer(a), thief = buyer(a, "6.6.6.6");
  const cs = csOf((await owner.join("mom@example.com")).url);
  a.stripe.pay(cs);
  await owner.back(cs);
  const r = await thief.join("mom@example.com");
  assert.deepEqual([r.needs, r.url], ["code", undefined]);
  assert.equal(a.mails.at(-1).to, "mom@example.com");
  assert.equal((await thief.back()).signed_in, false);
  // Nor does knowing her checkout id, with no cookie or with someone else's.
  assert.equal((await thief.back(cs)).confirm, "signed_out");
  await thief.join("thief@example.com");
  const me = await thief.back(cs);
  assert.deepEqual([me.confirm, me.plus], ["signed_out", false]);
});

test("a past member with old billing also needs a code", async (t) => {
  const a = setup(t), b = buyer(a);
  a.env.DB.raw.exec("INSERT INTO plus_users (email, stripe_customer_id) VALUES ('old@example.com','cus_old')");
  assert.equal((await b.join("old@example.com")).needs, "code");
});

test("a sign-in made before someone's first payment ends when they pay", async (t) => {
  const a = setup(t), early = await a.signIn("later@example.com"), b = buyer(a, "3.3.3.3");
  const cs = csOf((await b.join("later@example.com")).url);
  a.stripe.pay(cs);
  assert.equal((await b.back(cs)).plus, true);
  assert.equal((await a.me(early)).signed_in, false);
});

test("two taps share one checkout; changing the email closes the first", async (t) => {
  const a = setup(t), b = buyer(a);
  const one = await b.join("a@example.com"), two = await b.join("a@example.com");
  assert.equal(one.url, two.url);
  const three = await b.join("b@example.com");
  assert.notEqual(three.url, one.url);
  assert.equal(a.stripe.sessions[csOf(one.url)].status, "expired");
  a.stripe.pay(csOf(three.url));
  assert.match((await b.join("b@example.com")).url, /plus=welcome/); // paid already: no second checkout
});

test("two phones pay with one new email: one membership, and the owner is told to refund the other", async (t) => {
  const a = setup(t), b1 = buyer(a), b2 = buyer(a, "2.2.2.2");
  const c1 = csOf((await b1.join("us@example.com")).url), c2 = csOf((await b2.join("us@example.com")).url);
  a.stripe.pay(c1); assert.equal((await b1.back(c1)).plus, true);
  const extra = a.stripe.pay(c2);
  const me = await b2.back(c2);
  assert.deepEqual([me.confirm, me.signed_in], ["exists", false]);
  await a.hook("checkout.session.completed", a.stripe.sessions[c2], 100);
  const alerts = a.env.DB.raw.prepare("SELECT message FROM plus_feedback WHERE source = 'alert'").all();
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].message, new RegExp(extra));
  assert.equal((await b1.back()).plus, true);
});

test("a Ko-fi checkout in the same Stripe account never becomes a Plus membership", async (t) => {
  const a = setup(t);
  a.stripe.sub("sub_k", "active", "cus_k", "");
  assert.equal((await a.hook("checkout.session.completed", { id: "cs_k", customer: "cus_k", subscription: "sub_k", payment_status: "paid", customer_details: { email: "fan@example.com" } })).unmatched, true);
  assert.equal(a.env.DB.raw.prepare("SELECT COUNT(*) n FROM plus_users").get().n, 0);
});
