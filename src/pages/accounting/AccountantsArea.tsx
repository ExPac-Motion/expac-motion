// Accounting › Accountant's Area (0271): invite the accountant (an
// Accounting-only login), send them a note (with report CSVs attached),
// management reports (Profit and Loss, Budget report, Profit per shipment),
// transaction reports, the audit trail and the VAT report. Everything is
// worked out from Motion's data in ZAR; Sage keeps the books.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Modal from "../../components/Modal";
import { ErrorNote, Loading, PageHeader } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate, formatDateTime } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { useMyProfile, useProfiles, useUpdateProfile } from "../../lib/hooks";
import { STAFF_PERMS, type PermKey } from "../../lib/permissions";
import { sendMail, SUPPORT_BCC } from "../../lib/mail";
import { useAccountingSettings, useSaveRows, type AccountingSettings } from "../../lib/accounting";
import { money } from "../../lib/arDocuments";
import { docZar, downloadCsv, monthsBetween, supplierZar, useReportData, type ReportData } from "../../lib/accReports";

type Section = "invite" | "note" | "pnl" | "budget" | "shipments" | "transactions" | "audit" | "vat";
const MENU: { group?: string; key: Section; label: string }[] = [
  { key: "invite", label: "Invite My Accountant" },
  { key: "note", label: "Send a Note To My Accountant" },
  { group: "Management reports", key: "pnl", label: "Profit and Loss" },
  { key: "budget", label: "Budget Report" },
  { key: "shipments", label: "Profit per Shipment" },
  { group: "Transaction reports", key: "transactions", label: "Transactions" },
  { group: "Audit reports", key: "audit", label: "Audit Trail" },
  { group: "VAT", key: "vat", label: "VAT Report" },
];

const z = (v: number) => money("ZAR", v);
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-ZA", { month: "short", year: "2-digit", timeZone: "UTC" });
const thisMonth = () => new Date().toISOString().slice(0, 7);
function addMonths(m: string, n: number) {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The last 36 months, newest first (no native month picker; dates follow dd/mm/yyyy elsewhere). */
const MONTH_OPTIONS = Array.from({ length: 36 }, (_, i) => addMonths(thisMonth(), -i));
const monthLong = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "UTC" });
/* ---------------- Calculations ---------------- */

interface PnlRow {
  label: string;
  values: number[];
  total: number;
  kind?: "head" | "sub" | "grand";
}

function buildPnl(data: ReportData, months: string[]): PnlRow[] {
  const idx = (iso: string) => months.indexOf(iso.slice(0, 7));
  const zero = () => months.map(() => 0);
  const income = zero();
  const disb = zero();
  const cos = zero();
  const exp: Record<string, number[]> = {};
  for (const d of data.docs) {
    const i = idx(d.issue_date);
    if (i < 0) continue;
    const v = docZar(d);
    income[i] += v.net;
    disb[i] += v.disb;
  }
  for (const s of data.supplier) {
    const i = idx(s.invoice_date);
    if (i < 0) continue;
    cos[i] += supplierZar(s, data.rates).net;
  }
  for (const b of data.budget) {
    if (b.kind !== "expense") continue;
    const i = idx(b.occurred_on);
    if (i < 0 || b.category === "Balance Brought Forward") continue;
    const k = b.category?.trim() || "Other expenses";
    (exp[k] ??= zero())[i] += Number(b.amount);
  }
  const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
  // Every invoiced charge counts: disbursements recharged (customs duty,
  // customs VAT) are income here, and the agent's invoice for them is in
  // supplier invoices, so the two cancel out in gross profit.
  const incomeTotal = income.map((v, i) => v + disb[i]);
  const gp = incomeTotal.map((v, i) => v - cos[i]);
  const expTotal = months.map((_, i) => Object.values(exp).reduce((s, a) => s + a[i], 0));
  const net = gp.map((v, i) => v - expTotal[i]);
  const rows: PnlRow[] = [
    { label: "Income", values: zero(), total: 0, kind: "head" },
    { label: "Freight & services invoiced (excl. VAT, less credit notes)", values: income, total: sum(income) },
    { label: "Disbursements recharged (customs duty / customs VAT)", values: disb, total: sum(disb) },
    { label: "Total income", values: incomeTotal, total: sum(incomeTotal), kind: "sub" },
    { label: "Cost of sales", values: zero(), total: 0, kind: "head" },
    { label: "Supplier invoices (excl. VAT)", values: cos, total: sum(cos) },
    { label: "Gross profit", values: gp, total: sum(gp), kind: "sub" },
    { label: "Expenses (Business Budget)", values: zero(), total: 0, kind: "head" },
    ...Object.entries(exp)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => ({ label: k, values: v, total: sum(v) })),
    { label: "Total expenses", values: expTotal, total: sum(expTotal), kind: "sub" },
    { label: "Net profit", values: net, total: sum(net), kind: "grand" },
  ];
  return rows;
}

function pnlCsv(rows: PnlRow[], months: string[]): (string | number)[][] {
  return [["", ...months.map(monthName), "Total"], ...rows.map((r) => [r.label, ...(r.kind === "head" ? months.map(() => "") : r.values), r.kind === "head" ? "" : r.total])];
}

/** One VAT code's part of a customer document, in ZAR (credit notes negative). */
interface VatCodePart {
  code: string;
  net: number;
  vat: number;
}

/** Per shipment: output VAT (customer documents) against input VAT
 *  (supplier invoices), and customs duty / customs VAT billed against what the
 *  supplier invoices carry for them (those two should net to zero). */
interface ShipVat {
  jobId: string;
  ref: string;
  outVat: number;
  inVat: number;
  billedDuty: number;
  paidDuty: number;
  billedCvat: number;
  paidCvat: number;
  /** A supplier invoice on the shipment has its duty / customs VAT entered. */
  dutyEntered: boolean;
}

interface VatSummary {
  output: number;
  creditOutput: number;
  input: number;
  adj: number;
  docs: { date: string; ref: string; party: string; net: number; vat: number; type: string; parts: VatCodePart[] }[];
  supplier: {
    id: string;
    jobId: string;
    date: string;
    ref: string;
    party: string;
    net: number;
    vat: number;
    duty: number;
    customsVat: number;
    /** In the invoice's own currency, for editing. */
    currency: string;
    netCur: number;
    dutyCur: number;
    customsVatCur: number;
  }[];
  ships: ShipVat[];
}

const CUSTOMS_DUTY = "CU-03";

function buildVat(data: ReportData, from: string, to: string): VatSummary {
  const inRange = (d: string) => d.slice(0, 7) >= from && d.slice(0, 7) <= to;
  const out: VatSummary = { output: 0, creditOutput: 0, input: 0, adj: 0, docs: [], supplier: [], ships: [] };
  const checkJobs = new Set<string>();
  for (const d of data.docs) {
    if (!inRange(d.issue_date)) continue;
    const v = docZar(d);
    if (d.doc_type === "CREDIT_NOTE") out.creditOutput += -v.vat;
    else out.output += v.vat;
    const rate = d.currency === "ZAR" ? 1 : Number(d.exchange_rate) || 0;
    const sign = d.doc_type === "CREDIT_NOTE" ? -1 : 1;
    // Whole amount: older invoices held customs VAT as net (0%), from 0323 it is
    // VAT (100%). Either way it stays out of output VAT (see docZar).
    for (const l of d.lines)
      if (l.vat_code === "ADJ") out.adj += (Number(l.line_net) + Number(l.line_vat)) * rate * sign;
    // The document's VAT by code: net and VAT per code, for the calculation.
    const parts = new Map<string, VatCodePart>();
    for (const l of d.lines) {
      const p = parts.get(l.vat_code) ?? { code: l.vat_code, net: 0, vat: 0 };
      p.net += Number(l.line_net) * rate * sign;
      p.vat += Number(l.line_vat) * rate * sign;
      parts.set(l.vat_code, p);
    }
    out.docs.push({
      date: d.issue_date,
      ref: d.doc_number ?? "",
      party: d.customer?.company ?? "",
      net: v.net + v.disb,
      vat: v.vat,
      type: d.doc_type === "CREDIT_NOTE" ? "Credit note" : "Tax invoice",
      parts: [...parts.values()],
    });
    if (d.job_id) checkJobs.add(d.job_id);
  }
  for (const s of data.supplier) {
    if (!inRange(s.invoice_date)) continue;
    const v = supplierZar(s, data.rates);
    out.input += v.vat;
    out.supplier.push({
      id: s.id,
      jobId: s.job_id,
      date: s.invoice_date,
      ref: s.invoice_no,
      party: s.job?.reference ?? "",
      net: v.net,
      vat: v.vat,
      duty: v.duty,
      customsVat: v.customsVat,
      currency: s.currency,
      netCur: Number(s.amount_excl),
      dutyCur: Number(s.customs_duty) || 0,
      customsVatCur: Number(s.customs_vat) || 0,
    });
    checkJobs.add(s.job_id);
  }
  // Per shipment, over all its documents (not only this period's), so a
  // shipment billed and paid in different months still nets.
  for (const jobId of checkJobs) {
    const c: ShipVat = { jobId, ref: "", outVat: 0, inVat: 0, billedDuty: 0, paidDuty: 0, billedCvat: 0, paidCvat: 0, dutyEntered: false };
    for (const d of data.docs) {
      if (d.job_id !== jobId) continue;
      c.ref ||= d.job?.reference ?? "";
      c.outVat += docZar(d).vat;
      const rate = d.currency === "ZAR" ? 1 : Number(d.exchange_rate) || 0;
      const sign = d.doc_type === "CREDIT_NOTE" ? -1 : 1;
      for (const l of d.lines) {
        const amt = (Number(l.line_net) + Number(l.line_vat)) * rate * sign;
        if (l.vat_code === "ADJ") c.billedCvat += amt;
        else if (l.charge_code === CUSTOMS_DUTY) c.billedDuty += amt;
      }
    }
    for (const s of data.supplier) {
      if (s.job_id !== jobId) continue;
      c.ref ||= s.job?.reference ?? "";
      const v = supplierZar(s, data.rates);
      c.inVat += v.vat;
      c.paidDuty += v.duty;
      c.paidCvat += v.customsVat;
      if (v.duty || v.customsVat) c.dutyEntered = true;
    }
    out.ships.push(c);
  }
  out.docs.sort((a, b) => a.date.localeCompare(b.date));
  out.supplier.sort((a, b) => a.date.localeCompare(b.date));
  out.ships.sort((a, b) => a.ref.localeCompare(b.ref));
  return out;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
/** VAT % a net/VAT pair works out to (0 when there is no net). */
const pctOf = (net: number, vat: number) => (Math.abs(net) > 0.005 ? (vat / net) * 100 : vat ? 100 : 0);
/** The VAT code a supplier invoice's rate works out to (it holds no code). */
function supplierCode(pct: number): { label: string; odd: boolean } {
  if (Math.abs(pct) <= 0.05) return { label: "Zero 0%", odd: false };
  if (Math.abs(pct - 15) <= 0.05) return { label: "Standard 15%", odd: false };
  return { label: `${Number(pct.toFixed(2))}% (check)`, odd: true };
}
const VAT_CODE_NAME: Record<string, string> = { STD: "Standard 15%", ZERO: "Zero 0%", EXEMPT: "Exempt", ADJ: "VAT adjustment 100%" };

/* ---------------- Sections ---------------- */

function InviteSection({ settings }: { settings: AccountingSettings | null | undefined }) {
  const me = useMyProfile().data;
  const profilesQ = useProfiles();
  const update = useUpdateProfile();
  const save = useSaveRows<Partial<AccountingSettings>>("accounting_settings", "id");
  const { toast, error } = useToast();
  const [name, setName] = useState(settings?.accountant_name ?? "");
  const [firm, setFirm] = useState(settings?.accountant_firm ?? "");
  const [email, setEmail] = useState(settings?.accountant_email ?? "");
  const [pick, setPick] = useState("");
  useEffect(() => {
    setName(settings?.accountant_name ?? "");
    setFirm(settings?.accountant_firm ?? "");
    setEmail(settings?.accountant_email ?? "");
  }, [settings]);
  const staff = (profilesQ.data ?? []).filter((p) => p.role === "user");
  const accountants = staff.filter((p) => (p.permissions as Record<string, boolean> | null)?.accounting);
  const isAdmin = me?.role === "admin";

  async function grant() {
    const p = staff.find((x) => x.id === pick);
    if (!p) return;
    const perms: Partial<Record<PermKey, boolean>> = {};
    for (const d of STAFF_PERMS) perms[d.key] = d.key === "accounting";
    try {
      await update.mutateAsync({ id: p.id, patch: { permissions: perms } });
      toast(`${p.full_name || p.email} now has Accounting-only access`);
      setPick("");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not change access");
    }
  }

  return (
    <div className="aa-sec">
      <h3>Invite my accountant</h3>
      <p className="hint">Your accountant gets their own Motion login that opens only Accounting (read and work in invoices, payments, statements, reports and the VAT report), nothing else in Motion.</p>
      <div className="pb-grid">
        <div className="field">
          <label>Accountant's name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label>Firm</label>
          <input value={firm} onChange={(e) => setFirm(e.target.value)} />
        </div>
        <div className="field">
          <label>Email</label>
          <input value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      <button
        type="button"
        className="btn outline"
        disabled={save.isPending}
        onClick={async () => {
          try {
            await save.mutateAsync({ id: 1, accountant_name: name.trim() || null, accountant_firm: firm.trim() || null, accountant_email: email.trim() || null });
            toast("Accountant details saved");
          } catch (e) {
            error(e instanceof Error ? e.message : "Could not save");
          }
        }}
      >
        Save accountant details
      </button>
      <ol className="aa-steps">
        <li>
          Create their login in Supabase (Authentication › Users › Add user, with {email || "their email"}). Logins can't sign up as staff by
          themselves.
        </li>
        <li>In Settings › Customers on Portal, set the new login to <b>Standard User</b>.</li>
        <li>
          Pick it below and click <b>Give Accounting-only access</b>: Accounting on, every other part of Motion off.
        </li>
      </ol>
      {isAdmin ? (
        <div className="aa-row">
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">— pick the login —</option>
            {staff.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name || p.email}
              </option>
            ))}
          </select>
          <button type="button" className="btn" disabled={!pick || update.isPending} onClick={grant}>
            Give Accounting-only access
          </button>
        </div>
      ) : (
        <p className="hint">Only an Admin can give a login access.</p>
      )}
      {accountants.length > 0 && (
        <p className="hint">
          Logins with Accounting access: <b>{accountants.map((p) => p.full_name || p.email).join(", ")}</b>
        </p>
      )}
    </div>
  );
}

function NoteSection({ settings, data, from, to }: { settings: AccountingSettings | null | undefined; data?: ReportData; from: string; to: string }) {
  const { toast, error } = useToast();
  const [to_, setTo] = useState(settings?.accountant_email ?? "");
  const [subject, setSubject] = useState(`Note from ExPac Forwarding`);
  const [body, setBody] = useState(`Hi ${settings?.accountant_name ?? ""},\n\n\n\nKind regards,\nExPac Forwarding`);
  const [attachPnl, setAttachPnl] = useState(false);
  const [attachVat, setAttachVat] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!to_ && settings?.accountant_email) setTo(settings.accountant_email);
  }, [settings, to_]);
  const notesQ = useQuery({
    queryKey: ["acc_accountant_notes"],
    retry: false,
    queryFn: async () => {
      const { data: rows } = await supabase.from("acc_accountant_notes").select("*").order("sent_at", { ascending: false }).limit(20);
      return (rows ?? []) as { id: string; subject: string; sent_to: string; sent_at: string; attachments: string[] }[];
    },
  });
  const b64 = (rows: (string | number)[][]) => {
    const esc = (v: string | number) => (typeof v === "number" ? v.toFixed(2) : `"${String(v).replace(/"/g, '""')}"`);
    return btoa(unescape(encodeURIComponent(rows.map((r) => r.map(esc).join(",")).join("\n"))));
  };

  async function send() {
    const list = to_.split(/[,;\s]+/).filter(Boolean);
    if (!list.length) return error("Add the accountant's email");
    setBusy(true);
    try {
      const attachments: { filename: string; content: string }[] = [];
      if (data && attachPnl) {
        const months = monthsBetween(from, to);
        attachments.push({ filename: `profit-and-loss-${from}-${to}.csv`, content: b64(pnlCsv(buildPnl(data, months), months)) });
      }
      if (data && attachVat) {
        attachments.push({ filename: `vat-report-${from}-${to}.csv`, content: b64(vatCsv(buildVat(data, from, to))) });
      }
      await sendMail({
        to: list,
        bcc: SUPPORT_BCC,
        subject,
        text: body,
        html: `<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;white-space:pre-line">${body.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>`,
        attachments,
      });
      await supabase.from("acc_accountant_notes").insert({ subject, body, sent_to: list.join(", "), attachments: attachments.map((a) => a.filename) });
      void notesQ.refetch();
      toast(`Sent to ${list.join(", ")}`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="aa-sec">
      <h3>Send a note to my accountant</h3>
      <div className="field">
        <label>To</label>
        <input value={to_} onChange={(e) => setTo(e.target.value)} placeholder="accountant@firm.co.za" />
      </div>
      <div className="field">
        <label>Subject</label>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="field">
        <label>Message</label>
        <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </div>
      <div className="aa-row">
        <label className="pc-agree">
          <input type="checkbox" checked={attachPnl} onChange={(e) => setAttachPnl(e.target.checked)} />
          <span>Attach Profit and Loss ({monthName(from)} – {monthName(to)}, CSV)</span>
        </label>
        <label className="pc-agree">
          <input type="checkbox" checked={attachVat} onChange={(e) => setAttachVat(e.target.checked)} />
          <span>Attach VAT report (same period, CSV)</span>
        </label>
        <button type="button" className="btn" disabled={busy} onClick={send} style={{ marginLeft: "auto" }}>
          {busy ? "Sending…" : "Send note"}
        </button>
      </div>
      {(notesQ.data ?? []).length > 0 && (
        <>
          <h4>Notes sent</h4>
          <table className="charge-table inv-list">
            <tbody>
              {(notesQ.data ?? []).map((n) => (
                <tr key={n.id}>
                  <td>{formatDateTime(n.sent_at)}</td>
                  <td>{n.subject}</td>
                  <td className="hint">{n.sent_to}</td>
                  <td className="hint">{n.attachments.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function PnlSection({ data, from, to }: { data: ReportData; from: string; to: string }) {
  const months = monthsBetween(from, to);
  const rows = useMemo(() => buildPnl(data, months), [data, months.join()]);
  return (
    <div className="aa-sec">
      <div className="aa-sec-head">
        <h3>Profit and Loss</h3>
        <button type="button" className="btn outline small" onClick={() => downloadCsv(`profit-and-loss-${from}-${to}.csv`, pnlCsv(rows, months))}>
          Export CSV
        </button>
      </div>
      <p className="hint">
        From Motion's data, in ZAR: invoices less credit notes, supplier invoices and Business Budget expenses. A management view, not
        the books (those stay in Sage).
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="charge-table aa-table">
          <thead>
            <tr>
              <th />
              {months.map((m) => (
                <th key={m}>{monthName(m)}</th>
              ))}
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={r.kind ? `aa-${r.kind}` : undefined}>
                <td>{r.label}</td>
                {r.kind === "head"
                  ? months.map((m) => <td key={m} />)
                  : r.values.map((v, i) => (
                      <td key={i} className={v < 0 ? "bk-out" : undefined}>
                        {v ? z(v) : "–"}
                      </td>
                    ))}
                <td>{r.kind === "head" ? "" : <b className={r.total < 0 ? "bk-out" : undefined}>{z(r.total)}</b>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BudgetSection({ data, from, to }: { data: ReportData; from: string; to: string }) {
  const rows = useMemo(() => {
    const m = new Map<string, { kind: string; cat: string; budget: number; actual: number }>();
    for (const b of data.budget) {
      const mo = b.occurred_on.slice(0, 7);
      if (mo < from || mo > to || b.category === "Balance Brought Forward") continue;
      const k = `${b.kind}|${b.category ?? "Other"}`;
      const r = m.get(k) ?? { kind: b.kind, cat: b.category ?? "Other", budget: 0, actual: 0 };
      r.budget += Number(b.amount);
      r.actual += Number(b.amount_paid);
      m.set(k, r);
    }
    return [...m.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.cat.localeCompare(b.cat));
  }, [data, from, to]);
  const csv = () =>
    downloadCsv(`budget-report-${from}-${to}.csv`, [["Type", "Category", "Budget", "Actual (paid)", "Variance"], ...rows.map((r) => [r.kind, r.cat, r.budget, r.actual, r.budget - r.actual])]);
  return (
    <div className="aa-sec">
      <div className="aa-sec-head">
        <h3>Budget report</h3>
        <button type="button" className="btn outline small" onClick={csv}>
          Export CSV
        </button>
      </div>
      <p className="hint">Business Budget per category for the period: what was budgeted against what was actually paid.</p>
      {rows.length === 0 ? (
        <p className="hint">No budget lines in this period (Accounting › Budget &amp; Expenses).</p>
      ) : (
        <table className="charge-table aa-table">
          <thead>
            <tr>
              <th>Type</th>
              <th>Category</th>
              <th>Budget</th>
              <th>Actual (paid)</th>
              <th>Variance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.kind}${r.cat}`}>
                <td>{r.kind === "income" ? "Income" : "Expense"}</td>
                <td>{r.cat}</td>
                <td>{z(r.budget)}</td>
                <td>{z(r.actual)}</td>
                <td className={r.budget - r.actual < 0 ? "bk-out" : undefined}>{z(r.budget - r.actual)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function ShipmentsSection({ data, from, to }: { data: ReportData; from: string; to: string }) {
  const rows = useMemo(() => {
    const m = new Map<string, { jobId: string; ref: string; customer: string; income: number; cost: number }>();
    for (const d of data.docs) {
      if (!d.job_id || d.issue_date.slice(0, 7) < from || d.issue_date.slice(0, 7) > to) continue;
      const r = m.get(d.job_id) ?? { jobId: d.job_id, ref: d.job?.reference ?? "", customer: d.customer?.company ?? "", income: 0, cost: 0 };
      // Disbursements (customs duty, customs VAT) count on both sides: the
      // agent's invoice for them is a supplier cost, so the amount recharged
      // to the customer is counted as invoiced too.
      const v = docZar(d);
      r.income += v.net + v.disb;
      m.set(d.job_id, r);
    }
    for (const s of data.supplier) {
      const r = m.get(s.job_id);
      if (r) r.cost += supplierZar(s, data.rates).net;
    }
    return [...m.values()].map((r) => ({ ...r, gp: r.income - r.cost })).sort((a, b) => b.gp - a.gp);
  }, [data, from, to]);
  const tot = rows.reduce((s, r) => ({ income: s.income + r.income, cost: s.cost + r.cost }), { income: 0, cost: 0 });
  return (
    <div className="aa-sec">
      <div className="aa-sec-head">
        <h3>Profit per shipment</h3>
        <button
          type="button"
          className="btn outline small"
          onClick={() =>
            downloadCsv(`profit-per-shipment-${from}-${to}.csv`, [
              ["Shipment", "Customer", "Invoiced (excl. VAT, incl. disbursements)", "Supplier costs", "Gross profit", "GP %"],
              ...rows.map((r) => [r.ref, r.customer, r.income, r.cost, r.gp, r.income ? (r.gp / r.income) * 100 : 0]),
            ])
          }
        >
          Export CSV
        </button>
      </div>
      <p className="hint">
        Shipments invoiced in the period: invoiced excl. VAT (less credit notes, disbursements such as customs duty and customs VAT
        included) against all their supplier invoices.
      </p>
      <table className="charge-table aa-table">
        <thead>
          <tr>
            <th>Shipment</th>
            <th>Customer</th>
            <th>Invoiced</th>
            <th>Supplier costs</th>
            <th>Gross profit</th>
            <th>GP %</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.ref}>
              <td>
                <Link className="ref-link" to={`/jobs/${r.jobId}`}>
                  {r.ref}
                </Link>
              </td>
              <td>{r.customer}</td>
              <td>{z(r.income)}</td>
              <td>{r.cost ? z(r.cost) : <span className="hint">no supplier invoice yet</span>}</td>
              <td className={r.gp < 0 ? "bk-out" : undefined}>
                <b>{z(r.gp)}</b>
              </td>
              <td>{r.income ? `${((r.gp / r.income) * 100).toFixed(1)}%` : "-"}</td>
            </tr>
          ))}
          <tr className="aa-grand">
            <td>Total</td>
            <td />
            <td>{z(tot.income)}</td>
            <td>{z(tot.cost)}</td>
            <td>{z(tot.income - tot.cost)}</td>
            <td>{tot.income ? `${(((tot.income - tot.cost) / tot.income) * 100).toFixed(1)}%` : "-"}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function TransactionsSection() {
  const links: [string, string, string][] = [
    ["/accounting/invoices", "Customer invoices & credit notes", "Every customer document, with outstanding and payment status"],
    ["/accounting/payments", "Payments received", "Customer payments and how they were allocated"],
    ["/accounting/creditors", "Supplier invoices", "Every supplier (creditor) invoice and what's still owed"],
    ["/accounting/banking", "Bank movements", "Cash in and out of each account with a running balance"],
    ["/accounting/statements", "Customer statements", "Statement per customer with ageing"],
    ["/accounting/age-analysis", "Age analysis", "Debtors and creditors ageing, in ZAR or per currency"],
  ];
  return (
    <div className="aa-sec">
      <h3>Transaction reports</h3>
      <div className="aa-links">
        {links.map(([to, label, hint]) => (
          <Link key={to} to={to} className="aa-link">
            <b>{label}</b>
            <span className="hint">{hint}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

function AuditSection() {
  const q = useQuery({
    queryKey: ["acc_audit_trail"],
    retry: false,
    queryFn: async () => {
      const [a, p] = await Promise.all([
        supabase.from("ar_audit_log").select("id, document_id, action, actor_id, at, after_json").not("action", "like", "line_%").order("at", { ascending: false }).limit(300),
        supabase.from("profiles").select("id, full_name, email"),
      ]);
      const names = new Map(((p.data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((x) => [x.id, x.full_name || x.email || ""]));
      return ((a.data ?? []) as { id: string; document_id: string; action: string; actor_id: string | null; at: string; after_json: Record<string, unknown> | null }[]).map((r) => ({
        ...r,
        who: (r.actor_id && names.get(r.actor_id)) || "System",
        doc: String(r.after_json?.doc_number ?? r.after_json?.receipt_id ?? ""),
      }));
    },
  });
  const LABEL: Record<string, string> = {
    insert: "Draft created",
    update: "Draft edited",
    delete: "Draft deleted",
    finalise: "Finalised",
    pdf_stored: "PDF stored",
    emailed: "Emailed",
    payment: "Payment allocated",
    deposit_applied: "Deposit applied",
    credited: "Credit note issued",
  };
  return (
    <div className="aa-sec">
      <h3>Audit trail</h3>
      <p className="hint">Every change to customer documents (latest 300): who did what and when. Finalised documents can't be changed by anyone.</p>
      {q.isLoading ? (
        <Loading />
      ) : (
        <table className="charge-table aa-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>Document</th>
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((r) => (
              <tr key={r.id}>
                <td>{formatDateTime(r.at)}</td>
                <td>{r.who}</td>
                <td>{LABEL[r.action] ?? r.action}</td>
                <td>
                  <Link to={`/accounting/invoices/${r.document_id}`} className="ref-link">
                    {r.doc || "open"}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Rows for the VAT report's CSV (download and the accountant's email). */
function vatCsv(v: VatSummary): (string | number)[][] {
  const net = v.output - v.creditOutput - v.input;
  return [
    ["Output VAT", r2(v.output)],
    ["Less credit notes", r2(-v.creditOutput)],
    ["Input VAT (supplier invoices)", r2(-v.input)],
    ["Net VAT", r2(net)],
    ["Customs VAT disbursed for customers (VAT adjustment, info)", r2(v.adj)],
    [],
    ["Shipment", "VAT code", "Output (billed to customer)", "Input (supplier invoices)", "Output less input"],
    ...v.ships.flatMap((c) => [
      [c.ref, "VAT 15%", r2(c.outVat), r2(c.inVat), r2(c.outVat - c.inVat)],
      ...(c.billedCvat || c.paidCvat ? [[c.ref, "Customs VAT (VAT adjustment)", r2(c.billedCvat), r2(c.paidCvat), r2(c.billedCvat - c.paidCvat)]] : []),
      ...(c.billedDuty || c.paidDuty ? [[c.ref, "Customs duty", r2(c.billedDuty), r2(c.paidDuty), r2(c.billedDuty - c.paidDuty)]] : []),
    ]),
    [],
    ["Date", "Document", "Customer", "VAT code", "Net (R)", "VAT (R)"],
    ...v.docs.flatMap((d) => [
      [d.date, `${d.type} ${d.ref}`, d.party, "", r2(d.net), r2(d.vat)],
      ...d.parts.map((p) =>
        p.code === "ADJ"
          ? ["", "", "", VAT_CODE_NAME.ADJ, r2(p.net + p.vat), `${r2(p.net + p.vat)} (disbursed, not output VAT)`]
          : ["", "", "", VAT_CODE_NAME[p.code] ?? p.code, r2(p.net), r2(p.vat)],
      ),
    ]),
    [],
    ["Date", "Supplier invoice", "Shipment", "Net (R)", "of which customs duty", "of which customs VAT", "VAT code", "VAT (R)"],
    ...v.supplier.map((s) => [
      s.date,
      s.ref,
      s.party,
      r2(s.net),
      r2(s.duty),
      r2(s.customsVat),
      supplierCode(pctOf(s.net - s.duty - s.customsVat, s.vat)).label,
      r2(s.vat),
    ]),
  ];
}

/** A difference between billed and paid: zero, or over / under. */
function Diff({ v, entered }: { v: number; entered: boolean }) {
  if (Math.abs(v) < 0.01) return <span className="aa-ok">Balanced</span>;
  if (!entered && v > 0) return <span className="aa-warn">Not entered on the supplier invoice yet</span>;
  return <span className="aa-off">{v > 0 ? `Over billed ${z(v)}` : `Under billed ${z(-v)}`}</span>;
}

/** Customs duty / customs VAT on one supplier invoice (parts of its amount excl. VAT). */
function DutyVatEdit({ inv, onClose }: { inv: VatSummary["supplier"][number]; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const [duty, setDuty] = useState(inv.dutyCur ? String(inv.dutyCur) : "");
  const [cvat, setCvat] = useState(inv.customsVatCur ? String(inv.customsVatCur) : "");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const { error: e } = await supabase
      .from("partner_invoices")
      .update({ customs_duty: Number(duty) || 0, customs_vat: Number(cvat) || 0 })
      .eq("id", inv.id);
    setBusy(false);
    if (e) return error(e.message);
    qc.invalidateQueries({ queryKey: ["acc_report_data"] });
    toast(`${inv.ref} updated`);
    onClose();
  }
  return (
    <Modal
      title={`Customs duty / VAT on ${inv.ref}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={busy} onClick={save}>
            Save
          </button>
        </>
      }
    >
      <p className="hint">
        How much of this invoice ({inv.currency} {inv.netCur.toFixed(2)} excl. VAT) is customs duty and customs VAT paid to SARS for the customer, in{" "}
        {inv.currency}.
      </p>
      <div className="grid2">
        <div className="field">
          <label>Customs duty</label>
          <input type="number" step="0.01" value={duty} onChange={(e) => setDuty(e.target.value)} placeholder="0.00" autoFocus />
        </div>
        <div className="field">
          <label>Customs VAT</label>
          <input type="number" step="0.01" value={cvat} onChange={(e) => setCvat(e.target.value)} placeholder="0.00" />
        </div>
      </div>
    </Modal>
  );
}

function VatSection({ data, from, to }: { data: ReportData; from: string; to: string }) {
  const v = useMemo(() => buildVat(data, from, to), [data, from, to]);
  const net = v.output - v.creditOutput - v.input;
  const [editing, setEditing] = useState<VatSummary["supplier"][number] | null>(null);
  const unbal = v.ships.filter((c) => Math.abs(c.billedDuty - c.paidDuty) >= 0.01 || Math.abs(c.billedCvat - c.paidCvat) >= 0.01);
  const waiting = unbal.filter((c) => !c.dutyEntered).length;
  const off = unbal.length - waiting;
  return (
    <div className="aa-sec">
      <div className="aa-sec-head">
        <h3>VAT report</h3>
        <button type="button" className="btn outline small" onClick={() => downloadCsv(`vat-report-${from}-${to}.csv`, vatCsv(v))}>
          Export CSV
        </button>
      </div>
      <p className="hint">
        For {monthName(from)} – {monthName(to)}, in ZAR, to hand to the accountant for the VAT201. Sage remains the VAT return of record.
      </p>
      <div className="aa-vat">
        <div>
          <span>Output VAT (tax invoices)</span>
          <b>{z(v.output)}</b>
        </div>
        <div>
          <span>Less credit notes</span>
          <b>-{z(v.creditOutput)}</b>
        </div>
        <div>
          <span>Input VAT (supplier invoices)</span>
          <b>-{z(v.input)}</b>
        </div>
        <div className="grand">
          <span>{net >= 0 ? "VAT payable to SARS" : "VAT refundable"}</span>
          <b>{z(Math.abs(net))}</b>
        </div>
      </div>
      <p className="hint">
        Customs VAT paid on behalf of customers (CU-02, VAT adjustment) in this period: {z(v.adj)}. Shown for the accountant's adjustment, not in the
        totals above.
      </p>

      <h4>VAT per shipment</h4>
      <p className="hint">
        Each shipment's output VAT (billed to the customer) less its input VAT (supplier invoices), and its customs VAT and customs duty billed less
        what the supplier invoices carry for them, over all the shipment's documents. Customs VAT and duty should balance to zero.{" "}
        {off ? <b className="aa-off">{off} not balanced. </b> : null}
        {waiting ? <b className="aa-warn">{waiting} waiting for the duty / customs VAT on the supplier invoice (Set, below). </b> : null}
        {!unbal.length && v.ships.some((c) => c.billedDuty || c.billedCvat) ? <b className="aa-ok">All balanced.</b> : null}
      </p>
      <table className="charge-table aa-table">
        <thead>
          <tr>
            <th>Shipment</th>
            <th>VAT code</th>
            <th>Output (customer)</th>
            <th>Input (supplier)</th>
            <th>Calculation</th>
            <th>Result</th>
          </tr>
        </thead>
        {v.ships.map((c) => {
          const rows: { label: string; out: number; inp: number; check: boolean }[] = [{ label: "VAT 15%", out: c.outVat, inp: c.inVat, check: false }];
          if (c.billedCvat || c.paidCvat) rows.push({ label: "Customs VAT (VAT adjustment)", out: c.billedCvat, inp: c.paidCvat, check: true });
          if (c.billedDuty || c.paidDuty) rows.push({ label: "Customs duty", out: c.billedDuty, inp: c.paidDuty, check: true });
          return (
            <tbody key={c.jobId} className="aa-ship">
              {rows.map((r, i) => {
                const d = r.out - r.inp;
                return (
                  <tr key={r.label}>
                    {i === 0 && (
                      <td rowSpan={rows.length}>
                        <Link className="ref-link" to={`/jobs/${c.jobId}`}>
                          {c.ref}
                        </Link>
                      </td>
                    )}
                    <td>{r.label}</td>
                    <td>{z(r.out)}</td>
                    <td>{z(r.inp)}</td>
                    <td className="aa-calc">
                      {z(r.out)} − {z(r.inp)} = {z(d)}
                    </td>
                    <td>
                      {r.check ? (
                        <Diff v={d} entered={c.dutyEntered} />
                      ) : Math.abs(d) < 0.01 ? (
                        "Nil"
                      ) : d > 0 ? (
                        `Payable ${z(d)}`
                      ) : (
                        `Refundable ${z(-d)}`
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          );
        })}
      </table>

      <h4>Customer documents</h4>
      <table className="charge-table aa-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Document</th>
            <th>Customer</th>
            <th>VAT code</th>
            <th>Net</th>
            <th>Output VAT</th>
          </tr>
        </thead>
        {v.docs.map((d, i) => (
          <tbody key={i} className="aa-doc">
            <tr className="aa-head">
              <td>{formatDate(d.date)}</td>
              <td>
                {d.type} {d.ref}
              </td>
              <td>{d.party}</td>
              <td />
              <td>{z(d.net)}</td>
              <td>{z(d.vat)}</td>
            </tr>
            {d.parts.map((p) =>
              p.code === "ADJ" ? (
                <tr key={p.code} className="aa-code">
                  <td colSpan={3} />
                  <td>{VAT_CODE_NAME.ADJ}</td>
                  <td>{z(p.net + p.vat)}</td>
                  <td>customs VAT, not output VAT</td>
                </tr>
              ) : (
                <tr key={p.code} className="aa-code">
                  <td colSpan={3} />
                  <td>{VAT_CODE_NAME[p.code] ?? p.code}</td>
                  <td>{z(p.net)}</td>
                  <td>{z(p.vat)}</td>
                </tr>
              ),
            )}
          </tbody>
        ))}
      </table>

      <h4>Supplier invoices</h4>
      <table className="charge-table aa-table">
        <thead>
          <tr>
            <th>Date</th>
            <th>Invoice</th>
            <th>Shipment</th>
            <th>Net</th>
            <th>Customs duty / VAT</th>
            <th>VAT code</th>
            <th>Input VAT</th>
          </tr>
        </thead>
        <tbody>
          {v.supplier.map((s) => {
            const code = supplierCode(pctOf(s.net - s.duty - s.customsVat, s.vat));
            return (
              <tr key={s.id}>
                <td>{formatDate(s.date)}</td>
                <td>{s.ref}</td>
                <td>
                  <Link className="ref-link" to={`/jobs/${s.jobId}`}>
                    {s.party}
                  </Link>
                </td>
                <td>{z(s.net)}</td>
                <td>
                  <button type="button" className="aa-dutybtn" onClick={() => setEditing(s)} title="Set the customs duty and customs VAT on this invoice">
                    {s.duty || s.customsVat ? `${z(s.duty)} / ${z(s.customsVat)}` : "Set"}
                  </button>
                </td>
                <td className={code.odd ? "aa-off" : undefined}>{code.label}</td>
                <td>{z(s.vat)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editing && <DutyVatEdit inv={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

/* ---------------- Page ---------------- */

export default function AccountantsArea() {
  const settingsQ = useAccountingSettings();
  const dataQ = useReportData();
  const [section, setSection] = useState<Section>("invite");
  const [from, setFrom] = useState(addMonths(thisMonth(), -11));
  const [to, setTo] = useState(thisMonth());
  const needsData = !["invite", "transactions", "audit"].includes(section);
  // VAT periods: the last two whole months by default.
  const setVatPeriod = () => {
    setFrom(addMonths(thisMonth(), -2));
    setTo(addMonths(thisMonth(), -1));
  };

  return (
    <>
      <PageHeader eyebrow="Accounting" title="Accountant's Area" />
      <div className="aa-layout">
        <nav className="panel aa-menu">
          {MENU.map((m) => (
            <div key={m.key}>
              {m.group && <div className="aa-group">{m.group}</div>}
              <button
                type="button"
                className={section === m.key ? "on" : undefined}
                onClick={() => {
                  setSection(m.key);
                  if (m.key === "vat") setVatPeriod();
                }}
              >
                {m.label}
              </button>
            </div>
          ))}
        </nav>
        <div className="panel aa-body">
          {needsData && (
            <div className="aa-period">
              <span className="hint">Period</span>
              <select value={from} onChange={(e) => setFrom(e.target.value)}>
                {MONTH_OPTIONS.filter((m) => m <= to).map((m) => (
                  <option key={m} value={m}>
                    {monthLong(m)}
                  </option>
                ))}
              </select>
              <span>to</span>
              <select value={to} onChange={(e) => setTo(e.target.value)}>
                {MONTH_OPTIONS.filter((m) => m >= from).map((m) => (
                  <option key={m} value={m}>
                    {monthLong(m)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {section === "invite" && <InviteSection settings={settingsQ.data} />}
          {section === "note" && <NoteSection settings={settingsQ.data} data={dataQ.data} from={from} to={to} />}
          {section === "transactions" && <TransactionsSection />}
          {section === "audit" && <AuditSection />}
          {needsData && section !== "note" &&
            (dataQ.isLoading ? (
              <Loading />
            ) : dataQ.error ? (
              <ErrorNote error={dataQ.error} />
            ) : dataQ.data ? (
              <>
                {section === "pnl" && <PnlSection data={dataQ.data} from={from} to={to} />}
                {section === "budget" && <BudgetSection data={dataQ.data} from={from} to={to} />}
                {section === "shipments" && <ShipmentsSection data={dataQ.data} from={from} to={to} />}
                {section === "vat" && <VatSection data={dataQ.data} from={from} to={to} />}
              </>
            ) : null)}
        </div>
      </div>
    </>
  );
}
