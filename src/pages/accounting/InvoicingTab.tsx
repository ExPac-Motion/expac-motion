// Shipment › Invoicing (0259): quoted vs invoiced for the job, its
// documents, and Create tax invoice. Accounting logins only.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { formatDate } from "../../lib/format";
import { lineTotalIncl } from "../../lib/calc";
import { supabase } from "../../lib/supabase";
import { useCan } from "../../lib/hooks";
import {
  AR_STATUS_LABEL,
  AR_TYPE_LABEL,
  money,
  useArDocument,
  useArDocuments,
  type ArDocument,
} from "../../lib/arDocuments";
import InvoiceEditor from "./InvoiceEditor";
import type { Job, Quote } from "../../lib/types";

export interface InvoiceCustomer {
  id: string;
  company: string;
  billing_currency: string | null;
  payment_terms: string | null;
  address: string | null;
  vat_no: string | null;
  bill_to_name: string | null;
  billing_email: string | null;
  email: string | null;
}

export function useInvoiceCustomer(id: string | null | undefined) {
  return useQuery({
    queryKey: ["invoice_customer", id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("*").eq("id", id).single();
      if (error) throw new Error(error.message);
      return data as InvoiceCustomer;
    },
  });
}

function EditDraft({ doc, job, quote, customer, onClose }: { doc: ArDocument; job: Job; quote: Quote | null; customer: InvoiceCustomer | null; onClose: () => void }) {
  const q = useArDocument(doc.id);
  if (!q.data) return null;
  return <InvoiceEditor job={job} quote={quote} customer={customer} existing={{ doc: q.data.doc, lines: q.data.lines }} onClose={onClose} />;
}

export default function InvoicingTab({ job, quote }: { job: Job; quote: Quote | null }) {
  const can = useCan();
  const docsQ = useArDocuments({ jobId: job.id });
  const customerQ = useInvoiceCustomer(job.client_id);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ArDocument | null>(null);

  if (!can("accounting"))
    return (
      <div className="panel">
        <p className="hint">Invoicing is for logins with the Accounting permission.</p>
      </div>
    );
  if (docsQ.isLoading) return <Loading />;
  if (docsQ.error)
    return (
      <div className="panel">
        <ErrorNote error={docsQ.error} />
        <p className="hint">Invoicing needs migration 0259 in Supabase.</p>
      </div>
    );

  const docs = docsQ.data ?? [];
  const quoted = (quote?.quote_lines ?? []).reduce((s, l) => s + lineTotalIncl(l), 0);
  const invoiced = docs
    .filter((d) => d.status !== "DRAFT" && d.doc_type !== "DEPOSIT_REQUEST")
    .reduce((s, d) => s + (d.doc_type === "CREDIT_NOTE" ? -1 : 1) * Number(d.total_zar), 0);
  const customer = customerQ.data ?? null;

  return (
    <div className="panel">
      <div className="inv-tab-head">
        <h3 style={{ margin: 0 }}>Invoicing</h3>
        <button
          type="button"
          className="btn"
          disabled={!job.client_id}
          title={job.client_id ? undefined : "This shipment has no customer"}
          onClick={() => setCreating(true)}
        >
          + Create tax invoice
        </button>
      </div>
      <div className="inv-kpis">
        <div>
          <span>Quoted (incl. VAT, quote rate)</span>
          <b>{money("ZAR", quoted)}</b>
        </div>
        <div>
          <span>Invoiced (final, ZAR)</span>
          <b>{money("ZAR", invoiced)}</b>
        </div>
        <div className={quoted - invoiced > 1 ? "warn" : undefined}>
          <span>Still to invoice (approx.)</span>
          <b>{money("ZAR", Math.max(0, quoted - invoiced))}</b>
        </div>
      </div>

      {docs.length === 0 ? (
        <EmptyState>No invoices for this shipment yet.</EmptyState>
      ) : (
        <table className="charge-table inv-list">
          <thead>
            <tr>
              <th>Number</th>
              <th>Type</th>
              <th>Date</th>
              <th>Due</th>
              <th>Total</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {docs.map((d) => (
              <tr key={d.id}>
                <td>
                  <Link to={`/accounting/invoices/${d.id}`}>{d.doc_number ?? "Draft"}</Link>
                </td>
                <td>{AR_TYPE_LABEL[d.doc_type]}</td>
                <td>{formatDate(d.issue_date)}</td>
                <td>{d.due_date ? formatDate(d.due_date) : "-"}</td>
                <td>{money(d.currency, Number(d.total))}</td>
                <td>
                  <span className={`inv-status is-${d.status.toLowerCase()}`}>{AR_STATUS_LABEL[d.status]}</span>
                </td>
                <td style={{ textAlign: "right" }}>
                  {d.status === "DRAFT" && (
                    <button type="button" className="btn small outline" onClick={() => setEditing(d)}>
                      Edit
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {creating && <InvoiceEditor job={job} quote={quote} customer={customer} onClose={() => setCreating(false)} />}
      {editing && <EditDraft doc={editing} job={job} quote={quote} customer={customer} onClose={() => setEditing(null)} />}
    </div>
  );
}
