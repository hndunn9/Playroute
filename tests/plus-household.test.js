// Household memberships (src/plus-household.js + the handlers in src/plus.js),
// run on real SQL with a stand-in Stripe, like tests/plus-flow.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { fakeD1 } from "./helpers/d1.js";
import { fakeStripe } from "./helpers/stripe.js";
import * as P from "../src/plus.js";
import * as H from "../src/plus-household.js";

const SITE = "https://playroute.co";
const Q = "?ff_plus=1";
const LIVE = P.PLUS_PUBLIC;

function setup(t, over = {}) {
  const stripe = fakeStripe(LIVE), mails = [];
  const real = globalThis.fetch;
  globalThis.fetch = stripe.fetch;
  t.after(() => { globalThis.fetch = real; });
  t.mock.method(console, "error", () => {});
  const env = {
    DB: fakeD1(["2026-12-13-playroute-plus.sql", "2026-12-13-plus-renewal-notices.sql", "2026-12-22-plus-login-limits.sql",
      "2026-12-22-plus-feedback.sql", "2027-01-02-plus-households.sql"],
      "CREATE TABLE subscribers (id INTEGER PRIMARY KEY, email TEXT UNIQUE, active INTEGER, unsubscribed_at TEXT);"),
    STRIPE_SECRET_KEY: LIVE ? "sk_live_x" : "sk_test_x", STRIPE_PRICE_ID: "price_1", STRIPE_WEBHOOK_SECRET: "whsec_t",
    PLUS_ROLLOUT: "50", PLUS_HOUSEHOLDS: "on", ADMIN_TOKEN: "adm", ...over
  };
  const send = async (_e, to, _h, text) => { mails.push({ to, text }); };
  const req = (path, { cookie, body, method = "POST", headers = {} } = {}) => [
    new Request(SITE + path, { method, headers: { "CF-Connecting-IP": "1.1.1.1", ...(cookie ? { Cookie: cookie } : {}), ...headers }, ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}) }),
    env, new URL(SITE + path)];
  const cookieOf = (r) => r.headers.get("Set-Cookie").split(";")[0];
  const a = {
    env, stripe, mails, req,
    async signIn(email) {
      await P.handlePlusLogin(...req("/api/plus/login" + Q, { body: { email } }), send);
      const code = /code is (\d{6})/.exec(mails.at(-1).text)[1];
      const r = await P.handlePlusVerify(...req("/api/plus/verify" + Q, { body: { email, code } }));
      assert.equal(r.status, 200);
      return cookieOf(r);
    },
    async payer(email = "holly@example.com") {
      const c = await a.signIn(email);
      const cs = (await (await P.handlePlusCheckout(...req("/api/plus/checkout" + Q, { cookie: c, body: { kind: "stripe" } }))).json()).url.split("/").pop();
      stripe.pay(cs);
      assert.equal((await a.me(c, cs)).plus, true);
      return c;
    },
    me: async (cookie, cs) => (await P.handlePlusMe(...req("/api/plus/me" + Q + (cs ? `&checkout=${cs}` : ""), { cookie, method: "GET" }))).json(),
    hh: async (cookie, body) => {
      const r = await P.handlePlusHousehold(...req("/api/plus/household" + Q, body ? { cookie, body } : { cookie, method: "GET" }), send);
      return { status: r.status, ...(await r.json()) };
    },
    invite: (cookie, email) => a.hh(cookie, { action: "invite", email }),
    link: (to) => /(https:\/\/\S+\/plus\/join\S+)/.exec([...mails].reverse().find((m) => m.to === to).text)[1],
    async join(url, method = "POST") {
      const u = new URL(url);
      return P.handlePlusJoin(new Request(url, { method }), env, u);
    },
    async hook(type, object, created = 100, id = `evt_${++stripe.n}`) {
      const body = JSON.stringify({ id, type, created, livemode: LIVE, data: { object } });
      const ts = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", env.STRIPE_WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex");
      const r = await P.handleStripeWebhook(new Request(SITE + "/api/stripe-webhook", { method: "POST", body, headers: { "Stripe-Signature": `t=${ts},v1=${v1}` } }), env);
      return { status: r.status, ...(await r.json()) };
    },
    sessions: (email) => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM plus_sessions s JOIN plus_users u ON u.id = s.user_id WHERE u.email = ?").get(email).n,
    age: (sql) => env.DB.raw.exec(sql),
    cookieOf
  };
  return a;
}

test("the payer invites by email; the invite link signs the person in with Plus, no card", async (t) => {
  const a = setup(t), owner = await a.payer();
  const view = await a.hh(owner);
  assert.equal(view.role, "owner");
  assert.equal(view.spots_left, 2);
  const inv = await a.invite(owner, "Partner@Example.com");
  assert.equal(inv.sent, "partner@example.com");
  assert.equal(inv.members[0].state, "invited");
  const url = a.link("partner@example.com");
  // Opening the link (an email scanner) changes nothing; pressing Join does.
  const get = await a.join(url, "GET");
  assert.equal(get.status, 200);
  assert.match(await get.text(), /Join holly@example\.com's household/);
  const post = await a.join(url);
  assert.equal(post.status, 303);
  assert.match(post.headers.get("Location"), /plus=joined/);
  const member = a.cookieOf(post);
  const me = await a.me(member);
  assert.equal(me.plus, true);
  assert.equal(me.household_role, "member");
  assert.equal(me.shared_by, "holly@example.com");
  // The link works once.
  assert.equal((await a.join(url)).status, 400);
  const after = await a.hh(owner);
  assert.equal(after.size, 2);
  assert.equal(after.spots_left, 1);
  // Members see Plus events, can't open billing and can't change the household.
  const portal = await P.handlePlusPortal(...a.req("/api/plus/portal" + Q, { cookie: member }));
  assert.equal(portal.status, 403);
  assert.equal((await a.invite(member, "friend@example.com")).status, 403);
});

test("an invited person who signs in with a code joins too, and isn't sent to checkout", async (t) => {
  const a = setup(t), owner = await a.payer();
  await a.invite(owner, "kid@example.com");
  const r = await P.handlePlusCheckout(...a.req("/api/plus/checkout" + Q, { body: { email: "kid@example.com", kind: "stripe" } }), async (_e, to, _h, text) => a.mails.push({ to, text }));
  assert.equal((await r.json()).needs, "code");
  const kid = await a.signIn("kid@example.com");
  assert.equal((await a.me(kid)).household_role, "member");
});

test("a household is 3 people at most, the payer included", async (t) => {
  const a = setup(t), owner = await a.payer();
  await a.invite(owner, "a@example.com");
  await a.invite(owner, "b@example.com");
  const third = await a.invite(owner, "c@example.com");
  assert.equal(third.status, 409);
  assert.equal(third.code, "full");
  // Cancelling an invite nobody used frees the spot.
  const { members } = await a.hh(owner);
  await a.hh(owner, { action: "cancel", id: members.find((m) => m.email === "b@example.com").id });
  assert.equal((await a.invite(owner, "c@example.com")).status, 200);
});

test("swaps are limited: 4 different people a year, then the next change date is shown", async (t) => {
  const a = setup(t), owner = await a.payer();
  const addAndJoin = async (email) => { assert.equal((await a.invite(owner, email)).status, 200); await a.join(a.link(email)); };
  const remove = async (email) => {
    const { members } = await a.hh(owner);
    assert.equal((await a.hh(owner, { action: "remove", id: members.find((m) => m.email === email).id })).status, 200);
  };
  await addAndJoin("p1@example.com");
  await addAndJoin("p2@example.com");
  await remove("p1@example.com");
  await addAndJoin("p3@example.com");
  await remove("p2@example.com");
  await addAndJoin("p4@example.com");
  await remove("p3@example.com");
  // Removing always works, but filling the seat a fifth time this year doesn't.
  const blocked = await a.invite(owner, "p5@example.com");
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, "swaps");
  assert.ok(blocked.next_change_on);
  // Bringing back someone who was in the household this year isn't a new change.
  assert.equal((await a.invite(owner, "p1@example.com")).status, 200);
  // A year later the oldest join no longer counts.
  a.age(`UPDATE plus_household_members SET joined_at = datetime('now','-400 days') WHERE joined_at IS NOT NULL AND email IN ('p1@example.com','p2@example.com')`);
  const { members } = await a.hh(owner);
  await a.hh(owner, { action: "cancel", id: members.find((m) => m.email === "p1@example.com" && m.state === "invited").id });
  assert.equal((await a.invite(owner, "p5@example.com")).status, 200);
});

test("3 devices per person: a fourth sign-in signs out the oldest", async (t) => {
  const a = setup(t), owner = await a.payer();
  const first = owner;
  await a.signIn("holly@example.com");
  await a.signIn("holly@example.com");
  assert.equal(a.sessions("holly@example.com"), 3);
  const fourth = await a.signIn("holly@example.com");
  assert.equal(a.sessions("holly@example.com"), 3);
  assert.equal((await a.me(fourth)).plus, true);
  // The oldest device is signed out. (Same-second sign-ins go by insert order.)
  assert.equal((await a.me(first)).signed_in, false);
  const log = a.env.DB.raw.prepare("SELECT SUM(signed_out_devices) AS n FROM plus_signins").get().n;
  assert.equal(log, 1);
});

test("a full refund ends Plus for the whole household", async (t) => {
  const a = setup(t), owner = await a.payer();
  await a.invite(owner, "partner@example.com");
  const member = a.cookieOf(await a.join(a.link("partner@example.com")));
  assert.equal((await a.me(member)).plus, true);
  const sub = Object.keys(a.stripe.subs)[0];
  const charge = a.stripe.bill(sub, 1);
  assert.equal((await a.hook("charge.refunded", charge)).status, 200);
  assert.equal((await a.me(owner)).plus, false);
  const me = await a.me(member);
  assert.equal(me.plus, false);
  // Only the payer gets billing emails: the household member has no membership row of their own.
  const rows = a.env.DB.raw.prepare("SELECT u.email FROM plus_entitlements e JOIN plus_users u ON u.id = e.user_id").all().map((r) => r.email);
  assert.deepEqual(rows, ["holly@example.com"]);
});

test("a member can leave, and someone with their own Plus or another household can't be added", async (t) => {
  const a = setup(t), owner = await a.payer();
  const other = await a.payer("other@example.com");
  assert.equal((await a.invite(owner, "other@example.com")).code, "unavailable");
  await a.invite(other, "shared@example.com");
  await a.join(a.link("shared@example.com"));
  assert.equal((await a.invite(owner, "shared@example.com")).code, "unavailable");
  const shared = await a.signIn("shared@example.com");
  assert.equal((await a.hh(shared, { action: "leave" })).left, true);
  assert.equal((await a.me(shared)).plus, false);
  assert.equal((await a.invite(owner, "shared@example.com")).status, 200);
});

test("invites expire after 7 days and can be sent again", async (t) => {
  const a = setup(t), owner = await a.payer();
  await a.invite(owner, "late@example.com");
  const old = a.link("late@example.com");
  a.age(`UPDATE plus_household_members SET invite_expires_at = datetime('now','-1 minute'), last_sent_at = datetime('now','-8 days')`);
  assert.equal((await a.join(old)).status, 400);
  const { members } = await a.hh(owner);
  assert.equal(members[0].state, "expired");
  assert.equal((await a.hh(owner, { action: "resend", id: members[0].id })).status, 200);
  // A second resend right away waits a few minutes.
  assert.equal((await a.hh(owner, { action: "resend", id: members[0].id })).status, 429);
  assert.equal((await a.join(a.link("late@example.com"))).status, 303);
});

test("households off: live pages read nothing new and devices aren't limited", async (t) => {
  const a = setup(t, { PLUS_HOUSEHOLDS: "off" });
  if (!LIVE) return; // previews always have households
  const c = await a.signIn("x@example.com");
  for (let i = 0; i < 3; i++) await a.signIn("x@example.com");
  assert.equal(a.sessions("x@example.com"), 4);
  assert.equal((await a.hh(c)).status, 404);
  assert.equal((await a.me(c)).household_role, null);
});

test("summary: spots, swaps and admin flags", () => {
  const now = Date.parse("2027-06-01T00:00:00Z");
  const d = (days) => new Date(now - days * 864e5).toISOString();
  const rows = [
    { id: 1, owner_user_id: 9, email: "a@x.co", joined_at: d(300), removed_at: d(200), invite_expires_at: d(293) },
    { id: 2, owner_user_id: 9, email: "b@x.co", joined_at: d(250), removed_at: null },
    { id: 3, owner_user_id: 9, email: "c@x.co", joined_at: d(100), removed_at: d(50) },
    { id: 4, owner_user_id: 9, email: "d@x.co", joined_at: d(40), removed_at: null }
  ];
  const s = H.householdSummary(rows, now);
  assert.equal(s.size, 3);
  assert.equal(s.swaps_used, 2);
  assert.equal(s.swap_limit_reached, true);
  assert.equal(s.next_change_on.slice(0, 10), new Date(now + 65 * 864e5).toISOString().slice(0, 10));
  const admin = H.householdAdmin(rows, [{ owner: 9, n: 14, signed_out: 1 }, { owner: 5, n: 2, signed_out: 5 }], now);
  assert.deepEqual(admin[9].flags, ["swap_limit", "signins"]);
  assert.deepEqual(admin[5].flags, ["devices"]);
  assert.equal(H.HOUSEHOLD_MAX, 3);
  assert.equal(H.householdsOn("live", { PLUS_HOUSEHOLDS: "on" }), true);
  assert.equal(H.householdsOn("live", {}), false);
  assert.equal(H.householdsOn("off", { PLUS_HOUSEHOLDS: "on" }), false);
});

test("admin renewals show household size and flags", async (t) => {
  const a = setup(t), owner = await a.payer();
  await a.invite(owner, "partner@example.com");
  await a.join(a.link("partner@example.com"));
  const r = await P.handleAdminPlusRenewals(...a.req("/api/admin/plus/renewals?days=400", { method: "GET", headers: { "X-Admin-Token": "adm" } }), async () => {});
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.households_on, LIVE);
  if (LIVE) assert.equal(d.upcoming[0].household.size, 2);
});
