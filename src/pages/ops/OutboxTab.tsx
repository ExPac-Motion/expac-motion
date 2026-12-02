// Control Tower › Outbox (0286): customer / supplier mails created by
// triggers (Settings › Workflows). Drafts wait here for Send, Edit then
// send, or Cancel; they go out exactly like a manual Comms mail, so they
// land in the shipment's / quotation's Comms history and replies thread
// into the Inbox.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import Modal from "../../components/Modal";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDateTime } from "../../lib/format";
import {
  useCompanySettings,
  useJobs,
  useMyProfile,
  useProfiles,
  useQuotes,
  useSendMessage,
  useSendQuoteMessage,
} from "../../lib/hooks";
import { buildQuoteCommsEmail, buildShipmentEmail } from "../../lib/mailTemplates";
import {
  useMailWorkflows,
  useOutbox,
  useAccountsContacts,
  useOutboxDocs,
  useUpdateContacts,
  useUpdateOutbox,
  type MailWorkflow,
  type OutboxItem,
} from "../../lib/outbox";
import type { Job, Quote } from "../../lib/types";
import { SUPPORT_BCC, sendMail } from "../../lib/mail";
import { buildAckEmail, buildSupplierEmail } from "../../lib/supplierMail";
import EmailDocument from "../accounting/EmailDocument";
import { useInvoiceCustomer } from "../accounting/InvoicingTab";
import { useArDocument } from "../../lib/arDocuments";

/** A supplier mail for this Outbox row (0288), Shipment Comms format with
 *  the saved signature (0290). */
function supplierMail(r: Row, remarks: string, signatureHtml: string | null | undefined) {
  return buildSupplierEmail({
    label: r.workflow?.label ?? "Update",
    workflowKey: r.workflow?.key ?? null,
    partnerKind: r.item.partner_kind ?? "",
    company: r.item.context?.company ?? "",
    remarks,
    job: r.job ?? null,
    quoteRef: r.quote?.reference ?? null,
    rfqToken: r.item.context?.token ?? null,
    signatureHtml,
  });
}

/** Every triggered mail: this sender name, replies to support@ (send.expac.co.za can't receive mail). */
const TRIGGER_FROM = "Support | EXPAC (ZAJNB)";
const TRIGGER_REPLY_TO = "support@expac.co.za";

const splitEmails = (s: string) =>
  s
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter((x) => x.includes("@"));

interface Row {
  item: OutboxItem;
  workflow: MailWorkflow | undefined;
  job: Job | undefined;
  quote: Quote | undefined;
  ref: string;
  customer: string;
  to: string;
  link: string;
}

export default function OutboxTab() {
  const { toast, error } = useToast();
  const me = useMyProfile().data;
  const profiles = useProfiles().data ?? [];
  const outboxQ = useOutbox();
  const workflowsQ = useMailWorkflows();
  const jobsQ = useJobs();
  const quotesQ = useQuotes();
  const update = useUpdateOutbox();
  const contactsQ = useUpdateContacts();
  const settingsQ = useCompanySettings();
  const sendJob = useSendMessage();
  const sendQuote = useSendQuoteMessage();
  const [open, setOpen] = useState<Row | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [invoiceRow, setInvoiceRow] = useState<Row | null>(null);
  const accountsQ = useAccountsContacts();
  const docIds = useMemo(
    () => Array.from(new Set((outboxQ.data ?? []).map((i) => i.doc_id).filter((x): x is string => !!x))),
    [outboxQ.data],
  );
  const docsQ = useOutboxDocs(docIds);

  const rows = useMemo<Row[]>(() => {
    const wf = new Map((workflowsQ.data ?? []).map((w) => [w.key, w]));
    const jobs = new Map((jobsQ.data ?? []).map((j) => [j.id, j]));
    const quotes = new Map((quotesQ.data ?? []).map((q) => [q.id, q]));
    return (outboxQ.data ?? []).map((item) => {
      const job = item.job_id ? jobs.get(item.job_id) : undefined;
      const quote = item.quote_id ? quotes.get(item.quote_id) : undefined;
      const workflow = wf.get(item.workflow_key);
      // Invoices (0289): the invoice number, customer and billing email.
      if (workflow?.template === "invoice") {
        const doc = item.doc_id ? docsQ.data?.get(item.doc_id) : undefined;
        return {
          item,
          workflow,
          job,
          quote,
          ref: doc?.doc_number ?? job?.reference ?? "Invoice",
          customer: doc?.company ?? job?.client?.company ?? "-",
          to: "Billing email (set when you open it)",
          link: item.doc_id ? `/accounting/invoices/${item.doc_id}` : "/ops?tab=outbox",
        };
      }
      // Website enquiry thank-you (0289).
      if (workflow?.template === "ack") {
        return {
          item,
          workflow,
          job,
          quote,
          ref: "Website enquiry",
          customer: item.context?.company || item.context?.contact || "-",
          to: (item.to_emails ?? []).join(", "),
          link: item.lead_id ? `/crm/leads/${item.lead_id}` : "/ops?tab=outbox",
        };
      }
      const supplier = workflow?.template === "supplier";
      // Customer: main email plus contacts ticked for shipment updates.
      // Supplier (0288): worked out by the database (email + portal logins).
      const main = job?.client?.email ?? quote?.client?.email ?? "";
      const extra = item.client_id ? contactsQ.data?.get(item.client_id) ?? [] : [];
      const to = supplier
        ? (item.to_emails ?? []).join(", ")
        : [main, ...extra.filter((e) => e.toLowerCase() !== main.toLowerCase())].filter(Boolean).join(", ");
      return {
        item,
        workflow,
        job,
        quote,
        ref: job?.reference ?? quote?.reference ?? "-",
        customer: supplier
          ? `Supplier: ${item.context?.company ?? "-"}`
          : job?.client?.company ?? quote?.client?.company ?? "-",
        to,
        link: job ? `/jobs/${job.id}?comms=1` : quote ? `/quotes/${quote.id}/view` : "/ops?tab=outbox",
      };
    });
  }, [outboxQ.data, workflowsQ.data, jobsQ.data, quotesQ.data, contactsQ.data, docsQ.data]);

  if (outboxQ.isLoading || workflowsQ.isLoading || jobsQ.isLoading || quotesQ.isLoading) return <Loading />;
  if (outboxQ.data === null) return <ErrorNote error={new Error("The Outbox needs migration 0286 in Supabase.")} />;
  if (outboxQ.error) return <ErrorNote error={outboxQ.error} />;

  const ownerName = (r: Row) => profiles.find((p) => p.id === r.job?.ops_owner_id)?.full_name?.trim() || "";
  const waiting = rows.filter((r) => r.item.status === "waiting" || r.item.status === "scheduled");
  const done = rows.filter((r) => r.item.status !== "waiting" && r.item.status !== "scheduled");
  const fail = (e: unknown) => error(e instanceof Error ? e.message : "Could not send");

  /** Send one item; returns false when it can't go (no recipient / record gone). */
  async function send(r: Row, to: string[], ccIn: string[], remarks: string): Promise<boolean> {
    // Support is copied (CC) on every triggered mail.
    const cc = Array.from(new Set([...ccIn, ...SUPPORT_BCC])).filter((a) => !to.some((t) => t.toLowerCase() === a.toLowerCase()));
    if (r.workflow?.template === "invoice") throw new Error(`${r.ref}: open it with Check & send (the invoice PDF is attached there)`);
    if (to.length === 0) throw new Error(`${r.ref}: no email address`);
    if (r.workflow?.template === "ack") {
      const mail = buildAckEmail({ company: r.item.context?.company, contact: r.item.context?.contact, remarks, signatureHtml: settingsQ.data?.mail_signature_html });
      await sendMail({ to, cc, bcc: SUPPORT_BCC, subject: mail.subject, html: mail.html, text: mail.text, fromName: TRIGGER_FROM, replyTo: TRIGGER_REPLY_TO });
    } else if (r.workflow?.template === "supplier") {
      // Supplier mails go straight out (not into the customer's Comms thread).
      const mail = supplierMail(r, remarks, settingsQ.data?.mail_signature_html);
      await sendMail({
        jobId: r.job?.id,
        to,
        cc,
        bcc: SUPPORT_BCC,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        fromName: TRIGGER_FROM,
        replyTo: TRIGGER_REPLY_TO,
      });
    } else if (r.workflow?.template === "quote") {
      if (!r.quote) throw new Error(`${r.ref}: quotation not found`);
      await sendQuote.mutateAsync({ quote: r.quote, remarks, to, cc, attachQuote: true, fromName: TRIGGER_FROM, replyTo: TRIGGER_REPLY_TO });
    } else {
      if (!r.job) throw new Error(`${r.ref}: shipment not found`);
      await sendJob.mutateAsync({ job: r.job, remarks, to, cc, fromName: TRIGGER_FROM, replyTo: TRIGGER_REPLY_TO });
    }
    await update.mutateAsync({
      ids: [r.item.id],
      patch: { status: "sent", remarks, sent_at: new Date().toISOString(), sent_by: me?.id ?? null, error: null },
    });
    return true;
  }

  async function sendSelected() {
    setBusy(true);
    let ok = 0;
    for (const r of waiting.filter((x) => selected.has(x.item.id))) {
      try {
        await send(r, splitEmails(r.to), [], r.item.remarks ?? "");
        ok += 1;
      } catch (e) {
        await update.mutateAsync({ ids: [r.item.id], patch: { error: e instanceof Error ? e.message : "Could not send" } }).catch(() => undefined);
        fail(e);
      }
    }
    setBusy(false);
    setSelected(new Set());
    if (ok) toast(`${ok} email${ok === 1 ? "" : "s"} sent`);
  }

  function cancel(ids: string[]) {
    update.mutate(
      { ids, patch: { status: "cancelled" } },
      { onSuccess: () => toast(`${ids.length} email${ids.length === 1 ? "" : "s"} cancelled`), onError: fail },
    );
    setSelected(new Set());
  }

  const nameOf = (id: string | null) => profiles.find((p) => p.id === id)?.full_name ?? "";
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <h2>Outbox</h2>
          <p>
            Emails to customers and suppliers that Motion prepared when something happened (Settings › Workflows). Check
            them and send, edit or cancel.
          </p>
        </div>
      </div>

      <h3 className="outbox-h">Waiting ({waiting.length})</h3>
      {waiting.length === 0 ? (
        <EmptyState>Nothing waiting. New drafts appear here when a shipment departs, arrives or is delivered, or a sent quotation changes.</EmptyState>
      ) : (
        <>
          <div className="notif-tab-bulkbar">
            <input
              type="checkbox"
              checked={selected.size > 0 && selected.size === waiting.length}
              onChange={() => setSelected(selected.size === waiting.length ? new Set() : new Set(waiting.map((r) => r.item.id)))}
              aria-label="Select all"
            />
            {selected.size > 0 ? (
              <>
                <span className="muted small">{selected.size} selected</span>
                <button className="btn ghost btn-sm" disabled={busy} onClick={sendSelected}>
                  {busy ? "Sending…" : "Send as they are"}
                </button>
                <button className="btn ghost btn-sm" disabled={busy} onClick={() => cancel([...selected])}>
                  Cancel
                </button>
              </>
            ) : (
              <span className="muted small">Tick emails to send or cancel them together, or open one to check and edit it</span>
            )}
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th />
                  <th>Email</th>
                  <th>Shipment / quote</th>
                  <th>Customer</th>
                  <th>To</th>
                  <th>Created</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {waiting.map((r) => (
                  <tr key={r.item.id}>
                    <td>
                      <input type="checkbox" checked={selected.has(r.item.id)} onChange={() => toggle(r.item.id)} aria-label="Select email" />
                    </td>
                    <td>
                      {r.workflow?.label ?? r.item.workflow_key}
                      {r.item.error && <div className="small" style={{ color: "var(--orange-ink)" }}>{r.item.error}</div>}
                    </td>
                    <td>
                      <Link to={r.link}>{r.ref}</Link>
                    </td>
                    <td>{r.customer}</td>
                    <td>{r.to || <span style={{ color: "var(--orange-ink)" }}>No email</span>}</td>
                    <td>
                      {r.item.status === "scheduled" ? (
                        <span title="Sends automatically unless cancelled">Sends {formatDateTime(r.item.send_at)}</span>
                      ) : (
                        formatDateTime(r.item.created_at)
                      )}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <button className="btn btn-sm" onClick={() => (r.workflow?.template === "invoice" ? setInvoiceRow(r) : setOpen(r))}>
                        Check &amp; send
                      </button>{" "}
                      <button className="btn ghost btn-sm" onClick={() => cancel([r.item.id])}>
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <h3 className="outbox-h">Sent and cancelled, last 30 days ({done.length})</h3>
      {done.length === 0 ? (
        <p className="muted">Nothing yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Email</th>
                <th>Shipment / quote</th>
                <th>Customer</th>
                <th>Status</th>
                <th>When</th>
                <th>By</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {done.map((r) => (
                <tr key={r.item.id}>
                  <td>{r.workflow?.label ?? r.item.workflow_key}</td>
                  <td>
                    <Link to={r.link}>{r.ref}</Link>
                  </td>
                  <td>{r.customer}</td>
                  <td>
                    <span className={`badge ${r.item.status === "sent" ? "completed" : r.item.status === "failed" ? "inv-overdue" : "open"}`}>
                      {r.item.status[0].toUpperCase() + r.item.status.slice(1)}
                    </span>
                  </td>
                  <td>{formatDateTime(r.item.sent_at ?? r.item.updated_at)}</td>
                  <td>{r.item.status === "sent" ? nameOf(r.item.sent_by) || "Automatic" : ""}</td>
                  <td>
                    {r.item.status === "failed" && (
                      <>
                        <span className="small" style={{ color: "var(--orange-ink)" }}>{r.item.error}</span>{" "}
                        <button
                          className="btn ghost btn-sm"
                          onClick={() => update.mutate({ ids: [r.item.id], patch: { status: "waiting" } }, { onError: fail })}
                        >
                          Back to drafts
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <SendModal
          row={open}
          signatureName={ownerName(open)}
          onClose={() => setOpen(null)}
          onSend={async (to, cc, remarks) => {
            try {
              await send(open, to, cc, remarks);
              toast("Email sent");
              setOpen(null);
            } catch (e) {
              fail(e);
            }
          }}
          onCancel={() => {
            cancel([open.item.id]);
            setOpen(null);
          }}
        />
      )}
      {invoiceRow && (
        <InvoiceSend
          row={invoiceRow}
          extraTo={invoiceRow.item.client_id ? accountsQ.data?.get(invoiceRow.item.client_id) ?? [] : []}
          onClose={() => setInvoiceRow(null)}
          onSent={() => {
            update.mutate({
              ids: [invoiceRow.item.id],
              patch: { status: "sent", sent_at: new Date().toISOString(), sent_by: me?.id ?? null, error: null },
            });
            setInvoiceRow(null);
          }}
        />
      )}
    </div>
  );
}

/** Invoice issued / payment overdue (0289): the Accounting email window,
 *  with the stored invoice PDF attached and the workflow's line on top. */
function InvoiceSend({
  row,
  extraTo,
  onClose,
  onSent,
}: {
  row: Row;
  extraTo: string[];
  onClose: () => void;
  onSent: () => void;
}) {
  const docQ = useArDocument(row.item.doc_id ?? undefined);
  const doc = docQ.data?.doc;
  const customerQ = useInvoiceCustomer(doc?.customer_id);
  if (docQ.isLoading || (doc && customerQ.isLoading)) return null;
  if (!doc) {
    return (
      <Modal title="Invoice" onClose={onClose}>
        <ErrorNote error={new Error("This invoice can't be found.")} />
      </Modal>
    );
  }
  return (
    <EmailDocument
      doc={doc}
      customer={customerQ.data ?? null}
      jobRef={row.job?.reference ?? null}
      intro={row.item.remarks ?? undefined}
      extraTo={extraTo}
      subjectPrefix={row.workflow?.key === "customer.payment_overdue" ? "Reminder: " : undefined}
      cc={SUPPORT_BCC}
      onClose={onClose}
      onSent={onSent}
    />
  );
}

function SendModal({
  row,
  onClose,
  onSend,
  onCancel,
  signatureName,
}: {
  row: Row;
  onClose: () => void;
  onSend: (to: string[], cc: string[], remarks: string) => Promise<void>;
  onCancel: () => void;
  signatureName: string;
}) {
  const settings = useCompanySettings().data;
  const [to, setTo] = useState(row.to);
  const [cc, setCc] = useState("");
  const [remarks, setRemarks] = useState(row.item.remarks ?? row.workflow?.message ?? "");
  const [sending, setSending] = useState(false);

  const mail = useMemo(() => {
    if (row.workflow?.template === "supplier") return supplierMail(row, remarks, settings?.mail_signature_html);
    if (row.workflow?.template === "ack")
      return buildAckEmail({ company: row.item.context?.company, contact: row.item.context?.contact, remarks, signatureHtml: settings?.mail_signature_html });
    if (row.workflow?.template === "quote") {
      return row.quote
        ? buildQuoteCommsEmail(row.quote, remarks, settings?.quotation_comms, settings?.mail_signature_html)
        : null;
    }
    return row.job
      ? buildShipmentEmail(row.job, undefined, remarks, settings?.shipment_comms, settings?.mail_signature_html)
      : null;
  }, [row, remarks, settings, signatureName]);

  return (
    <Modal
      title={`${row.workflow?.label ?? "Email"}, ${row.ref}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel this email
          </button>
          <button
            type="button"
            className="btn"
            disabled={sending || splitEmails(to).length === 0 || !mail}
            onClick={async () => {
              setSending(true);
              await onSend(splitEmails(to), splitEmails(cc), remarks);
              setSending(false);
            }}
          >
            {sending ? "Sending…" : "Send"}
          </button>
        </>
      }
    >
      <div style={{ display: "grid", gap: 12 }}>
        <div className="grid2">
          <div className="field">
            <label>To</label>
            <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="customer@example.com" />
          </div>
          <div className="field">
            <label>CC</label>
            <input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Optional, comma separated" />
          </div>
        </div>
        <div className="field">
          <label>Message (goes above the {row.workflow?.template === "quote" ? "quotation" : "shipment"} details{row.workflow?.template === "supplier" ? ", the supplier never sees the customer" : ""})</label>
          <textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={3} />
        </div>
        {row.workflow?.template === "quote" && <p className="muted small">The updated quotation PDF is attached.</p>}
        {mail ? (
          <>
            <div className="muted small">
              Subject: <b>{mail.subject}</b>
            </div>
            <iframe title="Email preview" className="outbox-preview" srcDoc={mail.html} />
          </>
        ) : (
          <ErrorNote error={new Error("The shipment or quotation for this email can't be found.")} />
        )}
      </div>
    </Modal>
  );
}
