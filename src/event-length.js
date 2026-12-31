// How long an event runs. `duration_minutes` decides when the app and the day
// pages drop an event as over (missing = 60 minutes), so a 10 AM–4 PM skate
// without it disappears at 11 AM (seen 2026-12-31).

// "10:00 AM – 4:00 PM", "1:00 – 6:00 PM", "10am - 11:30 am" -> minutes.
// Null unless there is exactly one range and it begins at start_time.
export function minutesFromDisplay(startTime, display) {
  const m = String(display || "").match(/\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?\s*(?:[-–—]|to)\s*\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?/gi);
  const s = String(startTime || "").match(/^(\d{1,2}):(\d{2})/);
  if (!s || !m || m.length !== 1) return null;
  const [from, to] = [...m[0].matchAll(/(\d{1,2})(?::(\d{2}))?\s*([ap])?/gi)];
  const clock = (h, min, ap) => (Number(h) % 12 + (/p/i.test(ap) ? 12 : 0)) * 60 + Number(min || 0);
  const start = Number(s[1]) * 60 + Number(s[2]);
  // The start may leave out AM/PM; start_time settles it.
  const shown = from[3] ? [clock(from[1], from[2], from[3])] : [clock(from[1], from[2], "a"), clock(from[1], from[2], "p")];
  if (!shown.includes(start)) return null;
  const mins = clock(to[1], to[2], to[3]) - start;
  return mins > 0 ? mins : null;
}

export function eventMinutes(ev) {
  const n = Number(ev?.duration_minutes);
  return n > 0 ? Math.round(n) : minutesFromDisplay(ev?.start_time, ev?.display_time);
}
