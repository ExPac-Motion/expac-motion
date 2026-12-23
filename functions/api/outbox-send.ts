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
 * Scheduled Motion Inbox mail (0297): each run also claims due
 * inbox_scheduled rows (inbox_scheduled_claim), sends them from their
 * mailbox through /api/send-mail (asMailbox), files the sent email in the
 * conversation (inbox_messages), sets a follow-up when one was asked for,
 * and removes its attachment files. A problem marks it failed.
 *
 * Rule acknowledgements (0299): queued inbox_acks are claimed
 * (inbox_acks_claim) and sent from their mailbox as a threaded reply,
 * marked Auto-Submitted. Not filed as a reply, so the email still shows as
 * needing one.
 *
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
    async rpc(name, args) {
      const r = await fetch(base + "rpc/" + name, { method: "POST", headers, body: JSON.stringify(args || {}) });
      if (!r.ok) throw new Error("RPC " + name + " " + r.status + " " + (await r.text()).slice(0, 200));
      return r.json();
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

/** A stored file as base64 (attachments of a scheduled email). */
async function storageBase64(env, path) {
  const r = await fetch(env.SUPABASE_URL + "/storage/v1/object/inbox/" + path.split("/").map(enc).join("/"), {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY },
  });
  if (!r.ok) throw new Error("An attachment is missing (" + path.split("/").pop() + ")");
  const bytes = new Uint8Array(await r.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Automatic acknowledgements queued by Motion Inbox rules (0299). */
async function sendInboxAcks(db, env, origin) {
  const due = await db.rpc("inbox_acks_claim", { p_limit: 10 });
  let sent = 0;
  const failed = [];
  for (const a of due || []) {
    try {
      const paras = String(a.body)
        .split(/\n\s*\n/)
        .map((p) => "<p>" + escHtml(p).replace(/\n/g, "<br>") + "</p>")
        .join("");
      const res = await fetch(origin + "/api/send-mail", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cron-key": env.CRON_SECRET },
        body: JSON.stringify({
          fromMailbox: true,
          asMailbox: a.mailbox_id,
          autoSubmitted: true,
          to: [a.to_email],
          subject: a.subject,
          html: paras,
          text: a.body,
          inReplyTo: a.in_reply_to || undefined,
          references: a.refs || undefined,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || out.error || !out.id) throw new Error(out.error || "Mail service returned " + res.status);
      await db.patch("inbox_acks?id=eq." + a.id, { status: "sent", sent_at: new Date().toISOString(), error: null }, false);
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failed.push({ id: a.id, error: msg });
      await db.patch("inbox_acks?id=eq." + a.id, { status: "failed", error: msg.slice(0, 500) }, false).catch(() => undefined);
    }
  }
  return { sent, failed };
}

/** Scheduled Motion Inbox emails (0297) whose time has come. */
async function sendScheduledInbox(db, env, origin) {
  const due = await db.rpc("inbox_scheduled_claim", { p_limit: 10 });
  let sent = 0;
  const failed = [];
  for (const row of due || []) {
    try {
      const files = Array.isArray(row.attachments) ? row.attachments : [];
      const attachments = [];
      for (const f of files) attachments.push({ filename: f.name, content: await storageBase64(env, f.path) });
      const mb = row.mailbox_id ? (await db.get("mailboxes?select=id,email,write_back&id=eq." + row.mailbox_id))[0] || null : null;
      const rowId = crypto.randomUUID();
      const res = await fetch(origin + "/api/send-mail", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cron-key": env.CRON_SECRET },
        body: JSON.stringify({
          fromMailbox: !!mb,
          asMailbox: mb ? mb.id : undefined,
          copyToSent: mb && mb.write_back ? rowId : undefined,
          to: row.to_emails,
          cc: row.cc_emails || [],
          bcc: row.bcc_emails || [],
          subject: row.subject || "(no subject)",
          html: row.body_html,
          text: row.body_text || "",
          fromName: row.from_name || undefined,
          replyTo: row.reply_to || undefined,
          inReplyTo: row.in_reply_to || undefined,
          references: row.refs || undefined,
          attachments: attachments.length ? attachments : undefined,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || out.error || !out.id) throw new Error(out.error || "Mail service returned " + res.status);
      const at = new Date().toISOString();
      const text = row.body_text || "";
      await db.post("inbox_messages", {
        id: rowId,
        mailbox_id: mb ? mb.id : null,
        ...(out.copy ? { raw_path: out.copy.rawPath, message_id: out.copy.messageId, pending_append: true, pending_at: at } : {}),
        direction: "out",
        mailbox: mb ? String(mb.email).split("@")[0] : "support",
        provider_id: out.id,
        delivery_status: "sent",
        from_email: (out.mailbox && out.mailbox.email) || (mb && mb.email) || "support@expac.co.za",
        from_name: row.from_name || "ExPac",
        to_emails: row.to_emails,
        cc_emails: row.cc_emails || [],
        subject: row.subject || "(no subject)",
        snippet: text.replace(/\s+/g, " ").trim().slice(0, 180),
        body_text: text,
        body_html: row.body_html,
        in_reply_to: row.in_reply_to || null,
        refs: row.refs || null,
        thread_key: row.thread_key || null,
        job_id: row.job_id || null,
        job_linked_by: row.job_id ? row.job_linked_by || null : null,
        has_attachments: attachments.length > 0,
        sent_at: at,
        seen: true,
        answered: false,
      });
      if (row.reply_to_id) await db.patch("inbox_messages?id=eq." + row.reply_to_id, { replied_at: at }, false).catch(() => undefined);
      if (row.followup_days && mb) {
        await db
          .post("inbox_followups", {
            mailbox_id: mb.id,
            thread_key: row.thread_key || rowId,
            subject: row.subject || null,
            user_id: row.created_by,
            due_at: new Date(Date.now() + row.followup_days * 86400000).toISOString(),
            if_no_reply: true,
          })
          .catch(() => undefined);
      }
      await db.patch("inbox_scheduled?id=eq." + row.id, { status: "sent", sent_at: at, sent_message_id: rowId, error: null }, false);
      if (files.length) {
        await fetch(env.SUPABASE_URL + "/storage/v1/object/inbox", {
          method: "DELETE",
          headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY, "content-type": "application/json" },
          body: JSON.stringify({ prefixes: files.map((f) => f.path) }),
        }).catch(() => undefined);
      }
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      failed.push({ id: row.id, error: msg });
      await db.patch("inbox_scheduled?id=eq." + row.id, { status: "failed", error: msg.slice(0, 500) }, false).catch(() => undefined);
    }
  }
  return { sent, failed };
}

// One "New Shipment Assigned" email per supplier per shipment: a supplier
// that is, say, both clearing agent and transporter gets one email listing
// both (Assigned As), not one per service.
const ROLE_ORDER = ["agent", "clearing_agent", "transporter", "destination_agent"];
const ROLE_COL = { agent: "agent_id", transporter: "transporter_id", clearing_agent: "clearing_agent_id", destination_agent: "destination_agent_id" };
const ROLE_TABLE = { agent: "agents", transporter: "transporters", clearing_agent: "clearing_agents", destination_agent: "destination_agents" };
const lower = (s) => String(s || "").trim().toLowerCase();
const normName = (s) => lower(s).replace(/[^a-z0-9]/g, "");

/** Every service on the shipment's quotation held by the same supplier as
 *  this row: the same record, the same email address, or the same company
 *  name (agents, transporters, clearing agents and destination agents are
 *  separate lists, so one company can sit in several). */
async function supplierRoles(db, job, item, to) {
  const roles = new Set(item.partner_kind ? [item.partner_kind] : []);
  if (!job.quote_id) return ROLE_ORDER.filter((r) => roles.has(r));
  const q = (await db.get("quotes?select=agent_id,transporter_id,clearing_agent_id,destination_agent_id&id=eq." + job.quote_id))[0];
  if (!q) return ROLE_ORDER.filter((r) => roles.has(r));
  const emails = new Set(to.map(lower));
  let mine = null;
  if (item.partner_kind && ROLE_TABLE[item.partner_kind] && item.partner_id) {
    mine = (await db.get(ROLE_TABLE[item.partner_kind] + "?select=company,email&id=eq." + item.partner_id).catch(() => []))[0] || null;
  }
  for (const k of ROLE_ORDER) {
    const id = q[ROLE_COL[k]];
    if (!id) continue;
    if (k === item.partner_kind && id === item.partner_id) {
      roles.add(k);
      continue;
    }
    const p = (await db.get(ROLE_TABLE[k] + "?select=company,email&id=eq." + id).catch(() => []))[0];
    if (!p) continue;
    const sameEmail = p.email && emails.has(lower(p.email));
    const sameName = mine && mine.company && normName(p.company) && normName(p.company) === normName(mine.company);
    if (sameEmail || sameName) roles.add(k);
  }
  return ROLE_ORDER.filter((r) => roles.has(r));
}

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
        "&select=id,quote_id,reference,mode,origin,destination,etd,eta,etb,provisional_delivery_date,shipment_status,shipping_line,vessel_name,voyage_no,carrier_name,awb_mbl,container_no,ops_owner_id,supplier:suppliers(company)",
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

  // New shipment assigned: one email per supplier per shipment.
  let roles = null;
  if (wf.key === "supplier.assigned" && job) {
    roles = await supplierRoles(db, job, item, to);
    const emails = new Set(to.map(lower));
    const others = (await db.get(
      "mail_outbox?select=id,status,partner_kind,to_emails,context&workflow_key=eq.supplier.assigned&job_id=eq." + job.id +
        "&id=neq." + item.id + "&status=in.(sent,scheduled,waiting)",
    )).filter((o) => (o.to_emails || []).some((e) => emails.has(lower(e))));
    // Already told about every one of these services: don't send again.
    const told = new Set();
    for (const o of others) {
      if (o.status !== "sent") continue;
      const r = o.context && Array.isArray(o.context.roles) ? o.context.roles : null;
      if (r) r.forEach((x) => told.add(x));
      else if (o.partner_kind && !(o.context && o.context.combined)) told.add(o.partner_kind);
    }
    if (roles.length && roles.every((r) => told.has(r))) {
      await db.patch(
        "mail_outbox?id=eq." + item.id,
        { status: "cancelled", error: "Not sent: this supplier already had the email for this shipment", context: { ...ctx, combined: true }, updated_at: new Date().toISOString() },
        false,
      );
      return 0;
    }
    // Still waiting for the same supplier: covered by this email.
    for (const o of others) {
      if (o.status === "sent" || !roles.includes(o.partner_kind)) continue;
      await db
        .patch(
          "mail_outbox?id=eq." + o.id + "&status=in.(scheduled,waiting)",
          { status: "cancelled", error: "Combined into one email with the supplier's other services", context: { ...(o.context || {}), combined: true }, updated_at: new Date().toISOString() },
          false,
        )
        .catch(() => undefined);
    }
  }

  const mail = buildSupplierEmail({
    label: wf.label || "Update",
    workflowKey: wf.key,
    signatureHtml: (settings && settings.mail_signature_html) || null,
    partnerKind: item.partner_kind || "",
    roles: roles || undefined,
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
  await db.patch("mail_outbox?id=eq." + item.id, roles ? { error: null, context: { ...ctx, roles } } : { error: null }, false);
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

  // Scheduled Motion Inbox emails first (0297); before 0297 there are none.
  const inbox = await sendScheduledInbox(db, env, origin).catch((e) => ({ sent: 0, failed: [], skipped: String(e).slice(0, 200) }));
  // Rule acknowledgements (0299); before 0299 there are none.
  const acks = await sendInboxAcks(db, env, origin).catch((e) => ({ sent: 0, failed: [], skipped: String(e).slice(0, 200) }));

  const due = await db.get(
    "mail_outbox?select=*&status=eq.scheduled&send_at=lte." + enc(now) + "&order=send_at.asc&limit=20",
  );
  if (!due.length) return json({ sent: 0, inbox, acks });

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
  return json({ sent, failed, inbox, acks });
}
