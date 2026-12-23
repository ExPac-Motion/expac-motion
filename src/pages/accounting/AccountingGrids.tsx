// Accounting grids (0259-0261), built like Active Shipments: search and
// filters in the page header band, the shared DataTable (Save Grid, Reset,
// Table settings, resize / reorder / sort / show-hide) and the action icons
// on the left of each row: email, task, record payment, PDF, view.
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import DataTable, { type DataColumn } from "../../components/DataTable";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { EmptyState, ErrorNote, Loading, PageHeader, PageTools, RowActions, RowActionsHead, SearchInput } from "../../components/common";
import { useToast } from "../../components/Toast";
import { currencySymbol, formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { useJobs, useOpsTasks } from "../../lib/hooks";
import { sendMail, SUPPORT_BCC } from "../../lib/mail";
import { lineNet, lineTotalIncl } from "../../lib/calc";
import { PARTNER_LABEL } from "../../lib/tariff";
import { INVOICE_STATUS_LABEL, useStaffInvoiceAction } from "../../lib/partnerInvoices";
import {
  AR_STATUS_LABEL,
  AR_TYPE_LABEL,
  documentPdfUrl,
  money,
  useArDocuments,
  useAttachmentCounts,
  type ArDocument,
  type ArStatus,
} from "../../lib/arDocuments";
import {
  daysPastDue,
  useCreditorInvoices,
  useOpenItems,
  useReceipts,
  type CreditorInvoice,
  type Receipt,
} from "../../lib/arLedger";
import TaskEditModal from "../ops/TaskEditModal";
import EmailDocument from "./EmailDocument";
import AttachmentsModal from "./AttachmentsModal";
import ZarField from "./ZarField";
import UploadSupplierInvoice from "./UploadSupplierInvoice";
import { useInvoiceCustomer } from "./InvoicingTab";
import { RecordPaymentModal, AllocateModalExport as AllocateModal } from "./LedgerPages";
import { shipmentStatusSlug, type OpsTaskPatch, type QuoteLine } from "../../lib/types";
import { stepLabel } from "../../lib/steps";

const round2 = (n: number) => Math.round(n * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

/** Days overdue badge. */
function Overdue({ due, open }: { due: string | null; open: boolean }) {
  const d = open ? daysPastDue(due) : 0;
  return d > 0 ? <span className="st-late">{d}d</span> : <span className="hint">-</span>;
}

/** Email wrapper: loads the customer, then the email modal. */
function EmailFor({ doc, onClose }: { doc: ArDocument; onClose: () => void }) {
  const c = useInvoiceCustomer(doc.customer_id);
  if (c.isLoading) return null;
  return <EmailDocument doc={doc} customer={c.data ?? null} jobRef={doc.job?.reference ?? null} onClose={onClose} />;
}

/* ================= Invoices (customer documents) ================= */

export function InvoicesGrid() {
  const navigate = useNavigate();
  const { error } = useToast();
  const q = useArDocuments();
  const openQ = useOpenItems();
  const tasksQ = useOpsTasks();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ArStatus | "all" | "open">("all");
  const [type, setType] = useState("all");
  const [cur, setCur] = useState("all");
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [mailing, setMailing] = useState<ArDocument | null>(null);
  const [tasking, setTasking] = useState<ArDocument | null>(null);
  const [paying, setPaying] = useState<ArDocument | null>(null);
  const [attaching, setAttaching] = useState<ArDocument | null>(null);
  const attachQ = useAttachmentCounts();

  const openById = useMemo(() => new Map((openQ.data ?? []).map((o) => [o.id, o])), [openQ.data]);
  const openTaskJobs = useMemo(
    () => new Set((tasksQ.data ?? []).filter((t) => t.status !== "done" && t.job_id).map((t) => t.job_id as string)),
    [tasksQ.data],
  );
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((d) => {
      const o = openById.get(d.id);
      if (status === "open" && !(o && Number(o.outstanding) > 0)) return false;
      if (status !== "all" && status !== "open" && d.status !== status) return false;
      if (type !== "all" && d.doc_type !== type) return false;
      if (cur !== "all" && d.currency !== cur) return false;
      return (
        !s ||
        [d.doc_number, d.customer?.company, d.job?.reference, d.customer_reference].filter(Boolean).some((v) => String(v).toLowerCase().includes(s))
      );
    });
  }, [q.data, openById, search, status, type, cur]);

  async function pdf(d: ArDocument) {
    if (!d.pdf_path) return navigate(`/accounting/invoices/${d.id}`);
    try {
      window.open(await documentPdfUrl(d.pdf_path), "_blank", "noopener");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the PDF");
    }
  }

  /** Paid / Overdue / Partially Paid / Unpaid, as the customer would see it. */
  const payState = (d: ArDocument): { label: string; cls: string } => {
    if (d.status === "DRAFT") return { label: "Draft", cls: "is-draft" };
    if (d.doc_type === "CREDIT_NOTE") return { label: "Credit note", cls: "is-credited" };
    if (d.doc_type === "DEPOSIT_REQUEST") return d.status === "APPLIED" ? { label: "Applied", cls: "pay-paid" } : { label: "Deposit request", cls: "" };
    if (d.status === "CREDITED") return { label: "Credited", cls: "is-credited" };
    const o = openById.get(d.id);
    if (!o || Number(o.outstanding) <= 0.004) return { label: "Paid", cls: "pay-paid" };
    if (daysPastDue(d.due_date) > 0) return { label: "Overdue", cls: "pay-overdue" };
    if (Number(o.paid) + Number(o.deposit_applied) + Number(o.credited) > 0) return { label: "Partially Paid", cls: "pay-part_paid" };
    return { label: "Unpaid", cls: "pay-unpaid" };
  };
  const amountDue = (d: ArDocument) => {
    const o = openById.get(d.id);
    return o ? Math.max(0, Number(o.outstanding)) : d.status === "DRAFT" ? Number(d.total) : 0;
  };

  const cols: DataColumn<ArDocument>[] = [
    {
      key: "actions",
      fixed: true,
      width: 215,
      header: <RowActionsHead />,
      render: (d) => {
        const final = d.status !== "DRAFT";
        return (
          <RowActions
            onMail={final ? () => setMailing(d) : undefined}
            mailTitle={d.emailed_at ? "Email to the customer again" : "Email to the customer"}
            onTask={() => setTasking(d)}
            taskOpen={!!d.job_id && openTaskJobs.has(d.job_id)}
            onPay={d.doc_type === "TAX_INVOICE" && final && amountDue(d) > 0 ? () => setPaying(d) : undefined}
            payTitle="Record payment"
            onAttach={() => setAttaching(d)}
            attachCount={attachQ.data?.get(d.id) ?? 0}
            attachTitle="Attachments (proof of payment, supplier invoice …)"
            onPdf={final ? () => void pdf(d) : undefined}
            onView={() => navigate(`/accounting/invoices/${d.id}`)}
          />
        );
      },
    },
    { key: "customer", header: "Customer", width: 230, sortValue: (d) => d.customer?.company ?? "", render: (d) => d.customer?.company ?? "-" },
    { key: "number", header: "Doc. No", width: 120, sortValue: (d) => d.doc_number ?? "", render: (d) => <b>{d.doc_number ?? "Draft"}</b> },
    { key: "ref", header: "Cust. Ref.", width: 130, sortValue: (d) => d.customer_reference ?? "", render: (d) => d.customer_reference ?? "-" },
    { key: "date", header: "Date", width: 100, sortValue: (d) => d.issue_date, render: (d) => formatDate(d.issue_date) },
    { key: "due", header: "Due Date", width: 100, sortValue: (d) => d.due_date ?? "", render: (d) => (d.due_date ? formatDate(d.due_date) : "-") },
    { key: "total", header: "Total Amount", width: 135, sortValue: (d) => Number(d.total), render: (d) => money(d.currency, Number(d.total)) },
    {
      key: "amount_due",
      header: "Amount Due",
      width: 135,
      sortValue: (d) => amountDue(d),
      render: (d) => (amountDue(d) > 0 ? <b>{money(d.currency, amountDue(d))}</b> : money(d.currency, 0)),
    },
    {
      key: "printed",
      header: "Printed",
      width: 80,
      sortValue: (d) => (d.emailed_at ? 1 : 0),
      render: (d) =>
        d.emailed_at ? (
          <span className="inv-printed" title={`Emailed ${formatDate(d.emailed_at.slice(0, 10))}${d.emailed_to ? ` to ${d.emailed_to}` : ""}`}>
            ✓
          </span>
        ) : (
          <span className="hint">-</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      width: 120,
      sortValue: (d) => payState(d).label,
      render: (d) => {
        const s = payState(d);
        return <span className={`inv-status ${s.cls}`}>{s.label}</span>;
      },
    },
    { key: "type", header: "Type", width: 130, defaultHidden: true, sortValue: (d) => d.doc_type, render: (d) => AR_TYPE_LABEL[d.doc_type] },
    { key: "shipment", header: "Shipment", width: 120, defaultHidden: true, sortValue: (d) => d.job?.reference ?? "", render: (d) => (d.job?.reference ? <span className="ref-link">{d.job.reference}</span> : "-") },
    { key: "cur", header: "Cur", width: 60, defaultHidden: true, render: (d) => d.currency },
    {
      key: "overdue",
      header: "Days overdue",
      width: 100,
      defaultHidden: true,
      sortValue: (d) => daysPastDue(d.due_date),
      render: (d) => <Overdue due={d.due_date} open={amountDue(d) > 0 && d.status !== "DRAFT"} />,
    },
    {
      key: "doc_status",
      header: "Document status",
      width: 125,
      defaultHidden: true,
      sortValue: (d) => d.status,
      render: (d) => <span className={`inv-status is-${d.status.toLowerCase()}`}>{AR_STATUS_LABEL[d.status]}</span>,
    },
    { key: "zar", header: "Total (R)", width: 130, defaultHidden: true, render: (d) => money("ZAR", Number(d.total_zar)) },
  ];

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Invoices" />
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder="Search number, customer, shipment, PO…" />}
        filters={
          <>
            <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} style={{ width: "auto" }} aria-label="Status">
              <option value="all">All statuses</option>
              <option value="open">Outstanding</option>
              <option value="DRAFT">Draft</option>
              <option value="FINAL">Final</option>
              <option value="PART_CREDITED">Part credited</option>
              <option value="CREDITED">Credited</option>
              <option value="APPLIED">Applied (deposit)</option>
            </select>
            <select value={type} onChange={(e) => setType(e.target.value)} style={{ width: "auto" }} aria-label="Type">
              <option value="all">All types</option>
              <option value="TAX_INVOICE">Tax invoices</option>
              <option value="CREDIT_NOTE">Credit notes</option>
              <option value="DEPOSIT_REQUEST">Deposit requests</option>
            </select>
            <select value={cur} onChange={(e) => setCur(e.target.value)} style={{ width: "auto" }} aria-label="Currency">
              <option value="all">All currencies</option>
              <option>ZAR</option>
              <option>USD</option>
            </select>
          </>
        }
        count={q.isLoading ? undefined : `${rows.length} document${rows.length === 1 ? "" : "s"}`}
        hint="Customer documents. Create invoices from a shipment's Invoicing tab or Due for invoicing."
        onToolsSlot={setToolsSlot}
      />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorNote error={q.error} />
      ) : rows.length === 0 ? (
        <EmptyState>No documents match.</EmptyState>
      ) : (
        <div className="panel jobs-panel">
          <DataTable tableKey="acc-invoices" columns={cols} rows={rows} rowKey={(d) => d.id} toolsPortal={toolsSlot} onRowClick={(d) => navigate(`/accounting/invoices/${d.id}`)} />
        </div>
      )}
      {mailing && <EmailFor doc={mailing} onClose={() => setMailing(null)} />}
      {attaching && <AttachmentsModal doc={attaching} onClose={() => setAttaching(null)} />}
      {paying && (
        <RecordPaymentModal
          initial={{
            customerId: paying.customer_id,
            currency: paying.currency,
            documentId: paying.id,
            amount: Number(openById.get(paying.id)?.outstanding ?? 0),
          }}
          onClose={() => setPaying(null)}
        />
      )}
      {tasking && (
        <TaskEditModal
          task={null}
          defaults={{
            job_id: tasking.job_id ?? undefined,
            client_id: tasking.customer_id,
            title: `Follow up ${tasking.doc_number ?? "draft invoice"}${tasking.job?.reference ? ` (${tasking.job.reference})` : ""}`,
          } as Partial<OpsTaskPatch>}
          onClose={() => setTasking(null)}
        />
      )}
    </>
  );
}

/* ================= Due for invoicing ================= */

const IN_TRANSIT = new Set(["Departed", "In Transit", "Clearance Started", "Arrived", "Vessel Berthed", "Vessel Working", "Vessel Complete", "Unloaded", "Destination Received", "Customs", "Detained", "Released", "On-Delivery"]);
type DueRow = ReturnType<typeof useJobs>["data"] extends (infer J)[] | undefined ? J & { hasDraft: boolean } : never;

export function DueInvoicingGrid() {
  const navigate = useNavigate();
  const jobsQ = useJobs();
  const docsQ = useArDocuments();
  const tasksQ = useOpsTasks();
  const [view, setView] = useState<"transit" | "delivered" | "all">("transit");
  const [search, setSearch] = useState("");
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [tasking, setTasking] = useState<DueRow | null>(null);
  const openTaskJobs = useMemo(
    () => new Set((tasksQ.data ?? []).filter((t) => t.status !== "done" && t.job_id).map((t) => t.job_id as string)),
    [tasksQ.data],
  );

  const { rows, counts } = useMemo(() => {
    const docs = docsQ.data ?? [];
    const invoiced = new Set(docs.filter((d) => d.doc_type === "TAX_INVOICE" && (d.status === "FINAL" || d.status === "PART_CREDITED")).map((d) => d.job_id));
    const drafts = new Set(docs.filter((d) => d.doc_type === "TAX_INVOICE" && d.status === "DRAFT").map((d) => d.job_id));
    const due = (jobsQ.data ?? []).filter((j) => j.client_id && !invoiced.has(j.id));
    const inView = (st: string, v: typeof view) =>
      v === "transit" ? IN_TRANSIT.has(st) : v === "delivered" ? st === "Delivered" : IN_TRANSIT.has(st) || st === "Delivered";
    const s = search.trim().toLowerCase();
    return {
      counts: {
        transit: due.filter((j) => inView(j.shipment_status ?? "", "transit")).length,
        delivered: due.filter((j) => inView(j.shipment_status ?? "", "delivered")).length,
        all: due.filter((j) => inView(j.shipment_status ?? "", "all")).length,
      },
      rows: due
        .filter((j) => inView(j.shipment_status ?? "", view))
        .filter((j) => !s || [j.reference, j.client?.company, j.origin, j.destination, j.po_no].filter(Boolean).some((v) => String(v).toLowerCase().includes(s)))
        .map((j) => ({ ...j, hasDraft: drafts.has(j.id) }))
        .sort((a, b) => (a.eta ?? "9999").localeCompare(b.eta ?? "9999")) as DueRow[],
    };
  }, [jobsQ.data, docsQ.data, view, search]);

  // Quoted value per shipment: its quote's lines (ZAR, as on the quote).
  const quoteIds = useMemo(() => [...new Set(rows.map((j) => j.quote_id).filter(Boolean))] as string[], [rows]);
  const quotedQ = useQuery({
    queryKey: ["due_quoted", quoteIds.join(",")],
    enabled: quoteIds.length > 0,
    queryFn: async () => {
      const out = new Map<string, { excl: number; incl: number }>();
      for (let i = 0; i < quoteIds.length; i += 150) {
        const { data } = await supabase
          .from("quote_lines")
          .select("quote_id, code, qty, sell, vat_pct")
          .in("quote_id", quoteIds.slice(i, i + 150));
        for (const l of (data ?? []) as (QuoteLine & { quote_id: string })[]) {
          const t = out.get(l.quote_id) ?? { excl: 0, incl: 0 };
          t.excl += lineNet(l);
          t.incl += lineTotalIncl(l);
          out.set(l.quote_id, t);
        }
      }
      return out;
    },
  });
  const quoted = (j: DueRow) => (j.quote_id ? quotedQ.data?.get(j.quote_id) : undefined);

  const cols: DataColumn<DueRow>[] = [
    {
      key: "actions",
      fixed: true,
      width: 130,
      header: <RowActionsHead />,
      render: (j) => (
        <RowActions
          onTask={() => setTasking(j)}
          taskOpen={openTaskJobs.has(j.id)}
          onEdit={() => navigate(`/jobs/${j.id}?tab=invoicing`)}
          editTitle={j.hasDraft ? "Continue the draft invoice" : "Create the invoice"}
          onView={() => navigate(`/jobs/${j.id}`)}
          viewTitle="Open the shipment"
        />
      ),
    },
    { key: "ref", header: "Shipment", width: 120, sortValue: (j) => j.reference, render: (j) => <span className="ref-link">{j.reference}</span> },
    { key: "customer", header: "Customer", width: 220, sortValue: (j) => j.client?.company ?? "", render: (j) => j.client?.company ?? "-" },
    { key: "mode", header: "Mode", width: 140, sortValue: (j) => j.mode, render: (j) => j.mode },
    { key: "route", header: "Route", width: 220, render: (j) => `${j.origin ?? "-"} → ${j.destination ?? "-"}` },
    {
      key: "status",
      header: "Status",
      width: 140,
      sortValue: (j) => j.shipment_status ?? "",
      render: (j) => (
        <span className={`job-status job-status-pill is-${shipmentStatusSlug(j.shipment_status)}`}>
          {j.shipment_status ? stepLabel(j.shipment_status, j.mode) : "Not set"}
        </span>
      ),
    },
    { key: "eta", header: "ETA", width: 105, sortValue: (j) => j.eta ?? "", render: (j) => (j.eta ? formatDate(j.eta) : "-") },
    { key: "po", header: "PO", width: 110, defaultHidden: true, render: (j) => j.po_no ?? "-" },
    {
      key: "quoted",
      header: "Quoted (incl. VAT)",
      label: "Quoted amount (incl. VAT)",
      width: 140,
      sortValue: (j) => quoted(j)?.incl ?? 0,
      render: (j) => {
        const q = quoted(j);
        return q ? <b>{money("ZAR", q.incl)}</b> : <span className="hint">{quotedQ.isLoading ? "…" : "-"}</span>;
      },
    },
    {
      key: "quoted_excl",
      header: "Quoted (excl. VAT)",
      label: "Quoted amount (excl. VAT)",
      width: 140,
      defaultHidden: true,
      sortValue: (j) => quoted(j)?.excl ?? 0,
      render: (j) => {
        const q = quoted(j);
        return q ? money("ZAR", q.excl) : "-";
      },
    },
    { key: "etd", header: "ETD", width: 105, defaultHidden: true, sortValue: (j) => j.etd ?? "", render: (j) => (j.etd ? formatDate(j.etd) : "-") },
    { key: "origin", header: "Origin", width: 200, defaultHidden: true, sortValue: (j) => j.origin ?? "", render: (j) => j.origin ?? "-" },
    { key: "destination", header: "Destination", width: 200, defaultHidden: true, sortValue: (j) => j.destination ?? "", render: (j) => j.destination ?? "-" },
    { key: "shipper", header: "Shipper", width: 200, defaultHidden: true, sortValue: (j) => j.supplier?.company ?? "", render: (j) => j.supplier?.company ?? "-" },
    { key: "kind", header: "Direct / Master / House", label: "Direct / Master / House", width: 120, defaultHidden: true, sortValue: (j) => j.shipment_kind ?? "", render: (j) => (j.shipment_kind ? j.shipment_kind[0].toUpperCase() + j.shipment_kind.slice(1) : "Direct") },
    { key: "carrier", header: "Carrier / Airline", width: 150, defaultHidden: true, sortValue: (j) => j.carrier_name ?? "", render: (j) => j.carrier_name ?? "-" },
    { key: "line", header: "Shipping line", width: 150, defaultHidden: true, sortValue: (j) => j.shipping_line ?? "", render: (j) => j.shipping_line ?? "-" },
    { key: "vessel", header: "Vessel / Flight", width: 170, defaultHidden: true, render: (j) => [j.vessel_name, j.voyage_no].filter(Boolean).join(" · ") || "-" },
    { key: "awb", header: "MAWB / MBL", width: 150, defaultHidden: true, sortValue: (j) => j.awb_mbl ?? "", render: (j) => j.awb_mbl ?? "-" },
    { key: "house", header: "House no.", width: 120, defaultHidden: true, render: (j) => j.house_no ?? "-" },
    { key: "container", header: "Container no.", width: 140, defaultHidden: true, sortValue: (j) => j.container_no ?? "", render: (j) => j.container_no ?? "-" },
    { key: "ctype", header: "Container type", width: 110, defaultHidden: true, render: (j) => j.container_type ?? "-" },
    { key: "seal", header: "Seal no.", width: 110, defaultHidden: true, render: (j) => j.seal_no ?? "-" },
    { key: "delivered", header: "Delivered", width: 105, defaultHidden: true, sortValue: (j) => j.pod_delivered_at ?? "", render: (j) => (j.pod_delivered_at ? formatDate(j.pod_delivered_at.slice(0, 10)) : "-") },
    {
      key: "days_delivered",
      header: "Days since delivery",
      width: 110,
      defaultHidden: true,
      sortValue: (j) => (j.pod_delivered_at ? daysPastDue(j.pod_delivered_at.slice(0, 10)) : -1),
      render: (j) => {
        if (!j.pod_delivered_at) return "-";
        const d = daysPastDue(j.pod_delivered_at.slice(0, 10));
        return <span className={d > 3 ? "st-late" : undefined}>{d}d</span>;
      },
    },
    { key: "created", header: "Created", width: 105, defaultHidden: true, sortValue: (j) => j.created_at, render: (j) => formatDate(j.created_at.slice(0, 10)) },
    { key: "cust_email", header: "Customer email", width: 200, defaultHidden: true, render: (j) => j.client?.email ?? "-" },
    { key: "remarks", header: "Ops remarks", width: 240, defaultHidden: true, render: (j) => j.ops_remarks ?? "" },
    {
      key: "invoice",
      header: "Invoice",
      width: 120,
      render: (j) => <span className={`inv-status ${j.hasDraft ? "is-draft" : ""}`}>{j.hasDraft ? "Draft started" : "Not invoiced"}</span>,
    },
  ];

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Due for invoicing" />
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder="Search shipment, customer, route…" />}
        filters={
          <select value={view} onChange={(e) => setView(e.target.value as typeof view)} style={{ width: "auto" }} aria-label="Show">
            <option value="transit">In transit ({counts.transit})</option>
            <option value="delivered">Delivered ({counts.delivered})</option>
            <option value="all">Both ({counts.all})</option>
          </select>
        }
        count={jobsQ.isLoading ? undefined : `${rows.length} shipment${rows.length === 1 ? "" : "s"}`}
        hint="Shipments on the move or delivered with no finalised tax invoice yet, earliest arrival first."
        onToolsSlot={setToolsSlot}
      />
      {jobsQ.isLoading || docsQ.isLoading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <EmptyState>Nothing waiting to be invoiced here.</EmptyState>
      ) : (
        <div className="panel jobs-panel">
          <DataTable tableKey="acc-due" columns={cols} rows={rows} rowKey={(j) => j.id} toolsPortal={toolsSlot} onRowClick={(j) => navigate(`/jobs/${j.id}?tab=invoicing`)} />
        </div>
      )}
      {tasking && (
        <TaskEditModal
          task={null}
          defaults={{ job_id: tasking.id, client_id: tasking.client_id ?? undefined, title: `Invoice ${tasking.reference}` } as Partial<OpsTaskPatch>}
          onClose={() => setTasking(null)}
        />
      )}
    </>
  );
}

/* ================= Payments received ================= */

export function PaymentsGrid() {
  const q = useReceipts();
  const [search, setSearch] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [adding, setAdding] = useState(false);
  const [allocating, setAllocating] = useState<Receipt | null>(null);
  const [tasking, setTasking] = useState<Receipt | null>(null);
  const used = (r: Receipt) => round2((r.allocations ?? []).reduce((s, a) => s + Number(a.amount), 0));
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter(
      (r) => (!onlyOpen || Number(r.amount) - used(r) > 0.004) && (!s || [r.customer?.company, r.bank_reference].filter(Boolean).some((v) => String(v).toLowerCase().includes(s))),
    );
  }, [q.data, search, onlyOpen]);

  const cols: DataColumn<Receipt>[] = [
    {
      key: "actions",
      fixed: true,
      width: 120,
      header: <RowActionsHead />,
      render: (r) => (
        <RowActions
          onTask={() => setTasking(r)}
          onPay={Number(r.amount) - used(r) > 0.004 ? () => setAllocating(r) : undefined}
          payTitle="Allocate to invoices"
        />
      ),
    },
    { key: "date", header: "Date", width: 105, sortValue: (r) => r.received_date, render: (r) => formatDate(r.received_date) },
    { key: "customer", header: "Customer", width: 230, sortValue: (r) => r.customer?.company ?? "", render: (r) => r.customer?.company },
    { key: "ref", header: "Bank reference", width: 160, render: (r) => r.bank_reference ?? "-" },
    { key: "method", header: "Method", width: 80, render: (r) => r.method ?? "-" },
    { key: "amount", header: "Amount", width: 130, sortValue: (r) => Number(r.amount), render: (r) => money(r.currency, Number(r.amount)) },
    { key: "alloc", header: "Allocated", width: 130, render: (r) => money(r.currency, used(r)) },
    {
      key: "left",
      header: "On account",
      width: 130,
      sortValue: (r) => Number(r.amount) - used(r),
      render: (r) => (Number(r.amount) - used(r) > 0.004 ? <b>{money(r.currency, round2(Number(r.amount) - used(r)))}</b> : "-"),
    },
    { key: "notes", header: "Notes", width: 200, defaultHidden: true, render: (r) => r.notes ?? "" },
  ];

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Payments received" />
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder="Search customer, reference…" />}
        filters={
          <select value={onlyOpen ? "open" : "all"} onChange={(e) => setOnlyOpen(e.target.value === "open")} style={{ width: "auto" }} aria-label="Show">
            <option value="all">All payments</option>
            <option value="open">With an amount on account</option>
          </select>
        }
        count={q.isLoading ? undefined : `${rows.length} payment${rows.length === 1 ? "" : "s"}`}
        onToolsSlot={setToolsSlot}
        primary={
          <button className="btn" onClick={() => setAdding(true)}>
            + Record payment
          </button>
        }
      />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorNote error={q.error} />
      ) : rows.length === 0 ? (
        <EmptyState>No payments recorded yet.</EmptyState>
      ) : (
        <div className="panel jobs-panel">
          <DataTable tableKey="acc-payments" columns={cols} rows={rows} rowKey={(r) => r.id} toolsPortal={toolsSlot} />
        </div>
      )}
      {adding && <RecordPaymentModal onClose={() => setAdding(false)} />}
      {allocating && <AllocateModal receipt={allocating} onClose={() => setAllocating(null)} />}
      {tasking && (
        <TaskEditModal
          task={null}
          defaults={{ client_id: tasking.customer_id, title: `Payment ${tasking.bank_reference ?? ""} ${money(tasking.currency, Number(tasking.amount))}` } as Partial<OpsTaskPatch>}
          onClose={() => setTasking(null)}
        />
      )}
    </>
  );
}

/* ================= Creditors (supplier invoices) ================= */

const KIND_TABLE = { agent: "agents", transporter: "transporters", clearing_agent: "clearing_agents", destination_agent: "destination_agents" } as const;

export function useSupplierDirectory(rows: { partner_kind: keyof typeof KIND_TABLE; partner_id: string }[]) {
  const ids = useMemo(() => {
    const m: Record<string, Set<string>> = {};
    for (const i of rows) (m[i.partner_kind] ??= new Set()).add(i.partner_id);
    return m;
  }, [rows]);
  return useQuery({
    queryKey: ["supplier_directory", Object.entries(ids).map(([k, s]) => `${k}:${[...s].sort().join(",")}`).join("|")],
    enabled: rows.length > 0,
    queryFn: async () => {
      const out: Record<string, { company: string; email: string | null; contact: string | null }> = {};
      await Promise.all(
        Object.entries(ids).map(async ([k, s]) => {
          const { data } = await supabase.from(KIND_TABLE[k as keyof typeof KIND_TABLE]).select("id, company, email, contact").in("id", [...s]);
          for (const r of (data ?? []) as { id: string; company: string; email: string | null; contact: string | null }[])
            out[`${k}:${r.id}`] = { company: r.company, email: r.email, contact: r.contact };
        }),
      );
      return out;
    },
  });
}

/** Email a supplier (creditor) about an invoice or to ask for one. */
export function SupplierMailModal({
  to: initialTo,
  supplier,
  jobId,
  jobRef,
  invoiceNo,
  onClose,
}: {
  to: string;
  supplier: string;
  jobId: string | null;
  jobRef: string | null;
  /** Set: about this invoice. Unset: asking for the invoice. */
  invoiceNo?: string | null;
  onClose: () => void;
}) {
  const { toast, error } = useToast();
  const [to, setTo] = useState(initialTo);
  const [subject, setSubject] = useState(
    invoiceNo ? `Your invoice ${invoiceNo}${jobRef ? `, shipment ${jobRef}` : ""}` : `Invoice request: shipment ${jobRef ?? ""}`,
  );
  const [body, setBody] = useState(
    invoiceNo
      ? `Dear ${supplier},\n\nRegarding your invoice ${invoiceNo}${jobRef ? ` for shipment ${jobRef}` : ""}:\n\n\n\nKind regards,\nExPac Forwarding Accounts`
      : `Dear ${supplier},\n\nPlease send us your invoice for shipment ${jobRef ?? ""}. You can submit it on the ExPac Supplier Portal under Invoices (or reply to this email with the PDF).\n\nKind regards,\nExPac Forwarding Accounts`,
  );
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      wide
      title={invoiceNo ? `Email ${supplier} about ${invoiceNo}` : `Ask ${supplier} for their invoice`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={async () => {
              const list = to.split(/[,;\s]+/).filter(Boolean);
              if (!list.length) return error("Add the supplier's email address");
              setBusy(true);
              try {
                await sendMail({
                  jobId: jobId ?? undefined,
                  to: list,
                  bcc: SUPPORT_BCC,
                  subject,
                  text: body,
                  html: `<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;white-space:pre-line">${body
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")}</div>`,
                });
                toast(`Sent to ${list.join(", ")}`);
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not send");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Sending…" : "Send"}
          </button>
        </>
      }
    >
      <div className="field">
        <label>To</label>
        <input value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <div className="field">
        <label>Subject</label>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="field">
        <label>Message</label>
        <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
    </Modal>
  );
}

function MarkPaidModal({ inv, onClose }: { inv: CreditorInvoice; onClose: () => void }) {
  const act = useStaffInvoiceAction();
  const { toast, error } = useToast();
  const [amount, setAmount] = useState(String(inv.total));
  const [date, setDate] = useState<string | null>(today());
  const [ref, setRef] = useState("");
  const [zar, setZar] = useState("");
  return (
    <Modal
      title={`Pay ${inv.invoice_no}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={act.isPending || !(Number(amount) > 0) || !date}
            onClick={async () => {
              try {
                await act.mutateAsync({ id: inv.id, action: "paid", amount: Number(amount), paidAt: date as string, ref });
                // ZAR that left the bank (0267): USD bought from the bank on the day.
                if (inv.currency !== "ZAR" && Number(zar) > 0)
                  await supabase
                    .from("partner_invoices")
                    .update({ paid_amount_zar: Number(zar), paid_fx_rate: Number((Number(zar) / Number(amount)).toFixed(6)) })
                    .eq("id", inv.id);
                toast(`${inv.invoice_no} marked paid`);
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not save");
              }
            }}
          >
            Mark paid
          </button>
        </>
      }
    >
      <div className="pb-grid">
        <div className="field">
          <label>Amount paid ({currencySymbol(inv.currency)})</label>
          <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>Date paid</label>
          <DateInput value={date} onChange={(v) => setDate(v || null)} />
        </div>
        <div className="field">
          <label>Payment reference</label>
          <input value={ref} onChange={(e) => setRef(e.target.value)} />
        </div>
        <ZarField label="Paid from the Rand account (R)" currency={inv.currency} amount={Number(amount) || 0} date={date} value={zar} onChange={setZar} />
      </div>
      <p className="hint">The supplier sees it as paid on the Supplier Portal.</p>
    </Modal>
  );
}

export function CreditorsGrid() {
  const navigate = useNavigate();
  const q = useCreditorInvoices();
  const dirQ = useSupplierDirectory(q.data ?? []);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("open");
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [mailing, setMailing] = useState<CreditorInvoice | null>(null);
  const [tasking, setTasking] = useState<CreditorInvoice | null>(null);
  const [paying, setPaying] = useState<CreditorInvoice | null>(null);
  const [uploadingInv, setUploadingInv] = useState(false);
  const outstanding = (i: CreditorInvoice) => Number(i.total) - (i.status === "paid" ? Number(i.paid_amount ?? i.total) : 0);
  const name = (i: CreditorInvoice) => dirQ.data?.[`${i.partner_kind}:${i.partner_id}`]?.company ?? PARTNER_LABEL[i.partner_kind];
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return (q.data ?? []).filter((i) => {
      if (status === "open" && outstanding(i) <= 0.004) return false;
      if (status !== "open" && status !== "all" && i.status !== status) return false;
      return !s || [i.invoice_no, i.job?.reference, name(i)].filter(Boolean).some((v) => String(v).toLowerCase().includes(s));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, dirQ.data, search, status]);

  const cols: DataColumn<CreditorInvoice>[] = [
    {
      key: "actions",
      fixed: true,
      width: 160,
      header: <RowActionsHead />,
      render: (i) => (
        <RowActions
          onMail={() => setMailing(i)}
          mailTitle="Email the supplier about this invoice"
          onTask={() => setTasking(i)}
          onPay={i.status !== "paid" ? () => setPaying(i) : undefined}
          payTitle="Mark paid"
          onView={() => navigate(`/jobs/${i.job_id}?tab=invoicing`)}
          viewTitle="Open the shipment's invoicing"
        />
      ),
    },
    { key: "supplier", header: "Supplier", width: 220, sortValue: (i) => name(i), render: (i) => <b>{name(i)}</b> },
    { key: "kind", header: "Type", width: 140, sortValue: (i) => i.partner_kind, render: (i) => PARTNER_LABEL[i.partner_kind] },
    { key: "inv", header: "Invoice", width: 130, sortValue: (i) => i.invoice_no, render: (i) => i.invoice_no },
    { key: "job", header: "Shipment", width: 120, sortValue: (i) => i.job?.reference ?? "", render: (i) => (i.job?.reference ? <span className="ref-link">{i.job.reference}</span> : "-") },
    { key: "date", header: "Date", width: 105, sortValue: (i) => i.invoice_date, render: (i) => formatDate(i.invoice_date) },
    { key: "due", header: "Due", width: 105, sortValue: (i) => i.due_date ?? "", render: (i) => (i.due_date ? formatDate(i.due_date) : "-") },
    { key: "overdue", header: "Overdue", width: 85, sortValue: (i) => daysPastDue(i.due_date), render: (i) => <Overdue due={i.due_date} open={i.status !== "paid"} /> },
    { key: "total", header: "Total", width: 130, sortValue: (i) => Number(i.total), render: (i) => money(i.currency, Number(i.total)) },
    { key: "open", header: "Outstanding", width: 130, sortValue: (i) => outstanding(i), render: (i) => (outstanding(i) > 0 ? <b>{money(i.currency, outstanding(i))}</b> : "-") },
    { key: "status", header: "Status", width: 110, sortValue: (i) => i.status, render: (i) => <span className={`pi-status is-${i.status}`}>{INVOICE_STATUS_LABEL[i.status]}</span> },
  ];

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Creditors (supplier invoices)" />
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder="Search supplier, invoice, shipment…" />}
        filters={
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: "auto" }} aria-label="Status">
            <option value="open">Outstanding</option>
            <option value="all">All</option>
            <option value="submitted">Submitted</option>
            <option value="approved">Approved</option>
            <option value="queried">Queried</option>
            <option value="paid">Paid</option>
          </select>
        }
        count={q.isLoading ? undefined : `${rows.length} invoice${rows.length === 1 ? "" : "s"}`}
        hint="Invoices suppliers submitted on the Supplier Portal. Approve or query them on the supplier's record › Invoices."
        primary={
          <button className="btn" onClick={() => setUploadingInv(true)}>
            + Upload supplier invoice
          </button>
        }
        onToolsSlot={setToolsSlot}
      />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorNote error={q.error} />
      ) : rows.length === 0 ? (
        <EmptyState>Nothing outstanding to suppliers.</EmptyState>
      ) : (
        <div className="panel jobs-panel">
          <DataTable tableKey="acc-creditors" columns={cols} rows={rows} rowKey={(i) => i.id} toolsPortal={toolsSlot} />
        </div>
      )}
      {mailing && (
        <SupplierMailModal
          to={dirQ.data?.[`${mailing.partner_kind}:${mailing.partner_id}`]?.email ?? ""}
          supplier={name(mailing)}
          jobId={mailing.job_id}
          jobRef={mailing.job?.reference ?? null}
          invoiceNo={mailing.invoice_no}
          onClose={() => setMailing(null)}
        />
      )}
      {paying && <MarkPaidModal inv={paying} onClose={() => setPaying(null)} />}
      {uploadingInv && <UploadSupplierInvoice onClose={() => setUploadingInv(false)} />}
      {tasking && (
        <TaskEditModal
          task={null}
          defaults={
            {
              job_id: tasking.job_id,
              ...(tasking.partner_kind === "agent" ? { agent_id: tasking.partner_id } : {}),
              ...(tasking.partner_kind === "transporter" ? { transporter_id: tasking.partner_id } : {}),
              ...(tasking.partner_kind === "clearing_agent" ? { clearing_agent_id: tasking.partner_id } : {}),
              title: `Supplier invoice ${tasking.invoice_no} (${name(tasking)})`,
            } as Partial<OpsTaskPatch>
          }
          onClose={() => setTasking(null)}
        />
      )}
    </>
  );
}
