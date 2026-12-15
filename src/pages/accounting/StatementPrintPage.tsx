// Statement of account (/accounting/statements/:id/print?cur=ZAR), printed on
// the same sheet as the tax invoice (QuoteSheet): letterhead, TO block, meta
// beside it, the invoice footer (banking, terms, summary) and one A4 page per
// .qs-page, so buildPageSetPdf makes its PDF exactly as it does an invoice's.
// What it lists: an account summary with ageing, the open invoices, then
// every invoice, credit note, deposit and payment with a running balance.
import { useEffect, useState, type ReactElement } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import BackButton from "../../components/BackButton";
import { useToast } from "../../components/Toast";
import { docName, formatDate } from "../../lib/format";
import { useCompanySettings } from "../../lib/hooks";
import { useAccountingSettings } from "../../lib/accounting";
import { money } from "../../lib/arDocuments";
import { packingTotals } from "../../lib/calc";
import { downloadStatementPdf, statementPrintPath } from "../../lib/statementPdf";
import {
  AGE_BUCKETS,
  ageing,
  daysPastDue,
  PAYMENT_STATUS_LABEL,
  useCustomerStatement,
  withBalance,
} from "../../lib/arLedger";
import { companyBlockFrom, partyRows, QuoteSheet, type QuoteSheetData, type SheetSection } from "../QuotePrintPage";
import { useInvoiceCustomer } from "./InvoicingTab";
import { bankPairs } from "./InvoicePrintPage";
import EmailStatement from "./EmailStatement";

const KIND_LABEL = { invoice: "Tax Invoice", credit_note: "Credit Note", deposit: "Deposit", payment: "Payment" } as const;
const today = () => new Date().toISOString().slice(0, 10);

const cols = (widths: number[]) => (
  <colgroup>
    {widths.map((w, i) => (
      <col key={i} style={{ width: `${w}%` }} />
    ))}
  </colgroup>
);

export default function StatementPrintPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { error } = useToast();
  const [busy, setBusy] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const currency = params.get("cur") ?? "ZAR";
  const st = useCustomerStatement(id, currency);
  const customerQ = useInvoiceCustomer(id);
  const settingsQ = useCompanySettings();
  const accQ = useAccountingSettings();
  const c = customerQ.data;
  const name = c?.bill_to_name || c?.company || "Customer";

  // The browser's Print → Save as PDF proposes "Statement - The Carbon Hub".
  useEffect(() => {
    const previous = document.title;
    if (c) document.title = docName("Statement", name);
    return () => {
      document.title = previous;
    };
  }, [c, name]);

  if (st.isLoading || customerQ.isLoading || settingsQ.isLoading || accQ.isLoading)
    return <div className="center-note">Loading…</div>;
  if (st.error || !st.data || !c) return <div className="center-note">Statement not found</div>;

  const fmt = (n: number) => money(currency, n);
  const lines = withBalance(st.data.lines ?? []);
  const balance = lines.length ? lines[lines.length - 1].balance : 0;
  const open = st.data.open_items ?? [];
  const age = ageing(open);
  const overdue = age.slice(1).reduce((s, n) => s + n, 0);
  const unallocated = Number(st.data.unallocated) || 0;
  const sum = (k: "invoice" | "credit_note" | "deposit" | "payment", side: "debit" | "credit") =>
    lines.filter((l) => l.kind === k).reduce((s, l) => s + Number(l[side]), 0);
  const invoiced = sum("invoice", "debit");
  const credited = sum("credit_note", "credit");
  const received = sum("payment", "credit") + sum("deposit", "credit");

  const company = companyBlockFrom(settingsQ.data);
  if (accQ.data?.bank_details?.trim()) company.bank = accQ.data.bank_details.split(/\r?\n/).filter(Boolean);

  // Account summary strip: balance and ageing, in the Shipment Information grid.
  const summary: [string, string][] = [
    ["Balance Due", fmt(balance)],
    ["Overdue", overdue > 0 ? fmt(overdue) : "—"],
    ["Received, Not Allocated", unallocated > 0 ? fmt(unallocated) : "—"],
    ...AGE_BUCKETS.map((b, i): [string, string] => [b, age[i] ? fmt(age[i]) : "—"]),
  ];

  const sections: SheetSection[] = [];
  if (open.length > 0) {
    sections.push({
      kind: "st-open",
      barLabel: "Open Invoices",
      tableClass: "qs-charges qs-stmt",
      colgroup: cols([16, 13, 17, 14, 15, 14, 11]),
      head: (
        <tr>
          <th>Invoice</th>
          <th>Date</th>
          <th>Due Date</th>
          <th className="n">Total</th>
          <th className="n">Paid / Credited</th>
          <th className="n">Outstanding</th>
          <th>Status</th>
        </tr>
      ),
      rows: open.map((o) => {
        const late = daysPastDue(o.due_date);
        return {
          key: `open:${o.id}`,
          node: (mk?: string): ReactElement => (
            <tr data-mk={mk}>
              <td>
                <b>{o.doc_number}</b>
              </td>
              <td>{formatDate(o.issue_date)}</td>
              <td>
                {o.due_date ? formatDate(o.due_date) : "—"}
                {late > 0 && <span className="st-late"> · {late}d overdue</span>}
              </td>
              <td className="n">{fmt(Number(o.total))}</td>
              <td className="n">{fmt(Number(o.paid) + Number(o.credited) + Number(o.deposit_applied))}</td>
              <td className="n">
                <b>{fmt(Number(o.outstanding))}</b>
              </td>
              <td>{PAYMENT_STATUS_LABEL[o.payment_status]}</td>
            </tr>
          ),
        };
      }),
      tailFoot: (
        <tr className="sub">
          <td className="n" colSpan={5}>
            Total Outstanding
          </td>
          <td className="n">{fmt(open.reduce((s, o) => s + Number(o.outstanding), 0))}</td>
          <td />
        </tr>
      ),
      tail: <div />,
    });
  }
  sections.push({
    kind: "st-tx",
    barLabel: "Statement of Account",
    tableClass: "qs-charges qs-stmt",
    colgroup: cols([11, 12, 14, 27, 12, 12, 12]),
    head: (
      <tr>
        <th>Date</th>
        <th>Type</th>
        <th>Reference</th>
        <th>Description</th>
        <th className="n">Debit</th>
        <th className="n">Credit</th>
        <th className="n">Balance</th>
      </tr>
    ),
    rows: lines.length
      ? lines.map((l, i) => ({
          key: `tx:${i}`,
          node: (mk?: string): ReactElement => (
            <tr data-mk={mk}>
              <td>{formatDate(l.tx_date)}</td>
              <td>{KIND_LABEL[l.kind]}</td>
              <td>{l.reference || "—"}</td>
              <td>{l.description}</td>
              <td className="n">{Number(l.debit) ? fmt(Number(l.debit)) : ""}</td>
              <td className="n">{Number(l.credit) ? fmt(Number(l.credit)) : ""}</td>
              <td className="n">{fmt(l.balance)}</td>
            </tr>
          ),
        }))
      : [
          {
            key: "tx:none",
            node: (mk?: string): ReactElement => (
              <tr data-mk={mk}>
                <td colSpan={7}>No transactions in {currency}.</td>
              </tr>
            ),
          },
        ],
    tailFoot: (
      <tr className="sub">
        <td className="n" colSpan={6}>
          Closing Balance
        </td>
        <td className="n">{fmt(balance)}</td>
      </tr>
    ),
    tail: <div />,
  });

  const data: QuoteSheetData = {
    company,
    customerName: name.toUpperCase(),
    clientRows: partyRows(c as Parameters<typeof partyRows>[0]),
    shipment: summary,
    reference: `statement:${id}:${currency}`,
    mode: "",
    createdAt: today(),
    validUntil: null,
    origin: null,
    destination: null,
    packingRows: [],
    vFactor: 1,
    pack: packingTotals([], 1),
    groups: [],
    sellCurrency: null,
    fx: { usd: 0, cny: 0, eur: 0 },
    doc: {
      title: "STATEMENT OF ACCOUNT",
      hideRoute: true,
      infoLabel: "Account Summary",
      meta: [
        ["Statement Date", formatDate(today())],
        ["Currency", currency],
        ["Payment Terms", c.payment_terms || "—"],
        ["Balance Due", fmt(balance)],
      ],
      totals: [],
      money: fmt,
      sections,
      footer: (page, pages) => (
        <div className="inv-foot">
          <div className="inv-foot-cols">
            <div className="inv-foot-bank">
              <h4>Banking Details</h4>
              {bankPairs(company.bank).map(([k, v], i) => (
                <div key={i}>{k ? `${k}: ${v}` : v}</div>
              ))}
            </div>
            <div className="inv-foot-terms">
              <h4>Payment &amp; Trading Terms</h4>
              <p>All services rendered are subject to ExPac Forwarding&rsquo;s applicable agreed Standard Trading Conditions.</p>
              <p>Any changes to our banking details must be independently verified before payment.</p>
            </div>
            <div className="inv-foot-ref">
              <span>Payment Reference:</span>
              <b>Invoice number(s) paid</b>
            </div>
            <div className="inv-foot-brand">
              <span className="inv-foot-pill">Excellence in Motion.</span>
              <span>www.expac.co.za</span>
            </div>
            <div className="inv-foot-sum">
              <h4>Statement Summary</h4>
              <div className="row">
                <span>Invoiced</span>
                <span>{fmt(invoiced)}</span>
              </div>
              <div className="row">
                <span>Payments &amp; Deposits</span>
                <span>{received > 0 ? `-${fmt(received)}` : fmt(0)}</span>
              </div>
              {credited > 0 && (
                <div className="row">
                  <span>Credit Notes</span>
                  <span>-{fmt(credited)}</span>
                </div>
              )}
              <div className="inv-foot-due">
                <div className="lbl">Balance Due ({currency})</div>
                <div className="amt">{fmt(balance)}</div>
                <div className="due">{overdue > 0 ? `Overdue: ${fmt(overdue)}` : `As at ${formatDate(today())}`}</div>
              </div>
            </div>
          </div>
          <div className="inv-foot-bar">
            <span>Generated by ExPac Motion</span>
            <span>
              Page {page} of {pages}
            </span>
          </div>
        </div>
      ),
    },
  };

  return (
    <div className="qs-wrap">
      <div className="qs-toolbar no-print">
        <BackButton onClick={() => navigate(-1)} />
        <div style={{ display: "flex", gap: 8 }}>
          {["ZAR", "USD"].map((cur) => (
            <button
              key={cur}
              type="button"
              className={`btn ${cur === currency ? "" : "outline"}`}
              onClick={() => navigate(statementPrintPath(id!, cur), { replace: true })}
            >
              {cur}
            </button>
          ))}
          <button
            className="btn outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await downloadStatementPdf(id!, currency, name);
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not make the PDF");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Building PDF…" : "Download PDF"}
          </button>
          <button className="btn outline" onClick={() => setEmailing(true)}>
            Email statement
          </button>
          <button className="btn" onClick={() => window.print()}>
            Print
          </button>
        </div>
      </div>
      <QuoteSheet data={data} />
      {emailing && <EmailStatement customerId={id!} currency={currency} onClose={() => setEmailing(false)} />}
    </div>
  );
}
