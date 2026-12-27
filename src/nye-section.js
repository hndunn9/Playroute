// One-off New Year's Eve section for the Sunday, Dec 27, 2026 newsletter (owner, 2026-12-24).
// Hand-picked event ids with a short line each. Times, town, venue and cost come from the live
// `events` rows at send time, so an edited event is right and a deleted one drops out.
// It shows only in issues built in the window below, then never again: safe to delete after.
// Denver-metro picks are allowed here on purpose (the rest of the email stays Boulder-area).
import { cleanSourceForDisplay } from "./digest-rules.js";

export const NYE_FROM = "2026-12-24";
export const NYE_TO = "2026-12-30";
const SITE = "https://playroute.co";

// `name`: the headline (most of these are all titled "Noon Year's Eve", so the place reads better).
// `ids`: sessions of one party share a line. `date` guards against an id being reused.
export const NYE_GROUPS = [
  { title: "Free noon countdowns", items: [
    { ids: [3611], name: "Nederland Community Library", date: "2026-12-31", line: "Dance party, crafts and a noon balloon drop" },
    { ids: [4785], name: "Broomfield Library", date: "2026-12-31", line: "Crafts and a countdown in the makerspace" },
    { ids: [4926], name: "Mead Public Library", date: "2026-12-31", line: "An early party for kids 2 to 10" },
    { ids: [3076], name: "The Reminders at Anythink Wright Farms", date: "2026-12-31", line: "Live concert with The Reminders, then a noon countdown" },
    { ids: [4571], name: "Express Library West Arvada", date: "2026-12-31", line: "Crafts, dancing and a noon balloon drop" },
    { ids: [4567], name: "Standley Lake Library", date: "2026-12-31", line: "Dance party led by Tippi Toes" }
  ] },
  { title: "Ticketed parties", items: [
    { ids: [4347, 4346], name: "WOW! Children's Museum", date: "2026-12-31", line: "Face painting, balloon animals and a dance party. Get tickets ahead" },
    { ids: [4928, 4927], name: "Erie Kid's Club", date: "2026-12-31", line: "$21 per child, $11 for members. Registration required" },
    { ids: [5092], name: "Get Air Longmont", date: "2026-12-31", line: "Jumping, games and a noon balloon drop. $24.99, or $19.99 under 46 inches" },
    { ids: [3508], name: "Family Yoga with Wild Yogis", date: "2026-12-31", line: "All-ages yoga with a grown-up. $10, registration required" }
  ] },
  { title: "Worth the drive", items: [
    { ids: [4156], name: "Children's Museum of Denver", date: "2026-12-31", line: "A ball drop every hour. Tickets sold at the door only" },
    { ids: [5134], name: "Hudson Holidays at Hudson Gardens", date: "2026-12-31", line: "Lights, plus an early countdown at 8 PM. $20 adults, $15 ages 3 to 12" },
    { ids: [4155], name: "Fireworks over downtown Denver", date: "2026-12-31", line: "The early show is at 9 PM. Best viewing is on 16th Street" }
  ] },
  { title: "New Year's Day", items: [
    { ids: [5557], name: "Old Town Skate", date: "2027-01-01", line: "Start 2027 on the ice at the outdoor rink" },
    { ids: [5117], date: "2027-01-01", line: "Guided 3-mile hike with hot chocolate. State parks pass needed" }
  ] }
];

export function nyeActive(mtDate) {
  return mtDate >= NYE_FROM && mtDate <= NYE_TO;
}

// "11:00am–1:00pm" / "11:00 am - 12:00 pm" -> "11:00 AM – 1:00 PM"
export function tidyTime(s) {
  return String(s || "").replace(/(\d)\s*([ap])\.?m\.?\b/gi, (_, d, p) => `${d} ${p.toUpperCase()}M`)
    .replace(/\s*[-–—]\s*/g, " – ").trim();
}

// Live rows -> groups ready to render, or null outside the window / with nothing left.
export function buildNyeSection(rows, mtDate) {
  if (!nyeActive(mtDate)) return null;
  const byId = new Map(rows.map((r) => [Number(r.id), r]));
  const ids = new Set();
  const groups = [];
  for (const g of NYE_GROUPS) {
    const items = [];
    for (const it of g.items) {
      const live = it.ids.map((id) => byId.get(id)).filter((r) => r && r.event_date === it.date);
      if (!live.length) continue;
      live.forEach((r) => ids.add(Number(r.id)));
      const ev = live[0];
      items.push({
        id: ev.id, title: it.name || ev.title, city: ev.city, cost: ev.cost, line: it.line,
        venue: it.name ? "" : cleanSourceForDisplay(ev.source),
        time: live.map((r) => tidyTime(r.display_time)).join(" or "),
        url: `${SITE}/?event=${ev.id}&src=newsletter`
      });
    }
    if (items.length) groups.push({ title: g.title, items });
  }
  return groups.length ? { groups, ids } : null;
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FONT = "font-family:-apple-system,sans-serif;";

export function nyeSectionHtml(section) {
  if (!section) return "";
  const groups = section.groups.map((g) => `
          <tr><td style="padding:14px 16px 2px;${FONT}font-size:11px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#A8623A;">${esc(g.title)}</td></tr>
          ${g.items.map((it) => `<tr><td style="padding:0 16px;">
            <a href="${esc(it.url)}" style="display:block;text-decoration:none;color:inherit;padding:9px 0;border-bottom:1px solid #F1E7D2;${FONT}">
              <div style="font-weight:700;font-size:14px;line-height:1.35;color:#1F2A22;">${esc(it.title)} <span style="font-size:10px;font-weight:600;padding:2px 7px;border-radius:6px;white-space:nowrap;${it.cost === "free" ? "background:#D4EBC9;color:#3A5C2A;" : "background:#E8DED0;color:#5C4A38;"}">${it.cost === "free" ? "Free" : "Paid"}</span></div>
              <div style="font-size:12.5px;line-height:1.45;color:#3A4F45;margin-top:2px;">${esc(it.line)}</div>
              <div style="font-size:12px;line-height:1.45;color:#6B7268;margin-top:2px;"><b>${esc(it.city)}</b> · ${esc(it.time)}${it.venue ? ` · ${esc(it.venue)}` : ""}</div>
            </a></td></tr>`).join("")}`).join("");
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:12px 24px 6px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;border:1px solid #D3D8C8;border-radius:14px;overflow:hidden;">
        <tr><td bgcolor="#22384A" align="center" style="padding:18px 16px;border-radius:14px 14px 0 0;">
          <div style="font-family:Georgia,serif;font-size:20px;font-weight:700;color:#F6D98B;">🎉 New Year's Eve with kids</div>
          <div style="${FONT}font-size:13px;line-height:1.45;color:#ffffff;margin-top:4px;">Ring in 2027 and still make bedtime.</div>
        </td></tr>${groups}
        <tr><td align="center" style="padding:12px 16px 14px;${FONT}font-size:12px;line-height:1.45;color:#6B7268;">Tap any event for details. Spots can fill up, so check before you go.</td></tr>
      </table>
    </td></tr></table>`;
}

export function nyeSectionText(section) {
  if (!section) return [];
  const lines = ["NEW YEAR'S EVE WITH KIDS", "Ring in 2027 and still make bedtime.", ""];
  for (const g of section.groups) {
    lines.push(g.title);
    for (const it of g.items) lines.push(`- ${it.title} (${it.cost === "free" ? "Free" : "Paid"}): ${it.line}. ${it.city} · ${it.time}${it.venue ? ` · ${it.venue}` : ""} ${it.url}`);
    lines.push("");
  }
  return lines;
}
