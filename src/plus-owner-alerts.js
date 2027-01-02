// Emails the owner (hello@playroute.co, which forwards) about Playroute Plus: new members, renewal
// turned off, failed renewals, memberships ending, full refunds, and the payment
// alerts that otherwise only show in admin.
//
// It works from what's saved, not from the Stripe event: each run compares the
// memberships with the emails already sent. So events can arrive twice, together
// or out of order and each thing is emailed once, and an email that fails is
// retried by the next webhook or the daily cron. Runs after the webhook has
// answered, so it can never hold up or fail a payment.
//
// "Already sent" lives in plus_stripe_events under ids starting "owner:" (Stripe's
// start "evt_"), so this needed no new table.
import { fmtLongDate } from "./plus.js";

const OWNER_INBOX = "hello@playroute.co";
const ADMIN_URL = "https://playroute.co/admin.html";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Everything worth an email right now, sent or not. Pure, so it's easy to test.
export function ownerAlerts(members, alerts, seen) {
  const out = [];
  for (const m of members) {
    const sub = m.stripe_subscription_id || `user-${m.user_id}`;
    const until = m.current_period_end ? fmtLongDate(m.current_period_end) : "the end of the paid year";
    const price = m.renewal_amount_cents != null ? `$${(m.renewal_amount_cents / 100).toFixed(2)}` : "the yearly price";
    const add = (kind, subject, line) => out.push({ key: `owner:${kind}:${sub}`, subject, line });
    if (["active", "trialing"].includes(m.status)) {
      add("new", "New Playroute Plus member", `${m.email} joined Playroute Plus. Their year runs to ${until}; the plan is ${price} a year.`);
    }
    if (["active", "trialing", "past_due"].includes(m.status) && m.cancel_at_period_end) {
      add(`cancel:${m.current_period_end || ""}`, "A Plus member turned off renewal", `${m.email} turned off auto-renewal. They keep Plus until ${until} and won't be charged again.`);
    }
    if (m.status === "past_due") {
      add(`past_due:${m.current_period_end || ""}`, "A Plus renewal payment failed", `The renewal payment for ${m.email} didn't go through. Stripe may try again; they keep Plus for now.`);
    }
    if (m.status === "canceled") {
      if (seen.has(`owner:refund-marker:${sub}`)) add("refunded", "A Plus membership was refunded", `${m.email} was refunded in full. Their membership has ended and won't renew.`);
      // No "new" email means the first payment never went through: nothing ended.
      else if (seen.has(`owner:new:${sub}`)) add("ended", "A Plus membership ended", `The Playroute Plus membership for ${m.email} has ended.`);
    }
  }
  for (const a of alerts) out.push({ key: `owner:alert:${a.id}`, subject: "Plus payment needs your attention", line: a.message });
  return out.filter((x) => !seen.has(x.key));
}

export async function sendOwnerAlerts(env, sendEmail) {
  // Real purchases only: previews and test-mode checkouts never email.
  const { results: members } = await env.DB.prepare(
    `SELECT e.user_id, u.email, e.status, e.current_period_end, e.stripe_subscription_id, e.cancel_at_period_end, e.renewal_amount_cents
       FROM plus_entitlements e JOIN plus_users u ON u.id = e.user_id WHERE e.source = 'stripe'`).all();
  const { results: alerts } = await env.DB.prepare(`SELECT id, message FROM plus_feedback WHERE source = 'alert'`).all();
  const { results: done } = await env.DB.prepare(`SELECT id FROM plus_stripe_events WHERE id >= 'owner:' AND id < 'owner;'`).all();
  const sent = [];
  for (const a of ownerAlerts(members, alerts, new Set(done.map((r) => r.id)))) {
    // Claim it first: Stripe sends several events at once, and only one may email.
    const claim = await env.DB.prepare(
      `INSERT INTO plus_stripe_events (id, type, created, received_at) VALUES (?, 'owner_alert', 0, datetime('now')) ON CONFLICT(id) DO NOTHING`
    ).bind(a.key).run();
    if (!claim.meta?.changes) continue;
    const html = `<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.5;color:#22302E"><p>${esc(a.line)}</p><p><a href="${ADMIN_URL}">Open admin</a> &gt; Growth for details.</p></div>`;
    try {
      await sendEmail(env, OWNER_INBOX, html, `${a.line}\n\nDetails: ${ADMIN_URL} > Growth`, a.subject);
      sent.push(a.key);
    } catch (err) {
      console.error(`[plus] owner alert ${a.key} failed, will retry`, err);
      await env.DB.prepare(`DELETE FROM plus_stripe_events WHERE id = ?`).bind(a.key).run();
    }
  }
  return sent;
}
