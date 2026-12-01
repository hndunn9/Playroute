// Share preview cards (Dec 2026). When an event link is texted or posted in a
// group chat, the crawler (iMessage, WhatsApp, Facebook, Slack...) reads the
// og:* tags of /e/<id> and shows the 1200x630 image from /og/e/<id>.png.
// Playroute has almost no event photos, so the image is drawn from the event's
// own data in the Granite & Glacier look. This module is pure (no Worker
// globals, no wasm) so tests can run it in Node; src/og-render.js turns the
// tree into a PNG.
import { cleanSourceForDisplay } from "./digest-rules.js";

export const SHARE_SITE = "https://playroute.co";
export const SHARE_PATH_RE = /^\/e\/(\d+)\/?$/;
export const SHARE_IMAGE_RE = /^\/og\/e\/(\d+)\.png$/;
export const DEFAULT_IMAGE_PATH = "/og/default.png";
// Bump when the card layout changes so R2/edge/crawler caches pick up the new look.
export const CARD_VERSION = 1;
export const CARD_W = 1200;
export const CARD_H = 630;
const TZ = "America/Denver";

// Granite & Glacier tokens (public/index.html :root, light mode). Satori can't
// read CSS variables, so the values are copied here; keep them in sync.
export const COLORS = {
  soil: "#1B2B26", bark: "#3A4F45", clay: "#5B84A0", cream: "#F4F5F0", parchment: "#ECEEE8",
  fog: "#D7DBD3", ink: "#1E2622", inkSoft: "#5B6560", sky: "#46707E", heroPlate: "#14211D",
  onDark: "#F4F5F0", onDarkSoft: "#A7B0A4", pillGreenBg: "#D4EBC9", pillGreenText: "#3A5C2A",
  iconLibrary: "#7A5568", iconMuseum: "#9A7645", iconOutdoor: "#93704F", iconCommunity: "#85759C",
  iconMarket: "#B2555A", iconRec: "#6E8B8A", iconWinter: "#4F7FA8", iconSparkle: "#3C4E7A"
};
const C = COLORS;

// Same art as `blazes` in public/index.html (22x22 viewBox), with the
// var(--icon-*) colors resolved. Keep in sync when an icon changes there.
export const SHARE_ICONS = {
  library: `<path d="M11 4 C8 2.3 4 1.8 2 2.3 L2 17.3 C4 16.8 8 17.3 11 19 C14 17.3 18 16.8 20 17.3 L20 2.3 C18 1.8 14 2.3 11 4 Z" fill="${C.iconLibrary}"/>`,
  rec: `<path d="M14.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm2.8 3.1l-2.1-1.8c-.3-.3-.7-.4-1.1-.3l-3.2 1c-.5.2-.8.6-.8 1.1v3.4c0 .6.4 1 1 1s1-.4 1-1V9.8l1.1-.3-1.7 3.3c-.2.4-.1.9.3 1.2l2.5 1.9-.9 4c-.1.5.2 1 .7 1.1.5.1 1-.2 1.1-.7l1-4.5c.1-.4-.1-.8-.4-1.1l-1.8-1.4 1.4-2.7 1 .9c.2.2.5.3.7.3h2.1c.6 0 1-.4 1-1s-.4-1-1-1h-1.7z" fill="${C.iconRec}"/>`,
  museum: `<polygon points="11,2 20,8 2,8" fill="${C.iconMuseum}"/><rect x="3" y="9" width="2.5" height="9" fill="${C.iconMuseum}"/><rect x="9.5" y="9" width="2.5" height="9" fill="${C.iconMuseum}"/><rect x="16" y="9" width="2.5" height="9" fill="${C.iconMuseum}"/><rect x="2" y="18" width="18" height="2" fill="${C.iconMuseum}"/>`,
  outdoor: `<polygon points="11,2 17,11 13.5,11 18,18 4,18 8.5,11 5,11" fill="${C.iconOutdoor}"/>`,
  community: `<path d="M11 19 C11 19 2 13 2 7.5 C2 4.5 4.5 2 7.5 2 C9.5 2 11 3.5 11 3.5 C11 3.5 12.5 2 14.5 2 C17.5 2 20 4.5 20 7.5 C20 13 11 19 11 19 Z" fill="${C.iconCommunity}"/>`,
  farmers_market: `<path d="M11 6 C7 5 4 8 4 12 C4 16 7 19 10 19 C10.5 19 11 18.5 11 18.5 C11 18.5 11.5 19 12 19 C15 19 18 16 18 12 C18 8 15 5 11 6 Z" fill="${C.iconMarket}"/><path d="M11 6 C11 4 12 2.5 13.5 2" stroke="#B2555A" stroke-width="1.5" fill="none" stroke-linecap="round"/>`,
  pumpkin: `<ellipse cx="7.5" cy="13" rx="4.5" ry="5.5" fill="#C2763A"/><ellipse cx="14.5" cy="13" rx="4.5" ry="5.5" fill="#C2763A"/><ellipse cx="11" cy="13" rx="4.2" ry="6" fill="#D08546"/><path d="M11 7.5 C11 5.5 11.5 3.8 13 2.8" stroke="#6B7A45" stroke-width="1.8" fill="none" stroke-linecap="round"/>`,
  leaf: `<path d="M18.5 3.5 C10 3.5 4 8 4 14.5 C4 16 4.4 17.2 5 18 C12.5 18 18.5 12.5 18.5 3.5 Z" fill="#A8582E"/><path d="M3 19.5 C7 15 10.5 11 15 7" stroke="#6B4A2E" stroke-width="1.3" fill="none" stroke-linecap="round"/>`,
  flower: `<circle cx="16" cy="11" r="3" fill="#A3852F"/><circle cx="13.5" cy="6.7" r="3" fill="#A3852F"/><circle cx="8.5" cy="6.7" r="3" fill="#A3852F"/><circle cx="6" cy="11" r="3" fill="#A3852F"/><circle cx="8.5" cy="15.3" r="3" fill="#A3852F"/><circle cx="13.5" cy="15.3" r="3" fill="#A3852F"/><circle cx="11" cy="11" r="2.8" fill="#6B5A38"/>`,
  music: `<ellipse cx="7" cy="17" rx="3" ry="2.3" fill="#8A6A9E"/><rect x="9.6" y="3" width="1.8" height="14" fill="#8A6A9E"/><polygon points="9.6,3 15,5 15,8 9.6,6" fill="#8A6A9E"/>`,
  splash: `<path d="M11 3 C8 8 4 12.5 4 16 A7 7 0 0 0 18 16 C18 12.5 14 8 11 3 Z" fill="#5B84A0"/>`,
  winter: `<g stroke="${C.iconWinter}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"><g><line x1="11" y1="2" x2="11" y2="19"/><polyline points="8.4,3.9 11,6.3 13.6,3.9"/><polyline points="8.4,17.1 11,14.7 13.6,17.1"/></g><g transform="rotate(60 11 10.5)"><line x1="11" y1="2" x2="11" y2="19"/><polyline points="8.4,3.9 11,6.3 13.6,3.9"/><polyline points="8.4,17.1 11,14.7 13.6,17.1"/></g><g transform="rotate(120 11 10.5)"><line x1="11" y1="2" x2="11" y2="19"/><polyline points="8.4,3.9 11,6.3 13.6,3.9"/><polyline points="8.4,17.1 11,14.7 13.6,17.1"/></g></g><circle cx="11" cy="10.5" r="1.6" fill="${C.iconWinter}"/>`,
  sparkleNight: `<polygon points="11,1.5 13.8,8.2 21,10 13.8,11.8 11,18.5 8.2,11.8 1,10 8.2,8.2" fill="${C.iconSparkle}"/>`
};

// Mirrors SMART_ICON_KEYWORDS + matchEventIcon in public/index.html, so the
// card wears the same icon as the event's card in the app.
const ICON_KEYWORDS = {
  winter: ["holiday market","christmas market","winter market","craft market","craft fair","art market","art fair","artisan market","gift fest","holiday sale","winterfest","winter festival","market fayre","handmade","holiday on the plaza"],
  pumpkin: ["halloween","pumpkin","jack-o","trick-or-treat","trick or treat","trunk-or-treat","trunk or treat","spooky","haunted","boo bash","monster mash","day of the dead","dia de los muertos","día de los muertos","dia de muertos","día de muertos","horror","scary stor","ghost stor",/\bcostume/,/\bwitch/],
  leaf: ["autumn","harvest","fall festival","fall fest","oktoberfest","leaf","leaves",/\bfall\b/],
  flower: ["sunflower","u-pick","tulip","flower field"],
  music: ["concert","philharmonic","symphony","orchestra"],
  splash: ["splash pad","splash park","water park","waterpark","pool party"],
  sparkleNight: ["planetarium","stargaz","star party","night sky"]
};

function mtParts(date) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { month: Number(p.month) };
}
export function iconMonth(ev, now = new Date()) {
  const m = /^\d{4}-(\d{2})-/.exec(ev.event_date || "");
  return m ? Number(m[1]) : mtParts(now).month;
}
export function matchShareIcon(ev, now = new Date()) {
  const title = String(ev.title || "").toLowerCase();
  const month = iconMonth(ev, now);
  for (const [key, words] of Object.entries(ICON_KEYWORDS)) {
    if (key === "winter" && ![11, 12, 1].includes(month)) continue;
    if (key === "pumpkin" && ![9, 10].includes(month)) continue;
    if (words.some((w) => (w instanceof RegExp ? w.test(title) : title.includes(w)))) return key;
  }
  return SHARE_ICONS[ev.category] ? ev.category : "outdoor";
}

export function shareAgeText(ev) {
  const lo = Number(ev.age_min), hi = Number(ev.age_max);
  if (ev.age_min == null || ev.age_max == null || !Number.isFinite(lo) || !Number.isFinite(hi)) return "";
  if (lo <= 0 && hi >= 17) return "All ages";
  const f = (x) => (x < 2 && x % 1 ? `${Math.round(x * 12)} mo` : `${Math.round(x * 10) / 10}`);
  return `Ages ${f(lo)}–${f(hi)}${hi < 2 && hi % 1 ? "" : " yrs"}`;
}

// "10:45" -> "10:45 AM"
export function clockText(startTime) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(startTime || ""));
  if (!m) return "";
  let h = Number(m[1]);
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
}

const ORDINAL_WORD = { first: "First", second: "Second", third: "Third", fourth: "Fourth", last: "Last" };
// The day part of the card. One-off events show their date; series show their
// rule, because a shared link is often opened days later.
export function shareDayText(ev) {
  if (ev.recurrence === "dated") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ev.event_date || "");
    if (!m) return ev.day_of_week || "";
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  }
  const monthly = /^monthly-(first|second|third|fourth|last)-(\w+)$/i.exec(ev.recurrence || "");
  if (monthly) {
    const day = monthly[2][0].toUpperCase() + monthly[2].slice(1).toLowerCase();
    return `${ORDINAL_WORD[monthly[1].toLowerCase()]} ${day} monthly`;
  }
  return ev.day_of_week ? `Every ${ev.day_of_week}` : "";
}

// Emoji and other glyphs outside the embedded Latin fonts would render as
// gaps, so they're dropped from text that goes on the image.
export function cardText(s) {
  return String(s || "")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}
function clip(s, max) {
  s = String(s || "");
  return s.length > max ? `${s.slice(0, max - 1).replace(/[\s,.;:–—-]+$/, "")}…` : s;
}

export function shareCardData(ev) {
  const title = clip(cardText(ev.title), 110) || "Event on Playroute";
  const when = [shareDayText(ev), clockText(ev.start_time), cardText(ev.city)].filter(Boolean).join(" · ");
  const venue = clip(cardText(cleanSourceForDisplay(ev.source)), 60);
  const footer = [shareAgeText(ev), venue].filter(Boolean).join(" · ");
  return { title, when, footer, icon: matchShareIcon(ev), free: ev.cost === "free" };
}

// Short content hash: a changed title/time/etc. gives a new image URL, so
// crawlers that cache images by URL fetch the new card.
export function cardHash(data) {
  const s = JSON.stringify([CARD_VERSION, data]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function shareMeta(ev, data) {
  const bits = [data.when];
  const venue = cleanSourceForDisplay(ev.source);
  const age = shareAgeText(ev);
  const who = [age, venue ? `at ${venue}` : ""].filter(Boolean).join(" ");
  if (who) bits.push(who);
  if (data.free) bits.push("Free");
  const description = `${bits.filter(Boolean).join(". ")}. More things to do with kids on Playroute.`;
  return { title: `${cardText(ev.title) || "Event"} | Playroute`, description: clip(description, 300) };
}

// ── Satori element tree ────────────────────────────────────────────────────
const h = (type, style, children, props = {}) => ({ type, props: { ...props, style, children } });
const svgUri = (inner, viewBox = "0 0 22 22") =>
  `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${inner}</svg>`)}`;

// Flatirons slabs (the brand's home-screen art), drawn faint in the corner.
const FLATIRONS = `<polygon points="10,120 58,8 84,120" fill="${C.fog}"/><polygon points="62,120 104,22 128,120" fill="${C.fog}" opacity="0.75"/><polygon points="108,120 142,44 162,120" fill="${C.fog}" opacity="0.55"/>`;

function wordmark() {
  return h("div", {
    display: "flex", alignItems: "center", background: C.heroPlate, color: C.onDark,
    borderLeft: `8px solid ${C.clay}`, borderRadius: 14, padding: "10px 26px 14px 22px",
    fontFamily: "Playfair Display", fontWeight: 800, fontSize: 40, letterSpacing: 0.5
  }, "Playroute");
}
function pill(text) {
  return h("div", {
    display: "flex", background: C.pillGreenBg, color: C.pillGreenText, borderRadius: 999,
    padding: "10px 28px", fontFamily: "DM Sans", fontWeight: 700, fontSize: 30, letterSpacing: 1
  }, text);
}
function frame(children) {
  return h("div", {
    width: CARD_W, height: CARD_H, display: "flex", flexDirection: "column", position: "relative",
    background: C.cream, fontFamily: "DM Sans", color: C.ink
  }, [
    h("img", { position: "absolute", right: 40, bottom: 26, width: 170, height: 120 }, undefined, { src: svgUri(FLATIRONS, "0 0 170 120"), width: 170, height: 120 }),
    ...children,
    h("div", { position: "absolute", left: 0, right: 0, bottom: 0, height: 14, background: C.clay, display: "flex" }, undefined)
  ]);
}

export function titleFontSize(title) {
  const n = String(title).length;
  if (n <= 28) return 76;
  if (n <= 48) return 66;
  if (n <= 72) return 58;
  return 50;
}

export function shareCardTree(data) {
  const size = titleFontSize(data.title);
  const top = h("div", { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "52px 72px 0 72px" }, [
    wordmark(),
    data.free ? pill("FREE") : h("div", { display: "flex" }, undefined)
  ]);
  const tile = h("div", {
    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
    width: 184, height: 184, borderRadius: 40, background: C.parchment, border: `3px solid ${C.fog}`, marginRight: 48
  }, [h("img", { width: 112, height: 112 }, undefined, { src: svgUri(SHARE_ICONS[data.icon] || SHARE_ICONS.outdoor), width: 112, height: 112 })]);
  const text = h("div", { display: "flex", flexDirection: "column", flexGrow: 1, flexShrink: 1, minWidth: 0 }, [
    h("div", {
      display: "block", fontFamily: "Playfair Display", fontWeight: 700, fontSize: size, lineHeight: 1.12,
      color: C.ink, lineClamp: 3, overflow: "hidden"
    }, data.title),
    data.when ? h("div", { display: "flex", marginTop: 22, fontSize: 36, fontWeight: 700, color: C.sky }, data.when) : null
  ].filter(Boolean));
  const middle = h("div", { display: "flex", alignItems: "center", flexGrow: 1, padding: "0 72px" }, [tile, text]);
  const bottom = h("div", {
    display: "flex", alignItems: "center", margin: "0 260px 44px 72px", paddingTop: 22,
    borderTop: `2px solid ${C.fog}`, fontSize: 28, fontWeight: 500, color: C.inkSoft, minHeight: 40
  }, data.footer ? clip(data.footer, 64) : "playroute.co");
  return frame([top, middle, bottom]);
}

// Site-wide card for the home page and other non-event pages.
export function defaultCardTree({ region = "Boulder County & the Denver metro" } = {}) {
  // region: the caller passes "Boulder County & beyond" while DENVER_METRO_PUBLIC is off.
  const top = h("div", { display: "flex", padding: "52px 72px 0 72px" }, [wordmark()]);
  const middle = h("div", { display: "flex", flexDirection: "column", justifyContent: "center", flexGrow: 1, padding: "0 72px" }, [
    h("div", { display: "block", fontFamily: "Playfair Display", fontWeight: 700, fontSize: 72, lineHeight: 1.1, color: C.ink, maxWidth: 960 }, "Storytimes, open play, parks and hikes for kids"),
    h("div", { display: "flex", marginTop: 24, fontSize: 36, fontWeight: 700, color: C.sky }, `${region} · updated daily`)
  ]);
  const icons = ["library", "rec", "museum", "outdoor", "splash"].map((k) =>
    h("div", {
      display: "flex", alignItems: "center", justifyContent: "center", width: 76, height: 76, borderRadius: 20,
      background: C.parchment, border: `2px solid ${C.fog}`, marginRight: 16
    }, [h("img", { width: 46, height: 46 }, undefined, { src: svgUri(SHARE_ICONS[k]), width: 46, height: 46 })]));
  const bottom = h("div", { display: "flex", alignItems: "center", margin: "0 72px 50px 72px" }, [
    ...icons,
    h("div", { display: "flex", marginLeft: 12, fontSize: 30, fontWeight: 700, color: C.bark }, "playroute.co")
  ]);
  return frame([top, middle, bottom]);
}
