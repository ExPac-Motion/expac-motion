import { currencySymbol } from "../../lib/format";
// Credit note against a finalised tax invoice (0260): full or partial,
// always in the invoice's currency and rate, reason required, and never
// more than the invoice's uncredited balance (checked again at finalise).
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { useToast } from "../../components/Toast";
import {
  docTotals,
  lineAmounts,
  money,
  uncredited,
  useSaveDraft,
  type ArDocument,
  type ArLine,
} from "../../lib/arDocuments";
import { finaliseAndStore } from "./finalise";

interface Row extends ArLine {
  on: boolean;
  maxQty: number;
}

const today = () => new Date().toISOString().slice(0, 10);

export default function CreditNoteEditor({
  invoice,
  invoiceLines,
  existing,
  onClose,
}: {
  invoice: ArDocument;
  invoiceLines: ArLine[];
  existing?: { doc: ArDocument; lines: ArLine[] };
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const save = useSaveDraft();
  const { toast, error } = useToast();
  const [open, setOpen] = useState<number | null>(null);
  const [reason, setReason] = useState(existing?.doc.reason ?? "");
  const [issueDate, setIssueDate] = useState(existing?.doc.issue_date ?? today());
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>(() =>
    invoiceLines.map((l) => {
      const had = existing?.lines.find((x) => x.source_charge_line_id === l.id);
      return {
        ...l,
        source_charge_line_id: l.id ?? null,
        on: existing ? !!had : true,
        quantity: had ? Number(had.quantity) : Number(l.quantity),
        unit_price: had ? Number(had.unit_price) : Number(l.unit_price),
        maxQty: Number(l.quantity),
      };
    }),
  );

  useEffect(() => {
    void uncredited(invoice.id).then(setOpen).catch(() => setOpen(null));
  }, [invoice.id]);

  const chosen = rows.filter((r) => r.on && r.quantity > 0);
  const totals = useMemo(() => docTotals(chosen, Number(invoice.exchange_rate)), [chosen, invoice.exchange_rate]);
  const tooMuch = open != null && totals.total > open + 0.001;
  const set = (i: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));

  async function persist(): Promise<string | null> {
    if (!reason.trim()) {
      error("Give the reason for the credit note");
      return null;
    }
    if (!chosen.length) {
      error("Pick at least one line to credit");
      return null;
    }
    try {
      return await save.mutateAsync({
        id: existing?.doc.id,
        header: {
          doc_type: "CREDIT_NOTE",
          customer_id: invoice.customer_id,
          job_id: invoice.job_id,
          quote_id: invoice.quote_id,
          currency: invoice.currency,
          exchange_rate: Number(invoice.exchange_rate),
          rate_date: invoice.rate_date,
          issue_date: issueDate,
          due_date: null,
          customer_reference: invoice.customer_reference,
          notes: `Credits tax invoice ${invoice.doc_number}.`,
          related_doc_id: invoice.id,
          reason: reason.trim(),
        },
        lines: chosen.map((r, i) => ({
          line_no: i + 1,
          charge_code: r.charge_code,
          description: r.description,
          quantity: r.quantity,
          unit_price: r.unit_price,
          vat_code: r.vat_code,
          vat_rate: Number(r.vat_rate),
          is_disbursement: r.is_disbursement,
          source_charge_line_id: r.source_charge_line_id,
        })),
      });
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
      return null;
    }
  }

  return (
    <Modal
      wide
      title={`${existing ? "Edit" : "New"} credit note for ${invoice.doc_number}`}
      onClose={onClose}
      footer={
        <>
          <span className={tooMuch ? "ar-problem" : "hint"} style={{ marginRight: "auto" }}>
            {open != null && `Uncredited on ${invoice.doc_number}: ${money(invoice.currency, open)}`}
          </span>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn outline"
            disabled={save.isPending || busy}
            onClick={async () => {
              if (await persist()) {
                toast("Draft credit note saved");
                onClose();
              }
            }}
          >
            Save draft
          </button>
          <button
            type="button"
            className="btn"
            disabled={save.isPending || busy || tooMuch || !chosen.length}
            onClick={async () => {
              if (!window.confirm(`Finalise this credit note for ${money(invoice.currency, totals.total)}? It can't be changed afterwards.`)) return;
              setBusy(true);
              try {
                const id = await persist();
                if (!id) return;
                const num = await finaliseAndStore(id);
                toast(`${num} finalised`);
                onClose();
                navigate(`/accounting/invoices/${id}`);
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
      }
    >
      <p className="hint" style={{ marginTop: 0 }}>
        In {currencySymbol(invoice.currency)}
        {invoice.currency !== "ZAR" ? ` at the invoice's rate ${Number(invoice.exchange_rate).toFixed(4)}` : ""}. Untick
        lines you're not crediting, or lower the quantity or price for a partial credit.
      </p>
      <div className="pb-grid">
        <div className="field wide">
          <label>Reason *</label>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Storage charged in error" />
        </div>
        <div className="field">
          <label>Date</label>
          <DateInput value={issueDate} onChange={(v) => v && setIssueDate(v)} />
        </div>
      </div>
      <table className="charge-table inv-table">
        <thead>
          <tr>
            <th />
            <th>Code</th>
            <th>Description</th>
            <th>Qty</th>
            <th>Unit price</th>
            <th>VAT</th>
            <th>Credit total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id ?? i} className={r.on ? undefined : "acc-inactive"}>
              <td>
                <input type="checkbox" checked={r.on} onChange={(e) => set(i, { on: e.target.checked })} />
              </td>
              <td>{r.charge_code ?? "-"}</td>
              <td>{r.description}</td>
              <td>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  max={r.maxQty}
                  value={r.quantity}
                  disabled={!r.on}
                  onChange={(e) => set(i, { quantity: Math.min(r.maxQty, Number(e.target.value)) })}
                />
              </td>
              <td>
                <input
                  type="number"
                  step="0.0001"
                  value={r.unit_price}
                  disabled={!r.on}
                  onChange={(e) => set(i, { unit_price: Number(e.target.value) })}
                />
              </td>
              <td>{r.vat_code}</td>
              <td>{r.on ? lineAmounts(r).total.toFixed(2) : "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="inv-totals">
        <div>
          <span>Subtotal</span>
          <b>{money(invoice.currency, totals.net)}</b>
        </div>
        <div>
          <span>VAT</span>
          <b>{money(invoice.currency, totals.vat)}</b>
        </div>
        <div className="grand">
          <span>Credit total</span>
          <b>{money(invoice.currency, totals.total)}</b>
        </div>
      </div>
      {tooMuch && <p className="ar-problem">This is more than the invoice's uncredited balance.</p>}
    </Modal>
  );
}
