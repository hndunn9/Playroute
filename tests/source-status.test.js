import { test } from "node:test";
import assert from "node:assert/strict";
import { duetSourceStatus, duetCadenceGraceDays, isDuetSource } from "../src/source-status.js";

test("only claude_duet sources count as Duet sources", () => {
  assert.equal(isDuetSource({ method: "claude_duet" }), true);
  assert.equal(isDuetSource({ method: "html" }), false);
  assert.equal(isDuetSource({}), false);
});

test("grace days follow cadence", () => {
  assert.equal(duetCadenceGraceDays("weekly-b"), 10);
  assert.equal(duetCadenceGraceDays("monthly"), 35);
  assert.equal(duetCadenceGraceDays(null), 35);
});

test("a monthly source that ran 20 days ago is fresh, not stale", () => {
  const r = duetSourceStatus({ cadence: "monthly", last_run_status: "ok", last_found: 10 }, 20);
  assert.equal(r.status, "fresh");
  assert.match(r.detail, /20d ago · 10 found/);
});

test("a weekly source that missed its run is stale", () => {
  assert.equal(duetSourceStatus({ cadence: "weekly-c", last_run_status: "ok" }, 12).status, "stale");
  assert.equal(duetSourceStatus({ cadence: "monthly", last_run_status: "ok" }, 40).status, "stale");
});

test("a failed run shows as error whatever its age", () => {
  assert.equal(duetSourceStatus({ cadence: "weekly-c", last_run_status: "error" }, 3).status, "error");
});

test("never run reads as stale", () => {
  assert.equal(duetSourceStatus({ cadence: "monthly" }, null).status, "stale");
});
