// Email a customer's statement of account from Motion, with the statement PDF
// attached (built from the print page, as Download PDF is). Goes to the
// customer's billing email and the contacts ticked "Accounts", support@
// blind-copied, like an emailed invoice (EmailDocument).
import { useState } from "react";
import Modal from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { sendMail, SUPPORT_BCC } from "../../lib/mail";
import { money } from "../../lib/arDocuments";
import { ageing, useCustomerStatement, withBalance } from "../../lib/arLedger";
import { useAccountsContacts } from "../../lib/outbox";
import { buildStatementPdf } from "../../lib/statementPdf";
import { useInvoiceCustomer, type InvoiceCustomer } from "./InvoicingTab";
import { accountsMailParts, useMailIdentity, withoutSignOff, type MailIdentity } from "../../lib/accountsMail";
import SignaturePreview from "../../components/SignaturePreview";

/** Loads the customer, their statement and Accounts contacts, then opens the form. */
export default function EmailStatement({
  customerId,
  currency,
  onClose,
}: {
  customerId: string;
  currency: string;
  onClose: () => void;
}) {
  const customerQ = useInvoiceCustomer(customerId);
  const st = useCustomerStatement(customerId, currency);
  const accountsQ = useAccountsContacts();
  const { identity, loading } = useMailIdentity();
  if (customerQ.isLoading || st.isLoading || accountsQ.isLoading || loading || !customerQ.data || !st.data) {
    return (
      <Modal title="Email statement" onClose={onClose}>
        <p className="hint">{customerQ.error || st.error ? "Could not load the statement." : "Loading…"}</p>
      </Modal>
    );
  }
  const lines = withBalance(st.data.lines ?? []);
  const balance = lines.length ? lines[lines.length - 1].balance : 0;
  const overdue = ageing(st.data.open_items ?? [])
    .slice(1)
    .reduce((s, n) => s + n, 0);
  return (
    <EmailStatementForm
      customer={customerQ.data}
      currency={currency}
      balance={balance}
      overdue={overdue}
      accounts={accountsQ.data?.get(customerId) ?? []}
      identity={identity}
      onClose={onClose}
    />
  );
}

function EmailStatementForm({
  customer,
  currency,
  balance,
  overdue,
  accounts,
  identity,
  onClose,
}: {
  customer: InvoiceCustomer;
  currency: string;
  balance: number;
  overdue: number;
  accounts: string[];
  identity: MailIdentity;
  onClose: () => void;
}) {
  const { toast, error } = useToast();
  const today = formatDate(new Date().toISOString().slice(0, 10));
  const contact = customer.bill_to_name || customer.company;
  const [to, setTo] = useState(() => {
    const main = customer.billing_email || customer.email || "";
    const extra = accounts.filter((e) => e && e.toLowerCase() !== main.toLowerCase());
    return [main, ...extra].filter(Boolean).join(", ");
  });
  const [subject, setSubject] = useState(`Statement of account – ${customer.company} – ${today}`);
  const [body, setBody] = useState(() =>
    withoutSignOff(
    `Dear ${contact},\n\n` +
      `Please find attached your statement of account as at ${today}.\n\n` +
      `Balance due: ${money(currency, balance)}` +
      (overdue > 0 ? `\nOf which overdue: ${money(currency, overdue)}` : "") +
      `\n\nPlease use the invoice number(s) as your payment reference. If anything on the statement doesn't look right, just reply to this email.\n\n` +
      `Kind regards,\nExPac Forwarding`,
      identity.signature,
    ),
  );
  const [busy, setBusy] = useState(false);

  async function send() {
    const list = to
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return error("Add the customer's email address");
    setBusy(true);
    try {
      const pdf = await buildStatementPdf(customer.id, currency, customer.company);
      await sendMail({
        to: list,
        bcc: SUPPORT_BCC,
        subject,
        ...accountsMailParts(body, identity.signature),
        attachments: [pdf],
        fromName: identity.fromName,
        replyTo: identity.replyTo,
      });
      toast(`Statement sent to ${list.join(", ")}`);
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
      title={`Email statement – ${customer.company}`}
      onClose={onClose}
      footer={
        <>
          <span className="hint" style={{ marginRight: "auto" }}>
            Statement PDF ({currency}) attached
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
        {!customer.billing_email && <span className="hint">No billing email on the customer; add it under Other Details.</span>}
      </div>
      <div className="field">
        <label>Subject</label>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="field">
        <label>Message</label>
        <textarea rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      <SignaturePreview signature={identity.signature} />
    </Modal>
  );
}
