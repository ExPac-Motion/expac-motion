// A customer's statement in one currency (0261): ageing, open invoices and
// every transaction with a running balance. Used in Accounting ›
// Statements, its print page and the customer portal.
import { currencySymbol, formatDate } from "../../lib/format";
import { money } from "../../lib/arDocuments";
import {
  AGE_BUCKETS,
  ageing,
  daysPastDue,
  PAYMENT_STATUS_LABEL,
  withBalance,
  type Statement,
} from "../../lib/arLedger";

const KIND_LABEL = { invoice: "Tax invoice", credit_note: "Credit note", deposit: "Deposit", payment: "Payment" } as const;

export default function StatementView({
  statement,
  currency,
  onOpenDoc,
  compact,
}: {
  statement: Statement;
  currency: string;
  onOpenDoc?: (id: string) => void;
  compact?: boolean;
}) {
  const lines = withBalance(statement.lines ?? []);
  const balance = lines.length ? lines[lines.length - 1].balance : 0;
  const open = statement.open_items ?? [];
  const age = ageing(open);
  const ref = (id: string | null | undefined, label: string) =>
    id && onOpenDoc ? (
      <button type="button" className="ref-link" onClick={() => onOpenDoc(id)}>
        {label}
      </button>
    ) : (
      label
    );
  return (
    <div className="st-view">
      {/* Balance and ageing, one strip of equal tiles */}
      <div className="st-strip">
        <div className="st-tile st-tile-bal">
          <span>Balance due ({currencySymbol(currency)})</span>
          <b>{money(currency, balance)}</b>
          {Number(statement.unallocated) > 0 && (
            <small>incl. {money(currency, Number(statement.unallocated))} received, not yet allocated</small>
          )}
        </div>
        {AGE_BUCKETS.map((b, i) => (
          <div key={b} className={`st-tile${age[i] > 0 ? (i === 0 ? " due" : " late") : ""}`}>
            <span>{b}</span>
            <b>{age[i] ? money(currency, age[i]) : "–"}</b>
          </div>
        ))}
      </div>

      {!compact && open.length > 0 && (
        <section className="st-section">
          <h4>
            Open invoices <span className="st-count">{open.length}</span>
          </h4>
          <table className="st-table">
            <colgroup>
              <col style={{ width: "16%" }} />
              <col style={{ width: "12%" }} />
              <col style={{ width: "16%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "14%" }} />
              <col style={{ width: "14%" }} />
            </colgroup>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Date</th>
                <th>Due</th>
                <th className="n">Total</th>
                <th className="n">Paid / credited</th>
                <th className="n">Outstanding</th>
                <th className="c">Status</th>
              </tr>
            </thead>
            <tbody>
              {open.map((o) => {
                const late = daysPastDue(o.due_date);
                return (
                  <tr key={o.id}>
                    <td className="b">{ref(o.id, o.doc_number)}</td>
                    <td>{formatDate(o.issue_date)}</td>
                    <td>
                      {o.due_date ? formatDate(o.due_date) : "-"}
                      {late > 0 && <div className="st-late">{late} day{late === 1 ? "" : "s"} overdue</div>}
                    </td>
                    <td className="n">{money(currency, Number(o.total))}</td>
                    <td className="n">{money(currency, Number(o.paid) + Number(o.credited) + Number(o.deposit_applied))}</td>
                    <td className="n b">{money(currency, Number(o.outstanding))}</td>
                    <td className="c">
                      <span className={`inv-status pay-${o.payment_status.toLowerCase()}`}>{PAYMENT_STATUS_LABEL[o.payment_status]}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}

      <section className="st-section">
        <h4>Transactions</h4>
        {lines.length === 0 ? (
          <p className="hint">No transactions in {currency}.</p>
        ) : (
          <table className="st-table">
            <colgroup>
              <col style={{ width: "12%" }} />
              <col style={{ width: "12%" }} />
              <col style={{ width: "16%" }} />
              <col />
              <col style={{ width: "13%" }} />
              <col style={{ width: "13%" }} />
              <col style={{ width: "14%" }} />
            </colgroup>
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>Reference</th>
                <th>Description</th>
                <th className="n">Debit</th>
                <th className="n">Credit</th>
                <th className="n">Balance</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>{formatDate(l.tx_date)}</td>
                  <td>{KIND_LABEL[l.kind]}</td>
                  <td className="b">{ref(l.doc_id, l.reference ?? "")}</td>
                  <td>{l.description}</td>
                  <td className="n">{Number(l.debit) ? money(currency, Number(l.debit)) : ""}</td>
                  <td className="n">{Number(l.credit) ? money(currency, Number(l.credit)) : ""}</td>
                  <td className="n">{money(currency, l.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={6}>Closing balance</td>
                <td className="n">{money(currency, balance)}</td>
              </tr>
            </tfoot>
          </table>
        )}
      </section>
    </div>
  );
}
