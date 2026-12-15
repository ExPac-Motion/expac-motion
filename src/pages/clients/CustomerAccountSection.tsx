// Customers › <customer> › Invoices & Account: the customer's account in
// Motion itself (0261), above the Sage link. Balance and ageing, open
// invoices and every invoice, credit note, deposit and payment with a running
// balance (StatementView), the statement of account to view or download, and
// the customer's documents (tax invoices, credit notes, deposit requests).
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { useCan, useJobs } from "../../lib/hooks";
import { AR_STATUS_LABEL, AR_TYPE_LABEL, money, useArDocuments } from "../../lib/arDocuments";
import { useCustomerStatement } from "../../lib/arLedger";
import StatementView from "../accounting/StatementView";
import EmailStatement from "../accounting/EmailStatement";
import { downloadStatementPdf, statementPrintPath } from "../../lib/statementPdf";
import type { CustomerRecord } from "../../lib/customers";

/** Only for staff with Accounting access (the ledger is theirs). */
export default function CustomerAccountSection({ client }: { client: CustomerRecord }) {
  const can = useCan();
  return can("accounting") ? <AccountSection client={client} /> : null;
}

function AccountSection({ client }: { client: CustomerRecord }) {
  const navigate = useNavigate();
  const { error } = useToast();
  const [currency, setCurrency] = useState<string>(client.billing_currency === "USD" ? "USD" : "ZAR");
  const [busy, setBusy] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const st = useCustomerStatement(client.id, currency);
  const docsQ = useArDocuments({ customerId: client.id });
  const jobsQ = useJobs();
  const shipments = useMemo(() => new Map((jobsQ.data ?? []).map((j) => [j.id, j.reference])), [jobsQ.data]);

  const docs = (docsQ.data ?? []).filter((d) => d.currency === currency);
  const openDoc = (id: string) => navigate(`/accounting/invoices/${id}`);

  return (
    <>
      <div className="panel cr-section">
        <div className="cr-section-head">
          <h3>Statement of account</h3>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <div className="rs-tabs" style={{ margin: 0 }}>
              {["ZAR", "USD"].map((c) => (
                <button key={c} type="button" className={`rs-tab${currency === c ? " on" : ""}`} onClick={() => setCurrency(c)}>
                  {c}
                </button>
              ))}
            </div>
            <Link className="btn outline small" to={statementPrintPath(client.id, currency)}>
              View statement
            </Link>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await downloadStatementPdf(client.id, currency, client.company);
                } catch (e) {
                  error(e instanceof Error ? e.message : "Could not make the PDF");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Building PDF…" : "Download PDF"}
            </button>
            <button type="button" className="btn small" onClick={() => setEmailing(true)}>
              Email statement
            </button>
          </div>
        </div>
        {emailing && <EmailStatement customerId={client.id} currency={currency} onClose={() => setEmailing(false)} />}
        {st.isLoading ? (
          <Loading />
        ) : st.error ? (
          <ErrorNote error={st.error} />
        ) : st.data ? (
          <StatementView statement={st.data} currency={currency} onOpenDoc={openDoc} />
        ) : null}
      </div>

      <div className="panel cr-section">
        <div className="cr-section-head">
          <h3>Invoices, credit notes &amp; deposit requests</h3>
        </div>
        {docsQ.isLoading ? (
          <Loading />
        ) : docsQ.error ? (
          <ErrorNote error={docsQ.error} />
        ) : docs.length === 0 ? (
          <EmptyState>No {currency} documents for this customer yet.</EmptyState>
        ) : (
          <table className="charge-table inv-list">
            <thead>
              <tr>
                <th>Number</th>
                <th>Type</th>
                <th>Shipment</th>
                <th>Date</th>
                <th>Due</th>
                <th>Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={d.id} className="clickable" onClick={() => openDoc(d.id)} style={{ cursor: "pointer" }}>
                  <td>
                    <b>{d.doc_number ?? "Draft"}</b>
                  </td>
                  <td>{AR_TYPE_LABEL[d.doc_type]}</td>
                  <td>{(d.job_id && shipments.get(d.job_id)) || "—"}</td>
                  <td>{formatDate(d.issue_date)}</td>
                  <td>{d.due_date ? formatDate(d.due_date) : "—"}</td>
                  <td>{money(d.currency, Number(d.total))}</td>
                  <td>{AR_STATUS_LABEL[d.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
