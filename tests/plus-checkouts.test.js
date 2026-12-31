import test from "node:test";
import assert from "node:assert/strict";
import { summarizeCheckouts, handleAdminPlusCheckouts } from "../src/plus.js";

const NOW = Date.UTC(2027, 0, 5, 18), at = (min) => NOW / 1000 - min * 60;
const cs = (id, email, min, over = {}) => ({ id, mode: "subscription", status: "expired", payment_status: "unpaid", livemode: true, created: at(min),
  customer_email: email, success_url: "https://playroute.co/?plus=welcome&checkout={CHECKOUT_SESSION_ID}", ...over });

test("one row per person, with who paid, who left and who is still there", () => {
  const { summary, rows } = summarizeCheckouts([
    cs("1", "left@x.co", 3000), cs("2", "Left@x.co", 90, { status: "open" }),
    cs("3", "paid@x.co", 500), cs("4", "paid@x.co", 400, { status: "complete", payment_status: "paid" }), cs("5", "paid@x.co", 200),
    cs("6", "now@x.co", 5, { status: "open" }),
    cs("7", null, 700, { customer: "cus_1" }),
    cs("8", "me@x.co", 10), cs("9", "t@x.co", 10, { livemode: false }),
    cs("10", "kofi@x.co", 10, { mode: "payment", success_url: "https://ko-fi.com/ok" })
  ], { now: NOW, emails: { cus_1: "member@x.co" }, tester: (e) => e === "me@x.co" });
  assert.deepEqual(summary, { started: 4, paid: 1, left: 2, open: 1, tests: 2 });
  const by = Object.fromEntries(rows.map((r) => [r.email, r]));
  assert.equal(by["left@x.co"].state, "left"); assert.equal(by["left@x.co"].tries, 2);
  assert.equal(by["paid@x.co"].state, "paid"); assert.equal(by["now@x.co"].state, "open");
  assert.equal(by["member@x.co"].state, "left"); assert.equal(by["kofi@x.co"], undefined);
});

test("needs the admin sign-in, and reads every Stripe page", async (t) => {
  const real = globalThis.fetch, calls = [];
  t.after(() => { globalThis.fetch = real; });
  const t0 = Date.now() / 1000;
  globalThis.fetch = async (u) => {
    calls.push(new URL(u).searchParams);
    return Response.json(calls.length === 1 ? { data: [{ ...cs("a", "a@x.co", 0), created: t0 - 9000 }], has_more: true } : { data: [{ ...cs("b", "b@x.co", 0), created: t0 - 9900 }], has_more: false });
  };
  const env = { ADMIN_TOKEN: "s", STRIPE_SECRET_KEY: "sk_live_x", DB: { prepare: () => ({ all: async () => ({ results: [] }) }) } };
  const url = new URL("https://playroute.co/api/admin/plus/checkouts?days=7");
  assert.equal((await handleAdminPlusCheckouts(new Request(url), env, url)).status, 401);
  assert.equal(calls.length, 0);
  const d = await (await handleAdminPlusCheckouts(new Request(url, { headers: { "X-Admin-Token": "s" } }), env, url)).json();
  assert.equal(d.summary.left, 2);
  assert.equal(calls[1].get("starting_after"), "a");
  assert.ok(Number(calls[0].get("created[gte]")) > t0 - 8 * 86400);
});
