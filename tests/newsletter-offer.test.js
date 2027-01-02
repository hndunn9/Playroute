import test from "node:test";
import assert from "node:assert/strict";
import { digestOfferHtml, digestOfferText } from "../src/newsletter-offer.js";

test("the Jan 3 issue says Plus is coming soon; the next one has the affiliate line back", () => {
  for (const f of [digestOfferHtml, digestOfferText]) {
    const jan3 = f(new Date("2027-01-03T18:00:00Z")), jan10 = f(new Date("2027-01-10T18:00:00Z"));
    assert.match(jan3, /Coming soon: Playroute Plus/);
    assert.match(jan3, /hello@playroute\.co/);
    assert.doesNotMatch(jan3, /Best Day Ever/);
    assert.match(jan10, /Best Day Ever Kids/);
    assert.doesNotMatch(jan10, /Plus/);
  }
});
