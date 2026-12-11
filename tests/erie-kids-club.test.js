import test from "node:test";
import assert from "node:assert/strict";
import { parseEriekidsClub, parseTimeRange } from "../src/erie-kids-club.js";

const HTML = `<h2>Christmas Pajama Play Party</h2><p>December 9 or 15 • 9:30–11 a.m.</p><p>Kids wear pajamas.</p><p>$21 per child • $11 for members</p><p>Register Now</p>
<h2>Gingerbread Bash</h2><p>December 13 or 19 • 5–6:30 p.m.</p><p>$21 per child • $11 for members</p>
<h2>Holiday Mini Camps</h2><p>December 21, 22 &amp; 23 • Ages 3–9.</p><ul><li>Session 1 | 10 am - 12 pm</li><li>Session 2   12:15 pm - 2:15 pm</li><li>Stay all day | 10 am - 2:15 pm</li></ul><p>$36 for 1 session • $31 for members</p><p>$60 Stay all Day • $55 for members</p>
<h2>Noon Year's Eve</h2><p>December 31</p><ul><li>Session 1 | 9-9:30 am</li><li>Session 2 | 11-12:30 pm</li></ul><p>$21 per child • $11 for members</p>`;

test("time ranges borrow or flip the meridiem", () => {
  assert.deepEqual(parseTimeRange("9:30–11 a.m."), { start: 570, end: 660 });
  assert.deepEqual(parseTimeRange("5–6:30 p.m."), { start: 1020, end: 1110 });
  assert.deepEqual(parseTimeRange("11-12:30 pm"), { start: 660, end: 750 });
  assert.deepEqual(parseTimeRange("12:15 pm - 2:15 pm"), { start: 735, end: 855 });
});

test("parses the December list, dropping past dates and beyond the horizon", () => {
  const evs = parseEriekidsClub(HTML, { today: "2026-12-11", horizonDays: 60 });
  const key = (e) => `${e.title}|${e.event_date}|${e.start_time}`;
  assert.deepEqual(evs.map(key), [
    "Christmas Pajama Play Party|2026-12-15|09:30",
    "Gingerbread Bash|2026-12-13|17:00",
    "Gingerbread Bash|2026-12-19|17:00",
    "Holiday Mini Camps|2026-12-21|10:00",
    "Holiday Mini Camps|2026-12-22|10:00",
    "Holiday Mini Camps|2026-12-23|10:00",
    "Noon Year's Eve|2026-12-31|09:00",
    "Noon Year's Eve|2026-12-31|11:00"
  ]);
  const camp = evs.find((e) => e.title === "Holiday Mini Camps");
  assert.equal(camp.age_min, 3); assert.equal(camp.age_max, 9);
  assert.equal(camp.display_time, "10 AM – 2:15 PM");
  assert.equal(camp.day_of_week, "Monday");
  assert.equal(camp.city, "Erie"); assert.equal(camp.cost, "paid");
});

test("horizon cuts off events more than two months out", () => {
  const evs = parseEriekidsClub(HTML, { today: "2026-10-01", horizonDays: 60 });
  assert.equal(evs.length, 0 + evs.filter((e) => e.event_date <= "2026-11-30").length);
});

test("January listings roll to next year", () => {
  const evs = parseEriekidsClub("<h2>Winter Bash</h2><p>January 9 • 10–11 a.m.</p>", { today: "2026-12-20" });
  assert.equal(evs[0].event_date, "2027-01-09");
});
