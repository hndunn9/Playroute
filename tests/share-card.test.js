import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shareCardData, shareDayText, clockText, matchShareIcon, cardHash, shareMeta, cardText,
  shareCardTree, defaultCardTree, titleFontSize, SHARE_PATH_RE, SHARE_IMAGE_RE, SHARE_ICONS
} from "../src/share-card.js";

const tinker = { id: 148, title: "Tinker Time: Art & Play!", source: "Tinker Art Studio", city: "Boulder", category: "rec", cost: "paid", age_min: 1.5, age_max: 5, day_of_week: "Tuesday", start_time: "10:45", recurrence: "weekly" };
const storytime = { id: 2686, title: "Family Storytime", source: "Lyons Regional Library — Community Room", city: "Lyons", category: "library", cost: "free", age_min: 3, age_max: 8, day_of_week: "Tuesday", start_time: "15:00", recurrence: "dated", event_date: "2026-12-08" };

test("share routes match only numeric ids", () => {
  assert.equal(SHARE_PATH_RE.exec("/e/148")[1], "148");
  assert.equal(SHARE_PATH_RE.exec("/e/148/")[1], "148");
  assert.equal(SHARE_PATH_RE.exec("/e/abc"), null);
  assert.equal(SHARE_IMAGE_RE.exec("/og/e/148.png")[1], "148");
  assert.equal(SHARE_IMAGE_RE.exec("/og/e/148.jpg"), null);
});

test("day line: dated shows the date, series show their rule", () => {
  assert.equal(shareDayText(storytime), "Tue, Dec 8");
  assert.equal(shareDayText(tinker), "Every Tuesday");
  assert.equal(shareDayText({ recurrence: "monthly-first-friday" }), "First Friday monthly");
  assert.equal(shareDayText({ recurrence: "monthly-last-sunday" }), "Last Sunday monthly");
});

test("clock text is 12-hour", () => {
  assert.equal(clockText("10:45"), "10:45 AM");
  assert.equal(clockText("15:00"), "3:00 PM");
  assert.equal(clockText("00:30"), "12:30 AM");
  assert.equal(clockText("12:05"), "12:05 PM");
  assert.equal(clockText(null), "");
});

test("card data: when line, footer, free tag", () => {
  const d = shareCardData(storytime);
  assert.equal(d.when, "Tue, Dec 8 · 3:00 PM · Lyons");
  assert.equal(d.footer, "Ages 3–8 yrs · Lyons Regional Library — Community Room");
  assert.equal(d.free, true);
  assert.equal(d.icon, "library");
  const t = shareCardData(tinker);
  assert.equal(t.footer, "Ages 18 mo–5 yrs · Tinker Art Studio");
  assert.equal(t.free, false);
});

test("icon follows the app's keyword rules", () => {
  assert.equal(matchShareIcon({ title: "Splash Pad Party", category: "rec" }), "splash");
  assert.equal(matchShareIcon({ title: "Holiday Market", category: "community", event_date: "2026-12-12" }), "winter");
  // Seasonal art only in season: a June craft fair keeps its category icon.
  assert.equal(matchShareIcon({ title: "Craft Fair", category: "community", event_date: "2026-06-12" }), "community");
  assert.equal(matchShareIcon({ title: "Pumpkin Patch", category: "outdoor", event_date: "2026-11-02" }), "outdoor");
  assert.equal(matchShareIcon({ title: "Something", category: "nope" }), "outdoor");
  for (const k of ["library", "rec", "museum", "outdoor", "community", "farmers_market"]) assert.ok(SHARE_ICONS[k], k);
});

test("emoji are dropped and long titles clipped", () => {
  assert.equal(cardText("Splash Day 🎉☀️ fun"), "Splash Day fun");
  const d = shareCardData({ ...tinker, title: "x".repeat(200) });
  assert.ok(d.title.length <= 110 && d.title.endsWith("…"));
  assert.ok(titleFontSize(d.title) < titleFontSize("Short"));
});

test("hash changes with content and is stable otherwise", () => {
  const a = cardHash(shareCardData(tinker));
  assert.equal(a, cardHash(shareCardData({ ...tinker })));
  assert.notEqual(a, cardHash(shareCardData({ ...tinker, start_time: "11:00" })));
});

test("meta text reads as a sentence", () => {
  const m = shareMeta(storytime, shareCardData(storytime));
  assert.equal(m.title, "Family Storytime | Playroute");
  assert.match(m.description, /^Tue, Dec 8 · 3:00 PM · Lyons\. Ages 3–8 yrs at Lyons Regional Library — Community Room\. Free\./);
});

test("trees are satori-shaped and carry the text", () => {
  const tree = shareCardTree(shareCardData(storytime));
  const s = JSON.stringify(tree);
  assert.equal(tree.props.style.width, 1200);
  assert.equal(tree.props.style.height, 630);
  assert.ok(s.includes("Family Storytime") && s.includes("FREE") && s.includes("Playroute"));
  assert.ok(!JSON.stringify(shareCardTree(shareCardData(tinker))).includes("FREE"));
  assert.ok(JSON.stringify(defaultCardTree({ region: "Boulder County & beyond" })).includes("Boulder County & beyond"));
});
