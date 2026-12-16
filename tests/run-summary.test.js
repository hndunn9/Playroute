import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RUN_BUCKETS, emptyRunCounts, tallyIngestResult, ingestCandidate } from "../src/pipeline.js";

const sum = (c) => RUN_BUCKETS.reduce((n, b) => n + c[b], 0);

test("every ingest outcome lands in exactly one bucket, so found equals the sum", () => {
  const results = [
    { queued: true, severity: "warn" },
    { queued: true, severity: "clean" },
    { queued: false, reason: "duplicate-in-events" },
    { queued: false, reason: "already-seen" },
    { queued: false, reason: "blocked-by-validation" },
    { queued: false, reason: "skipped-by-rule" },
    { queued: false, reason: "skipped-learned" },
    { queued: false, reason: "filtered", filter: "cancelled" },
    { queued: false, reason: "something-new" },
    { queued: false }
  ];
  const c = emptyRunCounts();
  for (const r of results) tallyIngestResult(c, r);
  assert.equal(sum(c), results.length);
  assert.equal(c.queued, 2);
  assert.equal(c.warnings, 1);
  assert.equal(c.alreadySeen, 1);
  assert.equal(c.skippedByReview, 2);
  assert.equal(c.filtered, 1);
  assert.deepEqual(c.filteredBy, { cancelled: 1 });
  assert.equal(c.other, 2);
});

// Fake D1: pending_events INSERT ... ON CONFLICT(dedup_key) DO NOTHING.
function fakeEnv() {
  const keys = new Set();
  return {
    keys,
    DB: {
      prepare: (sql) => ({
        bind: (...args) => ({
          run: async () => {
            if (!/INSERT INTO pending_events/.test(sql)) return { meta: { changes: 0 } };
            const key = args[15];
            if (keys.has(key)) return { meta: { changes: 0 } };
            keys.add(key);
            return { meta: { changes: 1 } };
          }
        })
      })
    }
  };
}
const emptyLive = { exact: new Set(), datedAny: new Set(), datedSlot: new Map(), weekly: new Map(), sameDay: new Map(), recurring: new Map() };
const source = { id: 57, source_key: "test_src", confidence: "trusted" };
const ev = () => ({
  title: "Toddler Story Time", city: "Erie", category: "library", cost: "free",
  age_min: 0, age_max: 5, day_of_week: "Tuesday", event_date: "2027-01-05",
  start_time: "10:00", display_time: "10:00 AM", recurrence: "dated",
  source: "Test Library", source_url: "https://example.org/e/1"
});

test("a repeat of the same event in one run counts as already seen, not nothing", async () => {
  const env = fakeEnv();
  const ctx = { existingKeys: new Set(), live: emptyLive };
  const c = emptyRunCounts();
  tallyIngestResult(c, await ingestCandidate(env, source, ev(), ctx));
  tallyIngestResult(c, await ingestCandidate(env, source, ev(), ctx));
  assert.equal(c.queued, 1);
  assert.equal(c.alreadySeen, 1);
  assert.equal(sum(c), 2);
});

test("an insert that hits ON CONFLICT reports already-seen", async () => {
  const env = fakeEnv();
  await ingestCandidate(env, source, ev(), { existingKeys: new Set(), live: emptyLive });
  // A fresh context (e.g. a parallel run) doesn't know the key yet; the DB conflict still gets reported.
  const r = await ingestCandidate(env, source, ev(), { existingKeys: new Set(), live: emptyLive });
  assert.equal(r.queued, false);
  assert.equal(r.reason, "already-seen");
});

// The admin's Run alert text, pulled from public/admin.html.
function loadRunSummaryText() {
  const html = readFileSync(new URL("../public/admin.html", import.meta.url), "utf8");
  const start = html.indexOf("const RUN_SUMMARY_LABELS");
  const end = html.indexOf("// Runs a single source in its own Worker invocation");
  assert.ok(start > 0 && end > start, "runSummaryText block not found in admin.html");
  return new Function(`${html.slice(start, end)}; return runSummaryText;`)();
}

test("admin Run summary lists every bucket that adds up to found", () => {
  const runSummaryText = loadRunSummaryText();
  const text = runSummaryText({ found: 5, queued: 0, skippedDuplicate: 4, alreadySeen: 1, skippedByReview: 0, blockedInvalid: 0, filtered: 0, other: 0 });
  assert.equal(text, "✅ Found 5\n• 0 queued new for review\n• 4 already live\n• 1 already in your review queue or reviewed before");
});

test("admin Run summary shows a gap from an older Worker as not counted", () => {
  const runSummaryText = loadRunSummaryText();
  const text = runSummaryText({ found: 5, queued: 1, skippedDuplicate: 2 });
  assert.match(text, /• 2 not counted$/);
});
