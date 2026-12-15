// The statement of account's print path and its PDF download. The PDF is made
// from the print page exactly as an invoice's is (buildPageSetPdf), but not
// stored: a statement is "as at" the day it is made.
import { formatDate } from "./format";
import { buildPageSetPdf, type QuoteAttachment } from "./quotePdf";

/** The statement's print page (StatementPrintPage), for links and the PDF. */
export function statementPrintPath(customerId: string, currency: string): string {
  return `/accounting/statements/${encodeURIComponent(customerId)}/print?cur=${encodeURIComponent(currency)}`;
}

/** The statement's A4 PDF, built in the browser: filename + base64 content
 *  (the shape sendMail's attachments take). */
export function buildStatementPdf(customerId: string, currency: string, customerName: string): Promise<QuoteAttachment> {
  const today = new Date().toISOString().slice(0, 10);
  return buildPageSetPdf(statementPrintPath(customerId, currency), "Statement", `${customerName} ${formatDate(today).replace(/\//g, "-")}`);
}

/** Build the statement's A4 PDF in the browser and download it. */
export async function downloadStatementPdf(customerId: string, currency: string, customerName: string): Promise<void> {
  const pdf = await buildStatementPdf(customerId, currency, customerName);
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
