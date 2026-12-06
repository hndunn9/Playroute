import { test } from "node:test";
import assert from "node:assert/strict";
import { glofoxDate, fit4momTitle, parseFit4momBlocks, mapFit4momEvent } from "../src/fit4mom.js";

// The page's raw HTML was not available when this was written, so the markup
// is a guess at the shape (a heading, date/time/place lines and a Glofox link
// per event), built from the real link format and the page's rendered text.
const link = (id, epoch) => `https://app.glofox.com/portal/#/branch/679ab5295608ac92da011bc3/classes-week-view/${id}/book?book_from=${epoch}`;
const ev = ({ title, lines, id, epoch }) => `<div class="event"><h3>${title}</h3>${lines.map((l) => `<p>${l}</p>`).join("")}<a href="${link(id, epoch)}">Sign up</a></div>`;

const EVENTS = [
  { title: "Playgroup: Ornament Keepsakes", lines: ["December 2", "Follows Strides 360", "COplex, Louisville"], id: "6ac55bceacaad2bacb050b3f", epoch: 1796194800 },
  { title: "Playgroup: Winter Hat Craft", lines: ["December 9", "Follows Strides 360", "COplex, Louisville"], id: "6ac55bceacaad2bacb050b40", epoch: 1796799600 },
  { title: "Polar Express Themed Stroller Strides + Playgroup", lines: ["Dec 18", "9:30am", "The Orchard, Westminster"], id: "6ac55bceacaad2bacb050b41", epoch: 1797577200 },
  { title: "MOMS NIGHT OUT: Favorite Things Party", lines: ["Dec 13", "4:30pm", "Cheryl's House"], id: "6ac55bceacaad2bacb050b42", epoch: 1797145200 },
  { title: "Body Ignite | Wear your ugly sweaters!", lines: ["Dec 17", "7pm", "The TrainStation, Louisville"], id: "6ac55bceacaad2bacb050b43", epoch: 1797490800 },
  { title: "Walk Club: Free Community Walk", lines: ["Dec 1", "9:30am", "FlatIron Crossing (meet at Kataluma Chai)"], id: "6ac55bceacaad2bacb050b44", epoch: 1796108400 },
  { title: "FREE Community Walk &amp; Run", lines: ["Dec 19", "8am", "East Simpson Coffee, Lafayette"], id: "6ac55bceacaad2bacb050b45", epoch: 1797663600 },
  { title: "Playgroup: Tutu School Boulder", lines: ["Jan 25", "10:30am", "COplex, Louisville"], id: "6ac55bceacaad2bacb050b46", epoch: 1800860400 },
  { title: "Holiday Hustle Challenge", lines: ["Dec 1", "$25 for a tracker"], id: "6ac55bceacaad2bacb050b47", epoch: 1796108400 }
];
const page = `<html><head><script>var l = "https://app.glofox.com/portal/#/branch/x/classes-week-view/6ac55bceacaad2bacb050bff/book?book_from=1";</script></head><body><h1>Events</h1><p>Intro text</p>${EVENTS.map(ev).join("\n")}</body></html>`;

test("glofox epoch is local midnight Mountain time", () => {
  assert.equal(glofoxDate(1796799600), "2026-12-09");
  assert.equal(glofoxDate(1796194800), "2026-12-02");
  assert.equal(glofoxDate(1800860400), "2027-01-25");
});

test("titles read naturally and match the hand-entered spelling", () => {
  assert.equal(fit4momTitle("Playgroup: Winter Hat Craft"), "Winter Hat Craft Playgroup");
  assert.equal(fit4momTitle("Playgroup: Ginger Bread House Sticker Activity"), "Gingerbread House Sticker Activity Playgroup");
  assert.equal(fit4momTitle("FREE Community Walk &amp; Run"), "FREE Community Walk & Run");
});

test("one block per booking link, with date from the link; script text ignored", () => {
  const blocks = parseFit4momBlocks(page);
  assert.equal(blocks.length, EVENTS.length);
  const hat = blocks.find((b) => b.date === "2026-12-09");
  assert.equal(hat.title, "Playgroup: Winter Hat Craft");
  assert.match(hat.text, /COplex/);
  assert.doesNotMatch(hat.text, /Ornament/);
});

test("link-first markup is read by matching the date in the text", () => {
  const linkFirst = EVENTS.map((e) => `<div><a href="${link(e.id, e.epoch)}">Join</a><h3>${e.title}</h3>${e.lines.map((l) => `<p>${l}</p>`).join("")}</div>`).join("\n");
  const blocks = parseFit4momBlocks(`<body>${linkFirst}</body>`);
  assert.equal(blocks.find((b) => b.date === "2026-12-09").title, "Playgroup: Winter Hat Craft");
  assert.equal(blocks.find((b) => b.date === "2026-12-18").title, "Polar Express Themed Stroller Strides + Playgroup");
});

test("mapping keeps kids events, drops adult ones, fills time from 'follows'", () => {
  const rows = parseFit4momBlocks(page).map((b) => mapFit4momEvent(b, "2026-12-05"));
  const byDate = (d) => rows.find((r) => (r.event_date || "") === d);
  const hat = byDate("2026-12-09");
  assert.equal(hat.title, "Winter Hat Craft Playgroup");
  assert.equal(hat.city, "Louisville");
  assert.equal(hat.start_time, "10:30");
  assert.equal(hat.category, "community");
  assert.equal(hat.recurrence, "dated");
  assert.equal(hat.day_of_week, "Wednesday");
  const polar = byDate("2026-12-18");
  assert.equal(polar.start_time, "09:30");
  assert.equal(polar.city, "Westminster");
  assert.equal(polar.cost, "paid");
  assert.equal(byDate("2026-12-19").cost, "free");
  assert.equal(byDate("2026-12-19").city, "Lafayette");
  assert.equal(byDate("2027-01-25").age_max, 12);
  const dropped = rows.filter((r) => r.drop).map((r) => r.drop);
  assert.deepEqual(dropped.sort(), ["not-kids", "not-kids", "past", "past", "past"].sort());
});

test("a page with links but no readable titles reports structure drops", () => {
  const blocks = parseFit4momBlocks(`<body><a href="${link("6ac55bceacaad2bacb050b3f", 1796799600)}">x</a></body>`);
  assert.equal(mapFit4momEvent(blocks[0], "2026-12-05").drop, "structure");
});
