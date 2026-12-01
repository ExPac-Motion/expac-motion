// Supplier record › Account (0268): the credit the supplier gives ExPac and
// its payment terms, next to what ExPac owes them (their portal invoices):
// outstanding, overdue, awaiting approval, paid this year, last payment and
// credit still available. Amounts in ZAR (house currency) where the
// invoices are in another currency, at today's rate.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { formatDate } from "../../lib/format";
import { money } from "../../lib/arDocuments";
import { daysPastDue } from "../../lib/arLedger";
import { zarRate } from "../accounting/ZarField";
import type { PartnerKind } from "../../lib/types";

interface Inv {
  currency: string;
  total: number;
  status: "submitted" | "approved" | "queried" | "paid";
  paid_amount: number | null;
  paid_amount_zar?: number | null;
  paid_at: string | null;
  due_date: string | null;
  invoice_date: string;
}

export interface SupplierAccountSummary {
  limit: number | null;
  currency: string;
  outstanding: number;
  overdue: number;
  awaiting: number;
  paidYear: number;
  lastPaid: string | null;
  available: number | null;
  count: number;
}

/** What ExPac owes one supplier, in the credit limit's currency (ZAR by default). */
export function useSupplierAccount(
  kind: PartnerKind,
  partnerId: string,
  limit: number | null | undefined,
  limitCurrency: string | null | undefined,
) {
  const cur = limitCurrency || "ZAR";
  return useQuery({
    queryKey: ["supplier_account", kind, partnerId, limit ?? null, cur],
    enabled: !!partnerId,
    queryFn: async (): Promise<SupplierAccountSummary> => {
      const { data } = await supabase
        .from("partner_invoices")
        .select("currency, total, status, paid_amount, paid_amount_zar, paid_at, due_date, invoice_date")
        .eq("partner_kind", kind)
        .eq("partner_id", partnerId);
      const rows = (data ?? []) as Inv[];
      const today = new Date().toISOString().slice(0, 10);
      const rates: Record<string, number> = { [cur]: 1 };
      for (const c of new Set(rows.map((r) => r.currency)))
        if (!(c in rates)) {
          // Into the limit's currency through ZAR.
          const toZar = await zarRate(c, today);
          const limZar = cur === "ZAR" ? 1 : await zarRate(cur, today);
          rates[c] = limZar ? toZar / limZar : 0;
        }
      const year = today.slice(0, 4);
      let outstanding = 0;
      let overdue = 0;
      let awaiting = 0;
      let paidYear = 0;
      let lastPaid: string | null = null;
      for (const r of rows) {
        const rate = rates[r.currency] ?? 0;
        if (r.status === "paid") {
          if (r.paid_at?.startsWith(year))
            paidYear += cur === "ZAR" && r.paid_amount_zar ? Number(r.paid_amount_zar) : Number(r.paid_amount ?? r.total) * rate;
          if (r.paid_at && (!lastPaid || r.paid_at > lastPaid)) lastPaid = r.paid_at;
          continue;
        }
        const v = Number(r.total) * rate;
        outstanding += v;
        if (daysPastDue(r.due_date ?? r.invoice_date) > 0) overdue += v;
        if (r.status === "submitted" || r.status === "queried") awaiting += v;
      }
      return {
        limit: limit ?? null,
        currency: cur,
        outstanding,
        overdue,
        awaiting,
        paidYear,
        lastPaid,
        available: limit != null ? Number(limit) - outstanding : null,
        count: rows.filter((r) => r.status !== "paid").length,
      };
    },
  });
}

export default function SupplierAccountCard({
  kind,
  partnerId,
  limit,
  currency,
  termsDays,
  readOnly,
  onSave,
  onOpenInvoices,
}: {
  kind: PartnerKind;
  partnerId: string;
  limit: number | null | undefined;
  currency: string | null | undefined;
  termsDays: number | null | undefined;
  readOnly?: boolean;
  onSave: (p: { credit_limit: number | null; credit_currency: string; payment_terms_days: number | null }) => Promise<void> | void;
  onOpenInvoices: () => void;
}) {
  const q = useSupplierAccount(kind, partnerId, limit, currency);
  const [editing, setEditing] = useState(false);
  const [l, setL] = useState(limit != null ? String(limit) : "");
  const [c, setC] = useState(currency || "ZAR");
  const [t, setT] = useState(termsDays != null ? String(termsDays) : "");
  const s = q.data;
  const cur = currency || "ZAR";
  const usedPct = s && s.limit ? Math.min(100, (s.outstanding / s.limit) * 100) : 0;

  return (
    <div className="jv-card panel sa-card">
      <div className="sa-head">
        <h4>Account</h4>
        {!readOnly && !editing && (
          <button type="button" className="row-icon-btn" title="Edit credit limit and terms" onClick={() => setEditing(true)}>
            ✎
          </button>
        )}
      </div>
      {editing ? (
        <div className="sa-edit">
          <label className="jv-field">
            <span className="k">Credit limit</span>
            <span style={{ display: "flex", gap: 4 }}>
              <select value={c} onChange={(e) => setC(e.target.value)} style={{ width: 70 }}>
                <option>ZAR</option>
                <option>USD</option>
                <option>EUR</option>
              </select>
              <input type="number" step="0.01" value={l} onChange={(e) => setL(e.target.value)} placeholder="none" />
            </span>
          </label>
          <label className="jv-field">
            <span className="k">Payment terms (days)</span>
            <input type="number" min={0} value={t} onChange={(e) => setT(e.target.value)} placeholder="e.g. 30" />
          </label>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
            <button type="button" className="btn small outline" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn small"
              onClick={async () => {
                await onSave({ credit_limit: l === "" ? null : Number(l), credit_currency: c, payment_terms_days: t === "" ? null : Number(t) });
                setEditing(false);
              }}
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="jv-field">
            <span className="k">Credit limit</span>
            <span className="v">
              <b>{limit != null ? money(cur, Number(limit)) : "Not set"}</b>
            </span>
          </div>
          <div className="jv-field">
            <span className="k">Payment terms</span>
            <span className="v">{termsDays != null ? `${termsDays} days` : "Not set"}</span>
          </div>
          {s && s.limit != null && (
            <div className="sa-meter" title={`${Math.round(usedPct)}% of the limit used`}>
              <span style={{ width: `${usedPct}%` }} className={usedPct >= 90 ? "hot" : undefined} />
            </div>
          )}
          <button type="button" className="jv-field sa-link" onClick={onOpenInvoices}>
            <span className="k">ExPac owes them</span>
            <span className="v">
              <b>{s ? money(cur, s.outstanding) : "…"}</b>
              {s && s.count > 0 && <span className="hint"> · {s.count} invoice{s.count === 1 ? "" : "s"}</span>}
            </span>
          </button>
          <div className="jv-field">
            <span className="k">Overdue</span>
            <span className={`v${s && s.overdue > 0 ? " st-late" : ""}`}>{s ? money(cur, s.overdue) : "…"}</span>
          </div>
          <div className="jv-field">
            <span className="k">Awaiting approval / queried</span>
            <span className="v">{s ? money(cur, s.awaiting) : "…"}</span>
          </div>
          {s && s.available != null && (
            <div className="jv-field">
              <span className="k">Credit available</span>
              <span className={`v${s.available < 0 ? " st-late" : ""}`}>
                <b>{money(cur, s.available)}</b>
              </span>
            </div>
          )}
          <div className="jv-field">
            <span className="k">Paid this year</span>
            <span className="v">{s ? money(cur, s.paidYear) : "…"}</span>
          </div>
          <div className="jv-field">
            <span className="k">Last payment</span>
            <span className="v">{s?.lastPaid ? formatDate(s.lastPaid) : "-"}</span>
          </div>
        </>
      )}
    </div>
  );
}
