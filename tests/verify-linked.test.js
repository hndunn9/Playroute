// npm test   (node --test tests/*.test.js)
import test from "node:test";
import assert from "node:assert/strict";
import { verifiableLinkedEvent } from "../src/pipeline.js";

const weekly = { recurrence: "weekly", day_of_week: "Monday", title: "Stroller Strides" };
const dated = { recurrence: "dated", event_date: "2026-12-21", title: "Gingerbread House Sticker Activity Playgroup" };

test("fit4mom_nmd weekly classes are hand-entered, so never judged against the dated feed", () => {
  assert.equal(verifiableLinkedEvent("fit4mom_nmd", weekly, "2027-01-25"), false);
});

test("fit4mom_nmd dated events are still verified, up to the feed horizon", () => {
  assert.equal(verifiableLinkedEvent("fit4mom_nmd", dated, "2027-01-25"), true);
  assert.equal(verifiableLinkedEvent("fit4mom_nmd", { ...dated, event_date: "2027-03-01" }, "2027-01-25"), false);
});

test("other sources keep verifying weekly rows", () => {
  assert.equal(verifiableLinkedEvent("westminster_library", weekly, "2027-01-25"), true);
  assert.equal(verifiableLinkedEvent("westminster_library", dated, null), true);
});

test("My Nature Lab's hand-kept weekly Story Time rows are never judged against the feed", () => {
  const weekly = { recurrence: "weekly", day_of_week: "Friday", title: "Story Time" };
  assert.equal(verifiableLinkedEvent("my_nature_lab", weekly, null), false);
  assert.equal(verifiableLinkedEvent("my_nature_lab", { recurrence: "dated", event_date: "2027-01-10" }, "2027-01-10"), true);
});

test("Erie Kid's Club's hand-entered weekly Open Play rows are never judged against the special events page", () => {
  const weekly = { recurrence: "weekly", day_of_week: "Monday", title: "Open Play" };
  assert.equal(verifiableLinkedEvent("erie_kids_club", weekly, null), false);
  assert.equal(verifiableLinkedEvent("erie_kids_club", { recurrence: "dated", event_date: "2027-01-10" }, "2027-01-10"), true);
});
