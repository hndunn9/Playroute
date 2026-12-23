import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "./helpers/d1.js";
import * as N from "../src/plus-notice.js";

test("the app and the server agree on the start date and notice length", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.equal(JSON.parse(/const PLUS_START_DATE = (.+?);/.exec(html)[1]), N.PLUS_START_DATE);
  assert.equal(Number(/const PLUS_NOTICE_DAYS = (\d+);/.exec(html)[1]), N.PLUS_NOTICE_DAYS);
});

test("the Sunday email carries the notice only before the start date", () => {
  const before = Date.parse("2027-01-10T15:00:00Z"), after = Date.parse("2027-02-07T15:00:00Z");
  assert.match(N.digestPlusNoticeHtml(before, "2027-02-01"), /Monday, February 1/);
  assert.match(N.digestPlusNoticeText(before, "2027-02-01").join("\n"), /plus=notice/);
  for (const [t, d] of [[after, "2027-02-01"], [before, null]]) {
    assert.equal(N.digestPlusNoticeHtml(t, d), "");
    assert.deepEqual(N.digestPlusNoticeText(t, d), []);
  }
});

const SITE = "https://playroute.co/api/plus/feedback";
function feedback() {
  const env = { DB: fakeD1(["2026-12-22-plus-feedback.sql"], `CREATE TABLE plus_funnel (fs_id TEXT NOT NULL, arm TEXT NOT NULL, step TEXT NOT NULL, detail TEXT, first_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (fs_id, step));
    CREATE TABLE visitor_first_seen (fs_id TEXT PRIMARY KEY, first_seen TEXT NOT NULL, prior_local INTEGER NOT NULL DEFAULT 0, last_seen TEXT NOT NULL, visit_days INTEGER NOT NULL DEFAULT 1);`) };
  const send = (body, ip = "1.1.1.1", q = "") => N.handlePlusFeedback(new Request(SITE + q, { method: "POST", headers: { "CF-Connecting-IP": ip }, body: JSON.stringify(body) }), env, new URL(SITE + q));
  return { env, send, rows: () => env.DB.raw.prepare("SELECT choice, message, email, source FROM plus_feedback").all().map((r) => ({ ...r })) };
}

test("feedback saves an answer, words, or both; email is optional", async () => {
  const { send, rows, env } = feedback();
  assert.equal((await send({ choice: "no", message: " Too much for us ", email: "A@Example.com" })).status, 200);
  assert.equal((await send({ choice: "yes" }, "2.2.2.2", "?ff_plus_notice=1")).status, 200);
  assert.deepEqual(rows(), [
    { choice: "no", message: "Too much for us", email: "a@example.com", source: "app" },
    { choice: "yes", message: null, email: null, source: "preview" }]);
  assert.equal((await send({})).status, 400);
  assert.equal((await send({ choice: "constructor" })).status, 400);
  assert.equal((await send({ message: "hi", email: "nope" })).status, 400);
  const admin = await (await N.handleAdminPlusFeedback(env)).json();
  assert.deepEqual(admin.counts, [{ choice: "no", n: 1 }]); // previews aren't counted
  assert.equal(admin.notes.length, 2);
});

test("feedback is limited per connection", async () => {
  const { send, rows } = feedback();
  for (let i = 0; i < 9; i++) await send({ message: "x" + i });
  assert.equal(rows().length, 5);
});

test("pilot numbers: each step once per browser, return rate only for week-old visitors", async () => {
  const { env } = feedback();
  const id = (c) => c.repeat(32);
  const add = (c, days, visits) => env.DB.raw.prepare("INSERT INTO visitor_first_seen VALUES (?, date('now', ?), 0, date('now'), ?)").run(id(c), `-${days} days`, visits);
  add("a", 20, 3); add("b", 20, 1); add("c", 1, 1); add("d", 20, 2);
  env.DB.raw.prepare("UPDATE visitor_first_seen SET last_seen = date(first_seen, '+2 days') WHERE fs_id = ?").run(id("b")); // back within the free week only
  for (const [c, g] of [["a", "limited"], ["b", "limited"], ["c", "limited"], ["d", "open"]]) await N.recordPlusStep(env, id(c), g, "assigned");
  const step = (c, body) => N.handlePlusStep(new Request("https://playroute.co/api/plus/step", { method: "POST", headers: { Cookie: `x=1; pr_fs=${id(c)}.2026-12-01.0` }, body: JSON.stringify(body) }), env);
  await step("a", { step: "paid", group: "limited" }); await step("a", { step: "paid", group: "limited" });
  await step("a", { step: "hax", group: "limited" }); await step("b", { step: "paid", group: "hax" });
  const s = await N.pilotStats(env);
  const lim = s.groups.find((x) => x.grp === "limited");
  assert.deepEqual([lim.visitors, lim.week_old, lim.came_back], [3, 2, 1]);
  assert.deepEqual(s.steps.filter((x) => x.step !== "assigned").map((x) => ({ ...x })), [{ grp: "limited", step: "paid", n: 1 }]);
});
