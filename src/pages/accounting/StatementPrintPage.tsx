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
  ageing,
  daysPastDue,
  PAYMENT_STATUS_LABEL,
  useCustomerStatement,
  withBalance,
} from "../../lib/arLedger";
import { companyBlockFrom, partyRows, QuoteSheet, type QuoteSheetData, type SheetSection } from "../QuotePrintPage";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { useInvoiceCustomer, type InvoiceCustomer } from "./InvoicingTab";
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

/** The customer as the statement prints it (staff: the clients row). */
type StatementParty = InvoiceCustomer & {
  contact?: string | null;
  phone?: string | null;
  credit_limit?: number | null;
  /** Portal only: ExPac's banking details (accounting_settings is staff only). */
  bank_details?: string | null;
};

/** The portal's own customer and the banking details (0325). Before 0325 is
 *  applied it falls back to client_me, which has no billing fields. */
function usePortalStatementParty(enabled: boolean) {
  return useQuery({
    queryKey: ["portal_statement_party"],
    enabled,
    retry: false,
    queryFn: async (): Promise<StatementParty | null> => {
      const r = await supabase.rpc("portal_statement_party");
      if (!r.error && r.data) return r.data as StatementParty;
      const me = await supabase.from("client_me").select("id, company, contact, email, phone, address, vat_no").maybeSingle();
      if (!me.data) return null;
      return { ...(me.data as Partial<StatementParty>), bill_to_name: null, billing_email: null, payment_terms: null, billing_currency: null } as StatementParty;
    },
  });
}

/** `portal`: the customer portal's page (/portal/statement/print): the
 *  customer is the login's own, there is no Email button, and Back goes to
 *  the portal's invoices. */
export default function StatementPrintPage({ portal = false }: { portal?: boolean }) {
  const params0 = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { error } = useToast();
  const [busy, setBusy] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const currency = params.get("cur") ?? "ZAR";
  const partyQ = usePortalStatementParty(portal);
  const customerQ = useInvoiceCustomer(portal ? undefined : params0.id);
  const id = portal ? partyQ.data?.id : params0.id;
  const st = useCustomerStatement(id, currency);
  const settingsQ = useCompanySettings();
  const accQ = useAccountingSettings();
  const c: StatementParty | null | undefined = portal ? partyQ.data : customerQ.data;
  const name = c?.bill_to_name || c?.company || "Customer";

  // The browser's Print → Save as PDF proposes "Statement - The Carbon Hub".
  useEffect(() => {
    const previous = document.title;
    if (c) document.title = docName("Statement", name);
    return () => {
      document.title = previous;
    };
  }, [c, name]);

  if (st.isLoading || partyQ.isLoading || customerQ.isLoading || settingsQ.isLoading || accQ.isLoading)
    return <div className="center-note">Loading…</div>;
  if (st.error || !st.data || !c || !id) return <div className="center-note">Statement not found</div>;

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
  const bankText = portal ? c.bank_details : accQ.data?.bank_details;
  if (bankText?.trim()) company.bank = bankText.split(/\r?\n/).filter(Boolean);

  const cx = c;
  const agingCols: [string, number][] = [
    ["120+ Days", age[4]],
    ["90 Days", age[3]],
    ["60 Days", age[2]],
    ["30 Days", age[1]],
    ["Current", age[0]],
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
          <th className="n">Status</th>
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
              <td className="n">{PAYMENT_STATUS_LABEL[o.payment_status]}</td>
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
    // No summary strip at the top: balance, paid and ageing are in the strip
    // above the footer, the rest beside the TO block.
    shipment: [],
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
        ["Attention", cx.contact || c.bill_to_name || "—"],
        ["Contact Number", cx.phone || "—"],
        ["Email Address", c.billing_email || c.email || "—"],
        ["Currency", currency],
        ["Balance Due", fmt(balance)],
        ["Payment Terms", c.payment_terms || "—"],
        ["Credit Limit", fmt(Number(cx.credit_limit) || 0)],
      ],
      totals: [],
      money: fmt,
      sections,
      footer: (page, pages) => (
        <div className="st-foot">
        {/* Ageing, above the footer's black line */}
        <table className="st-age">
          <colgroup>
            {/* seven equal columns: five ageing, Amount label, Amount value */}
            {Array.from({ length: 7 }).map((_, i) => (
              <col key={i} style={{ width: `${100 / 7}%` }} />
            ))}
          </colgroup>
          <tbody>
            <tr>
              {agingCols.map(([k]) => (
                <th key={k}>{k}</th>
              ))}
              <th className="st-age-tot">Amount Due</th>
              <td className="st-age-tot n">{fmt(balance)}</td>
            </tr>
            <tr>
              {agingCols.map(([k, v]) => (
                <td key={k}>{fmt(v)}</td>
              ))}
              <th className="st-age-tot">Amount Paid</th>
              <td className="st-age-tot n">{fmt(received)}</td>
            </tr>
          </tbody>
        </table>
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
              {unallocated > 0 && (
                <div className="row">
                  <span>Received, not yet allocated</span>
                  <span>{fmt(unallocated)}</span>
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
        </div>
      ),
    },
  };

  return (
    <div className="qs-wrap">
      <div className="qs-toolbar no-print">
        <BackButton onClick={() => (portal && window.history.length <= 1 ? navigate("/portal/invoices") : navigate(-1))} />
        <div style={{ display: "flex", gap: 8 }}>
          {["ZAR", "USD"].map((cur) => (
            <button
              key={cur}
              type="button"
              className={`btn ${cur === currency ? "" : "outline"}`}
              onClick={() => navigate(statementPrintPath(id, cur, portal), { replace: true })}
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
                await downloadStatementPdf(id, currency, name, portal);
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not make the PDF");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Building PDF…" : "Download PDF"}
          </button>
          {!portal && (
            <button className="btn outline" onClick={() => setEmailing(true)}>
              Email statement
            </button>
          )}
          <button className="btn" onClick={() => window.print()}>
            Print
          </button>
        </div>
      </div>
      <QuoteSheet data={data} />
      {emailing && !portal && <EmailStatement customerId={id} currency={currency} onClose={() => setEmailing(false)} />}
    </div>
  );
}
