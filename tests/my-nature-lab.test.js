import test from "node:test";
import assert from "node:assert/strict";
import { parseMyNatureLab, storyTimeFlags } from "../src/my-nature-lab.js";

// Text and order as the live page rendered on 2026-12-16 (Wix: rich-text <p>/<h2> with <span>s).
const BANNER = `<p class="font_8"><span><a href="https://www.mynaturelab.org/school-day-off-critter-camps">Holiday Critter Camp Registration is Now Open</a></span></p>
<p class="font_8"><span>Fall Open Lab Hours</span></p><p class="font_8"><span>Friday 10 AM to 5 PM</span></p><p class="font_8"><span>Saturday 10 AM to 4 PM</span></p><p class="font_8"><span>Sunday 10 AM to 4 PM</span></p>`;
const PAUSED = `<p class="font_8"><a href="https://www.mynaturelab.org/story-time"><span>Story Time Paused Until 2027</span></a></p>`;
const BODY = `<h1><span>Special</span> <span>Events</span></h1>
<h4>Free days, movie nights, fundraisers, and more! <span>Please email <a href="mailto:info@mynaturelab.org">info@mynaturelab.org</a> for more information.</span></h4>
<h2 class="font_2"><span>Free Story Time</span></h2><p class="font_8">Sundays &amp; Fridays, 9-10 AM</p>
<p class="font_8"><span>Experience the magic of Story Time at My Nature Lab, Sundays and Fridays from 9–10 AM — free for all ages! Each week features a picture book.</span></p>
<a href="https://www.mynaturelab.org/story-time"><span>Learn More</span></a>
<h2 class="font_2"><span>Halloween Party!</span></h2><p class="font_8"><span>October 31, 2026</span><span> | 10 am - 4 pm</span></p><p class="font_8">Stay tuned for more details.</p>
<h2 class="font_2"><span>Winter Free Day</span></h2><p class="font_8">January 10, 2027 | 10 am - 1 pm</p><p class="font_8">Free admission for families.</p>
<h2 class="font_2"><span>Spring Gala</span></h2><p class="font_8">May 20, 2027 | 6 pm - 9 pm</p>
<script>var x = "Story Time Paused Until 2099";</script>
<h3>VISIT</h3><p>Friday: 10 am - 5 pm</p>`;

const ROWS = [
  { title: "Story Time", day_of_week: "Sunday", start_time: "09:00", excluded_ranges: '[["2026-11-18","2026-12-31"]]' },
  { title: "Story Time", day_of_week: "Friday", start_time: "09:00", excluded_ranges: '[["2026-11-18","2026-12-31"]]' }
];

test("reads the Story Time pause banner, days and time", () => {
  const { storyTime } = parseMyNatureLab(BANNER + PAUSED + BODY, { today: "2026-12-16" });
  assert.deepEqual(storyTime, { paused: true, pausedUntil: "2027", days: ["Friday", "Sunday"], start_time: "09:00", display_time: "9:00 – 10:00 AM" });
  const unpaused = parseMyNatureLab(BANNER + BODY, { today: "2026-12-16" }).storyTime;
  assert.equal(unpaused.paused, false);
});

test("queues dated special events in the next 90 days only, with clean titles", () => {
  const { events } = parseMyNatureLab(BANNER + PAUSED + BODY, { today: "2026-12-16" });
  assert.deepEqual(events.map((e) => [e.title, e.event_date, e.day_of_week, e.start_time, e.display_time, e.cost]), [
    ["Winter Free Day", "2027-01-10", "Sunday", "10:00", "10:00 AM – 1:00 PM", "free"]
  ]);
  assert.equal(events[0].note, "Free admission for families.");
  // Halloween is past, the gala is beyond 90 days.
  const oct = parseMyNatureLab(BODY, { today: "2026-10-20" }).events;
  assert.equal(oct[0].title, "Halloween Party!");
  assert.equal(oct[0].cost, "paid");
  assert.equal(oct[0].note, "Price not listed on the page.");
});

test("no flag while the site is paused and the rows are blocked out", () => {
  const { storyTime } = parseMyNatureLab(BANNER + PAUSED + BODY, { today: "2026-12-16" });
  assert.deepEqual(storyTimeFlags(storyTime, ROWS, { today: "2026-12-16" }), []);
});

test("flags a pause that outlasts the blocked-out dates", () => {
  const { storyTime } = parseMyNatureLab(BANNER + PAUSED + BODY, { today: "2027-01-02" });
  const f = storyTimeFlags(storyTime, ROWS, { today: "2027-01-02" });
  assert.equal(f.length, 1);
  assert.match(f[0].title, /paused but still showing/);
  assert.equal(f[0].recurrence, "irregular");
});

test("flags Story Time coming back while rows are still blocked out", () => {
  const { storyTime } = parseMyNatureLab(BANNER + BODY, { today: "2026-12-16" });
  const f = storyTimeFlags(storyTime, ROWS, { today: "2026-12-16" });
  assert.match(f[0].title, /may be back/);
});

test("matching schedule after the pause: nothing; changed days: one flag", () => {
  const { storyTime } = parseMyNatureLab(BANNER + BODY, { today: "2027-01-05" });
  assert.deepEqual(storyTimeFlags(storyTime, ROWS, { today: "2027-01-05" }), []);
  const changed = parseMyNatureLab(BANNER + BODY.replace("Sundays &amp; Fridays, 9-10 AM", "Saturdays &amp; Sundays, 9:30-10:30 AM"), { today: "2027-01-05" }).storyTime;
  const f = storyTimeFlags(changed, ROWS, { today: "2027-01-05" });
  assert.match(f[0].title, /schedule changed/);
  assert.match(f[0].note, /Saturday & Sunday, 9:30 – 10:30 AM/);
});
