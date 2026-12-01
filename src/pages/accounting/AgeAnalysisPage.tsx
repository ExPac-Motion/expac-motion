// Accounting › Age analysis: debtors (customers) and creditors (suppliers)
// per currency, as at today: Current / 1-30 / 31-60 / 61-90 / 90+ days past
// due, totals, export to CSV and print. Customers age from the invoice due
// date; supplier invoices from their due date (else invoice date).
import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import DataTable, { type DataColumn } from "../../components/DataTable";
import { EmptyState, Loading, PageHeader, PageTools, RowActions, RowActionsHead, SearchInput } from "../../components/common";
import { formatDate } from "../../lib/format";
import { useClients } from "../../lib/hooks";
import { PARTNER_LABEL } from "../../lib/tariff";
import { money } from "../../lib/arDocuments";
import { AGE_BUCKETS, ageBucket, daysPastDue, useCreditorInvoices, useOpenItems } from "../../lib/arLedger";
import { useSupplierDirectory } from "./AccountingGrids";

interface AgeRow {
  key: string;
  name: string;
  sub: string;
  link: string;
  b: number[];
  total: number;
  count: number;
  oldest: string | null;
}

const fmt = (cur: string, v: number) => (v ? money(cur, v) : "–");

function toCsv(rows: AgeRow[], cur: string, kind: string) {
  const head = [kind, "Type", ...AGE_BUCKETS, "Total", "Documents"].join(",");
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const lines = rows.map((r) => [esc(r.name), esc(r.sub), ...r.b.map((v) => v.toFixed(2)), r.total.toFixed(2), r.count].join(","));
  const tot = [0, 1, 2, 3, 4].map((i) => rows.reduce((s, r) => s + r.b[i], 0));
  lines.push(["Total", "", ...tot.map((v) => v.toFixed(2)), tot.reduce((s, v) => s + v, 0).toFixed(2), ""].join(","));
  const blob = new Blob([`${head}\n${lines.join("\n")}\n`], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${kind.toLowerCase()}-age-analysis-${cur}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function AgeAnalysisPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "creditors" ? "creditors" : "debtors";
  const [cur, setCur] = useState("ZAR");
  const [search, setSearch] = useState("");
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const openQ = useOpenItems();
  const clientsQ = useClients();
  const credQ = useCreditorInvoices();
  const dirQ = useSupplierDirectory(credQ.data ?? []);

  const rows = useMemo<AgeRow[]>(() => {
    const m = new Map<string, AgeRow>();
    if (tab === "debtors") {
      const names = new Map((clientsQ.data ?? []).map((c) => [c.id, c.company]));
      for (const o of openQ.data ?? []) {
        const v = Number(o.outstanding);
        if (o.currency !== cur || v <= 0.004) continue;
        const r = m.get(o.customer_id) ?? {
          key: o.customer_id,
          name: names.get(o.customer_id) ?? "Customer",
          sub: "Customer",
          link: `/accounting/statements?customer=${o.customer_id}&cur=${cur}`,
          b: [0, 0, 0, 0, 0],
          total: 0,
          count: 0,
          oldest: null,
        };
        r.b[ageBucket(daysPastDue(o.due_date))] += v;
        r.total += v;
        r.count += 1;
        if (o.due_date && (!r.oldest || o.due_date < r.oldest)) r.oldest = o.due_date;
        m.set(o.customer_id, r);
      }
    } else {
      for (const i of credQ.data ?? []) {
        const v = Number(i.total) - (i.status === "paid" ? Number(i.paid_amount ?? i.total) : 0);
        if (i.currency !== cur || v <= 0.004) continue;
        const k = `${i.partner_kind}:${i.partner_id}`;
        const due = i.due_date ?? i.invoice_date;
        const r = m.get(k) ?? {
          key: k,
          name: dirQ.data?.[k]?.company ?? PARTNER_LABEL[i.partner_kind],
          sub: PARTNER_LABEL[i.partner_kind],
          link: `/${i.partner_kind === "agent" ? "agents" : i.partner_kind === "transporter" ? "transporters" : i.partner_kind === "clearing_agent" ? "clearing-agents" : "destination-agents"}/${i.partner_id}?tab=invoices`,
          b: [0, 0, 0, 0, 0],
          total: 0,
          count: 0,
          oldest: null,
        };
        r.b[ageBucket(daysPastDue(due))] += v;
        r.total += v;
        r.count += 1;
        if (due && (!r.oldest || due < r.oldest)) r.oldest = due;
        m.set(k, r);
      }
    }
    const s = search.trim().toLowerCase();
    return [...m.values()]
      .filter((r) => !s || r.name.toLowerCase().includes(s))
      .map((r) => ({ ...r, b: r.b.map((v) => Math.round(v * 100) / 100), total: Math.round(r.total * 100) / 100 }))
      .sort((a, b) => b.b.slice(1).reduce((x, y) => x + y, 0) - a.b.slice(1).reduce((x, y) => x + y, 0) || b.total - a.total);
  }, [tab, cur, search, openQ.data, clientsQ.data, credQ.data, dirQ.data]);

  const totals = [0, 1, 2, 3, 4].map((i) => rows.reduce((s, r) => s + r.b[i], 0));
  const grand = totals.reduce((s, v) => s + v, 0);
  const label = tab === "debtors" ? "Customer" : "Supplier";

  const cols: DataColumn<AgeRow>[] = [
    {
      key: "actions",
      fixed: true,
      width: 90,
      header: <RowActionsHead />,
      render: (r) => <RowActions onView={() => navigate(r.link)} viewTitle={tab === "debtors" ? "Statement" : "Supplier invoices"} />,
    },
    { key: "name", header: label, width: 240, sortValue: (r) => r.name, render: (r) => <b>{r.name}</b> },
    ...(tab === "creditors" ? [{ key: "sub", header: "Type", width: 140, render: (r: AgeRow) => r.sub } as DataColumn<AgeRow>] : []),
    ...AGE_BUCKETS.map(
      (b, i) =>
        ({
          key: `b${i}`,
          header: b,
          width: 120,
          sortValue: (r: AgeRow) => r.b[i],
          render: (r: AgeRow) => <span className={i > 0 && r.b[i] ? "st-late" : undefined}>{fmt(cur, r.b[i])}</span>,
        }) as DataColumn<AgeRow>,
    ),
    { key: "total", header: "Total", width: 130, sortValue: (r) => r.total, render: (r) => <b>{money(cur, r.total)}</b> },
    { key: "count", header: "Docs", width: 70, sortValue: (r) => r.count, render: (r) => r.count },
    { key: "oldest", header: "Oldest due", width: 110, defaultHidden: true, render: (r) => (r.oldest ? formatDate(r.oldest) : "-") },
  ];

  const loading = tab === "debtors" ? openQ.isLoading : credQ.isLoading;
  return (
    <>
      <PageHeader eyebrow="Accounting" title={`Age analysis: ${tab === "debtors" ? "debtors" : "creditors"}`} />
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder={`Search ${label.toLowerCase()}…`} />}
        filters={
          <>
            <select value={tab} onChange={(e) => setParams(e.target.value === "creditors" ? { tab: "creditors" } : {}, { replace: true })} style={{ width: "auto" }} aria-label="Report">
              <option value="debtors">Debtors (customers)</option>
              <option value="creditors">Creditors (suppliers)</option>
            </select>
            <select value={cur} onChange={(e) => setCur(e.target.value)} style={{ width: "auto" }} aria-label="Currency">
              <option>ZAR</option>
              <option>USD</option>
              <option>EUR</option>
            </select>
          </>
        }
        count={loading ? undefined : `${rows.length} ${label.toLowerCase()}${rows.length === 1 ? "" : "s"} · as at ${formatDate(new Date().toISOString().slice(0, 10))}`}
        onToolsSlot={setToolsSlot}
        primary={
          <>
            <button className="btn outline" onClick={() => toCsv(rows, cur, tab === "debtors" ? "Debtors" : "Creditors")} disabled={!rows.length}>
              Export CSV
            </button>
            <button className="btn outline" onClick={() => window.print()}>
              Print
            </button>
          </>
        }
      />
      {loading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <EmptyState>Nothing outstanding in {cur}.</EmptyState>
      ) : (
        <>
          <div className="aa-totals">
            {AGE_BUCKETS.map((b, i) => (
              <div key={b} className={i > 0 && totals[i] ? "late" : undefined}>
                <span>{b}</span>
                <b>{fmt(cur, totals[i])}</b>
                <small>{grand ? `${Math.round((totals[i] / grand) * 100)}%` : ""}</small>
              </div>
            ))}
            <div className="grand">
              <span>Total {tab === "debtors" ? "owed to ExPac" : "owed by ExPac"}</span>
              <b>{money(cur, grand)}</b>
            </div>
          </div>
          <div className="panel jobs-panel">
            <DataTable tableKey={`acc-age-${tab}`} columns={cols} rows={rows} rowKey={(r) => r.key} toolsPortal={toolsSlot} onRowClick={(r) => navigate(r.link)} />
          </div>
        </>
      )}
    </>
  );
}
