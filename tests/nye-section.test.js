import { test } from "node:test";
import assert from "node:assert/strict";
import { NYE_GROUPS, buildNyeSection, nyeSectionHtml, nyeSectionText, tidyTime } from "../src/nye-section.js";

const rows = NYE_GROUPS.flatMap((g) => g.items.flatMap((it) => it.ids.map((id, i) => ({
  id, title: `Party ${id} <b>`, source: "Lafayette — WOW! Children's Museum", city: "Lafayette", cost: "free",
  event_date: it.date, display_time: i ? "1:00pm – 3:00pm" : "10:00am–12:00pm"
}))));

test("shows only in the Dec 27, 2026 issue", () => {
  for (const d of ["2026-12-20", "2027-01-03", "2027-12-26"]) assert.equal(buildNyeSection(rows, d), null);
  assert.ok(buildNyeSection(rows, "2026-12-27"));
  assert.equal(nyeSectionHtml(null), "");
  assert.deepEqual(nyeSectionText(null), []);
});

test("sessions of one party share a line, and a deleted or moved event drops out", () => {
  const gone = rows.filter((r) => r.id !== 3611).map((r) => (r.id === 4785 ? { ...r, event_date: "2026-12-30" } : r));
  const s = buildNyeSection(gone, "2026-12-27");
  const wow = s.groups.flatMap((g) => g.items).find((i) => i.id === 4347);
  assert.equal(wow.time, "10:00 AM – 12:00 PM or 1:00 PM – 3:00 PM");
  assert.equal(wow.title, "WOW! Children's Museum");
  assert.ok(!s.ids.has(3611) && !s.ids.has(4785) && s.ids.has(4346));
  assert.equal(buildNyeSection([], "2026-12-27"), null);
});

test("titles are escaped and every item links to its event", () => {
  const s = buildNyeSection(rows, "2026-12-27"), html = nyeSectionHtml(s);
  assert.ok(html.includes("Party 5117 &lt;b&gt;"));
  for (const it of s.groups.flatMap((g) => g.items)) assert.ok(html.includes(`?event=${it.id}&amp;src=newsletter`));
  assert.equal(tidyTime("11 AM – 12:30 PM"), "11 AM – 12:30 PM");
});
