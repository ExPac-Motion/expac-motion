/**
 * Accountant's Area reports (0271), worked out from Motion's own data, in
 * ZAR (house currency):
 *   income       finalised tax invoices less credit notes, excl. VAT,
 *                disbursements (duty / customs VAT paid for customers) apart
 *   cost of sales supplier invoices excl. VAT
 *   expenses     Business Budget expense lines
 *   VAT          output VAT on invoices less credit notes, input VAT on
 *                supplier invoices
 * Foreign amounts: customer documents at their locked rate; supplier
 * invoices at the rate they were paid at, else today's rate.
 */
import { useQuery } from "@tanstack/react-query";
import { supabase } from "./supabase";
import { zarRate } from "../pages/accounting/ZarField";

export interface RepDoc {
  id: string;
  doc_number: string | null;
  doc_type: "TAX_INVOICE" | "CREDIT_NOTE" | "DEPOSIT_REQUEST";
  issue_date: string;
  currency: string;
  exchange_rate: number;
  job_id: string | null;
  customer: { company: string } | null;
  job: { reference: string } | null;
  lines: { line_net: number; line_vat: number; is_disbursement: boolean; vat_code: string; charge_code: string | null }[];
}

export interface RepSupplierInv {
  id: string;
  invoice_no: string;
  invoice_date: string;
  currency: string;
  amount_excl: number;
  vat: number;
  total: number;
  status: string;
  paid_fx_rate: number | null;
  job_id: string;
  partner_kind: string;
  /** Parts of amount_excl that are customs duty / customs VAT paid to SARS for the customer (0324). */
  customs_duty: number;
  customs_vat: number;
  partner_id: string;
  job: { reference: string } | null;
}

export interface RepBudget {
  id: string;
  kind: "income" | "expense";
  category: string | null;
  amount: number;
  amount_paid: number;
  occurred_on: string;
}

export interface ReportData {
  docs: RepDoc[];
  supplier: RepSupplierInv[];
  budget: RepBudget[];
  rates: Record<string, number>;
}

export function useReportData() {
  return useQuery({
    queryKey: ["acc_report_data"],
    retry: false,
    queryFn: async (): Promise<ReportData> => {
      const [d, s, b] = await Promise.all([
        supabase
          .from("ar_documents")
          .select(
            "id, doc_number, doc_type, issue_date, currency, exchange_rate, job_id, customer:clients(company), job:jobs(reference), lines:ar_document_lines(line_net, line_vat, is_disbursement, vat_code, charge_code)",
          )
          .neq("status", "DRAFT")
          .in("doc_type", ["TAX_INVOICE", "CREDIT_NOTE"]),
        supabase
          .from("partner_invoices")
          .select("id, invoice_no, invoice_date, currency, amount_excl, vat, total, status, paid_fx_rate, job_id, partner_kind, partner_id, customs_duty, customs_vat, job:jobs(reference)"),
        supabase.from("acc_budget_entries").select("id, kind, category, amount, amount_paid, occurred_on").eq("scope", "business"),
      ]);
      if (d.error) throw new Error(d.error.message);
      const today = new Date().toISOString().slice(0, 10);
      const rates: Record<string, number> = { ZAR: 1 };
      for (const c of ["USD", "EUR", "CNY", "GBP"]) rates[c] = await zarRate(c, today);
      return {
        docs: (d.data ?? []) as unknown as RepDoc[],
        supplier: (s.data ?? []) as unknown as RepSupplierInv[],
        budget: (b.data ?? []) as RepBudget[],
        rates,
      };
    },
  });
}

/** ZAR values of one customer document: net income (excl. disbursements), disbursements, VAT. Credit notes negative. */
export function docZar(d: RepDoc) {
  const rate = d.currency === "ZAR" ? 1 : Number(d.exchange_rate) || 0;
  const sign = d.doc_type === "CREDIT_NOTE" ? -1 : 1;
  let net = 0;
  let disb = 0;
  let vat = 0;
  for (const l of d.lines ?? []) {
    // VAT adjustment (customs VAT on imported goods) shows as VAT on the
    // invoice but is not output VAT for the VAT return: it runs through the
    // separate VAT disbursement account, so it counts as a disbursement here.
    if (l.vat_code === "ADJ") {
      disb += Number(l.line_net) + Number(l.line_vat);
      continue;
    }
    if (l.is_disbursement) disb += Number(l.line_net);
    else net += Number(l.line_net);
    vat += Number(l.line_vat);
  }
  return { net: sign * net * rate, disb: sign * disb * rate, vat: sign * vat * rate };
}

/** ZAR values of one supplier invoice. */
export function supplierZar(i: RepSupplierInv, rates: Record<string, number>) {
  const rate = i.currency === "ZAR" ? 1 : Number(i.paid_fx_rate) || rates[i.currency] || 0;
  return {
    net: Number(i.amount_excl) * rate,
    vat: Number(i.vat) * rate,
    total: Number(i.total) * rate,
    duty: (Number(i.customs_duty) || 0) * rate,
    customsVat: (Number(i.customs_vat) || 0) * rate,
  };
}

/** "2026-03" .. "2027-02": months from `from` to `to` inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > 36) break;
  }
  return out;
}

export function downloadCsv(name: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => (typeof v === "number" ? v.toFixed(2) : `"${String(v).replace(/"/g, '""')}"`);
  const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n") + "\n"], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
