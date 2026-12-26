import test from "node:test";
import assert from "node:assert/strict";
import { holidaysFor, upcomingHolidays, decide, withDateHidden, runHolidayGuard, holidayReport, markHoliday } from "../src/holidays.js";
import { fakeD1 } from "./helpers/d1.js";

const EVENTS = `CREATE TABLE events (id INTEGER PRIMARY KEY, title TEXT, source TEXT, city TEXT, category TEXT, recurrence TEXT, day_of_week TEXT,
  event_date TEXT, display_time TEXT, season_start TEXT, season_end TEXT, excluded_ranges TEXT, source_url TEXT);
  CREATE TABLE job_runs (id INTEGER PRIMARY KEY, job_name TEXT, status TEXT, details TEXT);
  INSERT INTO events (id,title,category,recurrence,day_of_week,event_date,excluded_ranges) VALUES
  (1,'Storytime','library','weekly','Monday',NULL,NULL),
  (2,'Open Gym','rec','weekly','Monday',NULL,'[["2027-03-15","2027-03-19"]]'),
  (3,'Memorial Day Parade','community','dated','Monday','2027-05-31',NULL),
  (4,'Already off','rec','weekly','Monday',NULL,'[["2027-05-31","2027-05-31"]]'),
  (5,'Tuesday Yoga','rec','weekly','Tuesday',NULL,NULL);`;
const env = () => ({ DB: fakeD1(["2026-12-26-holiday-checks.sql"], EVENTS) });
const ex = (e, id) => e.DB.raw.prepare("SELECT excluded_ranges x FROM events WHERE id=?").get(id).x;

test("2027 holidays land on the right dates", () => {
  assert.deepEqual(holidaysFor(2027).map((h) => `${h.date} ${h.name}`), [
    "2027-01-01 New Year's Day", "2027-01-18 Martin Luther King Jr. Day", "2027-02-15 Presidents Day", "2027-03-28 Easter Sunday",
    "2027-05-31 Memorial Day", "2027-06-18 Juneteenth (observed)", "2027-06-19 Juneteenth", "2027-07-04 Independence Day",
    "2027-07-05 Independence Day (observed)", "2027-09-06 Labor Day", "2027-10-04 Frances Xavier Cabrini Day",
    "2027-10-11 Indigenous Peoples' Day / Columbus Day", "2027-11-11 Veterans Day", "2027-11-25 Thanksgiving",
    "2027-11-26 Day after Thanksgiving", "2027-12-24 Christmas Eve", "2027-12-25 Christmas Day", "2027-12-31 New Year's Eve"]);
});
test("the lookahead crosses the year", () => {
  assert.deepEqual(upcomingHolidays("2026-12-26").map((h) => h.date), ["2026-12-31", "2027-01-01"]);
});
test("two running checks confirm; one closed wins; the owner overrules", () => {
  const ev = { recurrence: "weekly", category: "rec" }, major = { major: true };
  assert.equal(decide(ev, { pass1: "running" }, major, 2).hide, true);
  assert.equal(decide(ev, { pass1: "running", pass2: "running" }, major, 0).hide, false);
  assert.equal(decide(ev, { pass1: "running", pass2: "closed" }, major, 9).hide, true);
  assert.equal(decide(ev, { pass1: "closed", owner: "running" }, major, 0).hide, false);
  assert.equal(decide(ev, { pass1: "unknown" }, major, 3).hide, false);
});
test("smaller holidays hide only unconfirmed libraries; dated events are never hidden on a hunch", () => {
  assert.equal(decide({ recurrence: "weekly", category: "rec" }, null, { major: false }, 1).hide, false);
  assert.equal(decide({ recurrence: "weekly", category: "library" }, null, { major: false }, 1).hide, true);
  assert.equal(decide({ recurrence: "dated", category: "library" }, null, { major: true }, 0).hide, false);
});
test("hiding keeps other blackout dates and undoes cleanly", () => {
  const ev = { excluded_ranges: '[["2027-03-15","2027-03-19"]]' };
  const hid = withDateHidden(ev, "2027-05-31", true).value;
  assert.equal(hid, '[["2027-03-15","2027-03-19"],["2027-05-31","2027-05-31"]]');
  assert.equal(withDateHidden({ excluded_ranges: hid }, "2027-05-31", false).value, ev.excluded_ranges);
  assert.equal(withDateHidden({ excluded_ranges: "oops" }, "2027-05-31", true), null);
});
test("the guard hides unconfirmed recurring listings two days out, once, for that date only", async () => {
  const e = env();
  assert.equal((await runHolidayGuard(e, "2027-05-20")).changes.length, 0);
  const r = await runHolidayGuard(e, "2027-05-29");
  assert.deepEqual(r.changes.map((c) => c.id), [1, 2]);
  assert.equal(ex(e, 1), '[["2027-05-31","2027-05-31"]]');
  assert.equal(ex(e, 3), null);
  assert.equal(ex(e, 5), null);
  assert.equal((await runHolidayGuard(e, "2027-05-30")).changes.length, 0);
});
test("marking a hidden listing Running puts it back; a venue's own blackout is never touched", async () => {
  const e = env();
  await runHolidayGuard(e, "2027-05-29");
  await markHoliday(e, "2027-05-29", { event_id: 2, date: "2027-05-31", status: "running" });
  assert.equal(ex(e, 2), '[["2027-03-15","2027-03-19"]]');
  const rep = await holidayReport(e, "2027-05-29");
  const ids = rep.holidays[0].items.map((i) => [i.id, i.state, i.hidden]);
  assert.deepEqual(ids, [[1, "unconfirmed", true], [2, "confirmed", false], [3, "needs_check", false]]);
  assert.equal(ex(e, 4), '[["2027-05-31","2027-05-31"]]');
  await assert.rejects(() => markHoliday(e, "2027-05-29", { event_id: 2, date: "2027-05-30", status: "running" }));
});
test("a listing hidden early stays hidden until confirmed or undone", async () => {
  const e = env();
  await markHoliday(e, "2027-05-20", { event_id: 1, date: "2027-05-31", status: "closed" });
  e.DB.raw.exec("UPDATE holiday_checks SET owner = NULL, pass1 = 'unknown'");
  assert.equal((await runHolidayGuard(e, "2027-05-21")).changes.length, 0);
  assert.equal(ex(e, 1), '[["2027-05-31","2027-05-31"]]');
  e.DB.raw.exec("UPDATE holiday_checks SET pass1 = 'running', pass2 = 'running'");
  assert.equal((await runHolidayGuard(e, "2027-05-22")).changes[0].hidden, false);
  assert.equal(ex(e, 1), null);
  await markHoliday(e, "2027-05-22", { event_id: 2, date: "2027-05-31", status: "closed" });
  await markHoliday(e, "2027-05-22", { event_id: 2, date: "2027-05-31", status: "clear" });
  assert.equal(ex(e, 2), '[["2027-03-15","2027-03-19"]]');
});
test("no holiday near: no database reads", async () => {
  assert.deepEqual(await runHolidayGuard({ DB: null }, "2027-04-10"), { holidays: 0, changes: [] });
});
