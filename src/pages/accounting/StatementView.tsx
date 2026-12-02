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
  return (
    <div className="st-view">
      <div className="st-summary">
        <div className="st-balance">
          <span>Balance ({currencySymbol(currency)})</span>
          <b>{money(currency, balance)}</b>
          {Number(statement.unallocated) > 0 && (
            <span className="hint">incl. {money(currency, Number(statement.unallocated))} received not yet allocated</span>
          )}
        </div>
        <ul className="st-ageing">
          {AGE_BUCKETS.map((b, i) => (
            <li key={b} className={age[i] > 0 && i > 0 ? "late" : undefined}>
              <span>{b}</span>
              <b>{age[i] ? money(currency, age[i]) : "–"}</b>
            </li>
          ))}
        </ul>
      </div>

      {!compact && open.length > 0 && (
        <>
          <h4>Open invoices</h4>
          <table className="charge-table inv-list">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Date</th>
                <th>Due</th>
                <th>Total</th>
                <th>Paid / credited</th>
                <th>Outstanding</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {open.map((o) => {
                const late = daysPastDue(o.due_date);
                return (
                  <tr key={o.id}>
                    <td>
                      {onOpenDoc ? (
                        <button type="button" className="ref-link" onClick={() => onOpenDoc(o.id)}>
                          {o.doc_number}
                        </button>
                      ) : (
                        o.doc_number
                      )}
                    </td>
                    <td>{formatDate(o.issue_date)}</td>
                    <td>
                      {o.due_date ? formatDate(o.due_date) : "-"}
                      {late > 0 && <span className="st-late"> {late}d overdue</span>}
                    </td>
                    <td>{money(currency, Number(o.total))}</td>
                    <td>{money(currency, Number(o.paid) + Number(o.credited) + Number(o.deposit_applied))}</td>
                    <td>
                      <b>{money(currency, Number(o.outstanding))}</b>
                    </td>
                    <td>{PAYMENT_STATUS_LABEL[o.payment_status]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}

      <h4>Transactions</h4>
      {lines.length === 0 ? (
        <p className="hint">No transactions in {currency}.</p>
      ) : (
        <table className="charge-table inv-list st-lines">
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Reference</th>
              <th>Description</th>
              <th>Debit</th>
              <th>Credit</th>
              <th>Balance</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td>{formatDate(l.tx_date)}</td>
                <td>{KIND_LABEL[l.kind]}</td>
                <td>
                  {l.doc_id && onOpenDoc ? (
                    <button type="button" className="ref-link" onClick={() => onOpenDoc(l.doc_id as string)}>
                      {l.reference}
                    </button>
                  ) : (
                    l.reference
                  )}
                </td>
                <td>{l.description}</td>
                <td>{Number(l.debit) ? money(currency, Number(l.debit)) : ""}</td>
                <td>{Number(l.credit) ? money(currency, Number(l.credit)) : ""}</td>
                <td>{money(currency, l.balance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
