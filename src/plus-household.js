// Playroute Plus households (Jan 2027, owner): one $20/year membership covers a
// household of up to 3 people, the payer included. The payer invites the others
// by email; each signs in with their own emailed link or code, so no password,
// code or link is ever shared. One Stripe subscription, one payer: renewal
// notices, owner alerts and refunds stay with the payer, and a member's access
// comes from the payer's membership, so a full refund ends it for everyone.
//
// Sharing with friends is kept in check by three limits, none of them based on
// location or IP:
//   - seats: 2 people besides the payer (HOUSEHOLD_MAX = 3)
//   - swaps: at most PEOPLE_PER_YEAR different people can join in any 365 days
//     (the 2 seats plus 2 swaps). Removing someone is never blocked (nobody gets
//     stuck in a household); filling the seat again is what counts.
//   - devices: DEVICES_PER_PERSON signed-in devices each; a new sign-in signs out
//     the oldest.
// Admin only flags households (swap limit reached, heavy sign-in churn); the
// owner decides what to do.
//
// Feature-flagged: the PLUS_HOUSEHOLDS Worker variable (wrangler.jsonc "vars",
// like PLUS_ROLLOUT). Anything but "on" = live pages behave exactly as before (no
// household reads, no device limit). A ?ff_plus= preview always has households,
// but previews only exist while PLUS_PUBLIC is off. Launch = set it to "on" in
// wrangler.jsonc, after migrations/2027-01-02-plus-households.sql has run.
//
// Pure helpers only; the handlers live in src/plus.js.

export const HOUSEHOLD_MAX = 3;                 // people per membership, the payer included
export const HOUSEHOLD_SEATS = HOUSEHOLD_MAX - 1;
export const HOUSEHOLD_SWAPS_PER_YEAR = 2;
export const PEOPLE_PER_YEAR = HOUSEHOLD_SEATS + HOUSEHOLD_SWAPS_PER_YEAR;
export const INVITE_DAYS = 7;
export const INVITES_PER_DAY = 6;               // new invite rows per payer per 24 hours
export const RESEND_GAP_MIN = 5;
export const RESENDS_MAX = 5;                   // emails per invite row
export const DEVICES_PER_PERSON = 3;
// Admin flags (30 days, whole household). Sign-ins are rare for a real family
// (the cookie lasts 400 days), so these are generous.
export const FLAG_SIGNINS_30D = 12;
export const FLAG_SIGNED_OUT_30D = 4;

const DAY_MS = 864e5;
const YEAR_MS = 365 * DAY_MS;

// Households are on: live once the flag is flipped, and in every preview.
export function householdsOn(mode, env = {}) {
  if (!mode || mode === "off") return false;
  return String(mode).startsWith("preview-") || String(env?.PLUS_HOUSEHOLDS ?? "").trim().toLowerCase() === "on";
}

function t(s) {
  if (!s) return NaN;
  const v = String(s);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v.replace(" ", "T") + "Z");
}
const iso = (ms) => new Date(ms).toISOString();

// State of one invite row: joined | invited | expired | removed.
export function memberState(row, nowMs = Date.now()) {
  if (row.removed_at) return "removed";
  if (row.joined_at) return "joined";
  return t(row.invite_expires_at) > nowMs ? "invited" : "expired";
}

// What the payer's household looks like now, from all of its rows (small: a
// handful per household). `email` asks whether that address could be invited.
export function householdSummary(rows, nowMs = Date.now()) {
  const live = rows.map((r) => ({ ...r, state: memberState(r, nowMs) }));
  const joined = live.filter((r) => r.state === "joined");
  const invited = live.filter((r) => r.state === "invited");
  const expired = live.filter((r) => r.state === "expired");
  // Different people who joined in the last 365 days, with the date each first did.
  const firstJoin = new Map();
  for (const r of rows) {
    const j = t(r.joined_at);
    if (!(j > nowMs - YEAR_MS)) continue;
    const e = String(r.email).toLowerCase();
    if (!firstJoin.has(e) || firstJoin.get(e) > j) firstJoin.set(e, j);
  }
  const yearPeople = firstJoin.size;
  const pendingNew = invited.filter((r) => !firstJoin.has(String(r.email).toLowerCase())).length;
  // When the oldest join of the year turns a year old, a change opens up again.
  const joins = [...firstJoin.values()].sort((a, b) => a - b);
  const nextChangeOn = yearPeople >= PEOPLE_PER_YEAR ? iso(joins[yearPeople - PEOPLE_PER_YEAR] + YEAR_MS) : null;
  return {
    size: 1 + joined.length,
    max: HOUSEHOLD_MAX,
    joined, invited, expired,
    spots_left: Math.max(0, HOUSEHOLD_SEATS - joined.length - invited.length),
    year_people: yearPeople,
    swaps_used: Math.max(0, yearPeople - HOUSEHOLD_SEATS),
    swaps_left: Math.max(0, PEOPLE_PER_YEAR - yearPeople - pendingNew),
    swap_limit_reached: yearPeople >= PEOPLE_PER_YEAR,
    next_change_on: nextChangeOn,
    firstJoin
  };
}

// Can this address get an invite (a new one, or a resend of an expired one)?
// `exceptId` leaves out the row being resent, so it doesn't count against itself.
// Returns null when it can, or the reason it can't.
export function inviteBlocked(rows, email, nowMs = Date.now(), exceptId = null) {
  const s = householdSummary(rows.filter((r) => r.id !== exceptId), nowMs);
  const e = String(email).toLowerCase();
  if (s.joined.some((r) => r.email === e)) return { code: "member", error: "That person is already in your household." };
  if (s.invited.some((r) => r.email === e)) return { code: "invited", error: "That person already has an invite. You can resend it below." };
  if (s.spots_left <= 0) return { code: "full", error: `Your household is full (${HOUSEHOLD_MAX} people, you included). Remove someone to add someone new.` };
  if (!s.firstJoin.has(e) && s.year_people + s.invited.filter((r) => !s.firstJoin.has(r.email)).length >= PEOPLE_PER_YEAR) {
    return { code: "swaps", error: "You've changed your household as often as a year allows.", next_change_on: s.next_change_on };
  }
  return null;
}

// Owner's account view (no tokens, no user ids of other people).
export function householdOwnerView(rows, ownerEmail, nowMs = Date.now()) {
  const s = householdSummary(rows, nowMs);
  const person = (r) => ({
    id: r.id, email: r.email, state: r.state,
    invited_at: r.invited_at, expires_at: r.invite_expires_at, joined_at: r.joined_at
  });
  return {
    role: "owner", owner: ownerEmail, max: HOUSEHOLD_MAX, size: s.size, spots_left: s.spots_left,
    members: [...s.joined, ...s.invited, ...s.expired].map(person),
    swaps: { per_year: HOUSEHOLD_SWAPS_PER_YEAR, left: s.swaps_left, next_change_on: s.next_change_on },
    devices: DEVICES_PER_PERSON, invite_days: INVITE_DAYS
  };
}

// Admin: one entry per payer, from every household row that still matters
// (active, or joined within the year) and the last 30 days of sign-ins.
export function householdAdmin(rows, signins, nowMs = Date.now()) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.owner_user_id)) by.set(r.owner_user_id, []);
    by.get(r.owner_user_id).push(r);
  }
  const out = {};
  const sign = new Map(signins.map((s) => [s.owner, s]));
  for (const owner of new Set([...by.keys(), ...sign.keys()])) {
    const s = householdSummary(by.get(owner) || [], nowMs);
    const n = Number(sign.get(owner)?.n || 0), gone = Number(sign.get(owner)?.signed_out || 0);
    const flags = [];
    if (s.swap_limit_reached) flags.push("swap_limit");
    if (n >= FLAG_SIGNINS_30D) flags.push("signins");
    if (gone >= FLAG_SIGNED_OUT_30D) flags.push("devices");
    out[owner] = {
      size: s.size, max: HOUSEHOLD_MAX, invited: s.invited.length, year_people: s.year_people,
      swaps_used: s.swaps_used, signins_30d: n, signed_out_30d: gone, flags
    };
  }
  return out;
}

export function fmtDay(isoStr) {
  const v = t(isoStr);
  return isNaN(v) ? "" : new Date(v).toLocaleDateString("en-US", { timeZone: "America/Denver", month: "long", day: "numeric", year: "numeric" });
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function inviteEmail({ ownerEmail, joinUrl, expiresAt }) {
  const until = fmtDay(expiresAt);
  const subject = `${ownerEmail} added you to their Playroute Plus`;
  const text = `${ownerEmail} invited you to share their Playroute Plus membership.

With Plus you see every upcoming family event on Playroute, not just today and tomorrow. There's nothing to pay and no password.

Join their household:
${joinUrl}

The link works once${until ? ` and expires on ${until}` : ""}. After that, sign in on any device with a code sent to this address (up to ${DEVICES_PER_PERSON} devices).

If you don't know ${ownerEmail}, ignore this email and nothing happens.

Playroute, Boulder County`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:460px;margin:0 auto;padding:16px;color:#1E2622;font-size:15px;line-height:1.5">
<p><b>${esc(ownerEmail)}</b> invited you to share their <b>Playroute Plus</b> membership.</p>
<p>With Plus you see every upcoming family event on Playroute, not just today and tomorrow. There's nothing to pay and no password.</p>
<p><a href="${esc(joinUrl)}" style="display:inline-block;padding:10px 18px;border-radius:100px;background:#46707E;color:#fff;font-weight:600;text-decoration:none">Join ${esc(ownerEmail)}'s household</a></p>
<p style="font-size:13px;color:#5B6560">The link works once${until ? ` and expires on ${esc(until)}` : ""}. After that, sign in on any device with a code sent to this address (up to ${DEVICES_PER_PERSON} devices). If you don't know ${esc(ownerEmail)}, ignore this email and nothing happens.</p>
<p style="font-size:12px;color:#5B6560">Playroute, Boulder County</p></div>`;
  return { subject, text, html };
}
