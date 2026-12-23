// Accounting › Dashboard: where the money stands. Debtors and creditors
// outstanding and overdue, invoiced and received this month, what's waiting
// to be invoiced, ageing at a glance, top debtors and the latest activity.
import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loading, PageHeader } from "../../components/common";
import { formatDate } from "../../lib/format";
import { useJobs } from "../../lib/hooks";
import { AR_TYPE_LABEL, money, useArDocuments } from "../../lib/arDocuments";
import { AGE_BUCKETS, ageBucket, daysPastDue, useCreditorInvoices, useOpenItems, useReceipts } from "../../lib/arLedger";
import { shouldHave, useBankAccounts, useBankMovements } from "../../lib/banking";
import { useQuery } from "@tanstack/react-query";
import { zarRate } from "./ZarField";

const IN_TRANSIT = new Set(["Departed", "In Transit", "Clearance Started", "Arrived", "Vessel Berthed", "Vessel Working", "Vessel Complete", "Unloaded", "Destination Received", "Customs", "Detained", "Released", "On-Delivery"]);
const thisMonth = () => new Date().toISOString().slice(0, 7);
type ByCur = Record<string, number>;
const add = (m: ByCur, c: string, v: number) => ((m[c] = (m[c] ?? 0) + v), m);
/** One ZAR (house currency) figure; the billing currencies on hover. */
const houseTile = (zar: number, m: ByCur) => {
  const parts = Object.entries(m).filter(([, v]) => Math.abs(v) > 0.004);
  if (!parts.length) return <span>Nil</span>;
  return (
    <span title={parts.map(([c, v]) => money(c, v)).join(" + ")}>{money("ZAR", zar)}</span>
  );
};
const show = (m: ByCur) =>
  Object.entries(m)
    .filter(([, v]) => Math.abs(v) > 0.004)
    .sort(([a], [b]) => (a === "ZAR" ? -1 : b === "ZAR" ? 1 : a.localeCompare(b)))
    .map(([c, v]) => <div key={c}>{money(c, v)}</div>);

function AgeBar({ buckets, cur }: { buckets: number[]; cur: string }) {
  const total = buckets.reduce((s, v) => s + v, 0);
  return (
    <div className="ad-age">
      <div className="ad-age-bar">
        {buckets.map((v, i) =>
          v > 0 ? <span key={i} className={`b${i}`} style={{ width: `${(v / total) * 100}%` }} title={`${AGE_BUCKETS[i]}: ${money(cur, v)}`} /> : null,
        )}
      </div>
      <ul>
        {AGE_BUCKETS.map((b, i) => (
          <li key={b} className={buckets[i] ? undefined : "zero"}>
            <i className={`b${i}`} />
            <span>{b}</span>
            <b>{buckets[i] ? money(cur, buckets[i]) : "–"}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AccountingDashboard() {
  const navigate = useNavigate();
  const openQ = useOpenItems();
  const docsQ = useArDocuments();
  const recQ = useReceipts();
  const docRate = useMemo(() => new Map((docsQ.data ?? []).map((x) => [x.id, Number(x.exchange_rate) || 1])), [docsQ.data]);
  const ratesQ = useQuery({
    queryKey: ["age_rates_today"],
    queryFn: async () => ({ USD: await zarRate("USD", new Date().toISOString().slice(0, 10)), EUR: await zarRate("EUR", new Date().toISOString().slice(0, 10)), ZAR: 1 }) as Record<string, number>,
  });
  const credQ = useCreditorInvoices();
  const jobsQ = useJobs();
  const bankQ = useBankAccounts();
  const bankAccounts = (bankQ.data ?? []).filter((a) => a.active);
  const bankMovQ = useBankMovements(bankAccounts);
  const bank: ByCur = {};
  for (const a of bankAccounts) add(bank, a.currency, shouldHave(a, bankMovQ.data?.[a.id]));

  const d = useMemo(() => {
    const m = thisMonth();
    const debtors: ByCur = {};
    const overdue: ByCur = {};
    const debtAge: Record<string, number[]> = {};
    const z = { debtors: 0, overdue: 0, invoiced: 0, received: 0, creditors: 0, credOverdue: 0 };
    const perCustomer = new Map<string, { name: string; cur: string; open: number; overdue: number }>();
    const names = new Map((docsQ.data ?? []).map((x) => [x.customer_id, x.customer?.company ?? "Customer"]));
    for (const o of openQ.data ?? []) {
      const v = Number(o.outstanding);
      if (v <= 0) continue;
      const vz = o.currency === "ZAR" ? v : v * (docRate.get(o.id) ?? 0);
      add(debtors, o.currency, v);
      const late = daysPastDue(o.due_date);
      if (late > 0) add(overdue, o.currency, v);
      z.debtors += vz;
      if (late > 0) z.overdue += vz;
      // Ageing in ZAR, the house currency: foreign invoices at their locked rate.
      (debtAge.ZAR ??= [0, 0, 0, 0, 0])[ageBucket(late)] += o.currency === "ZAR" ? v : v * (docRate.get(o.id) ?? 0);
      const k = `${o.customer_id}|${o.currency}`;
      const c = perCustomer.get(k) ?? { name: names.get(o.customer_id) ?? "Customer", cur: o.currency, open: 0, overdue: 0 };
      c.open += v;
      if (late > 0) c.overdue += v;
      perCustomer.set(k, c);
    }
    const invoiced: ByCur = {};
    for (const x of docsQ.data ?? []) {
      if (x.status === "DRAFT" || !x.issue_date.startsWith(m)) continue;
      if (x.doc_type === "TAX_INVOICE") add(invoiced, x.currency, Number(x.total));
      if (x.doc_type === "TAX_INVOICE") z.invoiced += Number(x.total_zar);
      if (x.doc_type === "CREDIT_NOTE") z.invoiced -= Number(x.total_zar);
      if (x.doc_type === "CREDIT_NOTE") add(invoiced, x.currency, -Number(x.total));
    }
    const received: ByCur = {};
    for (const r of recQ.data ?? [])
      if (r.received_date.startsWith(m)) {
        add(received, r.currency, Number(r.amount));
        z.received += r.currency === "ZAR" ? Number(r.amount) : Number(r.amount_zar ?? Number(r.amount) * (ratesQ.data?.[r.currency] ?? 0));
      }
    const creditors: ByCur = {};
    const credOverdue: ByCur = {};
    const credAge: Record<string, number[]> = {};
    for (const i of credQ.data ?? []) {
      const v = Number(i.total) - (i.status === "paid" ? Number(i.paid_amount ?? i.total) : 0);
      if (v <= 0.004) continue;
      add(creditors, i.currency, v);
      const due = i.due_date ?? i.invoice_date;
      const late = daysPastDue(due);
      if (late > 0) add(credOverdue, i.currency, v);
      const cz = i.currency === "ZAR" ? v : v * (ratesQ.data?.[i.currency] ?? 0);
      z.creditors += cz;
      if (late > 0) z.credOverdue += cz;
      // Ageing in ZAR, the house currency: unpaid foreign supplier invoices at today's rate.
      (credAge.ZAR ??= [0, 0, 0, 0, 0])[ageBucket(late)] += i.currency === "ZAR" ? v : v * (ratesQ.data?.[i.currency] ?? 0);
    }
    const docs = docsQ.data ?? [];
    const invoicedJobs = new Set(docs.filter((x) => x.doc_type === "TAX_INVOICE" && (x.status === "FINAL" || x.status === "PART_CREDITED")).map((x) => x.job_id));
    const due = (jobsQ.data ?? []).filter((j) => j.client_id && !invoicedJobs.has(j.id));
    return {
      z,
      debtors,
      overdue,
      debtAge,
      invoiced,
      received,
      creditors,
      credOverdue,
      credAge,
      dueTransit: due.filter((j) => IN_TRANSIT.has(j.shipment_status ?? "")).length,
      dueDelivered: due.filter((j) => j.shipment_status === "Delivered").length,
      drafts: docs.filter((x) => x.status === "DRAFT").length,
      top: [...perCustomer.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open).slice(0, 6),
      recentDocs: docs.filter((x) => x.status !== "DRAFT").slice(0, 6),
      recentPay: (recQ.data ?? []).slice(0, 6),
    };
  }, [openQ.data, docsQ.data, recQ.data, credQ.data, jobsQ.data, docRate, ratesQ.data]);

  const loading = openQ.isLoading || docsQ.isLoading || recQ.isLoading || credQ.isLoading;
  return (
    <>
      <PageHeader eyebrow="Accounting" title="Dashboard" />
      {loading ? (
        <Loading />
      ) : (
        <div className="ad-wrap">
          <div className="ad-kpis">
            {bankAccounts.length > 0 && (
              <Link to="/accounting/banking" className="ad-kpi bank">
                <span>Should have in the bank</span>
                <b>{show(bank).length ? show(bank) : "Nil"}</b>
              </Link>
            )}
            <Link to="/accounting/age-analysis" className="ad-kpi">
              <span>Debtors outstanding</span>
              <b>{houseTile(d.z.debtors, d.debtors)}</b>
            </Link>
            <Link to="/accounting/age-analysis" className={`ad-kpi${Object.keys(d.overdue).length ? " warn" : ""}`}>
              <span>Debtors overdue</span>
              <b>{houseTile(d.z.overdue, d.overdue)}</b>
            </Link>
            <Link to="/accounting/invoices" className="ad-kpi">
              <span title="Tax invoices less credit notes">Invoiced this month</span>
              <b>{houseTile(d.z.invoiced, d.invoiced)}</b>
            </Link>
            <Link to="/accounting/payments" className="ad-kpi">
              <span>Received this month</span>
              <b>{houseTile(d.z.received, d.received)}</b>
            </Link>
            <Link to="/accounting/creditors" className="ad-kpi">
              <span>Creditors outstanding</span>
              <b>{houseTile(d.z.creditors, d.creditors)}</b>
            </Link>
            <Link to="/accounting/creditors" className={`ad-kpi${Object.keys(d.credOverdue).length ? " warn" : ""}`}>
              <span>Creditors overdue</span>
              <b>{houseTile(d.z.credOverdue, d.credOverdue)}</b>
            </Link>
            <Link to="/accounting/due" className={`ad-kpi${d.dueDelivered ? " warn" : ""}`}>
              <span>Due for invoicing</span>
              <b title={`${d.dueTransit} in transit, ${d.dueDelivered} delivered`}>
                {d.dueTransit + d.dueDelivered} ({d.dueDelivered} delivered)
              </b>
            </Link>
            <Link to="/accounting/invoices" className="ad-kpi">
              <span>Draft documents</span>
              <b>{d.drafts}</b>
            </Link>
          </div>

          <div className="ad-grid">
            <div className="panel">
              <div className="ad-head">
                <h3>Debtors ageing</h3>
                <Link to="/accounting/age-analysis">Age analysis →</Link>
              </div>
              {Object.keys(d.debtAge).length === 0 ? (
                <p className="hint">No customer owes anything.</p>
              ) : (
                Object.entries(d.debtAge).map(([cur, b]) => (
                  <div key={cur}>
                    <div className="ad-cur">{cur === "ZAR" ? "ZAR · house currency, all billing currencies" : cur}</div>
                    <AgeBar buckets={b} cur={cur} />
                  </div>
                ))
              )}
            </div>
            <div className="panel">
              <div className="ad-head">
                <h3>Creditors ageing</h3>
                <Link to="/accounting/age-analysis?tab=creditors">Age analysis →</Link>
              </div>
              {Object.keys(d.credAge).length === 0 ? (
                <p className="hint">Nothing owed to suppliers.</p>
              ) : (
                Object.entries(d.credAge).map(([cur, b]) => (
                  <div key={cur}>
                    <div className="ad-cur">{cur === "ZAR" ? "ZAR · house currency, all billing currencies" : cur}</div>
                    <AgeBar buckets={b} cur={cur} />
                  </div>
                ))
              )}
            </div>
            <div className="panel">
              <div className="ad-head">
                <h3>Top debtors</h3>
                <Link to="/accounting/statements">Statements →</Link>
              </div>
              {d.top.length === 0 ? (
                <p className="hint">Nothing outstanding.</p>
              ) : (
                <ul className="ad-list">
                  {d.top.map((c) => (
                    <li key={`${c.name}|${c.cur}`}>
                      <div className="ad-list-main">
                        <b title={c.name}>{c.name}</b>
                        {c.overdue > 0 ? (
                          <span className="st-late">{money(c.cur, c.overdue)} overdue</span>
                        ) : (
                          <span>Current</span>
                        )}
                      </div>
                      <div className="ad-list-amt">{money(c.cur, c.open)}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="panel">
              <div className="ad-head">
                <h3>Latest documents</h3>
                <Link to="/accounting/invoices">Invoices →</Link>
              </div>
              {d.recentDocs.length === 0 ? (
                <p className="hint">No documents yet.</p>
              ) : (
                <ul className="ad-list">
                  {d.recentDocs.map((x) => (
                    <li key={x.id} className="ad-click" onClick={() => navigate(`/accounting/invoices/${x.id}`)}>
                      <div className="ad-list-main">
                        <b>{x.doc_number ?? "Draft"}</b>
                        <span title={x.customer?.company ?? ""}>
                          {AR_TYPE_LABEL[x.doc_type]}
                          {x.customer?.company ? ` · ${x.customer.company}` : ""}
                        </span>
                      </div>
                      <div className="ad-list-amt">{money(x.currency, Number(x.total))}</div>
                    </li>
                  ))}
                </ul>
              )}
              <div className="ad-head" style={{ marginTop: 18 }}>
                <h3>Latest payments</h3>
                <Link to="/accounting/payments">Payments →</Link>
              </div>
              {d.recentPay.length === 0 ? (
                <p className="hint">No payments yet.</p>
              ) : (
                <ul className="ad-list">
                  {d.recentPay.map((r) => (
                    <li key={r.id}>
                      <div className="ad-list-main">
                        <b title={r.customer?.company ?? ""}>{r.customer?.company ?? "Payment"}</b>
                        <span>Received {formatDate(r.received_date)}</span>
                      </div>
                      <div className="ad-list-amt">{money(r.currency, Number(r.amount))}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
