// Accounting › Due for invoicing (default page): shipments that are on the
// move (departed, in transit, arriving, in clearance, on delivery) or
// delivered and have no finalised tax invoice yet, so nothing is missed.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState, ErrorNote, Loading, PageHeader } from "../../components/common";
import { formatDate } from "../../lib/format";
import { useJobs } from "../../lib/hooks";
import { useArDocuments } from "../../lib/arDocuments";

/** Shipment statuses from departure up to (not incl.) delivery. */
const IN_TRANSIT = new Set([
  "Departed",
  "In Transit",
  "Clearance Started",
  "Arrived",
  "Unloaded",
  "Customs",
  "Detained",
  "Released",
  "On-Delivery",
]);

type View = "transit" | "delivered" | "all";

export default function DueInvoicingPage() {
  const jobsQ = useJobs();
  const docsQ = useArDocuments();
  const [view, setView] = useState<View>("transit");
  const [search, setSearch] = useState("");

  const { rows, counts } = useMemo(() => {
    const docs = docsQ.data ?? [];
    const invoiced = new Set(
      docs
        .filter((d) => d.doc_type === "TAX_INVOICE" && (d.status === "FINAL" || d.status === "PART_CREDITED"))
        .map((d) => d.job_id),
    );
    const drafts = new Set(docs.filter((d) => d.doc_type === "TAX_INVOICE" && d.status === "DRAFT").map((d) => d.job_id));
    const due = (jobsQ.data ?? []).filter((j) => j.client_id && !invoiced.has(j.id));
    const inView = (j: (typeof due)[number], v: View) => {
      const st = j.shipment_status ?? "";
      if (v === "transit") return IN_TRANSIT.has(st);
      if (v === "delivered") return st === "Delivered";
      return IN_TRANSIT.has(st) || st === "Delivered";
    };
    const s = search.trim().toLowerCase();
    return {
      counts: {
        transit: due.filter((j) => inView(j, "transit")).length,
        delivered: due.filter((j) => inView(j, "delivered")).length,
        all: due.filter((j) => inView(j, "all")).length,
      },
      rows: due
        .filter((j) => inView(j, view))
        .filter(
          (j) =>
            !s ||
            [j.reference, j.client?.company, j.origin, j.destination, j.po_no]
              .filter(Boolean)
              .some((v) => String(v).toLowerCase().includes(s)),
        )
        .map((j) => ({ ...j, hasDraft: drafts.has(j.id) }))
        .sort((a, b) => (a.eta ?? "9999").localeCompare(b.eta ?? "9999")),
    };
  }, [jobsQ.data, docsQ.data, view, search]);

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Due for invoicing" />
      {jobsQ.isLoading || docsQ.isLoading ? (
        <Loading />
      ) : docsQ.error ? (
        <div className="panel">
          <ErrorNote error={docsQ.error} />
          <p className="hint">Invoicing needs migration 0259 in Supabase.</p>
        </div>
      ) : (
        <div className="panel">
          <div className="inv-filters">
            <div className="rs-tabs" role="tablist" style={{ margin: 0 }}>
              {(
                [
                  ["transit", "In transit"],
                  ["delivered", "Delivered"],
                  ["all", "Both"],
                ] as [View, string][]
              ).map(([k, label]) => (
                <button key={k} type="button" className={`rs-tab${view === k ? " on" : ""}`} onClick={() => setView(k)}>
                  {label}
                  <span className="rs-tab-n">{counts[k]}</span>
                </button>
              ))}
            </div>
            <input placeholder="Search shipment, customer, route…" value={search} onChange={(e) => setSearch(e.target.value)} />
            <span className="hint">Shipments with no finalised tax invoice yet, earliest arrival first.</span>
          </div>
          {rows.length === 0 ? (
            <EmptyState>Nothing waiting to be invoiced here.</EmptyState>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table className="charge-table inv-list">
                <thead>
                  <tr>
                    <th>Shipment</th>
                    <th>Customer</th>
                    <th>Mode</th>
                    <th>Route</th>
                    <th>Status</th>
                    <th>ETA</th>
                    <th>Invoice</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((j) => (
                    <tr key={j.id}>
                      <td>
                        <Link to={`/jobs/${j.id}`}>
                          <b>{j.reference}</b>
                        </Link>
                      </td>
                      <td>{j.client?.company ?? "-"}</td>
                      <td>{j.mode}</td>
                      <td>
                        {j.origin ?? "-"} → {j.destination ?? "-"}
                      </td>
                      <td>{j.shipment_status}</td>
                      <td>{j.eta ? formatDate(j.eta) : "-"}</td>
                      <td>
                        <span className={`inv-status ${j.hasDraft ? "is-draft" : ""}`}>{j.hasDraft ? "Draft started" : "Not invoiced"}</span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <Link className="btn small" to={`/jobs/${j.id}?tab=invoicing`}>
                          Invoice
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
