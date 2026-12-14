/**
 * Staff upload of a supplier's invoice: Motion AI reads it
 * (/api/ai-supplier-invoice), Motion matches its references to that
 * supplier's shipments, and saving creates the supplier invoice
 * (partner_invoices, 0251) with the PDF on the shipment, exactly as if the
 * supplier had submitted it on the Supplier Portal.
 */
import { supabase } from "./supabase";
import { DOC_ACCEPT, mediaType, toBase64 } from "./docQuote";
import { uploadShipmentDocument } from "./db";
import { lineBuyTotal, lineTotal } from "./calc";
import { codeSource } from "./tariff";
import type { PartnerKind, QuoteLine } from "./types";

export const SUPPLIER_INVOICE_ACCEPT = DOC_ACCEPT;

export interface SupplierInvoiceRead {
  supplier_name: string;
  invoice_no: string;
  invoice_date: string;
  due_date: string;
  currency: string;
  amount_excl: number | null;
  vat: number | null;
  total: number | null;
  references: string[];
  lines: { description: string; amount: number | null }[];
  warnings: string[];
}

export async function readSupplierInvoice(file: File): Promise<SupplierInvoiceRead> {
  const media = mediaType(file);
  if (!media) throw new Error("Only PDFs and images (JPG, PNG, WEBP) can be read.");
  if (file.size > 15 * 1024 * 1024) throw new Error("The file is too large (15 MB max).");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("You're signed out. Sign in again.");
  const res = await fetch("/api/ai-supplier-invoice", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ files: [{ name: file.name, media_type: media, data: await toBase64(file) }] }),
  });
  const raw = (await res.json().catch(() => ({}))) as SupplierInvoiceRead & { error?: string };
  if (!res.ok) {
    if (res.status === 404 && !raw.error) throw new Error("Reading invoices runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Motion AI returned ${res.status}`);
  }
  return raw;
}

export interface SupplierJob {
  id: string;
  reference: string;
  quote_id: string | null;
  awb_mbl: string | null;
  container_no: string | null;
  house_no: string | null;
  po_no: string | null;
  shipment_status: string | null;
  eta: string | null;
  created_at: string;
  customer: string | null;
}

const PARTNER_COL: Record<PartnerKind, string> = {
  agent: "agent_id",
  transporter: "transporter_id",
  clearing_agent: "clearing_agent_id",
  destination_agent: "destination_agent_id",
};
const JOB_COLS = "id, reference, quote_id, awb_mbl, container_no, house_no, po_no, shipment_status, eta, created_at, client:clients(company)";

/** The shipments this supplier is on (its quote column, plus customs files for clearing agents). */
export async function supplierJobs(kind: PartnerKind, partnerId: string): Promise<SupplierJob[]> {
  const { data: quotes } = await supabase.from("quotes").select("id").eq(PARTNER_COL[kind], partnerId);
  const quoteIds = ((quotes ?? []) as { id: string }[]).map((q) => q.id);
  const out = new Map<string, SupplierJob>();
  const take = (rows: unknown[]) => {
    for (const r of rows as (Omit<SupplierJob, "customer"> & { client: { company: string } | null })[])
      out.set(r.id, { ...r, customer: r.client?.company ?? null });
  };
  for (let i = 0; i < quoteIds.length; i += 150) {
    const { data } = await supabase.from("jobs").select(JOB_COLS).in("quote_id", quoteIds.slice(i, i + 150));
    take(data ?? []);
  }
  if (kind === "clearing_agent") {
    const { data: files } = await supabase.from("customs_files").select("job_id").eq("clearing_agent_id", partnerId);
    const ids = ((files ?? []) as { job_id: string | null }[]).map((f) => f.job_id).filter((x): x is string => !!x && !out.has(x));
    if (ids.length) {
      const { data } = await supabase.from("jobs").select(JOB_COLS).in("id", ids);
      take(data ?? []);
    }
  }
  return [...out.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export interface JobMatch {
  job: SupplierJob;
  score: number;
  reason: string;
}

/** Rank the supplier's shipments against the references on the invoice. */
export function matchJobs(refs: string[], jobs: SupplierJob[]): JobMatch[] {
  const wanted = refs.map(norm).filter((r) => r.length >= 4);
  const out: JobMatch[] = [];
  for (const job of jobs) {
    let best = 0;
    let reason = "";
    const check = (value: string | null, label: string, exact: number, partial: number) => {
      if (!value) return;
      for (const part of value.split(/[,;/\s]+/).map(norm).filter((p) => p.length >= 4)) {
        for (const w of wanted) {
          const s = w === part ? exact : w.length >= 6 && (w.includes(part) || part.includes(w)) ? partial : 0;
          if (s > best) {
            best = s;
            reason = `${label} ${value}`;
          }
        }
      }
    };
    check(job.reference, "Shipment no.", 100, 90);
    check(job.awb_mbl, "MAWB / MBL", 85, 70);
    check(job.house_no, "HAWB / HBL", 80, 65);
    check(job.container_no, "Container", 75, 60);
    check(job.po_no, "PO", 45, 35);
    if (best > 0) out.push({ job, score: best, reason });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** What ExPac expects to pay this supplier on a shipment (its buy lines), per currency. */
export async function expectedBuy(quoteId: string | null, kind: PartnerKind): Promise<Record<string, number>> {
  if (!quoteId) return {};
  const { data } = await supabase.from("quote_lines").select("code, category, cur, qty, buy, margin, sell, vat_pct").eq("quote_id", quoteId);
  const m: Record<string, number> = {};
  for (const l of (data ?? []) as QuoteLine[]) {
    if (codeSource(l.code, l.category) !== kind || lineTotal(l) === 0) continue;
    const v = lineBuyTotal(l);
    if (v) m[l.cur] = (m[l.cur] ?? 0) + v;
  }
  return m;
}

/** Save it: PDF on the shipment (as the supplier's document) + the supplier invoice. */
export async function saveSupplierInvoice(v: {
  kind: PartnerKind;
  partnerId: string;
  jobId: string;
  file: File;
  invoice_no: string;
  invoice_date: string;
  due_date: string | null;
  currency: string;
  amount_excl: number;
  vat: number;
  total: number;
  /** Parts of amount_excl paid to SARS for the customer (0324). */
  customs_duty?: number;
  customs_vat?: number;
  status: "submitted" | "approved";
}): Promise<void> {
  const { data: dup } = await supabase
    .from("partner_invoices")
    .select("id, job_id")
    .eq("partner_kind", v.kind)
    .eq("partner_id", v.partnerId)
    .eq("invoice_no", v.invoice_no.trim())
    .maybeSingle();
  if (dup) throw new Error(`Invoice ${v.invoice_no} from this supplier is already in Motion.`);
  const doc = await uploadShipmentDocument(v.jobId, v.file, "Supplier Invoice", false);
  // The supplier's own document: they see it on the Supplier Portal (0254).
  await supabase.from("shipment_documents").update({ from_partner_kind: v.kind, from_partner_id: v.partnerId }).eq("id", doc.id);
  const { error } = await supabase.from("partner_invoices").insert({
    partner_kind: v.kind,
    partner_id: v.partnerId,
    job_id: v.jobId,
    invoice_no: v.invoice_no.trim(),
    invoice_date: v.invoice_date,
    due_date: v.due_date || null,
    currency: v.currency,
    amount_excl: v.amount_excl,
    customs_duty: v.customs_duty ?? 0,
    customs_vat: v.customs_vat ?? 0,
    vat: v.vat,
    total: v.total,
    document_id: doc.id,
    status: v.status,
  });
  if (error) throw new Error(error.message);
}
