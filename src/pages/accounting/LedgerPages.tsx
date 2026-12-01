// Accounting › Payments, Statements and Creditors (0261).
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import BackButton from "../../components/BackButton";
import { EmptyState, ErrorNote, Loading, PageHeader } from "../../components/common";
import { useToast } from "../../components/Toast";
import { COMPANY } from "../../lib/company";
import { formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { useClients, useCompanySettings } from "../../lib/hooks";
import { money } from "../../lib/arDocuments";
import { PARTNER_LABEL } from "../../lib/tariff";
import { INVOICE_STATUS_LABEL } from "../../lib/partnerInvoices";
import {
  daysPastDue,
  useAllocateReceipt,
  useCreditorInvoices,
  useCustomerStatement,
  useOpenItems,
  useReceipts,
  useRecordReceipt,
  type OpenItem,
  type Receipt,
} from "../../lib/arLedger";
import StatementView from "./StatementView";

const today = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

/* ---------------- Payments ---------------- */

function RecordPaymentModal({ onClose }: { onClose: () => void }) {
  const clientsQ = useClients();
  const record = useRecordReceipt();
  const { toast, error } = useToast();
  const [customerId, setCustomerId] = useState("");
  const [search, setSearch] = useState("");
  const [currency, setCurrency] = useState("ZAR");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState<string | null>(today());
  const [ref, setRef] = useState("");
  const [method, setMethod] = useState("EFT");
  const [notes, setNotes] = useState("");
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const openQ = useOpenItems(customerId || undefined);
  const open = (openQ.data ?? []).filter((o) => o.currency === currency && Number(o.outstanding) > 0);
  const allocated = round2(open.reduce((s, o) => s + (Number(alloc[o.id]) || 0), 0));
  const amt = Number(amount) || 0;
  const matches = (clientsQ.data ?? [])
    .filter((c) => !search.trim() || c.company.toLowerCase().includes(search.trim().toLowerCase()))
    .slice(0, 60);

  function oldestFirst() {
    let left = amt;
    const next: Record<string, string> = {};
    for (const o of open) {
      if (left <= 0) break;
      const take = Math.min(left, Number(o.outstanding));
      next[o.id] = take.toFixed(2);
      left = round2(left - take);
    }
    setAlloc(next);
  }

  return (
    <Modal
      wide
      title="Record payment received"
      onClose={onClose}
      footer={
        <>
          <span className={allocated > amt ? "ar-problem" : "hint"} style={{ marginRight: "auto" }}>
            Allocated {money(currency, allocated)} of {money(currency, amt)}
            {amt - allocated > 0.004 && ` · ${money(currency, round2(amt - allocated))} stays on account`}
          </span>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={record.isPending || !customerId || !(amt > 0) || !date || allocated > amt}
            onClick={async () => {
              try {
                await record.mutateAsync({
                  customer_id: customerId,
                  currency,
                  amount: amt,
                  received_date: date as string,
                  bank_reference: ref,
                  method,
                  notes,
                  allocations: open
                    .map((o) => ({ document_id: o.id, amount: Number(alloc[o.id]) || 0 }))
                    .filter((a) => a.amount > 0),
                });
                toast("Payment recorded");
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not record the payment");
              }
            }}
          >
            Record payment
          </button>
        </>
      }
    >
      <div className="pb-grid">
        <div className="field wide">
          <label>Customer</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input placeholder="Search customers…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 220 }} />
            <select
              value={customerId}
              onChange={(e) => {
                setCustomerId(e.target.value);
                setAlloc({});
              }}
            >
              <option value="">— pick the customer —</option>
              {matches.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.company}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label>Currency</label>
          <select
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              setAlloc({});
            }}
          >
            <option>ZAR</option>
            <option>USD</option>
          </select>
        </div>
        <div className="field">
          <label>Amount received</label>
          <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>Date received</label>
          <DateInput value={date} onChange={(v) => setDate(v || null)} />
        </div>
        <div className="field">
          <label>Bank reference</label>
          <input value={ref} onChange={(e) => setRef(e.target.value)} />
        </div>
        <div className="field">
          <label>Method</label>
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option>EFT</option>
            <option>Card</option>
            <option>Cash</option>
            <option>Other</option>
          </select>
        </div>
        <div className="field wide">
          <label>Notes</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
      {customerId && (
        <>
          <div className="inv-lines-head">
            <b>Allocate to open {currency} invoices</b>
            <button type="button" className="btn small outline" disabled={!(amt > 0) || !open.length} onClick={oldestFirst}>
              Oldest first
            </button>
          </div>
          {open.length === 0 ? (
            <p className="hint">No open {currency} invoices for this customer; the payment is held on account.</p>
          ) : (
            <table className="charge-table inv-list">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Date</th>
                  <th>Due</th>
                  <th>Outstanding</th>
                  <th>Allocate</th>
                </tr>
              </thead>
              <tbody>
                {open.map((o) => (
                  <tr key={o.id}>
                    <td>{o.doc_number}</td>
                    <td>{formatDate(o.issue_date)}</td>
                    <td>{o.due_date ? formatDate(o.due_date) : "-"}</td>
                    <td>{money(currency, Number(o.outstanding))}</td>
                    <td>
                      <input
                        type="number"
                        step="0.01"
                        max={Number(o.outstanding)}
                        value={alloc[o.id] ?? ""}
                        onChange={(e) => setAlloc({ ...alloc, [o.id]: e.target.value })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Modal>
  );
}

function AllocateModal({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const openQ = useOpenItems(receipt.customer_id);
  const allocate = useAllocateReceipt();
  const { toast, error } = useToast();
  const left = round2(Number(receipt.amount) - (receipt.allocations ?? []).reduce((s, a) => s + Number(a.amount), 0));
  const open = (openQ.data ?? []).filter((o) => o.currency === receipt.currency && Number(o.outstanding) > 0);
  return (
    <Modal title={`Allocate ${money(receipt.currency, left)} from ${receipt.customer?.company ?? "payment"}`} onClose={onClose}>
      {open.length === 0 ? (
        <p className="hint">No open {receipt.currency} invoices for this customer.</p>
      ) : (
        <table className="charge-table inv-list">
          <tbody>
            {open.map((o: OpenItem) => (
              <tr key={o.id}>
                <td>{o.doc_number}</td>
                <td>{money(o.currency, Number(o.outstanding))} outstanding</td>
                <td style={{ textAlign: "right" }}>
                  <button
                    type="button"
                    className="btn small"
                    disabled={allocate.isPending || left <= 0}
                    onClick={async () => {
                      try {
                        await allocate.mutateAsync({
                          receiptId: receipt.id,
                          documentId: o.id,
                          amount: Math.min(left, Number(o.outstanding)),
                        });
                        toast(`Allocated to ${o.doc_number}`);
                        onClose();
                      } catch (e) {
                        error(e instanceof Error ? e.message : "Could not allocate");
                      }
                    }}
                  >
                    Allocate {money(o.currency, Math.min(left, Number(o.outstanding)))}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

export function PaymentsPage() {
  const q = useReceipts();
  const [adding, setAdding] = useState(false);
  const [allocating, setAllocating] = useState<Receipt | null>(null);
  return (
    <>
      <PageHeader
        eyebrow="Accounting"
        title="Payments received"
        actions={
          <button className="btn" onClick={() => setAdding(true)}>
            + Record payment
          </button>
        }
      />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <div className="panel">
          <ErrorNote error={q.error} />
          <p className="hint">Payments need migration 0261 in Supabase.</p>
        </div>
      ) : (
        <div className="panel">
          {(q.data ?? []).length === 0 ? (
            <EmptyState>No payments recorded yet.</EmptyState>
          ) : (
            <table className="charge-table inv-list">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Customer</th>
                  <th>Reference</th>
                  <th>Amount</th>
                  <th>Allocated</th>
                  <th>On account</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(q.data ?? []).map((r) => {
                  const used = round2((r.allocations ?? []).reduce((s, a) => s + Number(a.amount), 0));
                  const left = round2(Number(r.amount) - used);
                  return (
                    <tr key={r.id}>
                      <td>{formatDate(r.received_date)}</td>
                      <td>{r.customer?.company}</td>
                      <td>
                        {r.bank_reference || "-"} <span className="hint">{r.method}</span>
                      </td>
                      <td>{money(r.currency, Number(r.amount))}</td>
                      <td>{money(r.currency, used)}</td>
                      <td>{left > 0 ? <b>{money(r.currency, left)}</b> : "-"}</td>
                      <td style={{ textAlign: "right" }}>
                        {left > 0 && (
                          <button type="button" className="btn small outline" onClick={() => setAllocating(r)}>
                            Allocate
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
      {adding && <RecordPaymentModal onClose={() => setAdding(false)} />}
      {allocating && <AllocateModal receipt={allocating} onClose={() => setAllocating(null)} />}
    </>
  );
}

/* ---------------- Statements ---------------- */

export function StatementsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const clientsQ = useClients();
  const openQ = useOpenItems();
  const customerId = params.get("customer") ?? "";
  const currency = params.get("cur") ?? "ZAR";
  const st = useCustomerStatement(customerId || undefined, currency);
  const [search, setSearch] = useState("");
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  // Debtors overview: outstanding per customer + currency.
  const debtors = useMemo(() => {
    const m = new Map<string, { customer_id: string; currency: string; outstanding: number; overdue: number }>();
    for (const o of openQ.data ?? []) {
      if (Number(o.outstanding) <= 0) continue;
      const k = `${o.customer_id}|${o.currency}`;
      const row = m.get(k) ?? { customer_id: o.customer_id, currency: o.currency, outstanding: 0, overdue: 0 };
      row.outstanding += Number(o.outstanding);
      if (daysPastDue(o.due_date) > 0) row.overdue += Number(o.outstanding);
      m.set(k, row);
    }
    return [...m.values()].sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding);
  }, [openQ.data]);
  const name = (id: string) => clientsQ.data?.find((c) => c.id === id)?.company ?? "Customer";

  return (
    <>
      <PageHeader
        eyebrow="Accounting"
        title="Statements"
        actions={
          customerId ? (
            <Link className="btn" to={`/accounting/statements/${customerId}/print?cur=${currency}`}>
              Print / PDF statement
            </Link>
          ) : undefined
        }
      />
      <div className="panel">
        <div className="inv-filters">
          <input placeholder="Search customers…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <select value={customerId} onChange={(e) => set("customer", e.target.value)}>
            <option value="">— debtors overview —</option>
            {(clientsQ.data ?? [])
              .filter((c) => !search.trim() || c.company.toLowerCase().includes(search.trim().toLowerCase()))
              .slice(0, 200)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.company}
                </option>
              ))}
          </select>
          <div className="rs-tabs" style={{ margin: 0 }}>
            {["ZAR", "USD"].map((c) => (
              <button key={c} type="button" className={`rs-tab${currency === c ? " on" : ""}`} onClick={() => set("cur", c)}>
                {c}
              </button>
            ))}
          </div>
        </div>
        {!customerId ? (
          openQ.isLoading ? (
            <Loading />
          ) : debtors.length === 0 ? (
            <EmptyState>No customer owes anything at the moment.</EmptyState>
          ) : (
            <table className="charge-table inv-list">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Currency</th>
                  <th>Outstanding</th>
                  <th>Overdue</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {debtors.map((d) => (
                  <tr key={`${d.customer_id}|${d.currency}`}>
                    <td>{name(d.customer_id)}</td>
                    <td>{d.currency}</td>
                    <td>{money(d.currency, d.outstanding)}</td>
                    <td>{d.overdue > 0 ? <b className="st-late">{money(d.currency, d.overdue)}</b> : "-"}</td>
                    <td style={{ textAlign: "right" }}>
                      <button
                        type="button"
                        className="btn small outline"
                        onClick={() => setParams({ customer: d.customer_id, cur: d.currency }, { replace: true })}
                      >
                        Statement
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : st.isLoading ? (
          <Loading />
        ) : st.error ? (
          <ErrorNote error={st.error} />
        ) : st.data ? (
          <StatementView statement={st.data} currency={currency} onOpenDoc={(id) => navigate(`/accounting/invoices/${id}`)} />
        ) : null}
      </div>
    </>
  );
}

/** Printable statement on the letterhead (/accounting/statements/:id/print). */
export function StatementPrintPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const currency = params.get("cur") ?? "ZAR";
  const st = useCustomerStatement(id, currency);
  const settingsQ = useCompanySettings();
  const custQ = useQuery({
    queryKey: ["statement_customer", id],
    enabled: !!id,
    queryFn: async () => {
      const { data } = await supabase.from("clients").select("company, bill_to_name, address, vat_no").eq("id", id).single();
      return data as { company: string; bill_to_name: string | null; address: string | null; vat_no: string | null } | null;
    },
  });
  const s = settingsQ.data;
  const c = custQ.data;
  const ready = !!st.data && !settingsQ.isLoading && !custQ.isLoading;
  return (
    <div className="qs-wrap">
      <div className="qs-toolbar no-print">
        <BackButton onClick={() => navigate(-1)} />
        <button className="btn" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      <div className="qs-sheet" data-ready={ready ? "1" : undefined}>
        <div className="qs-companyhead">
          <img className="logo" src={COMPANY.logoPrint} alt="ExPac" />
          <div className="qs-companyhead-text">
            <div className="name">
              STATEMENT OF ACCOUNT
              <br />
              {s?.legal_name ?? COMPANY.headerName}
            </div>
            <div className="lines">
              {s ? `Reg No: ${s.reg_no}  ·  Vat No: ${s.vat_no}  ·  Tel: ${s.tel}` : COMPANY.headerLine1}
            </div>
            <div className="lines">{s?.postal_address ?? COMPANY.headerLine2}</div>
          </div>
        </div>
        <div className="qs-bar">Customer</div>
        <div className="qs-info" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div>
            <div className="k">Account</div>
            <div className="v" style={{ whiteSpace: "pre-line" }}>
              {[c?.bill_to_name || c?.company, c?.address, c?.vat_no ? `VAT No: ${c.vat_no}` : ""].filter(Boolean).join("\n")}
            </div>
          </div>
          <div>
            <div className="k">Statement date / currency</div>
            <div className="v">
              {formatDate(today())} · {currency}
            </div>
          </div>
        </div>
        {st.data ? <StatementView statement={st.data} currency={currency} /> : <p className="hint">Loading…</p>}
        <div className="qs-foot">
          <div className="bank">
            <h4>Banking Details</h4>
            {COMPANY.bank.map((b) => (
              <div key={b}>{b}</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Creditors ---------------- */

const KIND_TABLE = { agent: "agents", transporter: "transporters", clearing_agent: "clearing_agents", destination_agent: "destination_agents" } as const;
const KIND_PATH = { agent: "/agents", transporter: "/transporters", clearing_agent: "/clearing-agents", destination_agent: "/destination-agents" } as const;

export function CreditorsPage() {
  const q = useCreditorInvoices();
  const [showPaid, setShowPaid] = useState(false);
  const ids = useMemo(() => {
    const m: Record<string, Set<string>> = {};
    for (const i of q.data ?? []) (m[i.partner_kind] ??= new Set()).add(i.partner_id);
    return m;
  }, [q.data]);
  const namesQ = useQuery({
    queryKey: ["creditor_names", Object.entries(ids).map(([k, s]) => `${k}:${[...s].join(",")}`).join("|")],
    enabled: !!q.data,
    queryFn: async () => {
      const out: Record<string, string> = {};
      await Promise.all(
        Object.entries(ids).map(async ([k, s]) => {
          const { data } = await supabase.from(KIND_TABLE[k as keyof typeof KIND_TABLE]).select("id, company").in("id", [...s]);
          for (const r of (data ?? []) as { id: string; company: string }[]) out[`${k}:${r.id}`] = r.company;
        }),
      );
      return out;
    },
  });

  const groups = useMemo(() => {
    const m = new Map<string, { kind: keyof typeof KIND_TABLE; id: string; open: Record<string, number>; overdue: Record<string, number>; rows: NonNullable<typeof q.data> }>();
    for (const i of q.data ?? []) {
      const outstanding = Number(i.total) - (i.status === "paid" ? Number(i.paid_amount ?? i.total) : 0);
      if (!showPaid && outstanding <= 0.004) continue;
      const k = `${i.partner_kind}:${i.partner_id}`;
      const g = m.get(k) ?? { kind: i.partner_kind, id: i.partner_id, open: {}, overdue: {}, rows: [] };
      g.rows.push(i);
      g.open[i.currency] = (g.open[i.currency] ?? 0) + outstanding;
      if (daysPastDue(i.due_date) > 0 && outstanding > 0) g.overdue[i.currency] = (g.overdue[i.currency] ?? 0) + outstanding;
      m.set(k, g);
    }
    return [...m.values()];
  }, [q.data, showPaid]);
  const fmt = (m: Record<string, number>) =>
    Object.entries(m)
      .filter(([, v]) => v > 0.004)
      .map(([c, v]) => money(c, v))
      .join(" + ") || "-";

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Creditors (supplier invoices)" />
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorNote error={q.error} />
      ) : (
        <div className="panel">
          <div className="inv-filters">
            <label className="pc-agree" style={{ margin: 0 }}>
              <input type="checkbox" checked={showPaid} onChange={(e) => setShowPaid(e.target.checked)} />
              <span>Include paid invoices</span>
            </label>
            <span className="hint">Invoices suppliers submitted on the supplier portal. Approve, query or pay them on the supplier's record.</span>
          </div>
          {groups.length === 0 ? (
            <EmptyState>Nothing outstanding to suppliers.</EmptyState>
          ) : (
            groups.map((g) => (
              <div key={`${g.kind}:${g.id}`} className="cr-group">
                <div className="cr-head">
                  <div>
                    <Link to={`${KIND_PATH[g.kind]}/${g.id}?tab=invoices`}>
                      <b>{namesQ.data?.[`${g.kind}:${g.id}`] ?? PARTNER_LABEL[g.kind]}</b>
                    </Link>
                    <span className="hint"> · {PARTNER_LABEL[g.kind]}</span>
                  </div>
                  <div>
                    Outstanding <b>{fmt(g.open)}</b>
                    {Object.keys(g.overdue).length > 0 && <span className="st-late"> · overdue {fmt(g.overdue)}</span>}
                  </div>
                </div>
                <table className="charge-table inv-list">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Shipment</th>
                      <th>Date</th>
                      <th>Due</th>
                      <th>Total</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.rows.map((i) => (
                      <tr key={i.id}>
                        <td>{i.invoice_no}</td>
                        <td>
                          <Link to={`/jobs/${i.job_id}?tab=invoicing`}>{i.job?.reference}</Link>
                        </td>
                        <td>{formatDate(i.invoice_date)}</td>
                        <td>
                          {i.due_date ? formatDate(i.due_date) : "-"}
                          {daysPastDue(i.due_date) > 0 && i.status !== "paid" && <span className="st-late"> overdue</span>}
                        </td>
                        <td>{money(i.currency, Number(i.total))}</td>
                        <td>
                          <span className={`pi-status is-${i.status}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))
          )}
        </div>
      )}
    </>
  );
}
