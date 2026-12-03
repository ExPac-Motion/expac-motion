import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import InboxTab from "./inbox/InboxTab";
import { PageHeader } from "../components/common";

/**
 * DEV-ONLY preview of Sales CRM › Inbox with fabricated mail, so the reading
 * pane, full view and compose can be checked without a signed-in mailbox:
 *   /dev/inbox
 * Registered only when import.meta.env.DEV, it can't reach prod. Sending
 * fails here (no /api in dev), everything up to Send works.
 */
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

// The real Support signature (docs/email-signature-support.html): a 595px table.
const SIGNATURE = "<table role=\"presentation\" width=\"595\" cellpadding=\"0\" cellspacing=\"0\" border=\"0\" style=\"width:595px;max-width:100%;border-collapse:collapse;font-family:Aptos,Calibri,'Segoe UI',Arial,sans-serif;color:#262626;\">\r\n<tr><td style=\"padding:0 0 10px 0;font-size:11pt;line-height:1.4;\">Kind Regards</td></tr>\r\n<tr><td style=\"padding:0;\"><a href=\"https://expac-motion.co.za/login\" target=\"_blank\" style=\"text-decoration:none;border:0;\"><img src=\"https://cdn.expac.co.za/mail-assets/media/327931ee-eb64-4175-a351-bf45cdf6e88b.png\" width=\"595\" alt=\"ExPac Forwarding, Excellence In Motion: Sea Freight, Air Freight, Cx Freight, ERP Login\" style=\"display:block;width:595px;max-width:100%;height:auto;border:0;\"></a></td></tr>\r\n<tr><td style=\"padding:12px 0 10px 0;font-size:10.5pt;line-height:1.45;\"><b>Oliver</b> | Support | International Logistics and Global Trade Compliance<br>Air and Ocean Freight Clearing &amp; Forwarding, Great Voyages Starts Here</td></tr>\r\n<tr><td style=\"padding:10px 0;border-top:1px solid #a6a6a6;font-size:10pt;line-height:1.45;\">Enjoyed working with ExPac Forwarding? Your feedback helps us continue providing exceptional service. We'd greatly appreciate a Google Review. <b>Leave a Review: <a href=\"https://g.page/r/CbXf1k3cms1YEAI/review\" target=\"_blank\" style=\"color:#262626;text-decoration:none;\">Click here</a></b></td></tr>\r\n<tr><td style=\"padding:10px 0;border-top:1px solid #a6a6a6;font-size:10pt;line-height:1.6;\"><b style=\"color:#92D400;\">T:</b> +27 (0) 11 568 8281 | <b style=\"color:#92D400;\">M:</b> +27 (0) 82 682 3332 | <b style=\"color:#92D400;\">F:</b> +27 (0) 86 482 2371 <b style=\"color:#92D400;\">E:</b> <a href=\"mailto:support@expac.co.za\" style=\"color:#262626;text-decoration:none;\">support@expac.co.za</a><br><b style=\"color:#92D400;\">Office:</b> <a href=\"mailto:admin@expac.co.za\" style=\"color:#262626;text-decoration:none;\">admin@expac.co.za</a> | <b style=\"color:#92D400;\">W:</b> <a href=\"http://www.expac.co.za\" target=\"_blank\" style=\"color:#262626;text-decoration:none;\">www.expac.co.za</a> | <b style=\"color:#92D400;\">A:</b> Centurion, Gauteng, South Africa, 1620<br><b style=\"color:#92D400;\">Postal Address:</b> PostNet Suite 84, Private Bag X1015, Lyttelton, 0140</td></tr>\r\n<tr><td style=\"padding:10px 0 8px 0;border-top:1px solid #a6a6a6;font-size:10pt;line-height:1.45;\">Our team operates flexibly across multiple time zones, allowing us to provide responsive support and seamless collaboration no matter where you are located. This means faster turnarounds, greater availability, and a workflow that adapts to your schedule.</td></tr>\r\n<tr><td style=\"padding:4px 0 0 0;font-size:7pt;line-height:1.4;color:#171717;\">This message contains confidential information and is intended only for the individual named. If you are not the named addressee you should not disseminate, distribute, or copy this e-mail. Please notify the sender immediately by e-mail if you have received this e-mail by mistake and delete this e-mail from your system. E-mail transmission cannot be guaranteed to be secure or error-free as information could be intercepted, corrupted, lost, destroyed, arrive late or incomplete, or contain viruses. The sender therefore does not accept liability for any errors or omissions in the contents of this message, which arise because of e-mail transmission.</td></tr>\r\n</table>";

const MAIL_RAW = [
  {
    id: "m1",
    folder: "INBOX",
    flagged: true,
    archived_at: null,
    deleted_at: null,
    snoozed_until: null,
    direction: "in",
    message_id: "<m1@demoimports.co.za>",
    thread_key: "t1",
    from_email: "gilbert@demoimports.co.za",
    from_name: "Gilbert O'Connell",
    to_emails: ["support@expac.co.za", "ops@demoimports.co.za"],
    cc_emails: ["finance@demoimports.co.za"],
    subject: "Ningbo to Durban LCL, 4 pallets",
    snippet: "Morning Oliver, please quote 4 pallets ex Ningbo, 2.1 cbm, 640 kg, ready 30 October.",
    body_html:
      "<html><head><style>p{color:#333}</style></head><body><p>Morning Oliver,</p><p>Please quote <b>4 pallets</b> ex Ningbo:</p><ul><li>2.1 cbm</li><li>640 kg</li><li>Ready 30 October</li></ul><p>Thanks,<br>Gilbert</p></body></html>",
    has_attachments: false,
    sent_at: ago(25),
    seen: false,
    answered: false,
    category: "customer",
    record_kind: "client",
    record_id: "c-1",
    record_name: "Demo Imports (Pty) Ltd",
  },
  {
    id: "m2",
    folder: "INBOX",
    direction: "in",
    message_id: "<m2@agent.cn>",
    thread_key: "t2",
    from_email: "lily@shenzhen-agent.cn",
    from_name: "Lily Chen",
    to_emails: ["support@expac.co.za"],
    cc_emails: [],
    subject: "Booking confirmation SEA826893",
    snippet: "Dear ExPac, booking confirmed on MSC Aurora, ETD 1 Nov.",
    body_html: "<p>Dear ExPac,</p><p>Booking confirmed on MSC Aurora, ETD 1 Nov.</p><p>Best regards,<br>Lily</p>",
    has_attachments: false,
    sent_at: ago(60 * 5),
    seen: true,
    read_at: ago(60 * 4),
    answered: false,
    category: "partner",
    record_kind: "agent",
    record_id: "a-1",
    record_name: "Shenzhen Agent Co.",
    job_id: "job-1",
    job_reference: "SEA826893",
  },
  {
    // Answered from Outlook (Sent folder sync): m2 no longer needs a reply.
    id: "m3",
    folder: "Sent Items",
    mailbox: "support:sent",
    direction: "out",
    message_id: "<m3@expac.co.za>",
    thread_key: "t2",
    from_email: "support@expac.co.za",
    from_name: "ExPac Forwarding",
    to_emails: ["lily@shenzhen-agent.cn"],
    cc_emails: [],
    subject: "Re: Booking confirmation SEA826893",
    snippet: "Thanks Lily, noted.",
    body_html: "<p>Thanks Lily, noted.</p>",
    has_attachments: false,
    sent_at: ago(60 * 3),
    seen: true,
    answered: false,
    category: "partner",
    record_name: "Shenzhen Agent Co.",
    job_id: "job-1",
    job_reference: "SEA826893",
  },
  {
    id: "m4",
    folder: "Clients",
    direction: "in",
    thread_key: "t4",
    from_email: "accounts@highveld.co.za",
    from_name: "Highveld Accounts",
    to_emails: ["support@expac.co.za"],
    cc_emails: [],
    subject: "Statement for September",
    snippet: "Please find our statement attached.",
    body_html: "<p>Please find our statement attached.</p>",
    has_attachments: true,
    sent_at: ago(60 * 24 * 3),
    seen: true,
    read_at: ago(60 * 24 * 3),
    answered: false,
    category: "customer",
    record_name: "Highveld Outdoor Gear",
    snoozed_until: new Date(Date.now() + 86_400_000).toISOString(),
  },
  {
    id: "m5",
    direction: "in",
    thread_key: "t5",
    from_email: "news@carrier.com",
    from_name: "Carrier News",
    to_emails: ["support@expac.co.za"],
    cc_emails: [],
    subject: "Peak season surcharge notice",
    snippet: "PSS applies from 1 November.",
    body_html: "<p>PSS applies from 1 November.</p>",
    has_attachments: false,
    sent_at: ago(60 * 24 * 6),
    seen: true,
    read_at: ago(60 * 24 * 6),
    answered: false,
    category: "unknown",
    archived_at: ago(60 * 24 * 5),
  },
  {
    // A scam like the fake xneelo email: flagged in the list and the reader.
    id: "m6",
    folder: "INBOX",
    direction: "in",
    thread_key: "t6",
    from_email: "noreply@hosting-alerts.ru",
    from_name: "Support Security",
    to_emails: ["support@expac.co.za"],
    cc_emails: [],
    subject: "Your PHP website remains vulnerable to active exploits",
    snippet: "A security update for PHP is now available. The security update requires an initial payment.",
    body_html:
      "<p>Hello,</p><p>A security update for PHP is now available for https://expac.co.za. The security update requires an initial payment.</p><p><a href=\"https://login-portal.hosting-alerts.ru/pay\">https://xneelo.com/realms/PHP/protocol/openid-connect/updating</a></p>",
    has_attachments: false,
    sent_at: ago(90),
    seen: false,
    answered: false,
    category: "unknown",
  },
];

const AI: Record<string, Record<string, unknown>> = {
  m1: { ai_status: "done", ai_category: "quote_request", ai_priority: "normal", ai_summary: "Demo Imports asks for an LCL rate, 4 pallets Ningbo to Durban.", ai_ask: "Quote 4 pallets Ningbo to Durban, sea LCL", ai_needs_reply: true },
  m2: { ai_status: "done", ai_category: "shipment_update", ai_priority: "high", ai_summary: "Lily Chen says the container is rolled to next week's vessel.", ai_ask: "Confirm the customer accepts the new ETD", ai_needs_reply: true },
  m4: { ai_status: "done", ai_category: "invoice", ai_priority: "normal", ai_summary: "Highveld Accounts sends the September statement.", ai_ask: null, ai_needs_reply: false },
  m5: { ai_status: "done", ai_category: "marketing", ai_priority: "low", ai_summary: "Carrier newsletter announcing a peak season surcharge.", ai_ask: null, ai_needs_reply: false },
};

// Every demo email is in the shared support@ mailbox (0295).
const MAIL = MAIL_RAW.map((m) => ({
  mailbox_id: "mb-1",
  // PR 5 (0299): rule labels.
  labels: m.id === "m1" ? ["Quote request"] : [],
  // PR 6 (0300): Motion AI read each email on arrival.
  ...(AI[m.id] ?? {}),
  // PR 3 (0296): the booking conversation is also on its quotation and customer.
  ...(m.job_id === "job-1"
    ? { quote_id: "q-1", quote_linked_by: "auto", quote_reference: "SEA826894", client_id: "c-1", client_linked_by: "auto", client_name: "Maritsu Van Straaten" }
    : {}),
  ...m,
}));

export default function InboxDemoPage() {
  const qc = useQueryClient();
  useState(() => {
    const seed = (key: unknown[], data: unknown) => {
      qc.setQueryDefaults(key, { staleTime: Infinity, retry: false, refetchInterval: false });
      qc.setQueryData(key, data);
    };
    seed(["inbox"], MAIL);
    seed(["inbox_sent"], []);
    seed(["inbox_state"], { mailbox: "support@expac.co.za", last_sync_at: ago(3), last_error: null });
    // Own mailbox with Outlook's folders, two-way on (0227).
    seed(["my_mailbox"], {
      id: "mb-1",
      owner_id: "u-1",
      email: "support@expac.co.za",
      display_name: "ExPac Support",
      imap_host: null,
      imap_port: 993,
      imap_user: null,
      secret_id: null,
      enabled: true,
      write_back: true,
      last_sync_at: ago(1),
      last_error: null,
      pending: 0,
      last_push_at: ago(1),
      push_error: null,
    });
    seed(
      ["mailbox_folders", "mb-1"],
      [
        ["INBOX", "INBOX", "inbox"],
        ["Sent Items", "Sent Items", "sent"],
        ["Archive", "Archive", "archive"],
        ["Deleted Items", "Deleted Items", "trash"],
        ["Junk Email", "Junk Email", "junk"],
        ["Clients", "Clients", null],
        ["Projects", "Projects", null],
        ["Done", "Done", null],
        ["Done/2026", "2026", null],
        ["Suppliers", "Suppliers", null],
      ].map(([path, name, role]) => ({
        mailbox_id: "mb-1",
        path,
        name,
        delim: "/",
        role,
        hidden: false,
        messages: 10,
        backlog: path === "Suppliers" ? 240 : 0,
        synced_at: ago(2),
      })),
    );
    // Motion Inbox team work (0295): support@ shared, a personal mailbox,
    // two colleagues, an owned conversation and a note.
    const support = qc.getQueryData(["my_mailbox"]) as Record<string, unknown>;
    seed(["my_mailboxes"], [
      { ...support, shared: true },
      { ...support, id: "mb-2", email: "ebus@expac.co.za", display_name: "My mailbox", shared: false },
    ]);
    seed(["profiles"], [
      { id: "u-1", full_name: "Ebus Ruiters", email: "support@expac.co.za", role: "admin", department: "Management" },
      { id: "u-2", full_name: "Thabo Nkosi", email: "thabo@expac.co.za", role: "user", department: "Support" },
      { id: "u-3", full_name: "Anika Botha", email: "anika@expac.co.za", role: "user", department: "Accounts" },
    ]);
    seed(["inbox_threads"], [
      { mailbox_id: "mb-1", thread_key: "t2", assigned_to: "u-2", assigned_at: ago(30), status: "waiting", status_at: ago(20), subject: "Booking confirmation SEA826893" },
    ]);
    seed(["inbox_notes", "mb-1", "t2"], [
      { id: "n1", mailbox_id: "mb-1", thread_key: "t2", author_id: "u-2", body: "Asked Lily for the draft BL, waiting on her.", mentions: [], created_at: ago(25) },
    ]);
    seed(["mailbox_members", "mb-1"], ["u-2"]);
    // Follow-ups and scheduled send (0297).
    seed(["inbox_followups"], [
      { id: "fu-1", mailbox_id: "mb-1", thread_key: "t1", subject: "Ningbo to Durban LCL, 4 pallets", user_id: "u-1", due_at: ago(60), if_no_reply: true, status: "due", notified_at: ago(55), created_at: ago(3000) },
      { id: "fu-2", mailbox_id: "mb-1", thread_key: "t4", subject: "Statement for September", user_id: "u-1", due_at: new Date(Date.now() + 2 * 86400000).toISOString(), if_no_reply: true, status: "open", notified_at: null, created_at: ago(100) },
    ]);
    seed(["inbox_rules", "mb-1"], [
      { id: "r-1", mailbox_id: "mb-1", name: "Quote requests: send an acknowledgement", enabled: false, sort: 10, cond_from: null, cond_subject: "quote, quotation, rfq, rate request", cond_to: null, cond_category: null, cond_attachments: null, act_assign: null, act_status: null, act_label: "Quote request", act_link_kind: null, act_link_id: null, act_archive: false, act_no_reply: false, act_ack: true, ack_subject: "Your request is being processed", ack_body: "Please note that your valued enquiry has been logged.", stop_after: false, match_count: 0, last_matched_at: null },
      { id: "r-2", mailbox_id: "mb-1", name: "Statements to Anika", enabled: true, sort: 20, cond_from: null, cond_subject: "statement", cond_to: null, cond_category: null, cond_attachments: true, act_assign: "u-3", act_status: null, act_label: "Accounts", act_link_kind: null, act_link_id: null, act_archive: false, act_no_reply: false, act_ack: false, ack_subject: null, ack_body: null, stop_after: true, match_count: 4, last_matched_at: ago(300) },
    ]);
    seed(
      ["inbox_outstanding"],
      MAIL.filter((m) => AI[m.id]?.ai_needs_reply).map((m) => ({
        ...AI[m.id],
        id: m.id, mailbox_id: "mb-1", thread_key: m.thread_key, from_name: m.from_name, from_email: m.from_email,
        subject: m.subject, sent_at: m.sent_at, assigned_name: null,
      })),
    );
    // PR 7 (0301): approval cards from the attachments.
    const xmsg = (id: string, extra: Record<string, unknown> = {}) => ({ id, raw_path: null, subject: "", job_id: null, quote_id: null, supplier_kind: null, supplier_id: null, ...extra });
    seed(["inbox_extractions", "mb-1", "t1"], [
      {
        id: "x-1", message_id: "m1", kind: "shipping_docs", status: "done", created_at: ago(200), used_at: null, used_note: null, error: null,
        files: [{ name: "CI-PL-2026-118.pdf", type: "application/pdf", size: 182000 }],
        message: xmsg("m1"),
        result: {
          document_types: ["Commercial invoice", "Packing list"],
          buyer: { company: "Demo Imports (Pty) Ltd", contact: "Gilbert O'Connell", email: "gilbert@demoimports.co.za", phone: null, address: "Durban, South Africa", vat_no: null, import_code: null },
          seller: { company: "Ningbo Bright Lighting Co.", contact: null, email: null, phone: null, address: "Ningbo, China", vat_no: null, import_code: null },
          invoice_no: "NB-2026-118", invoice_date: "2026-11-28", po_no: "PO-4471", currency: "USD", incoterm: "FOB", incoterm_place: "Ningbo",
          origin: "Ningbo, China", destination: "Durban, South Africa", origin_code: "CNNGB", destination_code: "ZADUR", mode_hint: "sea_lcl",
          container_type: null, commodity: "LED light fittings", invoice_total: 18450, packages: 4, gross_kg: 1180, net_kg: 1040, cbm: 5.2,
          packing: [{ qty: 4, package_type: "pallet", length_cm: 120, width_cm: 100, height_cm: 110, kg_each: 295, description: "LED fittings" }],
          warnings: ["Packing list says 1,180 kg, invoice says 1,160 kg"], sources: ["CI-PL-2026-118.pdf"],
        },
      },
    ]);
    seed(["inbox_extractions", "mb-1", "t2"], [
      { id: "x-2", message_id: "m2", kind: "shipping_docs", status: "working", created_at: ago(2), used_at: null, used_note: null, error: null, files: [], result: null, message: xmsg("m2", { job_id: "job-1" }) },
    ]);
    seed(["inbox_extractions", "mb-1", "t4"], [
      {
        id: "x-3", message_id: "m4", kind: "supplier_invoice", status: "done", created_at: ago(90), used_at: null, used_note: null, error: null,
        files: [{ name: "INV-55821.pdf", type: "application/pdf", size: 64000 }],
        message: xmsg("m4", { supplier_kind: "transporter", supplier_id: "tr-1" }),
        result: { supplier_name: "Highveld Haulage", invoice_no: "INV-55821", invoice_date: "2026-11-30", due_date: "2026-12-30", currency: "ZAR", amount_excl: 12400, vat: 1860, total: 14260, references: ["SEA826894", "MSCU1234567"], lines: [], warnings: [] },
      },
    ]);
    seed(["inbox_acks"], [{ id: "ack-1", message_id: "m1", status: "sent", sent_at: ago(240), error: null, created_at: ago(241) }]);
    seed(["inbox_scheduled"], [
      { id: "s-1", mailbox_id: "mb-1", created_by: "u-1", send_at: new Date(Date.now() + 86400000).toISOString(), status: "scheduled", to_emails: ["lily@shenzhen-agent.cn"], cc_emails: [], bcc_emails: [], subject: "Re: Booking confirmation SEA826893", body_html: "<p>Thanks Lily</p>", body_text: "Thanks Lily", draft_html: "<p>Thanks Lily</p>", from_name: null, reply_to: null, in_reply_to: null, refs: null, reply_to_id: null, forward_id: null, thread_key: "t2", job_id: null, job_linked_by: null, attachments: [], followup_days: 3, error: null, sent_at: null, created_at: ago(10) },
    ]);
    seed(["company_settings"], { id: 1, mail_signature_html: SIGNATURE, mail_sender_name: "ExPac Forwarding" });
    seed(["jobs"], [{ id: "job-1", reference: "SEA826893", origin: "CNSZX", destination: "ZADUR", mode: "Sea Freight (LCL)", client: { company: "Maritsu Van Straaten" } }]);
    seed(["clients"], [{ id: "c-1", company: "Maritsu Van Straaten" }, { id: "c-2", company: "Blue Crane Imports" }]);
    seed(["quotes"], [
      { id: "q-1", reference: "SEA826894", status: "accepted", mode: "Sea Freight (LCL)", origin: "CNSZX", destination: "ZADUR", client_id: "c-1", client: { company: "Maritsu Van Straaten" }, created_at: ago(2000) },
    ]);
    seed(["suppliers"], []);
    seed(["agents"], [{ id: "a-1", company: "Jetda Logistics" }]);
    seed(["transporters"], []);
    seed(["clearing_agents"], []);
    seed(["destination_agents"], []);
    seed(["leads"], []);
    seed(["media_assets"], []);
    seed(["inbox_drafts"], [
      {
        id: "d1",
        to_emails: "lily@shenzhen-agent.cn",
        cc_emails: "",
        bcc_emails: "",
        subject: "Re: Booking confirmation SEA826893",
        body_html: `<div>Hi Lily, please send the draft BL before sailing.</div><div><br></div>${SIGNATURE}`,
        reply_to_id: "m2",
        reply_all: false,
        forward_id: null,
        include_original: true,
        forward_files: null,
        attachments: [],
        created_at: ago(40),
        updated_at: ago(38),
      },
    ]);
    seed(["mail_templates"], [
      {
        id: "t1",
        name: "Rate request to agent",
        subject: "Rate request {{ origin }} to {{ destination }}",
        body: "<div>Dear {{ contact.name }},</div><div><br></div><div>Please send your best rate for shipment {{ shipment.number }}, {{ mode }}.</div>",
        attachments: [],
        created_at: ago(9000),
        updated_at: ago(9000),
      },
    ]);
    return true;
  });
  // The tab syncs on open, which refetches (empty, signed out): put the
  // demo mail back whenever that happens.
  useEffect(
    () =>
      qc.getQueryCache().subscribe((e) => {
        if (e.type === "updated" && e.query.queryKey[0] === "inbox" && e.query.state.data !== MAIL)
          qc.setQueryData(["inbox"], MAIL);
      }),
    [qc],
  );
  return (
    <div className="main">
      <PageHeader eyebrow="Demo data" title="Motion Inbox" />
      <InboxTab />
    </div>
  );
}
