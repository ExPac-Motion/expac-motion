// Email a finalised document (0261) from Motion to the customer's billing
// email, with the stored PDF attached and the template from Settings ›
// Accounting. Logged on the shipment like other Motion mail (jobId).
import { useState } from "react";
import Modal from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { sendMail, SUPPORT_BCC } from "../../lib/mail";
import { useAccountingSettings } from "../../lib/accounting";
import { AR_TYPE_LABEL, documentPdfUrl, markEmailed, money, type ArDocument } from "../../lib/arDocuments";
import { makeAndStorePdf } from "./finalise";
import type { InvoiceCustomer } from "./InvoicingTab";
import { accountsMailParts, useMailIdentity, withoutSignOff, type MailIdentity } from "../../lib/accountsMail";
import SignaturePreview from "../../components/SignaturePreview";

async function pdfBase64(path: string): Promise<string> {
  const res = await fetch(await documentPdfUrl(path));
  if (!res.ok) throw new Error("Could not read the stored PDF");
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

type EmailDocumentProps = {
  doc: ArDocument;
  customer: InvoiceCustomer | null;
  jobRef: string | null;
  onClose: () => void;
  onSent?: () => void;
  /** From the Outbox (0289): a line under the greeting, e.g. the overdue reminder. */
  intro?: string;
  /** Contacts ticked "Accounts" on the customer (0287). */
  extraTo?: string[];
  /** e.g. "Reminder: " for the overdue mail. */
  subjectPrefix?: string;
  /** Copied in (e.g. support@ on triggered mails from the Outbox). */
  cc?: string[];
};

/** Waits for the accounting template and the saved signature, so the
 *  message is filled from them, not from the fallback. */
export default function EmailDocument(props: EmailDocumentProps) {
  const settingsQ = useAccountingSettings();
  const { identity, loading } = useMailIdentity();
  if (settingsQ.isLoading || loading) {
    return (
      <Modal title={`Email ${props.doc.doc_number}`} onClose={props.onClose}>
        <p className="hint">Loading…</p>
      </Modal>
    );
  }
  return <EmailDocumentForm {...props} identity={identity} />;
}

function EmailDocumentForm({
  doc,
  customer,
  jobRef,
  onClose,
  onSent,
  intro,
  extraTo,
  subjectPrefix,
  cc,
  identity,
}: EmailDocumentProps & { identity: MailIdentity }) {
  const settings = useAccountingSettings().data;
  const { toast, error } = useToast();
  const merge = (t: string) =>
    t
      .replace(/\{\{doc_type\}\}/g, AR_TYPE_LABEL[doc.doc_type])
      .replace(/\{\{doc_number\}\}/g, doc.doc_number ?? "")
      .replace(/\{\{job\}\}/g, jobRef ?? "")
      .replace(/\{\{customer\}\}/g, customer?.company ?? "")
      .replace(/\{\{contact\}\}/g, customer?.bill_to_name || customer?.company || "")
      .replace(/\{\{total\}\}/g, money(doc.currency, Number(doc.balance_due || doc.total)))
      .replace(/\{\{due_date\}\}/g, doc.due_date ? formatDate(doc.due_date) : "");
  const [to, setTo] = useState(() => {
    const main = customer?.billing_email || customer?.email || "";
    const extra = (extraTo ?? []).filter((e) => e && e.toLowerCase() !== main.toLowerCase());
    return [main, ...extra].filter(Boolean).join(", ");
  });
  const [subject, setSubject] = useState(
    (subjectPrefix ?? "") + merge(settings?.email_subject || "{{doc_type}} {{doc_number}} from ExPac Forwarding"),
  );
  const [body, setBody] = useState(() => {
    // A template saved under Settings › Accounting is used as written; the
    // built-in one loses its sign-off when the signature takes its place.
    const base = merge(
      settings?.email_body ||
        withoutSignOff(
          "Dear {{contact}},\n\nPlease find attached {{doc_type}} {{doc_number}} for shipment {{job}}, amount {{total}}, due {{due_date}}.\n\nKind regards,\nExPac Forwarding",
          identity.signature,
        ),
    );
    if (!intro?.trim()) return base;
    // Under the greeting line when there is one, else at the top.
    const cut = base.indexOf("\n\n");
    return cut > 0 ? `${base.slice(0, cut)}\n\n${intro.trim()}${base.slice(cut)}` : `${intro.trim()}\n\n${base}`;
  });
  const [busy, setBusy] = useState(false);

  async function send() {
    const list = to
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return error("Add the customer's email address");
    setBusy(true);
    try {
      const path = doc.pdf_path ?? (await makeAndStorePdf(doc.id));
      const content = await pdfBase64(path);
      await sendMail({
        jobId: doc.job_id ?? undefined,
        to: list,
        cc: cc?.length ? cc : undefined,
        bcc: SUPPORT_BCC,
        subject,
        ...accountsMailParts(body, identity.signature),
        attachments: [{ filename: `${doc.doc_number ?? "document"}.pdf`, content }],
        fromName: identity.fromName,
        replyTo: identity.replyTo,
      });
      await markEmailed(doc.id, list.join(", ")).catch(() => undefined);
      toast(`Sent to ${list.join(", ")}`);
      onSent?.();
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      wide
      title={`Email ${doc.doc_number}`}
      onClose={onClose}
      footer={
        <>
          <span className="hint" style={{ marginRight: "auto" }}>
            {doc.doc_number}.pdf attached
          </span>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={busy} onClick={send}>
            {busy ? "Sending…" : "Send"}
          </button>
        </>
      }
    >
      <div className="field">
        <label>To</label>
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="billing@customer.co.za" />
        {!customer?.billing_email && <span className="hint">No billing email on the customer; add it under Other Details.</span>}
      </div>
      <div className="field">
        <label>Subject</label>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="field">
        <label>Message</label>
        <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      <SignaturePreview signature={identity.signature} />
    </Modal>
  );
}
