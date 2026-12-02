// Accounting › Banking (0266): per bank account what should be in the
// bank (opening balance + every movement), compared with the last bank
// statement balance; the cash movement list with a running balance; and
// monthly cash flow (actual, then a forecast from debtors and creditors
// due and the month's Expense Control forecast).
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import DataTable, { type DataColumn } from "../../components/DataTable";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { EmptyState, ErrorNote, Loading, PageHeader, PageTools, RowActions, RowActionsHead } from "../../components/common";
import { useToast } from "../../components/Toast";
import { currencySymbol, formatDate } from "../../lib/format";
import { useVaultTodos } from "../../lib/hooks";
import { money, useArDocuments } from "../../lib/arDocuments";
import { useQuery } from "@tanstack/react-query";
import { zarRate } from "./ZarField";
import { useCreditorInvoices, useOpenItems } from "../../lib/arLedger";
import {
  BANK_CATEGORIES_IN,
  BANK_CATEGORIES_OUT,
  shouldHave,
  SOURCE_LABEL,
  useAddBankEntry,
  useBankAccounts,
  useBankMovements,
  useDeleteBankEntry,
  useSaveBankAccount,
  type BankAccount,
  type BankMovement,
} from "../../lib/banking";

const today = () => new Date().toISOString().slice(0, 10);
const monthOf = (iso: string) => iso.slice(0, 7);
function addMonths(m: string, n: number) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
const monthName = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-ZA", { month: "short", year: "numeric", timeZone: "UTC" });

/* ---------------- Account editor ---------------- */

function AccountModal({ account, onClose }: { account: Partial<BankAccount> | null; onClose: () => void }) {
  const save = useSaveBankAccount();
  const { toast, error } = useToast();
  const [a, setA] = useState<Partial<BankAccount>>(
    account ?? { name: "", bank: "First National Bank", currency: "ZAR", opening_balance: 0, opening_date: today(), active: true },
  );
  const set = <K extends keyof BankAccount>(k: K, v: BankAccount[K] | null) => setA({ ...a, [k]: v });
  return (
    <Modal
      title={a.id ? `Edit ${a.name}` : "New bank account"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={save.isPending || !a.name?.trim() || !a.opening_date}
            onClick={async () => {
              try {
                await save.mutateAsync(a as BankAccount);
                toast("Bank account saved");
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not save");
              }
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="pb-grid">
        <div className="field">
          <label>Account name</label>
          <input value={a.name ?? ""} placeholder="e.g. FNB Business Current" onChange={(e) => set("name", e.target.value)} />
        </div>
        <div className="field">
          <label>Bank</label>
          <input value={a.bank ?? ""} onChange={(e) => set("bank", e.target.value)} />
        </div>
        <div className="field">
          <label>Account number</label>
          <input value={a.account_no ?? ""} onChange={(e) => set("account_no", e.target.value)} />
        </div>
        <div className="field">
          <label>Currency</label>
          <select value={a.currency ?? "ZAR"} onChange={(e) => set("currency", e.target.value)}>
            <option>ZAR</option>
            <option>USD</option>
            <option>EUR</option>
          </select>
        </div>
        <div className="field">
          <label>Opening balance</label>
          <input type="number" step="0.01" value={a.opening_balance ?? 0} onChange={(e) => set("opening_balance", Number(e.target.value))} />
        </div>
        <div className="field">
          <label>Opening balance date</label>
          <DateInput value={a.opening_date ?? null} onChange={(v) => set("opening_date", v || today())} />
        </div>
        <div className="field">
          <label>Last bank statement balance</label>
          <input
            type="number"
            step="0.01"
            value={a.statement_balance ?? ""}
            onChange={(e) => set("statement_balance", e.target.value === "" ? null : Number(e.target.value))}
          />
        </div>
        <div className="field">
          <label>Statement date</label>
          <DateInput value={a.statement_date ?? null} onChange={(v) => set("statement_date", v || null)} />
        </div>
      </div>
      <label className="pc-agree">
        <input type="checkbox" checked={a.active ?? true} onChange={(e) => set("active", e.target.checked)} />
        <span>Active (money in this currency goes to the first active account unless another is chosen)</span>
      </label>
      <p className="hint">
        Motion counts everything from the opening date: customer payments and deposits, supplier invoices marked paid,
        business budget expenses paid (R) and the bank entries you add.
      </p>
    </Modal>
  );
}

function EntryModal({ accounts, accountId, onClose }: { accounts: BankAccount[]; accountId: string; onClose: () => void }) {
  const add = useAddBankEntry();
  const { toast, error } = useToast();
  const [acc, setAcc] = useState(accountId);
  const [dir, setDir] = useState<"in" | "out">("out");
  const [date, setDate] = useState<string | null>(today());
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState(BANK_CATEGORIES_OUT[0]);
  const [desc, setDesc] = useState("");
  const [ref, setRef] = useState("");
  const cats = dir === "in" ? BANK_CATEGORIES_IN : BANK_CATEGORIES_OUT;
  return (
    <Modal
      title="Add bank entry"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={add.isPending || !(Number(amount) > 0) || !date || !acc}
            onClick={async () => {
              try {
                await add.mutateAsync({ bank_account_id: acc, tx_date: date as string, direction: dir, amount: Number(amount), category, description: desc, reference: ref });
                toast("Bank entry added");
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not save");
              }
            }}
          >
            Add
          </button>
        </>
      }
    >
      <p className="hint" style={{ marginTop: 0 }}>
        For money Motion doesn't record itself: bank charges, salaries, SARS, rent, transfers, interest, drawings.
        Customer payments and supplier payments are counted automatically.
      </p>
      <div className="pb-grid">
        <div className="field">
          <label>Account</label>
          <select value={acc} onChange={(e) => setAcc(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({currencySymbol(a.currency)})
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Money</label>
          <select
            value={dir}
            onChange={(e) => {
              const d = e.target.value as "in" | "out";
              setDir(d);
              setCategory((d === "in" ? BANK_CATEGORIES_IN : BANK_CATEGORIES_OUT)[0]);
            }}
          >
            <option value="out">Out of the bank</option>
            <option value="in">Into the bank</option>
          </select>
        </div>
        <div className="field">
          <label>Date</label>
          <DateInput value={date} onChange={(v) => setDate(v || null)} />
        </div>
        <div className="field">
          <label>Amount</label>
          <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>Category</label>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {cats.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Reference</label>
          <input value={ref} onChange={(e) => setRef(e.target.value)} />
        </div>
        <div className="field wide">
          <label>Description</label>
          <input value={desc} onChange={(e) => setDesc(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- Page ---------------- */

type Row = BankMovement & { balance: number; key: string };

export default function BankingPage() {
  const navigate = useNavigate();
  const { error } = useToast();
  const accQ = useBankAccounts();
  const accounts = (accQ.data ?? []).filter((a) => a.active);
  const movQ = useBankMovements(accounts);
  const openQ = useOpenItems();
  const credQ = useCreditorInvoices();
  const todosQ = useVaultTodos();
  const docsQ = useArDocuments();
  const docRate = useMemo(() => new Map((docsQ.data ?? []).map((d) => [d.id, Number(d.exchange_rate) || 1])), [docsQ.data]);
  const ratesQ = useQuery({
    queryKey: ["age_rates_today"],
    queryFn: async () => ({ USD: await zarRate("USD", today()), EUR: await zarRate("EUR", today()), ZAR: 1 }) as Record<string, number>,
  });
  const del = useDeleteBankEntry();
  const [picked, setPicked] = useState("");
  const [tab, setTab] = useState<"movement" | "flow">("movement");
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState<Partial<BankAccount> | null | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const account = accounts.find((a) => a.id === picked) ?? accounts[0];
  const moves = (account && movQ.data?.[account.id]) || [];

  const rows = useMemo<Row[]>(() => {
    if (!account) return [];
    let bal = Number(account.opening_balance);
    const out: Row[] = [
      {
        tx_date: account.opening_date,
        source: "bank_entry",
        reference: null,
        description: "Opening balance",
        money_in: 0,
        money_out: 0,
        link_id: "opening",
        balance: bal,
        key: "opening",
      },
    ];
    moves.forEach((m, i) => {
      bal = Math.round((bal + Number(m.money_in) - Number(m.money_out)) * 100) / 100;
      out.push({ ...m, balance: bal, key: `${m.link_id}-${i}` });
    });
    return out.reverse();
  }, [account, moves]);

  // Cash flow: 6 months actual, then 3 months forecast.
  const flow = useMemo(() => {
    if (!account) return [];
    const cur = account.currency;
    const now = monthOf(today());
    const months = Array.from({ length: 9 }, (_, i) => addMonths(now, i - 5));
    let opening = Number(account.opening_balance);
    for (const m of moves) if (monthOf(m.tx_date) < months[0]) opening += Number(m.money_in) - Number(m.money_out);
    // The ZAR (house) account also carries foreign currencies with no account of their own,
    // converted: customers at the invoice's locked rate, suppliers at today's rate.
    const counts = (c: string) => c === cur || (cur === "ZAR" && !accounts.some((x) => x.currency === c));
    const expIn: Record<string, number> = {};
    for (const o of openQ.data ?? []) {
      if (!counts(o.currency) || Number(o.outstanding) <= 0) continue;
      const m = o.due_date && monthOf(o.due_date) > now ? monthOf(o.due_date) : now;
      expIn[m] = (expIn[m] ?? 0) + Number(o.outstanding) * (o.currency === cur ? 1 : docRate.get(o.id) ?? 0);
    }
    const expOut: Record<string, number> = {};
    for (const i of credQ.data ?? []) {
      if (!counts(i.currency) || i.status === "paid") continue;
      const due = i.due_date ?? i.invoice_date;
      const m = monthOf(due) > now ? monthOf(due) : now;
      expOut[m] = (expOut[m] ?? 0) + Number(i.total) * (i.currency === cur ? 1 : ratesQ.data?.[i.currency] ?? 0);
    }
    if (cur === "ZAR")
      for (const t of todosQ.data ?? [])
        if (!t.done && Number(t.forecasted) > 0 && (t.scope ?? "business") === "business") expOut[now] = (expOut[now] ?? 0) + Number(t.forecasted);
    let bal = opening;
    return months.map((m) => {
      const actualIn = moves.filter((x) => monthOf(x.tx_date) === m).reduce((s, x) => s + Number(x.money_in), 0);
      const actualOut = moves.filter((x) => monthOf(x.tx_date) === m).reduce((s, x) => s + Number(x.money_out), 0);
      const future = m > now;
      const fIn = m >= now ? expIn[m] ?? 0 : 0;
      const fOut = m >= now ? expOut[m] ?? 0 : 0;
      const inn = actualIn + (m >= now ? fIn : 0);
      const out = actualOut + (m >= now ? fOut : 0);
      const open = bal;
      bal = Math.round((bal + inn - out) * 100) / 100;
      return { m, open, actualIn, actualOut, fIn, fOut, inn, out, net: inn - out, close: bal, future, current: m === now };
    });
  }, [account, moves, openQ.data, credQ.data, todosQ.data, docRate, ratesQ.data, accounts]);

  const cols: DataColumn<Row>[] = [
    {
      key: "actions",
      fixed: true,
      width: 90,
      header: <RowActionsHead />,
      render: (r) =>
        r.link_id === "opening" ? null : (
          <RowActions
            onView={
              r.source === "customer_payment" || r.source === "deposit"
                ? () => navigate("/accounting/payments")
                : r.source === "supplier_payment"
                  ? () => navigate("/accounting/creditors")
                  : r.source === "business_expense"
                    ? () => navigate("/accounting/budget")
                    : undefined
            }
            onDelete={
              r.source === "bank_entry"
                ? async () => {
                    if (!window.confirm("Delete this bank entry?")) return;
                    try {
                      await del.mutateAsync(r.link_id);
                    } catch (e) {
                      error(e instanceof Error ? e.message : "Could not delete");
                    }
                  }
                : undefined
            }
          />
        ),
    },
    { key: "date", header: "Date", width: 105, sortValue: (r) => r.tx_date, render: (r) => formatDate(r.tx_date) },
    { key: "source", header: "Type", width: 150, sortValue: (r) => r.source, render: (r) => (r.link_id === "opening" ? "Opening" : SOURCE_LABEL[r.source]) },
    { key: "desc", header: "Description", width: 280, render: (r) => r.description },
    { key: "ref", header: "Reference", width: 140, render: (r) => r.reference ?? "" },
    { key: "in", header: "Money in", width: 130, sortValue: (r) => Number(r.money_in), render: (r) => (Number(r.money_in) ? <span className="bk-in">{money(account.currency, Number(r.money_in))}</span> : "") },
    { key: "out", header: "Money out", width: 130, sortValue: (r) => Number(r.money_out), render: (r) => (Number(r.money_out) ? <span className="bk-out">{money(account.currency, Number(r.money_out))}</span> : "") },
    { key: "bal", header: "Balance", width: 140, render: (r) => <b>{money(account.currency, r.balance)}</b> },
  ];

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Banking" />
      <PageTools
        filters={
          accounts.length > 0 ? (
            <>
              <select value={account?.id ?? ""} onChange={(e) => setPicked(e.target.value)} style={{ width: "auto" }} aria-label="Account">
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({currencySymbol(a.currency)})
                  </option>
                ))}
              </select>
              <select value={tab} onChange={(e) => setTab(e.target.value as typeof tab)} style={{ width: "auto" }} aria-label="View">
                <option value="movement">Cash movement</option>
                <option value="flow">Cash flow</option>
              </select>
            </>
          ) : undefined
        }
        onToolsSlot={tab === "movement" ? setToolsSlot : undefined}
        primary={
          <>
            <button className="btn outline" onClick={() => setEditing(null)}>
              + Bank account
            </button>
            {accounts.length > 0 && (
              <button className="btn" onClick={() => setAdding(true)}>
                + Bank entry
              </button>
            )}
          </>
        }
      />
      {accQ.isLoading ? (
        <Loading />
      ) : accQ.error ? (
        <div className="panel">
          <ErrorNote error={accQ.error} />
          <p className="hint">Banking needs migration 0266 in Supabase.</p>
        </div>
      ) : accounts.length === 0 ? (
        <div className="panel">
          <EmptyState>
            Add your bank accounts (e.g. FNB Business Current ZAR and the USD account) with their opening balance, and Motion
            works out what should be in each from then on.
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="bk-cards">
            {accounts.map((a) => {
              const have = shouldHave(a, movQ.data?.[a.id]);
              const diff = a.statement_balance == null ? null : Math.round((Number(a.statement_balance) - have) * 100) / 100;
              return (
                <button key={a.id} type="button" className={`bk-card${account?.id === a.id ? " on" : ""}`} onClick={() => setPicked(a.id)}>
                  <div className="bk-card-head">
                    <b>{a.name}</b>
                    <span
                      className="bk-edit"
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(a);
                      }}
                    >
                      Edit
                    </span>
                  </div>
                  <span className="hint">
                    {[a.bank, a.account_no].filter(Boolean).join(" · ")} · {currencySymbol(a.currency)}
                  </span>
                  <span className="bk-label">Should have</span>
                  <span className="bk-amount">{movQ.isLoading ? "…" : money(a.currency, have)}</span>
                  {diff != null ? (
                    <span className={Math.abs(diff) < 0.01 ? "bk-ok" : "bk-diff"}>
                      Bank statement {money(a.currency, Number(a.statement_balance))}
                      {a.statement_date ? ` (${formatDate(a.statement_date)})` : ""}
                      {Math.abs(diff) < 0.01 ? " · agrees" : ` · difference ${money(a.currency, diff)}`}
                    </span>
                  ) : (
                    <span className="hint">Add the bank statement balance (Edit) to compare</span>
                  )}
                </button>
              );
            })}
          </div>

          {movQ.error ? (
            <ErrorNote error={movQ.error} />
          ) : movQ.isLoading ? (
            <Loading />
          ) : tab === "movement" ? (
            <div className="panel jobs-panel">
              <DataTable tableKey="acc-bank-moves" columns={cols} rows={rows} rowKey={(r) => r.key} toolsPortal={toolsSlot} />
            </div>
          ) : (
            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Cash flow, {account.name}</h3>
              <p className="hint" style={{ marginTop: 0 }}>
                Past months are actual. This month and the next ones add what's expected: customer invoices falling due (overdue
                counted this month), supplier invoices unpaid by due date{account.currency === "ZAR" ? ", and this month's Expense Control forecast" : ""}.
              </p>
              <div style={{ overflowX: "auto" }}>
                <table className="charge-table inv-list bk-flow">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Opening</th>
                      <th>Money in</th>
                      <th>Money out</th>
                      <th>Net</th>
                      <th>Closing</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {flow.map((f) => {
                      const max = Math.max(1, ...flow.map((x) => Math.max(x.inn, x.out)));
                      return (
                        <tr key={f.m} className={f.future ? "bk-future" : f.current ? "bk-current" : undefined}>
                          <td>
                            <b>{monthName(f.m)}</b> {f.future ? <span className="hint">forecast</span> : f.current ? <span className="hint">this month</span> : null}
                          </td>
                          <td>{money(account.currency, f.open)}</td>
                          <td className="bk-in">
                            {money(account.currency, f.inn)}
                            {f.fIn > 0 && <div className="hint">incl. {money(account.currency, f.fIn)} expected</div>}
                          </td>
                          <td className="bk-out">
                            {money(account.currency, f.out)}
                            {f.fOut > 0 && <div className="hint">incl. {money(account.currency, f.fOut)} expected</div>}
                          </td>
                          <td className={f.net < 0 ? "bk-out" : "bk-in"}>{money(account.currency, f.net)}</td>
                          <td>
                            <b className={f.close < 0 ? "bk-out" : undefined}>{money(account.currency, f.close)}</b>
                          </td>
                          <td style={{ width: 160 }}>
                            <div className="bk-bars">
                              <span className="in" style={{ width: `${(f.inn / max) * 100}%` }} />
                              <span className="out" style={{ width: `${(f.out / max) * 100}%` }} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
      {editing !== undefined && <AccountModal account={editing} onClose={() => setEditing(undefined)} />}
      {adding && account && <EntryModal accounts={accounts} accountId={account.id} onClose={() => setAdding(false)} />}
    </>
  );
}
