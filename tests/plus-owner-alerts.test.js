import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { fakeD1 } from "./helpers/d1.js";
import { fakeStripe } from "./helpers/stripe.js";
import { handleStripeWebhook } from "../src/plus.js";
import { sendOwnerAlerts } from "../src/plus-owner-alerts.js";

function setup(t) {
  const stripe = fakeStripe(true), mails = [];
  const real = globalThis.fetch;
  globalThis.fetch = stripe.fetch;
  t.after(() => { globalThis.fetch = real; });
  t.mock.method(console, "error", () => {});
  const env = {
    DB: fakeD1(["2026-12-13-playroute-plus.sql", "2026-12-13-plus-renewal-notices.sql", "2026-12-22-plus-login-limits.sql", "2026-12-22-plus-feedback.sql"],
      "CREATE TABLE subscribers (id INTEGER PRIMARY KEY, email TEXT UNIQUE, active INTEGER, unsubscribed_at TEXT);"),
    STRIPE_SECRET_KEY: "sk_live_x", STRIPE_WEBHOOK_SECRET: "whsec_t"
  };
  env.DB.raw.exec("INSERT INTO plus_users (id, email, created_at) VALUES (1, 'parent@example.com', datetime('now'))");
  const a = {
    env, stripe, mails, down: false,
    send: async (_e, to, html, text, subject) => { if (a.down) throw new Error("Resend down"); mails.push({ to, html, text, subject }); },
    alerts: () => sendOwnerAlerts(env, a.send),
    async hook(type, object) {
      const body = JSON.stringify({ id: `evt_${++stripe.n}`, type, created: 100, livemode: true, data: { object } });
      const ts = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", "whsec_t").update(`${ts}.${body}`).digest("hex");
      const r = await handleStripeWebhook(new Request("https://playroute.co/api/stripe-webhook", { method: "POST", body, headers: { "Stripe-Signature": `t=${ts},v1=${v1}` } }), env);
      assert.equal(r.status, 200);
    },
    async join() { const s = stripe.sub("sub_a", "active", "cus_x", 1); await a.hook("customer.subscription.created", s); return s; },
    subjects: () => mails.map((m) => m.subject)
  };
  return a;
}

test("a new member emails the owner once, even when Stripe's events land together", async (t) => {
  const a = setup(t), s = await a.join();
  await Promise.all([a.alerts(), a.alerts(), a.alerts()]);
  await a.hook("customer.subscription.updated", s);
  await a.alerts();
  assert.deepEqual(a.subjects(), ["New Playroute Plus member"]);
  assert.equal(a.mails[0].to, "hello@playroute.co");
  assert.match(a.mails[0].text, /parent@example\.com joined .*\$20\.00 a year/);
});

test("an email that fails is sent by the next run", async (t) => {
  const a = setup(t);
  await a.join();
  a.down = true;
  assert.deepEqual(await a.alerts(), []);
  a.down = false;
  await a.alerts();
  assert.deepEqual(a.subjects(), ["New Playroute Plus member"]);
});

test("turning off renewal, then the membership ending, are one email each", async (t) => {
  const a = setup(t), s = await a.join();
  await a.alerts();
  s.cancel_at_period_end = true;
  await a.hook("customer.subscription.updated", s); await a.alerts(); await a.alerts();
  s.status = "canceled";
  await a.hook("customer.subscription.deleted", s); await a.alerts(); await a.alerts();
  assert.deepEqual(a.subjects(), ["New Playroute Plus member", "A Plus member turned off renewal", "A Plus membership ended"]);
});

test("a full refund says refunded, once; a partial refund says nothing", async (t) => {
  const a = setup(t), s = await a.join();
  await a.alerts();
  const charge = a.stripe.bill("sub_a", 1);
  await a.hook("charge.refunded", { ...charge, refunded: false }); await a.alerts();
  assert.equal(a.mails.length, 1);
  await a.hook("charge.refunded", charge); await a.alerts();
  await a.hook("customer.subscription.deleted", s); await a.alerts();
  assert.deepEqual(a.subjects(), ["New Playroute Plus member", "A Plus membership was refunded"]);
});

test("a failed renewal and a paid-twice alert reach the owner", async (t) => {
  const a = setup(t), s = await a.join();
  await a.alerts();
  s.status = "past_due";
  await a.hook("customer.subscription.updated", s);
  a.env.DB.raw.exec("INSERT INTO plus_feedback (created_at, message, source) VALUES (datetime('now'), 'A member paid <twice>', 'alert'), (datetime('now'), 'Nice idea', 'app')");
  await a.alerts(); await a.alerts();
  assert.deepEqual(a.subjects(), ["New Playroute Plus member", "A Plus renewal payment failed", "Plus payment needs your attention"]);
  assert.match(a.mails[2].html, /paid &lt;twice&gt;/);
});

test("test purchases, and a first payment that never cleared, send nothing", async (t) => {
  const a = setup(t);
  a.env.DB.raw.exec("INSERT INTO plus_entitlements (user_id, status, source, stripe_subscription_id, updated_at) VALUES (1, 'active', 'stripe_test', 'sub_t', datetime('now'))");
  await a.alerts();
  a.env.DB.raw.exec("UPDATE plus_entitlements SET source = 'stripe', status = 'canceled'");
  await a.alerts();
  assert.equal(a.mails.length, 0);
});
