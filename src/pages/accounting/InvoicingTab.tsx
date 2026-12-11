// Shipment › Invoicing (0259 / 0260): quoted vs invoiced for the job, its
// documents (deposit requests, tax invoices, credit notes), deposits held,
// and the partner invoices still due on the creditors side. Accounting
// logins only.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { lineTotalIncl } from "../../lib/calc";
import { supabase } from "../../lib/supabase";
import { useCan } from "../../lib/hooks";
import {
  AR_STATUS_LABEL,
  AR_TYPE_LABEL,
  DEPOSIT_STATUS_LABEL,
  money,
  useArDocuments,
  useDeleteDeposit,
  useJobDeposits,
  type ArDocument,
} from "../../lib/arDocuments";
import InvoiceEditor from "./InvoiceEditor";
import EditDraft from "./EditDraft";
import { DepositRequestModal, RecordDepositModal } from "./DepositModals";
import PartnerPayables from "./PartnerPayables";
import { useAllocateDeposit, useOpenItems } from "../../lib/arLedger";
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

export default function InvoicingTab({ job, quote }: { job: Job; quote: Quote | null }) {
  const can = useCan();
  const docsQ = useArDocuments({ jobId: job.id });
  const depsQ = useJobDeposits(job.id);
  const delDep = useDeleteDeposit();
  const customerQ = useInvoiceCustomer(job.client_id);
  // Finalised invoices on this shipment still owing, for "Apply to INV-…".
  const openQ = useOpenItems(job.client_id ?? undefined);
  const allocDep = useAllocateDeposit();
  const { error } = useToast();
  const [modal, setModal] = useState<"invoice" | "deposit_request" | "record_deposit" | null>(null);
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
  const deposits = depsQ.data ?? [];
  const quoted = (quote?.quote_lines ?? []).reduce((s, l) => s + lineTotalIncl(l), 0);
  const invoiced = docs
    .filter((d) => d.status !== "DRAFT" && d.doc_type !== "DEPOSIT_REQUEST")
    .reduce((s, d) => s + (d.doc_type === "CREDIT_NOTE" ? -1 : 1) * Number(d.total_zar), 0);
  const customer = customerQ.data ?? null;
  const noCustomer = !job.client_id;

  return (
    <div className="panel">
      <div className="inv-tab-head">
        <h3 style={{ margin: 0 }}>Invoicing</h3>
        <button type="button" className="btn outline" disabled={noCustomer} onClick={() => setModal("deposit_request")}>
          Deposit request
        </button>
        <button type="button" className="btn outline" disabled={noCustomer} onClick={() => setModal("record_deposit")}>
          Record deposit received
        </button>
        <button
          type="button"
          className="btn"
          disabled={noCustomer}
          title={noCustomer ? "This shipment has no customer" : undefined}
          onClick={() => setModal("invoice")}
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
          <span>Invoiced (final, less credit notes, ZAR)</span>
          <b>{money("ZAR", invoiced)}</b>
        </div>
        <div className={quoted - invoiced > 1 ? "warn" : undefined}>
          <span>Still to invoice (approx.)</span>
          <b>{money("ZAR", Math.max(0, quoted - invoiced))}</b>
        </div>
      </div>

      <h4>Customer documents (debtors)</h4>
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
              <th>Balance</th>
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
                <td>{d.doc_type === "TAX_INVOICE" ? money(d.currency, Number(d.balance_due)) : "-"}</td>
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

      {deposits.length > 0 && (
        <>
          <h4>Deposits received</h4>
          <table className="charge-table inv-list">
            <thead>
              <tr>
                <th>Received</th>
                <th>Amount</th>
                <th>Used</th>
                <th>Bank reference</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {deposits.map((d) => (
                <tr key={d.id}>
                  <td>{formatDate(d.received_date)}</td>
                  <td>{money(d.currency, Number(d.amount))}</td>
                  <td>{money(d.currency, Number(d.applied_amount))}</td>
                  <td>{d.bank_reference || "-"}</td>
                  <td>{DEPOSIT_STATUS_LABEL[d.status]}</td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    {(() => {
                      const left = Math.round((Number(d.amount) - Number(d.applied_amount)) * 100) / 100;
                      if (left <= 0 || d.status === "REFUNDED") return null;
                      return (openQ.data ?? [])
                        .filter((o) => o.job_id === job.id && o.currency === d.currency && Number(o.outstanding) > 0)
                        .map((o) => {
                          const amt = Math.min(left, Number(o.outstanding));
                          return (
                            <button
                              key={o.id}
                              type="button"
                              className="btn small"
                              style={{ marginRight: 6 }}
                              disabled={allocDep.isPending}
                              title={`Use this deposit to pay ${o.doc_number} (counts as paid on the invoice; the invoice itself is not changed)`}
                              onClick={async () => {
                                if (!window.confirm(`Apply ${money(d.currency, amt)} of this deposit to ${o.doc_number}?`)) return;
                                try {
                                  await allocDep.mutateAsync({ depositId: d.id, documentId: o.id, amount: amt });
                                } catch (e) {
                                  error(e instanceof Error ? e.message : "Could not apply the deposit");
                                }
                              }}
                            >
                              Apply {money(d.currency, amt)} to {o.doc_number}
                            </button>
                          );
                        });
                    })()}
                    {Number(d.applied_amount) === 0 && (
                      <button
                        type="button"
                        className="row-icon-btn"
                        title="Delete this deposit (recorded in error)"
                        onClick={async () => {
                          if (!window.confirm("Delete this deposit record?")) return;
                          try {
                            await delDep.mutateAsync(d.id);
                          } catch (e) {
                            error(e instanceof Error ? e.message : "Could not delete");
                          }
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <PartnerPayables job={job} quote={quote} />

      {modal === "invoice" && <InvoiceEditor job={job} quote={quote} customer={customer} onClose={() => setModal(null)} />}
      {modal === "deposit_request" && job.client_id && (
        <DepositRequestModal job={job} customerId={job.client_id} quotedZar={quoted} onClose={() => setModal(null)} />
      )}
      {modal === "record_deposit" && job.client_id && (
        <RecordDepositModal job={job} customerId={job.client_id} requests={docs} onClose={() => setModal(null)} />
      )}
      {editing && <EditDraft doc={editing} job={job} quote={quote} customer={customer} onClose={() => setEditing(null)} />}
    </div>
  );
}
