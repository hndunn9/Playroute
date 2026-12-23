import test from "node:test";
import assert from "node:assert/strict";
import { pickDayPage, rollNotice, dayParts, eventsBetween, countByCity, DAY_PAGE_HORIZON } from "../src/day-pages.js";

// UTC stands in for Mountain Time; day 0 is Tue 2026-12-22.
const DAY = 864e5, D0 = Date.UTC(2026, 11, 22);
const dayWindow = (offset, days) => ({ offset, days, start: new Date(D0 + offset * DAY), end: new Date(D0 + (offset + days) * DAY) });
const at = (day, h, mins = 60, extra = {}) => ({ title: `d${day}h${h}`, city: "Erie", t: D0 + day * DAY + h * 36e5, mins, ...extra });
const getOccurrence = (ev, from) => (ev.t + ev.mins * 6e4 < from.getTime() ? null : new Date(ev.t));
const pick = (rows, hour, over = {}) => pickDayPage({
  rows, kind: "today", win: { ...dayWindow(0, 1), label: "today" }, now: new Date(D0 + hour * 36e5), dow: 2, dayWindow, getOccurrence, ...over
});

test("today stays today while anything is left or still running", () => {
  const rows = [at(0, 9), at(0, 17), at(1, 10)];
  assert.deepEqual(pick(rows, 8).list.map((e) => e.title), ["d0h9", "d0h17"]);
  const r = pick(rows, 17.5);
  assert.deepEqual(r.list.map((e) => e.title), ["d0h17"]);
  assert.equal(r.rolled, null);
});

test("today rolls to tomorrow once the day's events end", () => {
  const r = pick([at(0, 9), at(1, 10), at(2, 10)], 20);
  assert.deepEqual(r.list.map((e) => e.title), ["d1h10"]);
  assert.equal(r.win.label, "tomorrow");
  assert.deepEqual(r.rolled, { wrappedUp: true, from: "today" });
  assert.equal(rollNotice(r.rolled, "Erie", "tomorrow, Wednesday, December 23"), "Today’s events in Erie have wrapped up. Here’s tomorrow, Wednesday, December 23.");
});

test("a quiet town skips ahead to its next day with events, and says so honestly", () => {
  const r = pick([at(4, 11)], 9);
  assert.equal(r.win.offset, 4);
  assert.equal(r.win.label, null);
  assert.equal(rollNotice(r.rolled, "Nederland", "Saturday, December 26"), "Nothing is listed in Nederland today. Here’s Saturday, December 26.");
});

test("nothing within the horizon leaves an empty page on its own window", () => {
  const r = pick([at(DAY_PAGE_HORIZON + 1, 11)], 9);
  assert.deepEqual([r.list.length, r.rolled, r.win.label], [0, null, "today"]);
});

test("a finished Sunday rolls to next weekend; an empty weekend midweek doesn't", () => {
  const win = { ...dayWindow(0, 1), label: "this weekend" };
  const r = pick([at(0, 9), at(1, 9), at(6, 9), at(7, 9)], 20, { kind: "this-weekend", dow: 0, win });
  assert.deepEqual(r.list.map((e) => e.title), ["d6h9", "d7h9"]);
  assert.equal(r.win.label, "next weekend");
  const mid = pick([at(0, 9)], 8, { kind: "this-weekend", dow: 2, win: { ...dayWindow(4, 2), label: "this weekend" } });
  assert.equal(mid.rolled, null);
});

test("day parts", () => {
  const now = new Date(D0 + 9.5 * 36e5);
  const list = eventsBetween([at(0, 9), at(0, 11), at(0, 12), at(0, 17), at(0, 7)], now, new Date(D0 + DAY), getOccurrence);
  assert.deepEqual(dayParts(list, now, (d) => d.getUTCHours()).map((p) => [p.name, p.evs.length]),
    [["Happening now", 1], ["Morning", 1], ["Afternoon", 1], ["Evening", 1]]);
});

test("city counts", () => {
  assert.deepEqual([...countByCity([{ city: "Erie" }, { city: "Erie" }, { city: "Lyons" }, {}])], [["Erie", 2], ["Lyons", 1]]);
});
