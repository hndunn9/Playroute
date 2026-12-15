import { test } from "node:test";
import assert from "node:assert/strict";
import { isCarbonValleyEvent, mapCarbonValleyEvent, isMeadEvent } from "../src/hpld-sources.js";

// Shape seen on the live HPLD LibCal list 2026-12-15.
const ev = (over) => ({
  id: 17952980,
  title: "Cookies With A Cop",
  campus: "Carbon Valley Regional Library",
  location: "Carbon Valley Meeting Room 1",
  startdt: "2026-12-18 14:00:00",
  enddt: "2026-12-18 15:00:00",
  all_day: false,
  audiences: [{ name: "Baby/Toddler" }, { name: "Elementary School" }, { name: "Family" }],
  url: "https://highplains.libcal.com/event/17952980",
  description: "<p>Come to the library for Cookies With A Cop. We&#39;ll read some books, do a craft, meet a local police officer and check out a real police car!</p>",
  ...over
});
const win = { today: "2026-12-15", horizon: "2027-01-29" };

test("isCarbonValleyEvent matches the campus or a Carbon Valley room", () => {
  assert.equal(isCarbonValleyEvent(ev()), true);
  assert.equal(isCarbonValleyEvent(ev({ campus: "", location: "Carbon Valley Storytime Room" })), true);
  assert.equal(isCarbonValleyEvent(ev({ campus: "Mead Library", location: "Mead Meeting Room" })), false);
  assert.equal(isMeadEvent(ev()), false);
});

test("mapCarbonValleyEvent builds a Firestone library row", () => {
  const r = mapCarbonValleyEvent(ev(), win);
  assert.equal(r.city, "Firestone");
  assert.equal(r.source, "Carbon Valley Regional Library — Carbon Valley Meeting Room 1");
  assert.equal(r.event_date, "2026-12-18");
  assert.equal(r.day_of_week, "Friday");
  assert.equal(r.display_time, "2:00pm – 3:00pm");
  assert.deepEqual([r.age_min, r.age_max], [0, 12]);
  assert.equal(r.category, "library");
  assert.equal(r.source_url, "https://highplains.libcal.com/event/17952980");
});

test("mapCarbonValleyEvent skips adult-only and past events", () => {
  assert.equal(mapCarbonValleyEvent(ev({ audiences: [{ name: "Adult" }] }), win), null);
  assert.equal(mapCarbonValleyEvent(ev({ startdt: "2026-12-14 14:00:00" }), win), null);
});
