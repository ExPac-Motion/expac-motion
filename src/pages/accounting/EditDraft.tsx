// Open the right editor for a draft: tax invoice, deposit request or
// credit note (0259 / 0260).
import { lineTotalIncl } from "../../lib/calc";
import { useArDocument, type ArDocument } from "../../lib/arDocuments";
import InvoiceEditor from "./InvoiceEditor";
import CreditNoteEditor from "./CreditNoteEditor";
import { DepositRequestModal } from "./DepositModals";
import type { InvoiceCustomer } from "./InvoicingTab";
import type { Job, Quote } from "../../lib/types";

export default function EditDraft({
  doc,
  job,
  quote,
  customer,
  onClose,
}: {
  doc: ArDocument;
  job: Job;
  quote: Quote | null;
  customer: InvoiceCustomer | null;
  onClose: () => void;
}) {
  const q = useArDocument(doc.id);
  const invQ = useArDocument(doc.doc_type === "CREDIT_NOTE" ? doc.related_doc_id ?? undefined : undefined);
  if (!q.data) return null;
  const existing = { doc: q.data.doc, lines: q.data.lines };
  if (doc.doc_type === "DEPOSIT_REQUEST")
    return (
      <DepositRequestModal
        job={job}
        customerId={doc.customer_id}
        quotedZar={(quote?.quote_lines ?? []).reduce((s, l) => s + lineTotalIncl(l), 0)}
        existing={existing}
        onClose={onClose}
      />
    );
  if (doc.doc_type === "CREDIT_NOTE") {
    if (!invQ.data) return null;
    return <CreditNoteEditor invoice={invQ.data.doc} invoiceLines={invQ.data.lines} existing={existing} onClose={onClose} />;
  }
  return <InvoiceEditor job={job} quote={quote} customer={customer} existing={existing} onClose={onClose} />;
}
