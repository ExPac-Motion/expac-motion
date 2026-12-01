// Accounting › Invoices (0259): every customer document with filters, and
// the read-only document page (PDF, lines, audit timeline, actions).
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { EmptyState, ErrorNote, Loading, PageHeader } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate, formatDateTime } from "../../lib/format";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import {
  AR_STATUS_LABEL,
  AR_TYPE_LABEL,
  documentPdfUrl,
  lineAmounts,
  money,
  useArDocument,
  useArDocuments,
  useDeleteDraft,
  type ArAudit,
  type ArDocument,
  type ArStatus,
} from "../../lib/arDocuments";
import { finaliseAndStore, makeAndStorePdf } from "./finalise";
import EditDraft from "./EditDraft";
import CreditNoteEditor from "./CreditNoteEditor";
import EmailDocument from "./EmailDocument";
import { PAYMENT_STATUS_LABEL, useOpenItems, type OpenItem } from "../../lib/arLedger";
import { useInvoiceCustomer } from "./InvoicingTab";
import type { Job, Quote } from "../../lib/types";
import { useQuote } from "../../lib/hooks";

const STATUSES: (ArStatus | "all")[] = ["all", "DRAFT", "FINAL", "PART_CREDITED", "CREDITED"];

export default function InvoicesPage() {
  const q = useArDocuments();
  const openQ = useOpenItems();
  const openById = useMemo(() => new Map((openQ.data ?? []).map((o) => [o.id, o])), [openQ.data]);
  const [status, setStatus] = useState<ArStatus | "all">("all");
  const [cur, setCur] = useState("all");
  const [search, setSearch] = useState("");
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter(
      (d) =>
        (status === "all" || d.status === status) &&
        (cur === "all" || d.currency === cur) &&
        (!s ||
          [d.doc_number, d.customer?.company, d.job?.reference, d.customer_reference]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(s))),
    );
  }, [q.data, status, cur, search]);

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Invoices" />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <div className="panel">
          <ErrorNote error={q.error} />
          <p className="hint">Invoices need migration 0259 in Supabase.</p>
        </div>
      ) : (
        <div className="panel">
          <div className="inv-filters">
            <input placeholder="Search number, customer, shipment…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select value={status} onChange={(e) => setStatus(e.target.value as ArStatus | "all")}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s === "all" ? "All statuses" : AR_STATUS_LABEL[s]}
                </option>
              ))}
            </select>
            <select value={cur} onChange={(e) => setCur(e.target.value)}>
              <option value="all">All currencies</option>
              <option>ZAR</option>
              <option>USD</option>
            </select>
            <span className="hint">
              {rows.length} document{rows.length === 1 ? "" : "s"} · create invoices from a shipment's Invoicing tab
            </span>
          </div>
          {rows.length === 0 ? (
            <EmptyState>No documents yet.</EmptyState>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="charge-table inv-list">
                <thead>
                  <tr>
                    <th>Number</th>
                    <th>Type</th>
                    <th>Customer</th>
                    <th>Shipment</th>
                    <th>Date</th>
                    <th>Due</th>
                    <th>Total</th>
                    <th>Outstanding</th>
                    <th>Status</th>
                    <th>Sage</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <Link to={`/accounting/invoices/${d.id}`}>
                          <b>{d.doc_number ?? "Draft"}</b>
                        </Link>
                      </td>
                      <td>{AR_TYPE_LABEL[d.doc_type]}</td>
                      <td>{d.customer?.company ?? "-"}</td>
                      <td>{d.job_id ? <Link to={`/jobs/${d.job_id}`}>{d.job?.reference}</Link> : "-"}</td>
                      <td>{formatDate(d.issue_date)}</td>
                      <td>{d.due_date ? formatDate(d.due_date) : "-"}</td>
                      <td>{money(d.currency, Number(d.total))}</td>
                      <td>
                        {openById.get(d.id) ? (
                          <>
                            {money(d.currency, Number(openById.get(d.id)?.outstanding))}{" "}
                            <span className="hint">{PAYMENT_STATUS_LABEL[openById.get(d.id)!.payment_status]}</span>
                          </>
                        ) : (
                          "-"
                        )}
                      </td>
                      <td>
                        <span className={`inv-status is-${d.status.toLowerCase()}`}>{AR_STATUS_LABEL[d.status]}</span>
                      </td>
                      <td className="hint">{d.sage_document_id ? "Synced" : d.status === "DRAFT" ? "-" : "Not yet"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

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
                      const num = await finaliseAndStore(doc.id);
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
              {doc.job_id ? <Link to={`/jobs/${doc.job_id}`}>{doc.job?.reference}</Link> : "-"}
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
              {doc.currency} {doc.currency !== "ZAR" ? `@ ${Number(doc.exchange_rate).toFixed(4)}` : ""}
            </div>
            <div>
              <div className="k">Customer reference</div>
              {doc.customer_reference || "-"}
            </div>
          </div>
          <table className="charge-table inv-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Description</th>
                <th>Qty</th>
                <th>Unit price</th>
                <th>VAT</th>
                <th>Net</th>
                <th>VAT amt</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const a = lineAmounts(l);
                return (
                  <tr key={l.id} className={l.is_disbursement ? "inv-disb" : undefined}>
                    <td>{l.charge_code ?? "-"}</td>
                    <td>
                      {l.description}
                      {l.vat_overridden && <span className="hint"> · VAT changed</span>}
                    </td>
                    <td>{Number(l.quantity)}</td>
                    <td>{Number(l.unit_price).toFixed(2)}</td>
                    <td>{l.vat_code}</td>
                    <td>{a.net.toFixed(2)}</td>
                    <td>{a.vat.toFixed(2)}</td>
                    <td>
                      <b>{a.total.toFixed(2)}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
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
