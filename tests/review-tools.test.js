// npm test   (node --test tests/*.test.js)
import test from "node:test";
import assert from "node:assert/strict";
import { normalizePendingEdit, findDuplicateHints, duplicateScope, archiveColumns, weekdayFor, normalizeStartTime } from "../src/review-tools.js";

test("edit keeps only the fields sent, and trims blanks to null", () => {
  const out = normalizePendingEdit({ title: "  Lego Club ", note: "" });
  assert.deepEqual(out, { title: "Lego Club", note: null });
});

test("edit fixes a one-time event's weekday from its date", () => {
  const out = normalizePendingEdit({ event_date: "2026-12-19" }, { recurrence: "dated", day_of_week: "Monday" });
  assert.equal(out.day_of_week, "Saturday");
  assert.equal(weekdayFor("2026-12-16"), "Wednesday");
});

test("edit turns times into 24h and fills the shown time", () => {
  assert.equal(normalizeStartTime("10:30 AM"), "10:30");
  assert.equal(normalizeStartTime("5 pm"), "17:00");
  const out = normalizePendingEdit({ start_time: "5:00 PM" }, {});
  assert.equal(out.start_time, "17:00");
  assert.equal(out.display_time, "5:00 PM");
});

test("edit rejects values the database would misread", () => {
  assert.throws(() => normalizePendingEdit({ age_min: 6 }, { age_max: 3 }), /higher/);
  assert.throws(() => normalizePendingEdit({ event_date: "12/19/2026" }), /YYYY-MM-DD/);
  assert.throws(() => normalizePendingEdit({ category: "zoo" }), /Category/);
  assert.throws(() => normalizePendingEdit({ source_url: "javascript:alert(1)" }), /Link/);
  assert.throws(() => normalizePendingEdit({ season_start: "6/1" }), /MM-DD/);
});

test("switching to a recurring series clears the single date", () => {
  const out = normalizePendingEdit({ recurrence: "weekly", day_of_week: "Tuesday" }, { recurrence: "dated", event_date: "2026-12-22" });
  assert.equal(out.event_date, null);
});

const base = { city: "Denver", source: "Denver Public Library — Central", title: "Toddler Storytime", start_time: "10:00", recurrence: "dated" };

test("same place, date and time is a likely duplicate", () => {
  const pending = [{ ...base, id: 1, event_date: "2026-12-19" }];
  const live = [{ ...base, id: 900, event_date: "2026-12-19" }];
  const hints = findDuplicateHints(pending, live).get(1);
  assert.equal(hints[0].level, "likely");
  assert.equal(hints[0].id, 900);
});

test("same title at another branch is not flagged", () => {
  const pending = [{ ...base, id: 1, event_date: "2026-12-19" }];
  const live = [{ ...base, id: 900, event_date: "2026-12-19", source: "Denver Public Library — Park Hill" }];
  assert.equal(findDuplicateHints(pending, live).get(1), undefined);
});

test("same day and place at another time asks for a check", () => {
  const pending = [{ ...base, id: 1, event_date: "2026-12-19", start_time: "11:00" }];
  const live = [{ ...base, id: 900, event_date: "2026-12-19" }];
  assert.equal(findDuplicateHints(pending, live).get(1)[0].level, "check");
});

test("a live weekly series covers a pending one-time date", () => {
  const pending = [{ ...base, id: 1, event_date: "2026-12-19" }];
  const live = [{ ...base, id: 900, recurrence: "weekly", day_of_week: "Saturday", event_date: null }];
  assert.equal(findDuplicateHints(pending, live).get(1)[0].level, "likely");
});

test("dates of one program in the queue aren't flagged against each other", () => {
  const pending = [
    { ...base, id: 1, source_id: 7, event_date: "2026-12-19" },
    { ...base, id: 2, source_id: 7, event_date: "2026-12-26" }
  ];
  assert.equal(findDuplicateHints(pending, []).size, 0);
});

test("the same event queued twice is flagged against the queue", () => {
  const pending = [
    { ...base, id: 1, source_id: 7, event_date: "2026-12-19" },
    { ...base, id: 2, source_id: null, event_date: "2026-12-19" }
  ];
  const hints = findDuplicateHints(pending, []);
  assert.equal(hints.get(1)[0].kind, "pending");
  assert.equal(hints.get(2)[0].id, 1);
});

test("change requests get no duplicate hints", () => {
  const pending = [{ ...base, id: 1, event_date: "2026-12-19", change_type: "update" }];
  assert.equal(findDuplicateHints(pending, [{ ...base, id: 900, event_date: "2026-12-19" }]).size, 0);
});

test("duplicate scope covers the queued cities and date span", () => {
  const s = duplicateScope([{ city: "Denver", event_date: "2026-12-20" }, { city: "Erie", event_date: "2026-12-18" }, { city: "Denver", recurrence: "weekly" }]);
  assert.deepEqual(s, { cities: ["Denver", "Erie"], minDate: "2026-12-18", maxDate: "2026-12-20" });
});

test("archive copies only columns both tables have, in events order", () => {
  assert.deepEqual(archiveColumns(["id", "title", "new_col", "event_date"], ["event_date", "id", "title", "archived_at"]), ["id", "title", "event_date"]);
});
