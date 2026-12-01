import { test } from "node:test";
import assert from "node:assert/strict";
import { dplAudienceRange, dplAges, mapDenverEvent } from "../src/denver-sources.js";

// LibCal list item shape (same endpoint family as HPLD). Audience labels are
// the ones DPL listings showed in 2026 ("15 months - 2 years", "2-3 years",
// "Adults & kids together"); the live list hasn't been read from here yet.
const ev = (over) => ({
  id: 15726421,
  title: "Toddler Storytime",
  campus: "Smiley Branch Library",
  location: "Community Room",
  startdt: "2026-12-03 10:30:00",
  enddt: "2026-12-03 11:00:00",
  all_day: false,
  audiences: [{ id: 1, name: "15 months - 2 years" }, { id: 2, name: "2-3 years" }, { id: 3, name: "Adults & kids together" }],
  url: "https://denverlibrary.libcal.com/event/15726421",
  shortdesc: "Stories, songs and rhymes for toddlers 18-36 months and their grown-ups.",
  description: "<p>Stories, songs and rhymes for toddlers 18&ndash;36 months and their grown-ups.</p>",
  ...over
});
const win = { today: "2026-11-30", horizon: "2026-12-30" };

test("audience labels become year ranges", () => {
  assert.deepEqual(dplAudienceRange("Birth - 14 months"), [0, 1]);
  assert.deepEqual(dplAudienceRange("15 months - 2 years"), [1, 2]);
  assert.deepEqual(dplAudienceRange("2-3 years"), [2, 3]);
  assert.deepEqual(dplAudienceRange("3–5 years"), [3, 5]);
  assert.deepEqual(dplAudienceRange("Ages 6+"), [6, 12]);
  assert.equal(dplAudienceRange("Adults & kids together"), "family");
  assert.equal(dplAudienceRange("Teens"), null);
  assert.equal(dplAudienceRange("Adults"), null);
});

test("ages merge young-kid labels and ignore 9+", () => {
  assert.deepEqual(dplAges(ev().audiences), { age_min: 1, age_max: 3, familyOnly: false });
  assert.equal(dplAges([{ name: "Teens" }, { name: "Adults" }]), null);
  assert.equal(dplAges([{ name: "9-12 years" }]), null);
  assert.deepEqual(dplAges([{ name: "All ages" }]), { age_min: 0, age_max: 12, familyOnly: true });
});

test("maps a branch storytime to a Denver candidate", () => {
  const row = mapDenverEvent(ev(), win);
  assert.equal(row.city, "Denver");
  assert.equal(row.source, "Denver Public Library — Smiley Branch Library");
  assert.equal(row.event_date, "2026-12-03");
  assert.equal(row.day_of_week, "Thursday");
  assert.equal(row.start_time, "10:30");
  assert.equal(row.display_time, "10:30am – 11:00am");
  assert.equal(row.age_min, 1);
  assert.equal(row.age_max, 3);
  assert.equal(row.category, "library");
  assert.equal(row.cost, "free");
  assert.equal(row.recurrence, "dated");
  assert.equal(row.source_url, "https://denverlibrary.libcal.com/event/15726421");
  assert.match(row.note, /toddlers 18–36 months/);
});

test("drops virtual, cancelled, adult, out-of-window and all-day events", () => {
  assert.equal(mapDenverEvent(ev({ campus: "", location: "Virtual" }), win), null);
  assert.equal(mapDenverEvent(ev({ title: "CANCELED: Toddler Storytime" }), win), null);
  assert.equal(mapDenverEvent(ev({ audiences: [{ name: "Adults" }] }), win), null);
  assert.equal(mapDenverEvent(ev({ startdt: "2026-11-20 10:30:00" }), win), null);
  assert.equal(mapDenverEvent(ev({ startdt: "2027-01-20 10:30:00" }), win), null);
  assert.equal(mapDenverEvent(ev({ all_day: true }), win), null);
  assert.equal(mapDenverEvent(ev({ title: "Teen Advisory Board", audiences: [{ name: "Adults & kids together" }] }), win), null);
});

test("family-only events need a kid word in the title", () => {
  const fam = [{ name: "Adults & kids together" }];
  assert.equal(mapDenverEvent(ev({ title: "Resource Navigation", audiences: fam }), win), null);
  assert.equal(mapDenverEvent(ev({ title: "Family Storytime", audiences: fam }), win).age_max, 12);
});

test("blank campus falls back to the location as the branch", () => {
  const row = mapDenverEvent(ev({ campus: "", location: "Ross-Broadway Branch Library" }), win);
  assert.equal(row.source, "Denver Public Library — Ross-Broadway Branch Library");
});

test("feature flag: launched, so beta towns are visible to everyone", async () => {
  const { DENVER_METRO_PUBLIC, denverMetroVisible, gateDenverMetro } = await import("../src/denver-sources.js");
  const rows = [{ city: "Boulder" }, { city: "Denver" }, { city: "Lakewood" }, { city: "Arvada" }];
  assert.equal(DENVER_METRO_PUBLIC, true); // launched 2026-12-01
  assert.equal(denverMetroVisible(new URL("https://playroute.co/api/events")), true);
  assert.equal(denverMetroVisible(null), true);
  assert.equal(denverMetroVisible(new URL("https://playroute.co/api/events?ff_denver=1")), true);
  assert.equal(denverMetroVisible(new URL("https://playroute.co/api/events?ff_denver=0")), true);
  // gating itself still works if the flag is ever turned back off:
  assert.deepEqual(gateDenverMetro(rows, false).map((r) => r.city), ["Boulder", "Arvada"]);
  assert.equal(gateDenverMetro(rows, true).length, 4);
});

test("later days are read one LibCal day at a time", async () => {
  const { dplDayListUrl, dplDays, DPL_LIBCAL_LIST } = await import("../src/denver-sources.js");
  assert.equal(dplDayListUrl("2026-12-10"), DPL_LIBCAL_LIST.replace("date=0000-00-00", "date=2026-12-10"));
  assert.match(dplDayListUrl("2026-12-10"), /date=2026-12-10&perpage=100/);
  assert.deepEqual(dplDays("2026-12-30", "2027-01-02"), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
  assert.deepEqual(dplDays("2026-12-09", "2026-12-09"), ["2026-12-09"]);
  assert.deepEqual(dplDays("2026-12-10", "2026-12-09"), []);
  assert.deepEqual(dplDays("", "2026-12-09"), []);
});
