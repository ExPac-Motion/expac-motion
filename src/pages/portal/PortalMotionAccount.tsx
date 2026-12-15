// Customer portal › Invoices: the customer's account from Motion (0261):
// its finalised tax invoices, credit notes and open deposit requests with
// PDFs and what is still outstanding, and the statement per currency with
// ageing. Shows nothing until Motion has issued the customer a document.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import DataTable, { type DataColumn } from "../../components/DataTable";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { AR_TYPE_LABEL, documentPdfUrl, money, usePortalArDocuments, type ArDocument } from "../../lib/arDocuments";
import { useMyJobs } from "../../lib/hooks";
import { daysPastDue, PAYMENT_STATUS_LABEL, useCustomerStatement, type OpenItem } from "../../lib/arLedger";
import StatementView from "../accounting/StatementView";
import { downloadStatementPdf, statementPrintPath } from "../../lib/statementPdf";
import { usePortalMe } from "../../lib/portal";

/** The invoices grid's Table settings render into the page header
 *  (toolsPortal), like the portal Shipments grid. */
export default function PortalMotionAccount({ toolsPortal }: { toolsPortal?: HTMLElement | null }) {
  const { error } = useToast();
  const docsQ = usePortalArDocuments();
  // Shipment numbers from the customer's own shipments (client_jobs): a
  // portal login can't read the jobs table, so an embedded jobs(reference)
  // came back empty.
  const jobsQ = useMyJobs();
  const refById = useMemo(() => new Map((jobsQ.data ?? []).map((j) => [j.id, j.reference])), [jobsQ.data]);
  // The shipment's shipper / exporter, as on the shipment page.
  const shipperById = useMemo(
    () => new Map((jobsQ.data ?? []).map((j) => [j.id, j.supplier_company])),
    [jobsQ.data],
  );
  const openQ = useQuery({
    queryKey: ["portal_open_items"],
    retry: false,
    queryFn: async () => {
      const { data } = await supabase.from("ar_open_items").select("*");
      return (data ?? []) as OpenItem[];
    },
  });
  const docs = useMemo(() => docsQ.data ?? [], [docsQ.data]);
  const currencies = useMemo(() => [...new Set(docs.map((d) => d.currency))].sort(), [docs]);
  const [tab, setTab] = useState<"documents" | "statement">("documents");
  const [cur, setCur] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const meQ = usePortalMe();
  const currency = cur || currencies[0] || "ZAR";
  const customerId = docs[0]?.customer_id;
  const st = useCustomerStatement(tab === "statement" ? customerId : undefined, currency);
  const openById = new Map((openQ.data ?? []).map((o) => [o.id, o]));

  if (docsQ.isLoading) return null;
  if (docsQ.error || docs.length === 0) return null;

  const shipperOf = (d: ArDocument) => (d.job_id && shipperById.get(d.job_id)) || "";
  const refOf = (d: ArDocument) => (d.job_id && refById.get(d.job_id)) || "";
  const paidOf = (o: OpenItem | undefined) =>
    o ? Number(o.paid) + Number(o.credited) + Number(o.deposit_applied) : 0;
  const columns: DataColumn<ArDocument>[] = [
    { key: "number", header: "Number", width: 130, sortValue: (d) => d.doc_number ?? "", render: (d) => <b>{d.doc_number}</b> },
    { key: "type", header: "Type", width: 120, sortValue: (d) => AR_TYPE_LABEL[d.doc_type], render: (d) => AR_TYPE_LABEL[d.doc_type] },
    { key: "shipper", header: "Shipper", width: 240, sortValue: shipperOf, render: (d) => shipperOf(d) || "-" },
    {
      key: "shipment",
      header: "Shipment",
      width: 120,
      sortValue: refOf,
      render: (d) => (refOf(d) ? <Link to={`/portal/shipments/${d.job_id}`}>{refOf(d)}</Link> : "-"),
    },
    {
      key: "custref",
      header: "Your reference",
      width: 160,
      defaultHidden: true,
      sortValue: (d) => d.customer_reference ?? "",
      render: (d) => d.customer_reference || "-",
    },
    { key: "date", header: "Date", width: 105, sortValue: (d) => d.issue_date, render: (d) => formatDate(d.issue_date) },
    { key: "due", header: "Due", width: 105, sortValue: (d) => d.due_date ?? "", render: (d) => (d.due_date ? formatDate(d.due_date) : "-") },
    { key: "currency", header: "Currency", width: 85, defaultHidden: true, sortValue: (d) => d.currency, render: (d) => d.currency },
    {
      key: "total",
      header: "Total",
      width: 130,
      sortValue: (d) => Number(d.total),
      render: (d) => money(d.currency, Number(d.total)),
    },
    {
      key: "paid",
      header: "Paid / credited",
      width: 130,
      defaultHidden: true,
      sortValue: (d) => paidOf(openById.get(d.id)),
      render: (d) => (openById.get(d.id) ? money(d.currency, paidOf(openById.get(d.id))) : "-"),
    },
    {
      key: "outstanding",
      header: "Outstanding",
      width: 130,
      sortValue: (d) => Number(openById.get(d.id)?.outstanding ?? 0),
      render: (d) => {
        const o = openById.get(d.id);
        return o ? <b>{money(d.currency, Number(o.outstanding))}</b> : "-";
      },
    },
    {
      key: "status",
      header: "Status",
      width: 110,
      sortValue: (d) => openById.get(d.id)?.payment_status ?? "",
      render: (d) => {
        const o = openById.get(d.id);
        return o ? (
          <span className={`inv-status pay-${o.payment_status.toLowerCase()}`}>{PAYMENT_STATUS_LABEL[o.payment_status]}</span>
        ) : (
          "-"
        );
      },
    },
    {
      key: "overdue",
      header: "Days overdue",
      width: 110,
      defaultHidden: true,
      sortValue: (d) => {
        const o = openById.get(d.id);
        return o && Number(o.outstanding) > 0 ? daysPastDue(o.due_date) : 0;
      },
      render: (d) => {
        const o = openById.get(d.id);
        const n = o && Number(o.outstanding) > 0 ? daysPastDue(o.due_date) : 0;
        return n > 0 ? <span className="st-late">{n}</span> : "-";
      },
    },
    {
      key: "pdf",
      header: "PDF",
      label: "PDF",
      width: 80,
      render: (d) => (
        <button type="button" className="btn small outline" onClick={() => void pdf(d)}>
          PDF
        </button>
      ),
    },
  ];

  async function pdf(d: ArDocument) {
    if (!d.pdf_path) return error("The PDF isn't ready yet; ask ExPac to send it.");
    try {
      window.open(await documentPdfUrl(d.pdf_path), "_blank", "noopener");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the PDF");
    }
  }

  return (
    <div className="panel">
      <div className="inv-filters">
        <div className="rs-tabs" style={{ margin: 0 }}>
          <button type="button" className={`rs-tab${tab === "documents" ? " on" : ""}`} onClick={() => setTab("documents")}>
            Invoices
          </button>
          <button type="button" className={`rs-tab${tab === "statement" ? " on" : ""}`} onClick={() => setTab("statement")}>
            Statement
          </button>
        </div>
        {tab === "statement" && currencies.length > 1 && (
          <div className="rs-tabs" style={{ margin: 0 }}>
            {currencies.map((c) => (
              <button key={c} type="button" className={`rs-tab${currency === c ? " on" : ""}`} onClick={() => setCur(c)}>
                {c}
              </button>
            ))}
          </div>
        )}
        {tab === "statement" && customerId && (
          <div style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
            <Link className="btn outline small" to={statementPrintPath(customerId, currency, true)}>
              View statement
            </Link>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await downloadStatementPdf(customerId, currency, meQ.data?.company || "Statement of account", true);
                } catch (e) {
                  error(e instanceof Error ? e.message : "Could not make the PDF");
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Building PDF…" : "Download PDF"}
            </button>
          </div>
        )}
      </div>
      {tab === "documents" ? (
        <DataTable
          tableKey="portal-motion-invoices"
          className="table--compact"
          toolsPortal={toolsPortal}
          columns={columns}
          rows={docs}
          rowKey={(d) => d.id}
        />
      ) : st.isLoading ? (
        <Loading />
      ) : st.error ? (
        <ErrorNote error={st.error} />
      ) : st.data ? (
        <StatementView statement={st.data} currency={currency} />
      ) : (
        <EmptyState>No statement yet.</EmptyState>
      )}
    </div>
  );
}
