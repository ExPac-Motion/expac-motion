// Finalise a draft (number + lock in the database), then make the PDF from
// the print page and store it once. A PDF that fails to build doesn't undo
// the finalise: the document page offers "Make the PDF" again.
import { supabase } from "../../lib/supabase";
import { buildPageSetPdf } from "../../lib/quotePdf";
import { AR_TYPE_LABEL, finaliseDocument, storeDocumentPdf, syncQuoteFromInvoice, type ArDocType } from "../../lib/arDocuments";

export async function makeAndStorePdf(id: string): Promise<string> {
  const { data, error } = await supabase
    .from("ar_documents")
    .select("id, doc_number, issue_date, doc_type, pdf_path")
    .eq("id", id)
    .single();
  if (error) throw new Error(error.message);
  const d = data as { id: string; doc_number: string | null; issue_date: string; doc_type: ArDocType; pdf_path: string | null };
  if (d.pdf_path) return d.pdf_path;
  // Printed on the quotation sheet: one A4 page per sheet page.
  const pdf = await buildPageSetPdf(
    `/accounting/documents/${encodeURIComponent(id)}/print`,
    AR_TYPE_LABEL[d.doc_type],
    d.doc_number ?? id,
  );
  return storeDocumentPdf(d, pdf.content);
}

/** `onWarn` hears about a quote that couldn't be updated: the invoice is
 *  finalised either way. */
export async function finaliseAndStore(id: string, onWarn?: (message: string) => void): Promise<string> {
  const num = await finaliseDocument(id);
  // A tax invoice's quote takes the invoiced charges (syncQuoteFromInvoice).
  try {
    await syncQuoteFromInvoice(id);
  } catch (e) {
    onWarn?.(`${num} finalised, but its quote could not be updated: ${e instanceof Error ? e.message : "unknown error"}`);
  }
  try {
    await makeAndStorePdf(id);
  } catch {
    // Finalised either way; the PDF can be made again from the document page.
  }
  return num;
}
