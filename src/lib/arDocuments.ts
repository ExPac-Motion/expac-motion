/**
 * Customer documents (0259): tax invoices (Phase B), later deposit requests
 * and credit notes. Drafts are edited here; finalise_ar_document() numbers
 * and locks them in the database, then the PDF is made once and stored.
 */
import { currencySymbol } from "./format";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";
import {
  buyRate,
  CUSTOMS_DUTY_CODE,
  CUSTOMS_VAT_CODE,
  fxOf,
  impliedMargin,
  isLegacyClearanceFee,
  lineTotal,
  OCEAN_LCL_DDP_CODE,
  SERVICE_FEE_CODES,
} from "./calc";
import type { ChargeCode, VatCode } from "./accounting";
import { CHARGE_CATEGORIES, type Quote, type QuoteLine } from "./types";

export type ArDocType = "DEPOSIT_REQUEST" | "TAX_INVOICE" | "CREDIT_NOTE";
export type ArStatus = "DRAFT" | "FINAL" | "PART_CREDITED" | "CREDITED" | "APPLIED";

export interface ArDocument {
  id: string;
  doc_type: ArDocType;
  doc_number: string | null;
  status: ArStatus;
  customer_id: string;
  job_id: string | null;
  quote_id: string | null;
  currency: string;
  exchange_rate: number;
  rate_date: string | null;
  issue_date: string;
  due_date: string | null;
  subtotal: number;
  vat_total: number;
  total: number;
  total_zar: number;
  deposit_applied: number;
  balance_due: number;
  related_doc_id: string | null;
  reason: string | null;
  customer_reference: string | null;
  notes: string | null;
  finalised_at: string | null;
  finalised_by: string | null;
  sage_document_id: string | null;
  pdf_path: string | null;
  /** Emailed to the customer from Motion (0265): the grid's "Printed" tick. */
  emailed_at?: string | null;
  emailed_to?: string | null;
  created_at: string;
  updated_at: string;
  customer?: { company: string } | null;
  job?: { reference: string } | null;
}

export interface ArLine {
  id?: string;
  document_id?: string;
  line_no: number;
  charge_code: string | null;
  description: string;
  quantity: number;
  unit_price: number;
  vat_code: string;
  vat_rate: number;
  line_net?: number;
  line_vat?: number;
  line_total?: number;
  is_disbursement: boolean;
  source_charge_line_id?: string | null;
  source_currency?: string | null;
  source_amount?: number | null;
  vat_overridden?: boolean;
}

export interface ArAudit {
  id: string;
  action: string;
  actor_id: string | null;
  at: string;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
}

export const AR_STATUS_LABEL: Record<ArStatus, string> = {
  DRAFT: "Draft",
  FINAL: "Final",
  PART_CREDITED: "Part credited",
  CREDITED: "Credited",
  APPLIED: "Applied",
};

export const AR_TYPE_LABEL: Record<ArDocType, string> = {
  DEPOSIT_REQUEST: "Deposit request",
  TAX_INVOICE: "Tax invoice",
  CREDIT_NOTE: "Credit note",
};

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The same sums the database makes (per line, then totals). A line at 100%
 *  or more (VAT adjustment, customs VAT) is VAT only: no net, the whole
 *  amount is VAT (0323). */
export function lineAmounts(l: Pick<ArLine, "quantity" | "unit_price" | "vat_rate">) {
  const amt = round2((Number(l.quantity) || 0) * (Number(l.unit_price) || 0));
  if ((Number(l.vat_rate) || 0) >= 100) return { net: 0, vat: amt, total: amt };
  const net = amt;
  const vat = round2((net * (Number(l.vat_rate) || 0)) / 100);
  return { net, vat, total: round2(net + vat) };
}
export function docTotals(lines: ArLine[], rate: number, deposit = 0) {
  let net = 0;
  let vat = 0;
  for (const l of lines) {
    const a = lineAmounts(l);
    net += a.net;
    vat += a.vat;
  }
  net = round2(net);
  vat = round2(vat);
  const total = round2(net + vat);
  return { net, vat, total, totalZar: round2(total * rate), balance: round2(total - deposit) };
}

/**
 * Invoice lines in the quotation's sections, as the quote shows them: the
 * source quote line's section, else the charge code's, else Other Charges
 * (the same rule the printed invoice uses). Original indexes are kept so
 * edits land on the right line. Used by the invoice editor and view.
 */
export function groupInvoiceLines<L extends ArLine>(
  lines: L[],
  quoteLines: Pick<QuoteLine, "id" | "category">[],
  codes: Pick<ChargeCode, "code" | "category">[],
) {
  const src = new Map(quoteLines.map((q) => [q.id as string, q.category as string | null]));
  const codeCat = new Map(codes.map((c) => [c.code, c.category]));
  const sectionOf = (l: L) =>
    (l.source_charge_line_id && src.get(l.source_charge_line_id)) ||
    (l.charge_code && codeCat.get(l.charge_code)) ||
    "Other Charges";
  const all = lines.map((line, index) => ({ line, index, section: sectionOf(line) }));
  const order: string[] = [...CHARGE_CATEGORIES];
  all.forEach((x) => {
    if (!order.includes(x.section)) order.push(x.section);
  });
  return order
    .map((section) => {
      const ls = all.filter((x) => x.section === section);
      const t = docTotals(
        ls.map((x) => x.line),
        1,
      );
      return { section, lines: ls, net: t.net, vat: t.vat, total: t.total };
    })
    .filter((g) => g.lines.length > 0);
}

export const money = (cur: string, v: number) =>
  `${currencySymbol(cur)} ${Number(v || 0).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * A draft's lines from the job's quote, in the invoice currency.
 * The quote line's ZAR total is backed out to its own currency with the
 * quote's rate; USD amounts are then converted at the invoice rate (live +
 * buffer), other foreign currencies keep the quote's rate.
 */
export function linesFromQuote(
  quote: Quote,
  invoiceCur: string,
  invoiceRate: number,
  codes: ChargeCode[],
  vats: VatCode[],
  pick?: Set<string>,
): ArLine[] {
  const fx = fxOf(quote);
  const qfx = (cur: string) =>
    cur === "USD" ? fx.usd : cur === "CNY" ? fx.cny : cur === "EUR" ? fx.eur : cur === "GBP" ? fx.gbp ?? 0 : 1;
  const out: ArLine[] = [];
  // In the quotation's order: by section (CHARGE_CATEGORIES), then the
  // line's position within it.
  const sectionIdx = (l: QuoteLine) => {
    const i = CHARGE_CATEGORIES.indexOf(l.category ?? CHARGE_CATEGORIES[0]);
    return i < 0 ? CHARGE_CATEGORIES.length : i;
  };
  const lines = (quote.quote_lines ?? [])
    .filter((l: QuoteLine) => (!pick || (l.id && pick.has(l.id))) && lineTotal(l) !== 0)
    .map((l, i) => ({ l, i }))
    .sort((a, b) => sectionIdx(a.l) - sectionIdx(b.l) || (Number(a.l.position) - Number(b.l.position)) || a.i - b.i)
    .map((x) => x.l);
  lines.forEach((l) => {
    const zar = lineTotal(l);
    const cur = l.cur || "ZAR";
    // Sell-only lines (FW-01 / IN-01 / DIS-01, a sell-only CU-05) hold their
    // amount in rands on the quote whatever the line's currency, so they are
    // billed at the quoted rand amount, never re-priced (a R350 minimum stays
    // R350).
    const randOnly = SERVICE_FEE_CODES.includes(l.code) || isLegacyClearanceFee(l);
    const inOwn = cur === "ZAR" || randOnly ? zar : qfx(cur) ? zar / qfx(cur) : zar;
    // The quote's ZAR amount, as quoted: invoicing never re-prices a line, so
    // a ZAR invoice totals exactly what the quote did. A USD invoice shows
    // the USD lines in USD and converts the rest at the invoice's rate.
    const amount = invoiceCur === "ZAR" ? zar : invoiceCur === cur && !randOnly ? inOwn : zar / (invoiceRate || 1);
    // qty and price as stored (4 decimals), chosen so qty x price rounds to
    // the quoted amount to the cent (1.256778 CBM -> 1.2568, price adjusted).
    const qty = Number((Number(l.qty) || 1).toFixed(4)) || 1;
    const target = Math.round(amount * 100) / 100;
    let unit = Number((amount / qty).toFixed(4));
    for (let step = 0; step < 50 && Math.round(qty * unit * 100) / 100 !== target; step++) {
      unit = Number((unit + (qty * unit < target ? 0.0001 : -0.0001)).toFixed(4));
    }
    const code = codes.find((c) => c.code === l.code);
    // VAT as on the quote line: its VAT % decides. The charge code's default
    // is used only to tell zero-rate codes apart (ZERO / EXEMPT) and for a
    // VAT-only line (Customs VAT, 100%).
    const pct = Number(l.vat_pct) || 0;
    const codeVat = vats.find((v) => v.code === code?.default_vat_code);
    const vatCode =
      pct >= 100
        ? code?.default_vat_code ?? "ADJ"
        : pct > 0
          ? (vats.find((v) => Number(v.rate) === pct)?.code ?? "STD")
          : codeVat && Number(codeVat.rate) === 0
            ? codeVat.code
            : "ZERO";
    const vat = vats.find((v) => v.code === vatCode);
    out.push({
      line_no: out.length + 1,
      charge_code: l.code || null,
      description: l.description || code?.name || "",
      quantity: qty,
      unit_price: unit,
      vat_code: vatCode,
      // A 100% (VAT-only) quote line stays 100% even before 0323 sets ADJ's rate.
      vat_rate: pct >= 100 ? Math.max(100, Number(vat?.rate ?? 0)) : Number(vat?.rate ?? 0),
      is_disbursement: code?.is_disbursement ?? false,
      source_charge_line_id: l.id ?? null,
      source_currency: randOnly ? "ZAR" : cur,
      source_amount: round2(inOwn),
    });
  });
  return out;
}

function fail(error: unknown): never {
  const e = error as { message?: string };
  throw new Error(e?.message || "Something went wrong");
}

const SELECT = "*, customer:clients(company), job:jobs(reference)";

export function useArDocuments(filters: { jobId?: string; customerId?: string } = {}) {
  return useQuery({
    queryKey: ["ar_documents", filters.jobId ?? "all", ...(filters.customerId ? [filters.customerId] : [])],
    retry: false,
    queryFn: async () => {
      let q = supabase.from("ar_documents").select(SELECT).order("created_at", { ascending: false }).limit(1000);
      if (filters.jobId) q = q.eq("job_id", filters.jobId);
      if (filters.customerId) q = q.eq("customer_id", filters.customerId);
      const { data, error } = await q;
      if (error) fail(error);
      return (data ?? []) as ArDocument[];
    },
  });
}

export function useArDocument(id: string | undefined) {
  return useQuery({
    queryKey: ["ar_document", id],
    enabled: !!id,
    retry: false,
    queryFn: async () => {
      const [d, l, a] = await Promise.all([
        supabase.from("ar_documents").select(SELECT).eq("id", id).single(),
        supabase.from("ar_document_lines").select("*").eq("document_id", id).order("line_no"),
        supabase.from("ar_audit_log").select("*").eq("document_id", id).order("at"),
      ]);
      if (d.error) fail(d.error);
      if (l.error) fail(l.error);
      return {
        doc: d.data as ArDocument,
        lines: (l.data ?? []) as ArLine[],
        audit: (a.data ?? []) as ArAudit[],
      };
    },
  });
}

export type DraftHeader = Pick<
  ArDocument,
  "doc_type" | "customer_id" | "job_id" | "quote_id" | "currency" | "exchange_rate" | "rate_date" | "issue_date" | "due_date"
> & {
  customer_reference: string | null;
  notes: string | null;
  /** Credit note: its tax invoice and the reason (Phase C). */
  related_doc_id?: string | null;
  reason?: string | null;
};

/** Create or update a draft and replace its lines. Returns the id. */
export function useSaveDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id?: string; header: DraftHeader; lines: ArLine[] }) => {
      let id = v.id;
      if (id) {
        const { error } = await supabase.from("ar_documents").update(v.header).eq("id", id);
        if (error) fail(error);
        const { error: e2 } = await supabase.from("ar_document_lines").delete().eq("document_id", id);
        if (e2) fail(e2);
      } else {
        const { data, error } = await supabase.from("ar_documents").insert(v.header).select("id").single();
        if (error) fail(error);
        id = (data as { id: string }).id;
      }
      if (v.lines.length) {
        const rows = v.lines.map((l, i) => ({
          document_id: id,
          line_no: i + 1,
          charge_code: l.charge_code,
          description: l.description,
          quantity: l.quantity,
          unit_price: l.unit_price,
          vat_code: l.vat_code,
          vat_rate: l.vat_rate,
          is_disbursement: l.is_disbursement,
          source_charge_line_id: l.source_charge_line_id ?? null,
          source_currency: l.source_currency ?? null,
          source_amount: l.source_amount ?? null,
          vat_overridden: !!l.vat_overridden,
        }));
        const { error } = await supabase.from("ar_document_lines").insert(rows);
        if (error) fail(error);
      }
      return id as string;
    },
    onSuccess: (id) => {
      qc.invalidateQueries({ queryKey: ["ar_documents"] });
      qc.invalidateQueries({ queryKey: ["ar_document", id] });
    },
  });
}

export function useDeleteDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("ar_documents").delete().eq("id", id).eq("status", "DRAFT");
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ar_documents"] }),
  });
}

/** Number and lock a draft. Returns the document number. */
/**
 * After a tax invoice is finalised, its quote shows the same charges as
 * invoiced (qty, price, VAT, description), in rands at the invoice's rate.
 *
 * - A line from the quote updates that quote line. The buy cost stays and the
 *   margin is worked out again so buy x (1 + margin) x the quote's rate gives
 *   the invoiced price (so GP shows the real invoiced profit). Sell-only codes
 *   (FW-01 / IN-01 / DIS-01, a sell-only CU-05) and Customs VAT take the
 *   invoiced amount as their sell; Customs Duty is at cost (buy = sell).
 * - A changed qty is pinned (qty_override) so the packing list doesn't move it.
 * - A line added on the invoice is added to the quote in its section.
 * - Quote charges the invoice leaves out stay as they are (a shipment can be
 *   invoiced in parts).
 * Quote lines are changed in place: save_quote would give them new ids and
 * break the invoice lines' link to them.
 */
export async function syncQuoteFromInvoice(docId: string): Promise<{ updated: number; added: number } | null> {
  const docQ = await supabase
    .from("ar_documents")
    .select("id, doc_type, currency, exchange_rate, quote_id, job:jobs(quote_id)")
    .eq("id", docId)
    .single();
  if (docQ.error) fail(docQ.error);
  const doc = docQ.data as unknown as {
    doc_type: ArDocType;
    currency: string;
    exchange_rate: number;
    quote_id: string | null;
    job: { quote_id: string | null } | null;
  };
  if (doc.doc_type !== "TAX_INVOICE") return null;
  const quoteId = doc.quote_id ?? doc.job?.quote_id ?? null;
  if (!quoteId) return null;

  const [qQ, qlQ, lQ, cQ] = await Promise.all([
    supabase.from("quotes").select("fx_usd_zar, fx_cny_zar, fx_eur_zar, fx_gbp_zar").eq("id", quoteId).single(),
    supabase.from("quote_lines").select("*").eq("quote_id", quoteId),
    supabase.from("ar_document_lines").select("*").eq("document_id", docId).order("line_no"),
    supabase.from("charge_codes").select("code, category, unit"),
  ]);
  for (const r of [qQ, qlQ, lQ, cQ]) if (r.error) fail(r.error);
  const fx = fxOf(qQ.data as Quote);
  const quoteLines = (qlQ.data ?? []) as QuoteLine[];
  const lines = (lQ.data ?? []) as ArLine[];
  const codes = new Map(((cQ.data ?? []) as { code: string; category: string | null; unit: string | null }[]).map((c) => [c.code, c]));
  const byId = new Map(quoteLines.filter((q) => q.id).map((q) => [q.id as string, q]));
  const toZar = doc.currency === "ZAR" ? 1 : Number(doc.exchange_rate) || 1;
  let position = quoteLines.reduce((m, q) => Math.max(m, Number(q.position) || 0), -1);
  let updated = 0;
  let added = 0;

  for (const l of lines) {
    const code = l.charge_code ?? "";
    const qty = Number(l.quantity) || 0;
    // The whole invoiced amount in rands (a VAT-only line's amount is its VAT).
    const amountZar = round2(qty * (Number(l.unit_price) || 0) * toZar);
    // OF-06 is priced per 0.50 CBM block on the quote; qty stays in CBM.
    const mult = code === OCEAN_LCL_DDP_CODE ? qty / 0.5 : qty;
    const sell = mult ? amountZar / mult : 0;
    const vatPct = Number(l.vat_rate) >= 100 ? 100 : Number(l.vat_rate) || 0;
    const src = l.source_charge_line_id ? byId.get(l.source_charge_line_id) : undefined;
    const sellOnly = SERVICE_FEE_CODES.includes(code) || code === CUSTOMS_VAT_CODE;

    if (src) {
      const patch: Partial<QuoteLine> = { description: l.description, vat_pct: vatPct };
      if (code && code !== src.code) {
        patch.code = code;
        const c = codes.get(code);
        if (c?.category) patch.category = c.category as QuoteLine["category"];
      }
      if (Math.abs(qty - (Number(src.qty) || 0)) > 0.00005) {
        patch.qty = qty;
        patch.qty_override = true;
      }
      const buy = Number(src.buy) || 0;
      if (sellOnly || isLegacyClearanceFee(src)) {
        patch.sell = sell;
      } else if (code === CUSTOMS_DUTY_CODE) {
        patch.buy = sell;
        patch.margin = 0;
        patch.sell = sell;
      } else if (buy > 0 && buyRate(src.cur, fx) > 0) {
        // Keep the buy cost; the margin moves to give the invoiced price.
        patch.margin = impliedMargin(buy, sell, src.cur, fx);
        patch.sell = sell;
      } else {
        // No buy cost to keep: priced in rands at cost (no margin).
        patch.cur = "ZAR";
        patch.buy = sell;
        patch.margin = 0;
        patch.sell = sell;
      }
      const { error } = await supabase.from("quote_lines").update(patch).eq("id", src.id as string);
      if (error) fail(error);
      updated++;
    } else {
      const c = codes.get(code);
      position += 1;
      const { error } = await supabase.from("quote_lines").insert({
        quote_id: quoteId,
        position,
        category: (c?.category as QuoteLine["category"]) ?? CHARGE_CATEGORIES[0],
        code,
        description: l.description,
        cur: "ZAR",
        unit: c?.unit ?? "",
        qty,
        qty_override: true,
        fee_rate: null,
        // Sell-only codes and Customs VAT have no buy; anything else added on
        // the invoice is priced at cost (no margin).
        buy: sellOnly ? 0 : sell,
        margin: 0,
        vat_pct: vatPct,
        sell,
      });
      if (error) fail(error);
      added++;
    }
  }
  return { updated, added };
}

export async function finaliseDocument(id: string): Promise<string> {
  const { data, error } = await supabase.rpc("finalise_ar_document", { p_id: id });
  if (error) fail(error);
  return data as string;
}

/** Upload the PDF made at finalise (base64) and link it once. */
export async function storeDocumentPdf(doc: Pick<ArDocument, "id" | "doc_number" | "issue_date">, base64: string) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // Stored PDFs are never overwritten. A file already under this name is an
  // earlier version (the document was re-opened and finalised again), so the
  // new one goes to the next free name (-r2, -r3, ...), never the old file.
  const base = `${doc.issue_date.slice(0, 4)}/${doc.doc_number ?? doc.id}`;
  const blob = new Blob([bytes], { type: "application/pdf" });
  let path = "";
  for (let n = 1; ; n++) {
    if (n > 20) throw new Error("Could not find a free name for the PDF");
    path = n === 1 ? `${base}.pdf` : `${base}-r${n}.pdf`;
    const { error } = await supabase.storage
      .from("ar-documents")
      .upload(path, blob, { upsert: false, contentType: "application/pdf" });
    if (!error) break;
    if (!/exists|duplicate/i.test(error.message)) fail(error);
  }
  const { error: e2 } = await supabase.rpc("set_ar_document_pdf", { p_id: doc.id, p_path: path });
  if (e2) fail(e2);
  return path;
}

/** Customer portal: the signed-in customer's finalised documents (RLS keeps
 *  it to their own; open deposit requests only). Shared by the Invoices page
 *  count and the account panel. */
export function usePortalArDocuments() {
  return useQuery({
    queryKey: ["portal_ar_documents"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("ar_documents")
        .select("*")
        .neq("status", "DRAFT")
        .order("issue_date", { ascending: false });
      if (error) fail(error);
      return ((data ?? []) as ArDocument[]).filter((d) => d.doc_type !== "DEPOSIT_REQUEST" || d.status === "FINAL");
    },
  });
}

export async function documentPdfUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from("ar-documents").createSignedUrl(path, 600);
  if (error) fail(error);
  return data.signedUrl;
}

/** The rate a new document uses on a date: captured rate, else null. */
export async function rateOn(currency: string, date: string): Promise<number | null> {
  if (currency === "ZAR") return 1;
  const { data, error } = await supabase.rpc("rate_on", { p_currency: currency, p_date: date });
  if (error) return null;
  return data == null ? null : Number(data);
}

/* ---------- Deposits (0260) ---------- */

export interface CustomerDeposit {
  id: string;
  customer_id: string;
  job_id: string | null;
  deposit_request_id: string | null;
  currency: string;
  amount: number;
  received_date: string;
  bank_reference: string | null;
  notes: string | null;
  applied_amount: number;
  /** ZAR that reached the bank for a foreign deposit (0267). */
  amount_zar?: number | null;
  fx_rate?: number | null;
  status: "HELD" | "PARTLY_APPLIED" | "APPLIED" | "REFUNDED";
  created_at: string;
}

export interface DepositApplication {
  id: string;
  deposit_id: string;
  tax_invoice_id: string;
  amount: number;
  applied: boolean;
}

export const DEPOSIT_STATUS_LABEL: Record<CustomerDeposit["status"], string> = {
  HELD: "Held",
  PARTLY_APPLIED: "Partly applied",
  APPLIED: "Applied",
  REFUNDED: "Refunded",
};

export function useJobDeposits(jobId: string | undefined) {
  return useQuery({
    queryKey: ["customer_deposits", jobId],
    enabled: !!jobId,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customer_deposits")
        .select("*")
        .eq("job_id", jobId)
        .order("received_date");
      if (error) fail(error);
      return (data ?? []) as CustomerDeposit[];
    },
  });
}

export function useRecordDeposit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: Omit<CustomerDeposit, "id" | "applied_amount" | "status" | "created_at">) => {
      const { error } = await supabase.from("customer_deposits").insert(v);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["customer_deposits"] }),
  });
}

export function useDeleteDeposit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("customer_deposits").delete().eq("id", id);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["customer_deposits"] }),
  });
}

/** Deposits picked on a draft tax invoice (and, once final, applied). */
export function useDocApplications(docId: string | undefined) {
  return useQuery({
    queryKey: ["deposit_applications", docId],
    enabled: !!docId,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("deposit_applications").select("*").eq("tax_invoice_id", docId);
      if (error) fail(error);
      return (data ?? []) as DepositApplication[];
    },
  });
}

/** Replace the deposits a draft tax invoice uses; returns the total applied. */
export async function setDraftDeposits(docId: string, apps: { deposit_id: string; amount: number }[]): Promise<number> {
  const { data, error } = await supabase.rpc("set_draft_deposits", { p_doc: docId, p_apps: apps });
  if (error) fail(error);
  return Number(data ?? 0);
}

/** What is still open to credit on a tax invoice. */
export async function uncredited(invoiceId: string): Promise<number> {
  const { data, error } = await supabase.rpc("ar_uncredited", { p_invoice: invoiceId });
  if (error) fail(error);
  return Number(data ?? 0);
}

/* ---------- Emailed flag + attachments (0265) ---------- */

/** Record that the document was emailed to the customer (the "Printed" tick). */
export async function markEmailed(id: string, to: string): Promise<void> {
  await supabase.rpc("mark_ar_document_emailed", { p_id: id, p_to: to });
}

export interface ArAttachment {
  id: string;
  document_id: string;
  kind: "proof_of_payment" | "supplier_invoice" | "correspondence" | "other";
  file_name: string;
  storage_path: string;
  size_bytes: number | null;
  note: string | null;
  created_at: string;
}

export const ATTACHMENT_KIND_LABEL: Record<ArAttachment["kind"], string> = {
  proof_of_payment: "Proof of payment",
  supplier_invoice: "Supplier invoice",
  correspondence: "Correspondence",
  other: "Other",
};

/** Attachments per document, for the grid's paperclip count. */
export function useAttachmentCounts() {
  return useQuery({
    queryKey: ["ar_attachment_counts"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("ar_document_attachments").select("document_id");
      if (error) return new Map<string, number>();
      const m = new Map<string, number>();
      for (const r of (data ?? []) as { document_id: string }[]) m.set(r.document_id, (m.get(r.document_id) ?? 0) + 1);
      return m;
    },
  });
}

export function useDocAttachments(docId: string | undefined) {
  return useQuery({
    queryKey: ["ar_attachments", docId],
    enabled: !!docId,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("ar_document_attachments")
        .select("*")
        .eq("document_id", docId)
        .order("created_at", { ascending: false });
      if (error) fail(error);
      return (data ?? []) as ArAttachment[];
    },
  });
}

export function useUploadAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { docId: string; file: File; kind: ArAttachment["kind"]; note?: string }) => {
      const safe = v.file.name.replace(/[^\w.\- ]+/g, "_");
      const path = `attachments/${v.docId}/${Date.now()}-${safe}`;
      const { error } = await supabase.storage.from("ar-documents").upload(path, v.file, { upsert: false, contentType: v.file.type || undefined });
      if (error) fail(error);
      const { error: e2 } = await supabase.from("ar_document_attachments").insert({
        document_id: v.docId,
        kind: v.kind,
        file_name: v.file.name,
        storage_path: path,
        size_bytes: v.file.size,
        note: v.note?.trim() || null,
      });
      if (e2) fail(e2);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["ar_attachments", v.docId] });
      qc.invalidateQueries({ queryKey: ["ar_attachment_counts"] });
    },
  });
}

export function useDeleteAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: ArAttachment) => {
      await supabase.storage.from("ar-documents").remove([a.storage_path]);
      const { error } = await supabase.from("ar_document_attachments").delete().eq("id", a.id);
      if (error) fail(error);
    },
    onSuccess: (_d, a) => {
      qc.invalidateQueries({ queryKey: ["ar_attachments", a.document_id] });
      qc.invalidateQueries({ queryKey: ["ar_attachment_counts"] });
    },
  });
}
