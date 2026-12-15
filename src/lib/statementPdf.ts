// The statement of account's print path and its PDF download. The PDF is made
// from the print page exactly as an invoice's is (buildPageSetPdf), but not
// stored: a statement is "as at" the day it is made.
import { formatDate } from "./format";
import { buildPageSetPdf, type QuoteAttachment } from "./quotePdf";

/** The statement's print page (StatementPrintPage), for links and the PDF.
 *  `portal`: the customer portal's own page, which takes the customer from
 *  the login (no id in the path). */
export function statementPrintPath(customerId: string, currency: string, portal = false): string {
  const cur = `?cur=${encodeURIComponent(currency)}`;
  return portal ? `/portal/statement/print${cur}` : `/accounting/statements/${encodeURIComponent(customerId)}/print${cur}`;
}

/** The statement's A4 PDF, built in the browser: filename + base64 content
 *  (the shape sendMail's attachments take). */
export function buildStatementPdf(customerId: string, currency: string, customerName: string, portal = false): Promise<QuoteAttachment> {
  const today = new Date().toISOString().slice(0, 10);
  return buildPageSetPdf(
    statementPrintPath(customerId, currency, portal),
    "Statement",
    `${customerName} ${formatDate(today).replace(/\//g, "-")}`,
  );
}

/** Build the statement's A4 PDF in the browser and download it. */
export async function downloadStatementPdf(customerId: string, currency: string, customerName: string, portal = false): Promise<void> {
  const pdf = await buildStatementPdf(customerId, currency, customerName, portal);
  const bytes = Uint8Array.from(atob(pdf.content), (ch) => ch.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = pdf.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
