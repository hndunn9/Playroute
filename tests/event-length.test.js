import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { minutesFromDisplay, eventMinutes } from "../src/event-length.js";
import { fakeD1 } from "./helpers/d1.js";

test("reads the length from the displayed time", () => {
  for (const [start, shown, mins] of [
    ["10:00", "10:00 AM – 4:00 PM", 360], ["13:00", "1:00 – 6:00 PM", 300], ["10:45", "10:45 am - 12 pm", 75],
    ["15:30", "3:30pm – 4:00pm", 30], ["12:00", "12:00 – 4:00 PM", 240], ["17:00", "5:00 – 9:00 PM (last entry 8:30)", 240]
  ]) assert.equal(minutesFromDisplay(start, shown), mins, shown);
});

test("doesn't guess", () => {
  for (const [start, shown] of [
    ["11:30", "11:30 AM (noon countdown)"], ["17:00", "5:00, 6:30 & 8:00 PM"], ["13:00", "1:00 – 2:30 PM or 3:00 – 4:30 PM"],
    ["09:00", "10:00 AM – 4:00 PM"], [null, "10:00 AM – 4:00 PM"], ["10:00", null]
  ]) assert.equal(minutesFromDisplay(start, shown), null, String(shown));
  assert.equal(eventMinutes({ duration_minutes: 90, start_time: "10:00", display_time: "10:00 AM – 4:00 PM" }), 90);
});

// Runs the Worker's own upsertEvent on real SQL.
const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const from = src.indexOf("async function upsertEvent");
const upsertEvent = new Function("eventMinutes", `${src.slice(from, src.indexOf("\n}\n", from) + 2)}; return upsertEvent;`)(eventMinutes);

test("saving an event keeps its length, and a re-save without one doesn't erase it", async () => {
  const DB = fakeD1([], `CREATE TABLE events (id INTEGER PRIMARY KEY, title, source, city, category, cost, age_min, age_max, day_of_week,
    start_time, display_time, recurrence, event_date, note, source_url, verified, libcal_event_id, season_start, season_end, source_id,
    duration_minutes INTEGER, last_scraped_at);
    CREATE UNIQUE INDEX a ON events(libcal_event_id) WHERE libcal_event_id IS NOT NULL;
    CREATE UNIQUE INDEX b ON events(title, city, source, day_of_week, start_time, COALESCE(event_date,''));`);
  const ev = { title: "Public Skate", source: "Rink", city: "Longmont", day_of_week: "Thursday", start_time: "10:00",
    display_time: "10:00 AM", recurrence: "dated", event_date: "2026-12-31", libcal_event_id: "k1" };
  const mins = () => DB.raw.prepare("SELECT duration_minutes m, source_id s FROM events").all().map((r) => ({ ...r }));
  await upsertEvent({ DB }, { ...ev, source_id: 7, duration_minutes: 360 });
  assert.deepEqual(mins(), [{ m: 360, s: 7 }]);
  await upsertEvent({ DB }, { ...ev, source_id: 7 });
  assert.deepEqual(mins(), [{ m: 360, s: 7 }]);
  await upsertEvent({ DB }, { ...ev, source_id: 7, libcal_event_id: "k2", display_time: "10:00 AM – 1:00 PM" });
  assert.deepEqual(mins(), [{ m: 180, s: 7 }]);
});

test("approval hands the queued length to upsertEvent", () => {
  assert.match(src, /duration_minutes: row\.duration_minutes/);
});
