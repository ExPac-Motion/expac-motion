/**
 * Cloudflare Pages Function, sends the Outbox's automatic mails (0287).
 *
 * pg_cron calls it every minute (private.call_job, x-cron-key). Each run
 * takes up to 20 "scheduled" mail_outbox rows whose send_at has passed,
 * claims each one (scheduled -> sent, so two runs never send it twice),
 * renders it with the same Shipment Comms template and signature as a
 * manual Comms mail (src/lib/mailTemplates), sends it through
 * /api/send-mail in the shipment owner's name, and records it in the
 * shipment's Comms history (messages). A problem marks the row failed with
 * the reason, so it shows in Control Tower › Outbox.
 *
 * Supplier mails (0288) use src/lib/supplierMail and the recipients on the
 * row. The website enquiry thank-you (0289) goes to the address on the row.
 * Quotation mails (auto) go without the PDF, with a "View your quotation"
 * portal button; invoice mails are never automatic (their PDF is made in the
 * browser).
 *
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET
 * Not part of the Vite / tsc build; Cloudflare builds functions/ on its own.
 */
import { buildQuoteAutoEmail, buildShipmentEmail } from "../../src/lib/mailTemplates";
import { buildAckEmail, buildSupplierEmail } from "../../src/lib/supplierMail";

const BCC = ["support@expac.co.za"];
// Support is copied (CC) on every triggered mail (send-mail drops the BCC copy).
const CC = ["support@expac.co.za"];
// Every triggered mail: this sender name (on the verified send.expac.co.za
// address) and replies to support@, which receives mail (send.expac.co.za does not).
const FROM_NAME = "Support | EXPAC (ZAJNB)";
const REPLY_TO = "support@expac.co.za";

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "content-type": "application/json" },
  });
}

function rest(env) {
  const base = env.SUPABASE_URL + "/rest/v1/";
  const headers = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
    "content-type": "application/json",
  };
  return {
    async get(path) {
      const r = await fetch(base + path, { headers });
      if (!r.ok) throw new Error("GET " + path.split("?")[0] + " " + r.status + " " + (await r.text()).slice(0, 200));
      return r.json();
    },
    async patch(path, body, returning) {
      const r = await fetch(base + path, {
        method: "PATCH",
        headers: { ...headers, prefer: returning ? "return=representation" : "return=minimal" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error("PATCH " + path.split("?")[0] + " " + r.status + " " + (await r.text()).slice(0, 200));
      return returning ? r.json() : null;
    },
    async post(path, body) {
      const r = await fetch(base + path, {
        method: "POST",
        headers: { ...headers, prefer: "return=minimal" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error("POST " + path.split("?")[0] + " " + r.status + " " + (await r.text()).slice(0, 200));
    },
  };
}

const enc = encodeURIComponent;

/** A supplier mail (0288): recipients come from the row (supplier email +
 *  portal logins); no customer name or PO; not put in the customer's Comms
 *  history. Returns 1 when sent; throws with the reason otherwise. */
async function sendSupplier(db, env, origin, item, wf, settings) {
  const to = Array.isArray(item.to_emails) ? item.to_emails.filter(Boolean) : [];
  if (!to.length) throw new Error("No email address for the supplier");
  let job = null;
  let ownerName = "";
  if (item.job_id) {
    job = (await db.get(
      "jobs?id=eq." + item.job_id +
        "&select=id,reference,mode,origin,destination,etd,eta,provisional_delivery_date,shipment_status,shipping_line,vessel_name,voyage_no,carrier_name,awb_mbl,container_no,ops_owner_id,supplier:suppliers(company)",
    ))[0] || null;
    if (!job) throw new Error("Shipment not found");
    if (job.ops_owner_id) {
      const p = (await db.get("profiles?select=full_name&id=eq." + job.ops_owner_id))[0];
      ownerName = (p && p.full_name ? String(p.full_name) : "").trim();
    }
  }
  let quoteRef = null;
  if (item.quote_id) {
    const q = (await db.get("quotes?select=reference&id=eq." + item.quote_id))[0];
    quoteRef = q ? q.reference : null;
  }
  const ctx = item.context || {};
  const mail = buildSupplierEmail({
    label: wf.label || "Update",
    workflowKey: wf.key,
    signatureHtml: (settings && settings.mail_signature_html) || null,
    partnerKind: item.partner_kind || "",
    company: ctx.company || "",
    remarks: item.remarks || "",
    job,
    quoteRef,
    rfqToken: ctx.token || null,

  });
  const res = await fetch(origin + "/api/send-mail", {
    method: "POST",
    headers: { "content-type": "application/json", "x-cron-key": env.CRON_SECRET },
    body: JSON.stringify({
      jobId: job ? job.id : undefined,
      to,
      cc: CC.filter((a) => !to.includes(a)),
      bcc: BCC,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      fromName: FROM_NAME,
      replyTo: REPLY_TO,
    }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error || !out.id) throw new Error(out.error || "Mail service returned " + res.status);
  await db.patch("mail_outbox?id=eq." + item.id, { error: null }, false);
  return 1;
}

/** A quotation mail (auto): the Quotation Comms email without the PDF,
 *  with a "View your quotation" portal button, to the customer's email and
 *  the contacts ticked for updates; recorded in the quote's Comms history.
 *  A quote for a lead (no customer, so no portal) goes back to Waiting so
 *  someone sends it from the Outbox with the PDF. */
async function sendQuote(db, env, origin, item, settings) {
  if (!item.quote_id) throw new Error("Quotation not found");
  const quote = (await db.get(
    "quotes?id=eq." + item.quote_id +
      "&select=*,client:clients!quotes_client_id_fkey(id,company,email),lead:leads!quotes_lead_id_fkey(id,company,contact,email),supplier:suppliers(id,company,email)",
  ))[0];
  if (!quote) throw new Error("Quotation not found");
  if (!quote.client_id) {
    await db.patch(
      "mail_outbox?id=eq." + item.id,
      { status: "waiting", sent_at: null, error: "For a lead (no portal), open it and send it with the PDF", updated_at: new Date().toISOString() },
      false,
    );
    return 0;
  }
  // A test row (context.test) goes only to the addresses on the row.
  const isTest = !!(item.context && item.context.test) && Array.isArray(item.to_emails) && item.to_emails.length > 0;
  const to = isTest ? item.to_emails.filter(Boolean) : [];
  if (!isTest) {
    if (quote.client && quote.client.email) to.push(quote.client.email);
    const contacts = await db.get("client_contacts?select=email&client_id=eq." + quote.client_id + "&gets_updates=is.true");
    for (const c of contacts) if (c.email && !to.some((x) => x.toLowerCase() === c.email.toLowerCase())) to.push(c.email);
  }
  if (!to.length) throw new Error("No email address for the customer");
  const remarks = item.remarks || "";
  const mail = buildQuoteAutoEmail(quote, remarks, settings.quotation_comms, settings.mail_signature_html);
  const cc = CC.filter((a) => !to.includes(a));
  const res = await fetch(origin + "/api/send-mail", {
    method: "POST",
    headers: { "content-type": "application/json", "x-cron-key": env.CRON_SECRET },
    body: JSON.stringify({ to, cc, bcc: BCC, subject: mail.subject, html: mail.html, text: mail.text, fromName: FROM_NAME, replyTo: REPLY_TO }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.error || !out.id) throw new Error(out.error || "Mail service returned " + res.status);
  if (!isTest) await db.post("quote_messages", {
    quote_id: quote.id,
    kind: "email",
    direction: "out",
    to_emails: to,
    cc_emails: cc,
    subject: mail.subject,
    body: mail.text,
    remarks,
    status: "sent",
    provider_id: out.id,
    sent_at: new Date().toISOString(),
    created_by: null,
  });
  await db.patch("mail_outbox?id=eq." + item.id, { error: null }, false);
  return 1;
}

export async function onRequestPost(context) {
  const env = context.env || {};
  const cronKey = context.request.headers.get("x-cron-key");
  if (!cronKey || !env.CRON_SECRET || cronKey !== env.CRON_SECRET) return json({ error: "Not allowed." }, 403);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Supabase is not configured." }, 500);
  const db = rest(env);
  const origin = new URL(context.request.url).origin;
  const now = new Date().toISOString();

  const due = await db.get(
    "mail_outbox?select=*&status=eq.scheduled&send_at=lte." + enc(now) + "&order=send_at.asc&limit=20",
  );
  if (!due.length) return json({ sent: 0 });

  const settings = (await db.get(
    "company_settings?id=eq.1&select=shipment_comms,quotation_comms,mail_signature_html,mail_sender_name,mail_reply_to",
  ))[0] || {};
  const workflows = new Map(
    (await db.get("mail_workflows?select=key,template,label")).map((w) => [w.key, w]),
  );

  let sent = 0;
  const failed = [];
  for (const item of due) {
    // Claim it: only one run gets the row back.
    const claimed = await db.patch(
      "mail_outbox?id=eq." + item.id + "&status=eq.scheduled",
      { status: "sent", sent_at: new Date().toISOString(), updated_at: new Date().toISOString() },
      true,
    );
    if (!claimed || !claimed.length) continue;
    try {
      const wf = workflows.get(item.workflow_key);
      if (wf && wf.template === "ack") {
        const to = Array.isArray(item.to_emails) ? item.to_emails.filter(Boolean) : [];
        if (!to.length) throw new Error("No email address on the enquiry");
        const ctx = item.context || {};
        const mail = buildAckEmail({ company: ctx.company, contact: ctx.contact, remarks: item.remarks || "", signatureHtml: settings.mail_signature_html || null });
        const res = await fetch(origin + "/api/send-mail", {
          method: "POST",
          headers: { "content-type": "application/json", "x-cron-key": env.CRON_SECRET },
          body: JSON.stringify({ to, cc: CC.filter((a) => !to.includes(a)), bcc: BCC, subject: mail.subject, html: mail.html, text: mail.text, fromName: FROM_NAME, replyTo: REPLY_TO }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok || out.error || !out.id) throw new Error(out.error || "Mail service returned " + res.status);
        sent += 1;
        continue;
      }
      if (wf && wf.template === "supplier") {
        sent += await sendSupplier(db, env, origin, item, wf, settings);
        continue;
      }
      if (wf && wf.template === "quote") {
        sent += await sendQuote(db, env, origin, item, settings);
        continue;
      }
      if (!wf || wf.template !== "shipment" || !item.job_id) throw new Error("Only shipment mails are sent automatically");
      const job = (await db.get(
        "jobs?id=eq." + item.job_id +
          "&select=*,client:clients(id,company,email,contact,address,phone,company_phone,mail_updates),supplier:suppliers(id,company,email,contact,address,phone)",
      ))[0];
      if (!job) throw new Error("Shipment not found");
      if (job.client && job.client.mail_updates === false) throw new Error("Shipment updates are switched off for this customer");

      const to = [];
      if (job.client && job.client.email) to.push(job.client.email);
      if (job.client_id) {
        const contacts = await db.get(
          "client_contacts?select=email&client_id=eq." + job.client_id + "&gets_updates=is.true",
        );
        for (const c of contacts) if (c.email && !to.some((x) => x.toLowerCase() === c.email.toLowerCase())) to.push(c.email);
      }
      if (!to.length) throw new Error("No email address for the customer");

      let ownerName = "";
      if (job.ops_owner_id) {
        const p = (await db.get("profiles?select=full_name&id=eq." + job.ops_owner_id))[0];
        ownerName = (p && p.full_name ? String(p.full_name) : "").trim();
      }
      const remarks = item.remarks || "";
      const mail = buildShipmentEmail(job, undefined, remarks, settings.shipment_comms, settings.mail_signature_html);

      const res = await fetch(origin + "/api/send-mail", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cron-key": env.CRON_SECRET },
        body: JSON.stringify({
          jobId: job.id,
          to,
          cc: CC.filter((a) => !to.includes(a)),
          bcc: BCC,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          fromName: FROM_NAME,
          replyTo: REPLY_TO,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || out.error || !out.id) throw new Error(out.error || "Mail service returned " + res.status);

      await db.post("messages", {
        job_id: job.id,
        kind: "email",
        direction: "out",
        to_emails: to,
        cc_emails: CC.filter((a) => !to.includes(a)),
        subject: mail.subject,
        body: mail.text,
        remarks,
        status: "sent",
        provider_id: out.id,
        sent_at: new Date().toISOString(),
        created_by: null,
      });
      await db.patch("mail_outbox?id=eq." + item.id, { error: null }, false);
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failed.push({ id: item.id, error: msg });
      await db
        .patch("mail_outbox?id=eq." + item.id, { status: "failed", error: msg.slice(0, 500), updated_at: new Date().toISOString() }, false)
        .catch(() => undefined);
    }
  }
  return json({ sent, failed });
}
