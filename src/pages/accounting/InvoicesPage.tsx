// Accounting › Invoices (0259): every customer document with filters, and
// the read-only document page (PDF, lines, audit timeline, actions).
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ErrorNote, Loading, PageHeader } from "../../components/common";
import { useToast } from "../../components/Toast";
import { currencySymbol, formatDate, formatDateTime } from "../../lib/format";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import {
  AR_STATUS_LABEL,
  AR_TYPE_LABEL,
  documentPdfUrl,
  groupInvoiceLines,
  lineAmounts,
  money,
  useArDocument,
  useDeleteDraft,
  type ArAudit,
  type ArDocument,
} from "../../lib/arDocuments";
import { finaliseAndStore, makeAndStorePdf } from "./finalise";
import { useChargeCodes, useVatCodes } from "../../lib/accounting";
import EditDraft from "./EditDraft";
import CreditNoteEditor from "./CreditNoteEditor";
import EmailDocument from "./EmailDocument";
import { statementPrintPath } from "../../lib/statementPdf";
import { PAYMENT_STATUS_LABEL, type OpenItem } from "../../lib/arLedger";
import { useInvoiceCustomer } from "./InvoicingTab";
import type { Job, Quote } from "../../lib/types";
import { useQuote } from "../../lib/hooks";


function auditLabel(a: ArAudit): string {
  const map: Record<string, string> = {
    insert: "Draft created",
    update: "Draft edited",
    delete: "Draft deleted",
    finalise: "Finalised",
    pdf_stored: "PDF stored",
    payment: "Payment allocated",
    deposit_applied: "Deposit applied",
    credited: "Credit note issued against it",
    line_insert: "Line added",
    line_update: "Line changed",
    line_delete: "Line removed",
  };
  return map[a.action] ?? a.action;
}

export function InvoiceDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useArDocument(id);
  const del = useDeleteDraft();
  const { toast, error } = useToast();
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [crediting, setCrediting] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const doc = q.data?.doc;
  // What the invoice still owes, and the payments allocated to it (0261).
  const openQ = useQuery({
    queryKey: ["ar_open_item", id],
    enabled: doc?.doc_type === "TAX_INVOICE" && doc?.status !== "DRAFT",
    retry: false,
    queryFn: async () => {
      const { data } = await supabase.from("ar_open_items").select("*").eq("id", id).maybeSingle();
      return data as OpenItem | null;
    },
  });
  // Credit notes against this invoice, or the invoice a credit note credits.
  const relatedQ = useQuery({
    queryKey: ["ar_related", id, doc?.related_doc_id],
    enabled: !!doc,
    queryFn: async () => {
      const filter = doc?.related_doc_id ? `id.eq.${doc.related_doc_id},related_doc_id.eq.${id}` : `related_doc_id.eq.${id}`;
      const { data, error: e } = await supabase.from("ar_documents").select("*").or(filter).order("created_at");
      if (e) throw new Error(e.message);
      return (data ?? []) as ArDocument[];
    },
  });
  const customerQ = useInvoiceCustomer(doc?.customer_id);
  const quoteQ = useQuote(doc?.quote_id ?? undefined);
  // Lines are shown in the quote's sections (charge code section as fallback).
  const codesQ = useChargeCodes();
  const vatQ = useVatCodes();
  const jobQ = useQuery({
    queryKey: ["invoice_job_full", doc?.job_id],
    enabled: !!doc?.job_id,
    queryFn: async () => {
      const { data, error: e } = await supabase.from("jobs").select("*").eq("id", doc?.job_id).single();
      if (e) throw new Error(e.message);
      return data as Job;
    },
  });
  // Who did what (names for the audit timeline).
  const peopleQ = useQuery({
    queryKey: ["profiles_names"],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, full_name, email");
      return (data ?? []) as { id: string; full_name: string | null; email: string | null }[];
    },
  });

  if (q.isLoading) return <Loading />;
  if (q.error || !doc) return <ErrorNote error={q.error ?? new Error("Document not found")} />;
  const lines = q.data?.lines ?? [];
  // Line-level entries are summarised: show header events, plus one "lines edited" per save.
  const audit = (q.data?.audit ?? []).filter((a, i, all) => !a.action.startsWith("line_") || all[i - 1]?.action !== a.action);
  const who = (uid: string | null) => {
    const p = peopleQ.data?.find((x) => x.id === uid);
    return p?.full_name || p?.email || "System";
  };

  async function openPdf() {
    try {
      const path = doc?.pdf_path ?? (await makeAndStorePdf(doc!.id));
      window.open(await documentPdfUrl(path), "_blank", "noopener");
      if (!doc?.pdf_path) void q.refetch();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the PDF");
    }
  }

  return (
    <>
      <PageHeader
        eyebrow={AR_TYPE_LABEL[doc.doc_type]}
        title={doc.doc_number ?? "Draft"}
        actions={
          <>
            <button className="btn outline" onClick={() => navigate("/accounting/invoices")}>
              ← Invoices
            </button>
            <Link className="btn outline" to={`/accounting/documents/${doc.id}/print`}>
              {doc.status === "DRAFT" ? "Preview" : "View"}
            </Link>
            {doc.status !== "DRAFT" && (
              <button className="btn outline" onClick={openPdf}>
                {doc.pdf_path ? "Download PDF" : "Make the PDF"}
              </button>
            )}
            {doc.status !== "DRAFT" && (
              <button className="btn outline" onClick={() => setEmailing(true)}>
                Email
              </button>
            )}
            {doc.customer_id && (
              <Link className="btn outline" to={statementPrintPath(doc.customer_id, doc.currency)}>
                Statement
              </Link>
            )}
            {doc.doc_type === "TAX_INVOICE" && (doc.status === "FINAL" || doc.status === "PART_CREDITED") && (
              <button className="btn outline" onClick={() => setCrediting(true)}>
                Create credit note
              </button>
            )}
            {doc.status === "DRAFT" && (
              <>
                <button
                  className="btn outline"
                  onClick={async () => {
                    if (!window.confirm("Delete this draft?")) return;
                    try {
                      await del.mutateAsync(doc.id);
                      toast("Draft deleted");
                      navigate("/accounting/invoices");
                    } catch (e) {
                      error(e instanceof Error ? e.message : "Could not delete");
                    }
                  }}
                >
                  Delete draft
                </button>
                <button className="btn outline" disabled={!jobQ.data} onClick={() => setEditing(true)}>
                  Edit
                </button>
                <button
                  className="btn"
                  disabled={busy || !lines.length}
                  onClick={async () => {
                    if (!window.confirm(`Finalise for ${money(doc.currency, Number(doc.total))}? It can't be changed afterwards.`)) return;
                    setBusy(true);
                    try {
                      const num = await finaliseAndStore(doc.id, error);
                      toast(`${num} finalised`);
                      void q.refetch();
                    } catch (e) {
                      error(e instanceof Error ? e.message : "Could not finalise");
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {busy ? "Finalising…" : "Finalise"}
                </button>
              </>
            )}
          </>
        }
      />
      <div className="inv-detail">
        <div className="panel">
          <div className="inv-detail-head">
            <div>
              <div className="k">Customer</div>
              <b>{doc.customer?.company}</b>
            </div>
            <div>
              <div className="k">Shipment</div>
              {doc.job_id ? <Link className="ref-link" to={`/jobs/${doc.job_id}`}>{doc.job?.reference}</Link> : "-"}
            </div>
            <div>
              <div className="k">Date / due</div>
              {formatDate(doc.issue_date)} / {doc.due_date ? formatDate(doc.due_date) : "-"}
            </div>
            <div>
              <div className="k">Status</div>
              <span className={`inv-status is-${doc.status.toLowerCase()}`}>{AR_STATUS_LABEL[doc.status]}</span>
              {openQ.data && (
                <span className={`inv-status pay-${openQ.data.payment_status.toLowerCase()}`} style={{ marginLeft: 6 }}>
                  {PAYMENT_STATUS_LABEL[openQ.data.payment_status]}
                </span>
              )}
            </div>
            {openQ.data && (
              <div>
                <div className="k">Paid / outstanding</div>
                {money(doc.currency, Number(openQ.data.paid) + Number(openQ.data.deposit_applied))} /{" "}
                <b>{money(doc.currency, Number(openQ.data.outstanding))}</b>
              </div>
            )}
            <div>
              <div className="k">Currency / rate</div>
              {currencySymbol(doc.currency)} {doc.currency !== "ZAR" ? `@ ${Number(doc.exchange_rate).toFixed(4)}` : ""}
            </div>
            <div>
              <div className="k">Customer reference</div>
              {doc.customer_reference || "-"}
            </div>
          </div>
          <table className="charge-table inv-table inv-view">
            {/* Same grid as the invoice editor: Code / Qty / VAT one width, the
                amounts another, Description the rest. */}
            <colgroup>
              <col className="inv-col-s" />
              <col />
              <col className="inv-col-s" />
              <col className="inv-col-m" />
              <col className="inv-col-m" />
              <col className="inv-col-s" />
              <col className="inv-col-m" />
              <col className="inv-col-m" />
            </colgroup>
            <thead>
              <tr>
                <th>Code</th>
                <th>Description</th>
                <th>Qty</th>
                <th>Unit price</th>
                <th>Net</th>
                <th>VAT</th>
                <th>VAT amt</th>
                <th>Total</th>
              </tr>
            </thead>
            {groupInvoiceLines(lines, quoteQ.data?.quote_lines ?? [], codesQ.data ?? []).map((g) => (
              <tbody key={g.section} className="inv-group">
                <tr className="inv-group-head">
                  <td colSpan={8}>{g.section.toUpperCase()}</td>
                </tr>
                {g.lines.map(({ line: l }) => {
                  const a = lineAmounts(l);
                  const vatName = vatQ.data?.find((v) => v.code === l.vat_code)?.label ?? l.vat_code;
                  return (
                    <tr key={l.id} className={l.is_disbursement ? "inv-disb" : undefined}>
                      <td>{l.charge_code ?? "-"}</td>
                      <td>
                        {l.description}
                        {l.vat_overridden && <span className="hint"> · VAT changed</span>}
                      </td>
                      <td>{Number(l.quantity).toFixed(2)}</td>
                      <td>{Number(l.unit_price).toFixed(2)}</td>
                      <td>{a.net.toFixed(2)}</td>
                      <td title={vatName}>{Number(l.vat_rate) || 0}%</td>
                      <td>{a.vat.toFixed(2)}</td>
                      <td>
                        <b>{a.total.toFixed(2)}</b>
                      </td>
                    </tr>
                  );
                })}
                <tr className="inv-group-sub">
                  <td colSpan={4}>Section subtotal</td>
                  <td>{g.net.toFixed(2)}</td>
                  <td />
                  <td>{g.vat.toFixed(2)}</td>
                  <td>
                    <b>{g.total.toFixed(2)}</b>
                  </td>
                </tr>
              </tbody>
            ))}
          </table>
          <div className="inv-totals">
            <div>
              <span>Subtotal</span>
              <b>{money(doc.currency, Number(doc.subtotal))}</b>
            </div>
            <div>
              <span>VAT</span>
              <b>{money(doc.currency, Number(doc.vat_total))}</b>
            </div>
            <div className="grand">
              <span>Total</span>
              <b>{money(doc.currency, Number(doc.total))}</b>
            </div>
            {doc.currency !== "ZAR" && (
              <div className="hint">
                <span>ZAR</span>
                <b>{money("ZAR", Number(doc.total_zar))}</b>
              </div>
            )}
          </div>
        </div>
        <div className="panel inv-audit">
          <h4 style={{ marginTop: 0 }}>History</h4>
          {audit.length === 0 ? (
            <p className="hint">Nothing recorded yet.</p>
          ) : (
            <ul>
              {audit.map((a) => (
                <li key={a.id}>
                  <b>{auditLabel(a)}</b>
                  <span className="hint">
                    {formatDateTime(a.at)} · {who(a.actor_id)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {(relatedQ.data ?? []).length > 0 && (
            <>
              <h4>Related documents</h4>
              <ul>
                {(relatedQ.data ?? []).map((r) => (
                  <li key={r.id}>
                    <Link to={`/accounting/invoices/${r.id}`}>
                      {AR_TYPE_LABEL[r.doc_type]} {r.doc_number ?? "(draft)"}
                    </Link>
                    <span className="hint">
                      {money(r.currency, Number(r.total))} · {AR_STATUS_LABEL[r.status]}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="hint">Finalised documents can't be changed by anyone. Corrections are credit notes.</p>
        </div>
      </div>
      {editing && jobQ.data && (
        <EditDraft
          doc={doc}
          job={jobQ.data}
          quote={(quoteQ.data as Quote | undefined) ?? null}
          customer={customerQ.data ?? null}
          onClose={() => {
            setEditing(false);
            void q.refetch();
          }}
        />
      )}
      {emailing && (
        <EmailDocument
          doc={doc}
          customer={customerQ.data ?? null}
          jobRef={doc.job?.reference ?? null}
          onClose={() => setEmailing(false)}
          onSent={() => void q.refetch()}
        />
      )}
      {crediting && (
        <CreditNoteEditor
          invoice={doc}
          invoiceLines={lines}
          onClose={() => {
            setCrediting(false);
            void q.refetch();
            void relatedQ.refetch();
          }}
        />
      )}
    </>
  );
}
