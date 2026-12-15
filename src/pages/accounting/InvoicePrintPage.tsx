// Tax invoice / credit note / deposit request, printed on the quotation's
// own sheet (QuoteSheet): same letterhead, TO block, route, Shipment
// Information, charges by section, banking and blurb. The title, the number /
// dates beside the route and the totals block change; the packing list is
// left off, with Total Packages / Gross Weight / Volume in Shipment Information.
// The stored PDF is made from this page at finalise, one A4 page per
// .qs-page (buildPageSetPdf), exactly like the quotation's PDF.
// SARS tax invoice content: the words "Tax Invoice", ExPac's name, address
// and VAT number (letterhead), the customer's name, address and VAT number
// (TO block), number and date, description, value, VAT and total.
import { useEffect, useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import BackButton from "../../components/BackButton";
import { docName, formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { useCompanySettings, useQuote } from "../../lib/hooks";
import { useCustomerConsignees } from "../../lib/customers";
import { useAccountingSettings, useChargeCodes } from "../../lib/accounting";
import { money, useArDocument, type ArLine } from "../../lib/arDocuments";
import {
  fxOf,
  lineNet,
  lineVat,
  OCEAN_LCL_DDP_CODE,
  packingTotals,
  volumetricFactor,
  type CategoryGroup,
} from "../../lib/calc";
import { CHARGE_CATEGORIES, packageTypeOf, type ChargeCategory, type Job, type QuoteLine } from "../../lib/types";
import {
  companyBlockFrom,
  partyRows,
  quoteConsigneeName,
  quoteShipmentRows,
  QuoteSheet,
  sailingRows,
  type QuoteSheetData,
} from "../QuotePrintPage";
import { useInvoiceCustomer } from "./InvoicingTab";

const TITLE = { TAX_INVOICE: "TAX INVOICE", CREDIT_NOTE: "CREDIT NOTE", DEPOSIT_REQUEST: "DEPOSIT REQUEST - PRO FORMA" } as const;
const LABEL = { TAX_INVOICE: "Tax Invoice", CREDIT_NOTE: "Credit Note", DEPOSIT_REQUEST: "Deposit Request" } as const;
const OTHER = "Other Charges" as ChargeCategory;

/** Banking lines ("Bank Name: First National Bank" …) as short label / value
 *  pairs for the invoice footer. Branch name is left off; the account number
 *  shows in full. Lines that match nothing print as they are. */
export function bankPairs(lines: string[]): [string, string][] {
  const out: [string, string][] = [];
  for (const raw of lines) {
    const i = raw.indexOf(":");
    if (i < 0) {
      out.push(["", raw.trim()]);
      continue;
    }
    const k = raw.slice(0, i).trim().toLowerCase();
    const v = raw.slice(i + 1).trim();
    if (k.startsWith("branch name")) continue;
    if (k.startsWith("bank")) out.push(["Bank", v]);
    else if (k.startsWith("account name")) out.push(["Account", v]);
    else if (k.startsWith("account type")) out.push(["Type", v]);
    else if (k.startsWith("account n")) out.push(["Account No", v]);
    else if (k.startsWith("branch code")) out.push(["Branch Code", v]);
    else if (k.startsWith("swift")) out.push(["SWIFT", v]);
    else out.push([raw.slice(0, i).trim(), v]);
  }
  return out;
}

export default function InvoicePrintPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useArDocument(id);
  const doc = q.data?.doc;
  const lines = useMemo(() => q.data?.lines ?? [], [q.data?.lines]);
  const customerQ = useInvoiceCustomer(doc?.customer_id);
  const settingsQ = useCompanySettings();
  const accQ = useAccountingSettings();
  const codesQ = useChargeCodes();
  const jobQ = useQuery({
    queryKey: ["invoice_job", doc?.job_id],
    enabled: !!doc?.job_id,
    queryFn: async () => {
      const { data, error } = await supabase.from("jobs").select("*").eq("id", doc?.job_id).single();
      if (error) throw new Error(error.message);
      return data as Job;
    },
  });
  const job = jobQ.data;
  const quoteQ = useQuote(job?.quote_id ?? undefined);
  const quote = quoteQ.data;
  const consQ = useCustomerConsignees(quote?.client_id ?? undefined);
  // Each invoice line's source quote line: its section and unit.
  const sourceIds = lines.map((l) => l.source_charge_line_id).filter((x): x is string => !!x);
  const srcQ = useQuery({
    queryKey: ["invoice_source_lines", sourceIds.join(",")],
    enabled: sourceIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("quote_lines").select("id, category, unit").in("id", sourceIds);
      if (error) throw new Error(error.message);
      return (data ?? []) as { id: string; category: string | null; unit: string | null }[];
    },
  });

  // The browser's Print → Save as PDF proposes "Tax Invoice - INV-160984".
  useEffect(() => {
    const previous = document.title;
    if (doc) document.title = docName(LABEL[doc.doc_type], doc.doc_number ?? "DRAFT");
    return () => {
      document.title = previous;
    };
  }, [doc]);

  const groups = useMemo<CategoryGroup[]>(() => {
    const src = new Map((srcQ.data ?? []).map((r) => [r.id, r]));
    const codes = new Map((codesQ.data ?? []).map((c) => [c.code, c]));
    const sectionOf = (l: ArLine) =>
      ((l.source_charge_line_id && src.get(l.source_charge_line_id)?.category) ||
        (l.charge_code && codes.get(l.charge_code)?.category) ||
        OTHER) as ChargeCategory;
    const unitOf = (l: ArLine) =>
      (l.source_charge_line_id && src.get(l.source_charge_line_id)?.unit) ||
      (l.charge_code && codes.get(l.charge_code)?.unit) ||
      "—";
    // As a quote line, so the sheet prints it exactly as the quotation does.
    // OF-06 is priced per 0.50 CBM block on the quote (qty stays in CBM), so
    // its price shows per block: qty x price still equals the invoice line.
    const asQuoteLine = (l: ArLine, i: number): QuoteLine =>
      ({
        position: i,
        category: sectionOf(l),
        code: l.charge_code ?? "",
        description: l.description,
        cur: "ZAR",
        unit: unitOf(l),
        qty: Number(l.quantity),
        buy: 0,
        margin: 0,
        vat_pct: Number(l.vat_rate) || 0,
        sell: l.charge_code === OCEAN_LCL_DDP_CODE ? Number(l.unit_price) * 0.5 : Number(l.unit_price),
      }) as QuoteLine;
    const all = lines.map((l, i) => ({ line: asQuoteLine(l, i), index: i }));
    const order: ChargeCategory[] = [...CHARGE_CATEGORIES];
    all.forEach((x) => {
      if (!order.includes(x.line.category)) order.push(x.line.category);
    });
    return order
      .map((category) => {
        const ls = all.filter((x) => x.line.category === category);
        const subtotal = ls.reduce((s, x) => s + lineNet(x.line), 0);
        const vat = ls.reduce((s, x) => s + lineVat(x.line), 0);
        return { category, lines: ls, subtotal, vat, subtotalIncl: subtotal + vat };
      })
      .filter((g) => g.lines.length > 0);
  }, [lines, srcQ.data, codesQ.data]);

  if (q.isLoading) return <div className="center-note">Loading…</div>;
  if (q.error || !doc) return <div className="center-note">Document not found</div>;

  const ready =
    !settingsQ.isLoading &&
    !accQ.isLoading &&
    !codesQ.isLoading &&
    (!sourceIds.length || !srcQ.isLoading) &&
    (!doc.customer_id || !customerQ.isLoading) &&
    (!doc.job_id || !jobQ.isLoading) &&
    (!job?.quote_id || !quoteQ.isLoading) &&
    (!quote?.client_id || !consQ.isLoading);
  // The sheet paginates once, from what it has: wait for everything.
  if (!ready) return <div className="center-note">Loading…</div>;

  const c = customerQ.data;
  const cur = doc.currency;
  const fmt = (n: number) => money(cur, n);
  const isDraft = doc.status === "DRAFT";
  const company = companyBlockFrom(settingsQ.data);
  if (accQ.data?.bank_details?.trim()) company.bank = accQ.data.bank_details.split(/\r?\n/).filter(Boolean);
  const reference = job?.reference ?? quote?.reference ?? "—";
  const mode = job?.mode ?? quote?.mode ?? "—";

  // Shipment Information: the quotation's rows, the shipment's live sailing
  // details, and this document's reference / note / reason.
  const base: [string, string][] = quote
    ? quoteShipmentRows(quote, quoteConsigneeName(quote, consQ.data)).filter(
        ([k]) => !["Valid Until", "Vessel Name", "Voyage No", "Airline Name", "Flight Number", "ETD", "ETA"].includes(k),
      )
    : [
        ["Mode", mode],
        ["Origin / Port of Load", job?.origin || "—"],
        ["Destination / Port of Discharge", job?.destination || "—"],
      ];
  // Cargo summary in place of the packing list (from the quote's packing list).
  const vFactor = volumetricFactor(mode);
  const pack = packingTotals(quote?.packing_list_items ?? [], vFactor);
  const num2 = (n: number) => n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const hasPack = (quote?.packing_list_items ?? []).length > 0;
  // Sailing / flight details: the shipment's live values over the quote's.
  const sail = { ...(quote ?? {}), ...(job ?? {}), mode: job?.mode ?? quote?.mode ?? "" } as Parameters<
    typeof sailingRows
  >[0];
  // Air: the quote's / shipment's Flight Date, else the ETD.
  const flightDate =
    (job as { flight_date?: string | null } | undefined)?.flight_date ?? quote?.flight_date ?? sail.etd ?? null;
  const shipment: [string, string][] = [
    ...base.map(([k, v]): [string, string] =>
      k === "Reference" ? [k, doc.customer_reference || v] : k === "Insurance Amount" ? ["Insurance Premium", v] : [k, v],
    ),
    // After Insurance Amount. Sea: vessel / voyage. Air: airline / flight
    // date. No ETD / ETA rows on an invoice.
    ...(String(mode).startsWith("Air")
      ? ([
          ["Airline Name", sail.carrier_name || "—"],
          ["Flight Date", flightDate ? formatDate(flightDate) : "—"],
        ] as [string, string][])
      : sailingRows(sail).filter(([k]) => k !== "ETD" && k !== "ETA")),
    // Unit = the quote's packing list package type (CTNS / PLTS / PKGS).
    ["Total Packages", hasPack ? `${num2(pack.qty)} ${packageTypeOf(quote?.package_type).value}` : "—"],
    ["Gross Weight", hasPack ? `${num2(pack.totalActual)} KGS` : "—"],
    ["Volume", hasPack ? `${num2(pack.totalCbm)} CBM` : "—"],
    ...(doc.reason ? ([["Reason", doc.reason]] as [string, string][]) : []),
    ...(doc.notes ? ([["Note", doc.notes]] as [string, string][]) : []),
  ];

  const deposit = Number(doc.deposit_applied) || 0;
  const totals: { label: string; value: string }[] = [
    { label: "Total Discount", value: fmt(0) },
    { label: "Total Exclusive", value: fmt(Number(doc.subtotal)) },
    { label: "Total VAT", value: fmt(Number(doc.vat_total)) },
    { label: "Sub Total", value: fmt(Number(doc.total)) },
    ...(cur !== "ZAR"
      ? [{ label: "ZAR equivalent", value: `${money("ZAR", Number(doc.total_zar))} @ ${Number(doc.exchange_rate).toFixed(4)}` }]
      : []),
    ...(deposit > 0 ? [{ label: "Less: Deposit Received", value: `-${fmt(deposit)}` }] : []),
    doc.doc_type === "CREDIT_NOTE"
      ? { label: "Credit Total", value: fmt(Number(doc.total)) }
      : deposit > 0
        ? { label: "Balance Due", value: fmt(Number(doc.balance_due)) }
        : { label: "Grand Total", value: fmt(Number(doc.total)) },
  ];

  const numberLabel = `${LABEL[doc.doc_type]} Number`;
  const data: QuoteSheetData = {
    company,
    customerName: (c?.bill_to_name || c?.company || "CUSTOMER").toUpperCase(),
    clientRows: partyRows(c as Parameters<typeof partyRows>[0]),
    shipment,
    reference,
    mode,
    createdAt: doc.issue_date,
    validUntil: doc.due_date,
    origin: quote?.origin ?? job?.origin ?? null,
    destination: quote?.destination ?? job?.destination ?? null,
    // No packing list section on an invoice: the summary is in Shipment Information.
    packingRows: [],
    vFactor,
    pack,
    groups,
    sellCurrency: null,
    fx: quote ? fxOf(quote) : { usd: 0, cny: 0, eur: 0 },
    doc: {
      title: isDraft ? `DRAFT ${TITLE[doc.doc_type]}` : TITLE[doc.doc_type],
      meta: [
        [numberLabel, doc.doc_number ?? "DRAFT"],
        ["Shipment Number", reference],
        ["Shipping Mode", mode],
        ["Date", formatDate(doc.issue_date)],
        [doc.doc_type === "CREDIT_NOTE" ? "Currency" : "Due Date", doc.doc_type === "CREDIT_NOTE" ? cur : doc.due_date ? formatDate(doc.due_date) : "—"],
      ],
      totals,
      money: fmt,
      watermark: isDraft ? "DRAFT" : undefined,
      footer: (page, pages) => (
        <div className="inv-foot">
          <div className="inv-foot-cols">
            {/* Row 1: banking | terms. Row 2 (one divider across both):
                payment reference | Excellence in Motion + website. The
                summary spans both rows. */}
            <div className="inv-foot-bank">
              <h4>Banking Details</h4>
              {bankPairs(company.bank).map(([k, v], i) => (
                <div key={i}>{k ? `${k}: ${v}` : v}</div>
              ))}
            </div>
            <div className="inv-foot-terms">
              <h4>Payment &amp; Trading Terms</h4>
              <p>All services rendered are subject to ExPac Forwarding&rsquo;s applicable agreed Standard Trading Conditions.</p>
              <p>Any changes to our banking details must be independently verified before payment.</p>
            </div>
            <div className="inv-foot-ref">
              {doc.doc_type !== "CREDIT_NOTE" && (
                <>
                  <span>Payment Reference:</span>
                  <b>{doc.doc_number ?? "DRAFT"}</b>
                </>
              )}
            </div>
            <div className="inv-foot-brand">
              <span className="inv-foot-pill">Excellence in Motion.</span>
              <span>www.expac.co.za</span>
            </div>
            <div className="inv-foot-sum">
              <h4>{doc.doc_type === "CREDIT_NOTE" ? "Credit Note Summary" : "Invoice Summary"}</h4>
              <div className="row">
                <span>Total excl. VAT</span>
                <span>{fmt(Number(doc.subtotal))}</span>
              </div>
              <div className="row">
                <span>Total VAT</span>
                <span>{fmt(Number(doc.vat_total))}</span>
              </div>
              {deposit > 0 && (
                <div className="row">
                  <span>Less: Deposit Received</span>
                  <span>-{fmt(deposit)}</span>
                </div>
              )}
              <div className="inv-foot-due">
                <div className="lbl">{doc.doc_type === "CREDIT_NOTE" ? "Total Credit" : "Total Payable"} ({cur})</div>
                <div className="amt">
                  {fmt(Number(doc.doc_type === "CREDIT_NOTE" ? doc.total : deposit > 0 ? doc.balance_due : doc.total))}
                </div>
                {doc.doc_type !== "CREDIT_NOTE" && doc.due_date && <div className="due">Due: {formatDate(doc.due_date)}</div>}
                {cur !== "ZAR" && (
                  <div className="due">
                    {money("ZAR", Number(doc.total_zar))} @ {Number(doc.exchange_rate).toFixed(4)}
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="inv-foot-bar">
            <span>Generated by ExPac Motion</span>
            <span>
              Page {page} of {pages}
            </span>
          </div>
        </div>
      ),
    },
  };

  return (
    <div className="qs-wrap">
      <div className="qs-toolbar no-print">
        <BackButton onClick={() => navigate(-1)} />
        <button className="btn" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      <QuoteSheet data={data} />
    </div>
  );
}
