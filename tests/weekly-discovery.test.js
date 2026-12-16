import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDiscoveryRun, auditDiscoveryRun, WEEKLY_DISCOVERY_DEDUP_PREFIX, WEEKLY_DISCOVERY_KEY } from "../src/discovery-rules.js";

const row = (details, extra = {}) => ({ id: 1, ran_at: "2026-12-21 02:40:00", status: "success", details: JSON.stringify(details), ...extra });

test("dedup prefix matches the source key", () => {
  assert.equal(WEEKLY_DISCOVERY_DEDUP_PREFIX, `${WEEKLY_DISCOVERY_KEY}:`);
});

test("a clean run adds up and matches the review queue", () => {
  const s = summarizeDiscoveryRun(row({ started_at: "2026-12-21 02:00:00", cities: ["Erie", "Superior"], found: 7, queued: 4, duplicate: 2, skipped: 1, queued_ids: [10, 11, 12, 13] }));
  assert.equal(s.adds_up, true);
  assert.deepEqual(s.cities, ["Erie", "Superior"]);
  const a = auditDiscoveryRun(s, { pendingInWindow: 4, liveInWindow: 0 });
  assert.equal(a.ok, true);
  assert.deepEqual(a.problems, []);
});

test("counts that don't add up are flagged", () => {
  const a = auditDiscoveryRun(summarizeDiscoveryRun(row({ started_at: "2026-12-21 02:00:00", found: 7, queued: 4, duplicate: 1, skipped: 1 })));
  assert.equal(a.ok, false);
  assert.match(a.problems[0], /don't add up/);
});

test("a report that disagrees with the review queue is flagged", () => {
  const a = auditDiscoveryRun(summarizeDiscoveryRun(row({ started_at: "2026-12-21 02:00:00", found: 3, queued: 3, duplicate: 0, skipped: 0 })), { pendingInWindow: 2, liveInWindow: 0 });
  assert.equal(a.ok, false);
  assert.match(a.problems.join(" "), /review queue got 2/);
});

test("reported live-event writes are flagged", () => {
  const a = auditDiscoveryRun(summarizeDiscoveryRun(row({ started_at: "x", found: 1, queued: 1, duplicate: 0, skipped: 0, live_event_writes: 1 })));
  assert.match(a.problems.join(" "), /writes to live events/);
});

test("bad details JSON shows as an error, not a crash", () => {
  const s = summarizeDiscoveryRun({ id: 2, ran_at: "2026-12-21 02:40:00", status: "error", details: "{not json" });
  assert.match(s.error, /not valid JSON/);
  assert.equal(s.found, 0);
  assert.equal(auditDiscoveryRun(s).ok, false);
});
