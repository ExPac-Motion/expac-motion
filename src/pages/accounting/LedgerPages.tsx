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
import { currencySymbol, formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { useClients, useCompanySettings } from "../../lib/hooks";
import { money } from "../../lib/arDocuments";
import {
  daysPastDue,
  useAllocateReceipt,
  useCustomerStatement,
  useOpenItems,
  useRecordReceipt,
  type OpenItem,
  type Receipt,
} from "../../lib/arLedger";
import StatementView from "./StatementView";
import ZarField from "./ZarField";

const today = () => new Date().toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

/* ---------------- Payments ---------------- */

export function RecordPaymentModal({
  onClose,
  initial,
}: {
  onClose: () => void;
  /** Opened from an invoice row: that customer, currency and invoice. */
  initial?: { customerId: string; currency: string; documentId?: string; amount?: number };
}) {
  const clientsQ = useClients();
  const record = useRecordReceipt();
  const { toast, error } = useToast();
  const [customerId, setCustomerId] = useState(initial?.customerId ?? "");
  const [search, setSearch] = useState("");
  const [currency, setCurrency] = useState(initial?.currency ?? "ZAR");
  const [amount, setAmount] = useState(initial?.amount ? initial.amount.toFixed(2) : "");
  const [date, setDate] = useState<string | null>(today());
  const [ref, setRef] = useState("");
  const [method, setMethod] = useState("EFT");
  const [notes, setNotes] = useState("");
  const [zar, setZar] = useState("");
  const [alloc, setAlloc] = useState<Record<string, string>>(
    initial?.documentId && initial.amount ? { [initial.documentId]: initial.amount.toFixed(2) } : {},
  );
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
                const rid = await record.mutateAsync({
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
                // ZAR that reached the bank (0267): the bank and books are in ZAR.
                if (currency !== "ZAR" && Number(zar) > 0)
                  await supabase
                    .from("ar_receipts")
                    .update({ amount_zar: Number(zar), fx_rate: Number((Number(zar) / amt).toFixed(6)) })
                    .eq("id", rid);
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
        <ZarField currency={currency} amount={amt} date={date} value={zar} onChange={setZar} />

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
            <b>Allocate to open {currencySymbol(currency)} invoices</b>
            <button type="button" className="btn small outline" disabled={!(amt > 0) || !open.length} onClick={oldestFirst}>
              Oldest first
            </button>
          </div>
          {open.length === 0 ? (
            <p className="hint">No open {currencySymbol(currency)} invoices for this customer; the payment is held on account.</p>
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
        <p className="hint">No open {currencySymbol(receipt.currency)} invoices for this customer.</p>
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
                    <td>{currencySymbol(d.currency)}</td>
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

export { AllocateModal as AllocateModalExport };
