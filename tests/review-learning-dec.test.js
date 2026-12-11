// npm test   (node --test tests/*.test.js)
// Titles rejected in review (Nov-Dec 2026) that the content filter used to let through.
import test from "node:test";
import assert from "node:assert/strict";
import { contentFilter } from "../src/pipeline.js";

const f = (title, extra = {}) => contentFilter({ title, age_min: 0, age_max: 12, event_date: "2026-12-15", ...extra });

test("test/placeholder rows are dropped", () => {
  assert.equal(f("Test - delete immediately"), "placeholder-title");
  assert.equal(f("Ninja ZONE TEST CLASS"), "placeholder-title");
});

test("off-site staff visits are not public kids programs", () => {
  assert.equal(f("Off-site Program: Reynolds Visits Mesa Preschool"), "not-public-or-not-kids");
  assert.equal(f("Off-site Program Preschool Storytime"), "not-public-or-not-kids");
});

test("organization and room-booking names are dropped", () => {
  for (const t of ["JB Music LLC", "Robert Smith Memorial Service", "Broomfield Symphony Orchestra", "Broomfield Community Players",
    "Prospect Ridge Academy - Band Event", "Clayton Partnership School", "The Logan School", "Primrose Reunion"]) {
    assert.equal(f(t), "org-booking", t);
  }
});

test("adult topics: happy hour, CPR, author talks, childbirth prep", () => {
  for (const t of ["Holiday Happy Hour", "Adult & Infant CPR", "One Book One Broomfield: 2026 Author Talk With TJ Klune",
    "Moving through Birth - prepare for labor and birth with yoga"]) {
    assert.equal(f(t), "adult-topic", t);
  }
});

test("real kids programs with similar words still pass", () => {
  for (const t of ["Baby + Me (Postpartum) Yoga Series", "Kids CPR Class", "Preschool Storytime", "After School", "Home School",
    "Summer School", "Family Reunion Storytime", "Baby Bounce", "Kids Cook", "Story Time"]) {
    assert.equal(f(t), null, t);
  }
});
