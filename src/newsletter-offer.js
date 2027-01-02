// The tan strip above the Ko-fi ask in the Sunday email. Built at send time.
// Jan 3, 2027 issue only (owner's wording, 2027-01-01; household line added 2027-01-02): Plus is coming soon.
// Afterwards the affiliate line comes back on its own.
const PLUS_SOON = {
  until: "2027-01-03",
  title: "👋 Coming soon: Playroute Plus",
  body: "Soon, today and tomorrow will stay free, and planning further ahead will be part of Plus at $20 a year. One membership covers up to 3 people in your household, each with their own sign-in. Nothing changes for you today, and we'll give you plenty of notice. Questions? Write to",
  email: "hello@playroute.co"
};
const BDEK_URL = "https://bestdayeverkids.com?sca_ref=11971740.LIQBY7i7kE";

export function plusSoonActive(now = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Denver" }) <= PLUS_SOON.until;
}
export function digestOfferHtml(now = new Date()) {
  if (plusSoonActive(now)) {
    return `<div style="font-size:15px;font-weight:700;color:#3A4F45;margin-bottom:6px;">${PLUS_SOON.title}</div>
          <div style="font-size:13px;line-height:1.5;color:#3A4F45;">${PLUS_SOON.body} <a href="mailto:${PLUS_SOON.email}" style="color:#A8623A;font-weight:700;text-decoration:none;">${PLUS_SOON.email}</a>.</div>`;
  }
  return `<span style="font-size:13px;">👕 We love <a href="${BDEK_URL}" style="color:#A8623A;font-weight:700;text-decoration:none;" target="_blank" rel="noopener noreferrer sponsored">Best Day Ever Kids'</a> clothes for adventure-ready kids <span style="color:#a89478;">(affiliate link)</span></span>`;
}
export function digestOfferText(now = new Date()) {
  if (plusSoonActive(now)) return `${PLUS_SOON.title}\n${PLUS_SOON.body} ${PLUS_SOON.email}.`;
  return `We love Best Day Ever Kids' clothes for adventure-ready kids (affiliate link): ${BDEK_URL}`;
}
