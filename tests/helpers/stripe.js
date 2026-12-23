// A stand-in for the parts of Stripe's API that src/plus.js calls.
export function fakeStripe(live = false) {
  const s = { customers: {}, subs: {}, invoices: {}, sessions: {}, idem: {}, down: false, n: 0 };
  const yearOut = () => Math.floor(Date.now() / 1000) + 365 * 86400;
  s.sub = (id, status, customer, user) => (s.subs[id] = {
    id, status, customer, metadata: { user_id: String(user) },
    items: { data: [{ current_period_end: yearOut(), price: { unit_amount: 2000 } }] }
  });
  // A paid invoice for a subscription; the newest one is its latest_invoice.
  s.bill = (subId, n) => {
    const id = `in_${n}`;
    s.invoices[`pi_${n}`] = { id, parent: { subscription_details: { subscription: subId } } };
    s.subs[subId].latest_invoice = id;
    return { id: `ch_${n}`, payment_intent: `pi_${n}`, customer: s.subs[subId].customer, refunded: true };
  };
  s.pay = (csId) => {
    const c = s.sessions[csId];
    if (c.status !== "open") throw new Error("session not open");
    const id = `sub_${++s.n}`;
    if (!c.customer) { c.customer = `cus_${++s.n}`; s.customers[c.customer] = { id: c.customer, email: c.customer_email }; }
    s.sub(id, "active", c.customer, c.client_reference_id);
    if (String(c.client_reference_id).startsWith("claim_")) s.subs[id].metadata = {};
    Object.assign(c, { status: "complete", payment_status: "paid", subscription: id, customer_details: { email: c.customer_email } });
    return id;
  };
  s.fetch = async (u, o = {}) => {
    const url = new URL(u), path = url.pathname.replace("/v1/", "");
    const body = o.body ? new URLSearchParams(String(o.body)) : null;
    if (s.down) return Response.json({ error: { message: "down" } }, { status: 500 });
    const missing = () => Response.json({ error: { message: "No such object", code: "resource_missing" } }, { status: 404 });
    const key = o.headers?.["Idempotency-Key"];
    if (key && s.idem[key]) return Response.json(s.idem[key]);
    const [head, id2, id3] = path.split("/");
    const forCustomer = (x) => x.customer === url.searchParams.get("customer");
    let out;
    if (path === "customers") {
      const id = `cus_${++s.n}`;
      out = s.customers[id] = { id, email: body.get("email") };
    } else if (head === "customers") {
      out = s.customers[id2];
    } else if (path === "subscriptions") {
      out = { data: Object.values(s.subs).filter(forCustomer) };
    } else if (head === "subscriptions") {
      out = s.subs[id2];
      if (out && o.method === "DELETE") out.status = "canceled";
      if (out && body?.has("metadata[user_id]")) out.metadata = { ...out.metadata, user_id: body.get("metadata[user_id]") };
      if (out && body?.has("cancel_at_period_end")) out.cancel_at_period_end = body.get("cancel_at_period_end") === "true";
    } else if (path === "invoice_payments") {
      const inv = s.invoices[url.searchParams.get("payment[payment_intent]")];
      out = { data: inv ? [{ invoice: inv.id }] : [] };
    } else if (head === "invoices") {
      out = Object.values(s.invoices).find((x) => x.id === id2);
    } else if (path === "checkout/sessions" && body) {
      const id = `cs_test_${++s.n}`;
      out = s.sessions[id] = {
        id, status: "open", payment_status: "unpaid", livemode: live,
        url: `${s.payUrl || "https://checkout.stripe.com"}/${id}`,
        customer: body.get("customer"), customer_email: body.get("customer_email"), client_reference_id: body.get("client_reference_id"),
        success_url: body.get("success_url"), cancel_url: body.get("cancel_url")
      };
    } else if (path === "checkout/sessions") {
      out = { data: Object.values(s.sessions).filter((x) => x.status === "open" && forCustomer(x)) };
    } else if (head === "checkout") {
      out = s.sessions[id3];
      if (out && path.endsWith("/expire")) out.status = "expired";
    } else if (path === "billing_portal/sessions") {
      out = { url: s.portalUrl ? `${s.portalUrl}?r=${encodeURIComponent(body.get("return_url"))}` : "https://billing.stripe.com/x" };
    } else {
      throw new Error("unexpected Stripe call " + path);
    }
    if (!out) return missing();
    if (key) s.idem[key] = out;
    return Response.json(out);
  };
  return s;
}
