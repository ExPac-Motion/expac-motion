// Vendor record › Invoices (0251): the invoices this partner submitted on
// the partner portal. Staff approve them, query them (the partner answers
// on the portal) or mark them paid; each action messages the partner on the
// shipment. The totals per currency are the partner's statement.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import Modal from "../../components/Modal";
import ZarField from "../accounting/ZarField";
import UploadSupplierInvoice from "../accounting/UploadSupplierInvoice";
import { supabase } from "../../lib/supabase";
import DateInput from "../../components/DateInput";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import StatementCards from "../partner/StatementCards";
import { getShipmentDocumentUrl } from "../../lib/db";
import { currencySymbol, formatDate } from "../../lib/format";
import type { PartnerKind } from "../../lib/types";
import {
  INVOICE_STATUS_LABEL,
  money,
  statementByCurrency,
  useStaffInvoiceAction,
  useStaffPartnerInvoices,
  type PartnerInvoice,
} from "../../lib/partnerInvoices";

export default function PartnerInvoicesStaff({
  kind,
  partnerId,
  company,
}: {
  kind: PartnerKind;
  partnerId: string;
  company: string;
}) {
  const q = useStaffPartnerInvoices(kind, partnerId);
  const act = useStaffInvoiceAction();
  const { toast, error } = useToast();
  const qc = useQueryClient();
  const [querying, setQuerying] = useState<PartnerInvoice | null>(null);
  const [paying, setPaying] = useState<PartnerInvoice | null>(null);
  const [uploading, setUploading] = useState(false);
  const rows = q.data ?? [];

  /** Invoice / due date edited in the grid: saved straight away. */
  async function saveDate(i: PartnerInvoice, field: "invoice_date" | "due_date", value: string | null) {
    const { error: e } = await supabase
      .from("partner_invoices")
      .update({ [field]: value, updated_at: new Date().toISOString() })
      .eq("id", i.id);
    if (e) return error(e.message);
    toast(field === "invoice_date" ? "Invoice date saved" : "Due date saved");
    qc.invalidateQueries({ queryKey: ["staff_partner_invoices"] });
    qc.invalidateQueries({ queryKey: ["partner_invoices"] });
  }

  async function open(path: string | null) {
    if (!path) return;
    try {
      window.open(await getShipmentDocumentUrl(path), "_blank", "noopener");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the invoice");
    }
  }

  if (q.isLoading) return <Loading />;
  if (q.error)
    return (
      <div className="panel">
        <ErrorNote error={q.error} />
        <p className="hint">Supplier invoices need migration 0251 in Supabase.</p>
      </div>
    );

  return (
    <div className="panel">
      <div className="si-head">
        <h3 style={{ margin: 0 }}>Invoices from the supplier</h3>
        <button type="button" className="btn" onClick={() => setUploading(true)}>
          Upload supplier invoice
        </button>
      </div>
      <StatementCards statement={statementByCurrency(rows)} />
      {rows.length === 0 ? (
        <EmptyState>No invoices submitted on the supplier portal yet.</EmptyState>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="customs-table pi-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>From</th>
                <th>To</th>
                <th>Shipment</th>
                <th>Date</th>
                <th>Due</th>
                <th className="num">Total</th>
                <th className="num">Expected (buy)</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={i.id}>
                  <td>
                    {i.document_path ? (
                      <button type="button" className="ref-link" onClick={() => open(i.document_path)}>
                        {i.invoice_no}
                      </button>
                    ) : (
                      <b>{i.invoice_no}</b>
                    )}
                  </td>
                  <td>{company}</td>
                  <td>EXPAC FORWARDING</td>
                  <td>
                    <Link to={`/jobs/${i.job_id}`}>{i.reference}</Link>
                  </td>
                  <td>
                    <DateInput
                      value={i.invoice_date ?? ""}
                      className="inv-date"
                      title="Invoice date"
                      onChange={(v) => v && v !== i.invoice_date && saveDate(i, "invoice_date", v)}
                    />
                  </td>
                  <td>
                    <DateInput
                      value={i.due_date ?? ""}
                      className="inv-date"
                      title="Due date"
                      onChange={(v) => v !== (i.due_date ?? "") && saveDate(i, "due_date", v || null)}
                    />
                  </td>
                  <td className="num">{money(i.currency, Number(i.total))}</td>
                  <td className="num hint">
                    {Object.entries(i.expected)
                      .map(([c, v]) => money(c, Number(v)))
                      .join(" + ") || "-"}
                  </td>
                  <td>
                    <span className={`pi-status is-${i.status}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                    {i.status === "queried" && i.query_note && <div className="pi-query">{i.query_note}</div>}
                    {i.reply_note && i.status === "submitted" && <div className="hint">Supplier: {i.reply_note}</div>}
                    {i.status === "paid" && (
                      <div className="hint">
                        {formatDate(i.paid_at)}
                        {i.payment_ref ? ` · ${i.payment_ref}` : ""}
                      </div>
                    )}
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {i.status !== "paid" && (
                      <>
                        {i.status !== "approved" && (
                          <button
                            type="button"
                            className="btn small outline"
                            disabled={act.isPending}
                            onClick={() =>
                              act.mutate(
                                { id: i.id, action: "approve" },
                                { onSuccess: () => toast("Approved, supplier told"), onError: (e) => error(e.message) },
                              )
                            }
                          >
                            Approve
                          </button>
                        )}{" "}
                        <button type="button" className="btn small outline" onClick={() => setQuerying(i)}>
                          Query
                        </button>{" "}
                        <button type="button" className="btn small" onClick={() => setPaying(i)}>
                          Mark paid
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
      {querying && <QueryModal inv={querying} onClose={() => setQuerying(null)} />}
      {paying && <PaidModal inv={paying} onClose={() => setPaying(null)} />}
      {uploading && <UploadSupplierInvoice kind={kind} partnerId={partnerId} onClose={() => setUploading(false)} />}
    </div>
  );
}

function QueryModal({ inv, onClose }: { inv: PartnerInvoice; onClose: () => void }) {
  const act = useStaffInvoiceAction();
  const { toast, error } = useToast();
  const [note, setNote] = useState("");
  return (
    <Modal title={`Query invoice ${inv.invoice_no}`} onClose={onClose}>
      <div className="field">
        <label>What needs fixing (the supplier sees this)</label>
        <textarea rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="ps-actions">
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          disabled={!note.trim() || act.isPending}
          onClick={() =>
            act.mutate(
              { id: inv.id, action: "query", note: note.trim() },
              {
                onSuccess: () => {
                  toast("Query sent to the supplier");
                  onClose();
                },
                onError: (e) => error(e.message),
              },
            )
          }
        >
          Send query
        </button>
      </div>
    </Modal>
  );
}

function PaidModal({ inv, onClose }: { inv: PartnerInvoice; onClose: () => void }) {
  const act = useStaffInvoiceAction();
  const { toast, error } = useToast();
  const [amount, setAmount] = useState(String(inv.total));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [ref, setRef] = useState("");
  const [zar, setZar] = useState("");
  return (
    <Modal title={`Mark ${inv.invoice_no} paid`} onClose={onClose}>
      <div className="field">
        <label>Amount paid ({currencySymbol(inv.currency)})</label>
        <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="field">
        <label>Paid on</label>
        <DateInput value={date} onChange={setDate} />
      </div>
      <div className="field">
        <label>Payment reference</label>
        <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. bank transfer reference" />
      </div>
      <ZarField label="Paid from the ZAR account" currency={inv.currency} amount={Number(amount) || 0} date={date} value={zar} onChange={setZar} />
      <div className="ps-actions">
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          disabled={!(Number(amount) > 0) || act.isPending}
          onClick={() =>
            act.mutate(
              { id: inv.id, action: "paid", amount: Number(amount), paidAt: date, ref: ref.trim() },
              {
                onSuccess: async () => {
                  // ZAR that left the bank (0267).
                  if (inv.currency !== "ZAR" && Number(zar) > 0)
                    await supabase
                      .from("partner_invoices")
                      .update({ paid_amount_zar: Number(zar), paid_fx_rate: Number((Number(zar) / Number(amount)).toFixed(6)) })
                      .eq("id", inv.id);
                  toast("Marked paid, supplier told");
                  onClose();
                },
                onError: (e) => error(e.message),
              },
            )
          }
        >
          Mark paid
        </button>
      </div>
    </Modal>
  );
}
