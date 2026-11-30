import { test } from "node:test";
import assert from "node:assert/strict";
import { jcplBranch, collectJcplPages, mapJcplEvents } from "../src/jcpl-sources.js";

// Event shape copied from the live gateway (page 1, 2026-11-30): "Preschool
// Time" at branch SL, with ids trimmed.
const AUD = { PRE: "aud-pre", TOD: "aud-tod", ADU: "aud-adu" };
const page = (events, locations) => ({
  events: { pagination: { count: events.length, pages: 1, page: 1, limit: 100 } },
  entities: {
    events: Object.fromEntries(events.map((e) => [e.id, e])),
    eventAudiences: { [AUD.PRE]: { name: "Preschoolers" }, [AUD.TOD]: { name: "Toddlers" }, [AUD.ADU]: { name: "Adults" } },
    ...(locations ? { locations } : {})
  }
});
const ev = (id, def) => ({
  id,
  key: `${def.start}:00`,
  definition: {
    start: "2026-12-07T09:15", end: "2026-12-07T09:45", title: "Preschool Time",
    description: "<p>Create a lifelong love of reading with interactive Story Time. Sing, rhyme and dance together.</p>",
    branchLocationId: "SL", audienceIds: [AUD.PRE], isCancelled: false, ...def
  }
});
const win = { today: "2026-11-30", horizon: "2026-12-30" };

test("each branch lands in its own city with the branch in source", () => {
  const data = collectJcplPages([page([
    ev("a", {}),
    ev("b", { branchLocationId: "BL", audienceIds: [AUD.TOD] }),
    ev("c", { branchLocationId: "CL" }),
    ev("d", { branchLocationId: "ARBA" })
  ])]);
  const { out } = mapJcplEvents(data, win);
  assert.deepEqual(out.map((o) => [o.city, o.source]), [
    ["Arvada", "Jefferson County Public Library — Standley Lake Library"],
    ["Lakewood", "Jefferson County Public Library — Belmar Library"],
    ["Littleton", "Jefferson County Public Library — Columbine Library"],
    ["Arvada", "Jefferson County Public Library — Arvada Balsam Temporary Library"]
  ]);
  const a = out[0];
  assert.equal(a.event_date, "2026-12-07");
  assert.equal(a.day_of_week, "Monday");
  assert.equal(a.start_time, "09:15");
  assert.equal(a.display_time, "9:15am–9:45am");
  assert.equal(a.age_min, 3);
  assert.equal(a.age_max, 5);
  assert.equal(a.source_url, "https://jeffcolibrary.bibliocommons.com/v2/events/a");
  assert.match(a.note, /^Create a lifelong love/);
});

test("names from entities.locations place branches without a fallback code", () => {
  const locations = { GO: { name: "Golden Library" }, WR: { name: "Wheat Ridge Library" }, EV: { name: "Evergreen Library" }, BM: { name: "Bookmobile" } };
  assert.deepEqual(jcplBranch("GO", locations), { name: "Golden Library", city: "Golden" });
  assert.deepEqual(jcplBranch("WR", locations), { name: "Wheat Ridge Library", city: "Wheat Ridge" });
  assert.deepEqual(jcplBranch("EV", locations), { name: "Evergreen Library", city: "Evergreen" });
  assert.equal(jcplBranch("BM", locations), null);
});

test("drops cancelled, adult-only, past, out-of-horizon and repeated events", () => {
  const data = collectJcplPages([page([
    ev("keep", {}),
    ev("cancel", { isCancelled: true, start: "2026-12-08T09:15" }),
    ev("adult", { audienceIds: [AUD.ADU], start: "2026-12-09T09:15" }),
    ev("past", { start: "2026-11-20T09:15" }),
    ev("far", { start: "2027-02-01T09:15" })
  ]), page([ev("dupe", {})])]);
  const { out } = mapJcplEvents(data, win);
  assert.deepEqual(out.map((o) => o.source_url.split("/").pop()), ["keep"]);
});

test("same program at two branches is two events", () => {
  const data = collectJcplPages([page([ev("x", {}), ev("y", { branchLocationId: "LK" })])]);
  assert.equal(mapJcplEvents(data, win).out.length, 2);
});

test("unknown branch codes are reported, not silently dropped", () => {
  const data = collectJcplPages([page([ev("z", { branchLocationId: "QQ" })])]);
  const { out, stats } = mapJcplEvents(data, win);
  assert.equal(out.length, 0);
  assert.deepEqual(stats.unmapped, { QQ: "(no name)" });
  assert.equal(stats.perBranch.QQ, 1);
});
