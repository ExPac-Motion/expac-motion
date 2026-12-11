// Customer portal › Invoices: the customer's account from Motion (0261):
// its finalised tax invoices, credit notes and open deposit requests with
// PDFs and what is still outstanding, and the statement per currency with
// ageing. Shows nothing until Motion has issued the customer a document.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { AR_TYPE_LABEL, documentPdfUrl, money, usePortalArDocuments, type ArDocument } from "../../lib/arDocuments";
import { useMyJobs } from "../../lib/hooks";
import { PAYMENT_STATUS_LABEL, useCustomerStatement, type OpenItem } from "../../lib/arLedger";
import StatementView from "../accounting/StatementView";

export default function PortalMotionAccount() {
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
  const currency = cur || currencies[0] || "ZAR";
  const customerId = docs[0]?.customer_id;
  const st = useCustomerStatement(tab === "statement" ? customerId : undefined, currency);
  const openById = new Map((openQ.data ?? []).map((o) => [o.id, o]));

  if (docsQ.isLoading) return null;
  if (docsQ.error || docs.length === 0) return null;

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
      </div>
      {tab === "documents" ? (
        <table className="charge-table inv-list">
          <thead>
            <tr>
              <th>Number</th>
              <th>Type</th>
              <th>Shipper</th>
              <th>Shipment</th>
              <th>Date</th>
              <th>Due</th>
              <th>Total</th>
              <th>Outstanding</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {docs.map((d) => {
              const o = openById.get(d.id);
              return (
                <tr key={d.id}>
                  <td>
                    <b>{d.doc_number}</b>
                  </td>
                  <td>{AR_TYPE_LABEL[d.doc_type]}</td>
                  <td>{(d.job_id && shipperById.get(d.job_id)) || "-"}</td>
                  <td>
                    {d.job_id && refById.get(d.job_id) ? (
                      <Link to={`/portal/shipments/${d.job_id}`}>{refById.get(d.job_id)}</Link>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td>{formatDate(d.issue_date)}</td>
                  <td>{d.due_date ? formatDate(d.due_date) : "-"}</td>
                  <td>{money(d.currency, Number(d.total))}</td>
                  <td>
                    {o ? (
                      <>
                        {money(d.currency, Number(o.outstanding))} <span className="hint">{PAYMENT_STATUS_LABEL[o.payment_status]}</span>
                      </>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button type="button" className="btn small outline" onClick={() => void pdf(d)}>
                      PDF
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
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
