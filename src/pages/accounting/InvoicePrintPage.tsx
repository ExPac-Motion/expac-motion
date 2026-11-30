// Tax invoice / credit note / deposit request on ExPac's letterhead (0259),
// laid out like the quotation (qs-* classes). The stored PDF is made from
// this page at finalise (buildPrintSheetPdf waits for data-ready).
// SARS tax invoice content: the words "Tax Invoice", ExPac's name, address
// and VAT number, the customer's name, address and VAT number, number and
// date, description, value, VAT and total.
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import BackButton from "../../components/BackButton";
import { COMPANY } from "../../lib/company";
import { formatDate } from "../../lib/format";
import { supabase } from "../../lib/supabase";
import { useCompanySettings } from "../../lib/hooks";
import { useAccountingSettings } from "../../lib/accounting";
import { lineAmounts, money, useArDocument, type ArLine } from "../../lib/arDocuments";
import { useInvoiceCustomer } from "./InvoicingTab";

const TITLE = { TAX_INVOICE: "TAX INVOICE", CREDIT_NOTE: "CREDIT NOTE", DEPOSIT_REQUEST: "DEPOSIT REQUEST - PRO FORMA" } as const;
const n2 = (v: number) => Number(v || 0).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface JobBits {
  reference: string;
  mode: string | null;
  origin: string | null;
  destination: string | null;
  vessel_name: string | null;
  carrier_name: string | null;
  awb_mbl: string | null;
  container_no: string | null;
}

export default function InvoicePrintPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useArDocument(id);
  const doc = q.data?.doc;
  const customerQ = useInvoiceCustomer(doc?.customer_id);
  const settingsQ = useCompanySettings();
  const accQ = useAccountingSettings();
  const jobQ = useQuery({
    queryKey: ["invoice_job", doc?.job_id],
    enabled: !!doc?.job_id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("jobs")
        .select("reference, mode, origin, destination, vessel_name, carrier_name, awb_mbl, container_no")
        .eq("id", doc?.job_id)
        .single();
      if (error) throw new Error(error.message);
      return data as JobBits;
    },
  });

  if (q.isLoading) return <div className="center-note">Loading…</div>;
  if (q.error || !doc) return <div className="center-note">Document not found</div>;

  const s = settingsQ.data;
  const company = s
    ? {
        headerName: s.legal_name,
        headerLine1: `Reg No: ${s.reg_no}  ·  Vat No: ${s.vat_no}  ·  Tel: ${s.tel}`,
        headerEmail: `Email: ${s.email}`,
        headerLine2: s.postal_address,
      }
    : COMPANY;
  const c = customerQ.data;
  const job = jobQ.data;
  const lines = q.data?.lines ?? [];
  const services = lines.filter((l) => !l.is_disbursement);
  const disb = lines.filter((l) => l.is_disbursement);
  const cur = doc.currency;
  const isDraft = doc.status === "DRAFT";
  const bank = accQ.data?.bank_details?.trim() ? accQ.data.bank_details.split(/\r?\n/) : COMPANY.bank;
  const ready =
    !settingsQ.isLoading && !accQ.isLoading && (!doc.customer_id || !customerQ.isLoading) && (!doc.job_id || !jobQ.isLoading);

  const group = (title: string, rows: ArLine[]) => {
    if (!rows.length) return null;
    let net = 0;
    let total = 0;
    return (
      <>
        <tr className="group">
          <td colSpan={7}>{title}</td>
        </tr>
        {rows.map((l, i) => {
          const a = lineAmounts(l);
          net += a.net;
          total += a.total;
          return (
            <tr key={`${title}-${i}`}>
              <td>
                {l.charge_code ? `${l.charge_code} - ` : ""}
                {l.description}
              </td>
              <td className="n">{n2(Number(l.quantity))}</td>
              <td className="n">{n2(Number(l.unit_price))}</td>
              <td className="n">
                {l.vat_code} {Number(l.vat_rate) ? `${n2(Number(l.vat_rate))}%` : ""}
              </td>
              <td className="n">{n2(a.net)}</td>
              <td className="n">{n2(a.vat)}</td>
              <td className="n">{n2(a.total)}</td>
            </tr>
          );
        })}
        <tr className="sub">
          <td className="n" colSpan={4}>
            Subtotal
          </td>
          <td className="n">{n2(net)}</td>
          <td />
          <td className="n">{n2(total)}</td>
        </tr>
      </>
    );
  };

  const info: [string, string][] = [
    ["Number", doc.doc_number ?? "DRAFT (not yet numbered)"],
    ["Date", formatDate(doc.issue_date)],
    ["Due date", doc.due_date ? formatDate(doc.due_date) : "-"],
    ["Customer reference", doc.customer_reference || "-"],
    ["Shipment", job?.reference ?? "-"],
    ["Mode", job?.mode ?? "-"],
    ["Origin", job?.origin ?? "-"],
    ["Destination", job?.destination ?? "-"],
    ["Vessel / flight", [job?.carrier_name, job?.vessel_name].filter(Boolean).join(" ") || "-"],
    ["B/L / AWB", job?.awb_mbl || "-"],
    ["Container", job?.container_no || "-"],
    ["Currency", cur],
  ];

  return (
    <div className="qs-wrap">
      <div className="qs-toolbar no-print">
        <BackButton onClick={() => navigate(-1)} />
        <button className="btn" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      <div className="qs-sheet inv-sheet" data-ready={ready ? "1" : undefined}>
        {isDraft && <div className="inv-watermark">DRAFT</div>}
        <div className="qs-companyhead">
          <img
            className="logo"
            src={COMPANY.logoPrint}
            alt="ExPac"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
            }}
          />
          <div className="qs-companyhead-text">
            <div className="name">
              {isDraft ? `DRAFT ${TITLE[doc.doc_type]}` : TITLE[doc.doc_type]}
              <br />
              {company.headerName}
            </div>
            <div className="lines">{company.headerLine1}</div>
            <div className="lines">
              {company.headerEmail}&nbsp; &middot; &nbsp;{company.headerLine2}
            </div>
          </div>
        </div>

        <div className="qs-bar">{doc.doc_type === "CREDIT_NOTE" ? "Credit Note" : "Invoice"} Information</div>
        <div className="qs-info" style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 4 }}>
          <div>
            <div className="k">Customer</div>
            <div className="v" style={{ whiteSpace: "pre-line" }}>
              {[c?.bill_to_name || c?.company, c?.address].filter(Boolean).join("\n")}
              {c?.vat_no ? `\nVAT No: ${c.vat_no}` : ""}
            </div>
          </div>
          <div>
            <div className="k">Supplier</div>
            <div className="v" style={{ whiteSpace: "pre-line" }}>
              {`${company.headerName}\n${company.headerLine2}\nVAT No: ${s?.vat_no ?? "4670306135"}`}
            </div>
          </div>
        </div>
        <div className="qs-info" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
          {info.map(([k, v]) => (
            <div key={k}>
              <div className="k">{k}</div>
              <div className="v">{v}</div>
            </div>
          ))}
        </div>

        {doc.reason && (
          <>
            <div className="qs-bar">Reason</div>
            <p style={{ fontSize: 11, margin: "4px 0" }}>{doc.reason}</p>
          </>
        )}

        <div className="qs-bar">Charges ({cur})</div>
        <table className="qs-charges inv-print-table">
          <colgroup>
            <col style={{ width: "34%" }} />
            <col style={{ width: "8%" }} />
            <col style={{ width: "12%" }} />
            <col style={{ width: "10%" }} />
            <col style={{ width: "12%" }} />
            <col style={{ width: "11%" }} />
            <col style={{ width: "13%" }} />
          </colgroup>
          <thead>
            <tr>
              <th>Service Description</th>
              <th className="n">Qty</th>
              <th className="n">Excl. Price</th>
              <th className="n">VAT</th>
              <th className="n">Excl. Total</th>
              <th className="n">VAT Amount</th>
              <th className="n">Incl. Total</th>
            </tr>
          </thead>
          <tbody>
            {group("Services", services)}
            {group("Disbursements (paid on your behalf)", disb)}
          </tbody>
        </table>

        {doc.notes && <p style={{ fontSize: 11, margin: "8px 0 0" }}>{doc.notes}</p>}

        <div className="qs-foot">
          <div className="bank">
            <h4>Banking Details</h4>
            {bank.map((b) => (
              <div key={b}>{b}</div>
            ))}
            {doc.doc_number && doc.doc_type !== "CREDIT_NOTE" && (
              <div style={{ marginTop: 4 }}>
                <b>Use {doc.doc_number} as your payment reference.</b>
              </div>
            )}
          </div>
          <div>
            <h4>Terms</h4>
            <p style={{ margin: 0, fontSize: "10.5px", whiteSpace: "pre-line" }}>
              {doc.due_date ? `Payment due by ${formatDate(doc.due_date)}.` : ""}
              {accQ.data?.invoice_footer ? `\n${accQ.data.invoice_footer}` : ""}
            </p>
          </div>
          <div className="qs-totals">
            <div className="row">
              <b>Total Exclusive:</b>
              <span>{money(cur, Number(doc.subtotal))}</span>
            </div>
            <div className="row">
              <b>Total VAT:</b>
              <span>{money(cur, Number(doc.vat_total))}</span>
            </div>
            <div className="row">
              <b>Total:</b>
              <span>{money(cur, Number(doc.total))}</span>
            </div>
            {Number(doc.deposit_applied) > 0 && (
              <div className="row">
                <b>Less: deposit received:</b>
                <span>-{money(cur, Number(doc.deposit_applied))}</span>
              </div>
            )}
            <div className="row grand">
              <span>{doc.doc_type === "CREDIT_NOTE" ? "Credit Total:" : "Balance Due:"}</span>
              <span>{money(cur, Number(doc.doc_type === "CREDIT_NOTE" ? doc.total : doc.balance_due))}</span>
            </div>
            {cur !== "ZAR" && (
              <div className="row">
                <b>ZAR equivalent:</b>
                <span>
                  {money("ZAR", Number(doc.total_zar))} @ {Number(doc.exchange_rate).toFixed(4)}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
