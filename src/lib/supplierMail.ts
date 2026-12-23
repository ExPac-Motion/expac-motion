// Supplier emails and the website thank-you from the Outbox (0288 / 0290).
// Used by Control Tower › Outbox (preview + send) and by
// functions/api/outbox-send (automatic), so it stays free of browser code.
// Shipment mails use the exact Shipment Comms format with the saved email
// signature (buildSupplierCommsEmail). Suppliers never see the customer's
// name or PO; transporters don't get the shipping line / vessel / container.
import { EMAIL_BODY_STYLE, PUBLIC_APP_URL, emailButtonHtml } from "./mailStyle";
import { buildSupplierCommsEmail } from "./mailTemplates";

export interface SupplierMailJob {
  id: string;
  reference: string;
  mode: string | null;
  origin: string | null;
  destination: string | null;
  etd: string | null;
  eta: string | null;
  etb?: string | null;
  provisional_delivery_date?: string | null;
  shipment_status: string | null;
  shipping_line?: string | null;
  vessel_name?: string | null;
  voyage_no?: string | null;
  carrier_name?: string | null;
  awb_mbl?: string | null;
  container_no?: string | null;
  supplier?: { company: string } | null;
}

export interface SupplierMailInput {
  /** Workflow label, e.g. "Documents needed". */
  label: string;
  /** Workflow key, e.g. "supplier.assigned" (sets the subject). */
  workflowKey?: string | null;
  partnerKind: string;
  /** Every service this supplier has on the shipment, e.g. ["clearing_agent",
   *  "transporter"]: one email lists them all (Assigned As). */
  roles?: string[];
  company: string;
  remarks: string;
  job?: SupplierMailJob | null;
  /** Rates request reminder: the quotation number and the reply token. */
  quoteRef?: string | null;
  rfqToken?: string | null;
  /** The saved email signature (Settings › Email), as in Shipment Comms. */
  signatureHtml?: string | null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const FALLBACK_SIGN = "Kind regards\nExPac Forwarding\nsupport@expac.co.za | +27 (0) 11 568 8281";

/** The saved signature as plain text (for the text part). */
function sigText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(tr|p|div|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** "ExPac Forwarding | New Shipment Assigned: SEA789213". */
export function supplierSubject(i: Pick<SupplierMailInput, "label" | "workflowKey" | "job" | "quoteRef">): string {
  const ref = i.job?.reference ?? i.quoteRef ?? "";
  if (i.workflowKey === "supplier.assigned") return `ExPac Forwarding | New Shipment Assigned: ${ref}`;
  if (i.workflowKey === "supplier.rfq_reminder") return `Rates request ${ref}, reminder: ExPac Forwarding`;
  return `Shipment ${ref}, ${i.label}: ExPac Forwarding`;
}

/** Website enquiry acknowledgement (0289): a short thank you, signed with
 *  the saved signature. */
export function buildAckEmail(i: {
  company?: string | null;
  contact?: string | null;
  remarks: string;
  signatureHtml?: string | null;
}): { subject: string; html: string; text: string } {
  const name = (i.contact || "").trim().split(/\s+/)[0] || (i.company || "").trim() || "there";
  const sig = i.signatureHtml?.trim();
  const html =
    `<div style="${EMAIL_BODY_STYLE}">` +
    `<p>Good day ${esc(name)},</p>` +
    `<p>${esc(i.remarks).replace(/\n/g, "<br>")}</p>` +
    (sig ? `<p>Thank you,</p>${sig}` : `<p>${esc(FALLBACK_SIGN).replace(/\n/g, "<br>")}</p>`) +
    `</div>`;
  const text = `Good day ${name},\n\n${i.remarks}\n\n${sig ? `Thank you,\n${sigText(sig)}` : FALLBACK_SIGN}`;
  return { subject: "Thank you for your enquiry: ExPac Forwarding", html, text };
}

export function buildSupplierEmail(i: SupplierMailInput): { subject: string; html: string; text: string } {
  const subject = supplierSubject(i);
  // A shipment: the Shipment Comms format.
  if (i.job) {
    const mail = buildSupplierCommsEmail(
      i.job as unknown as Parameters<typeof buildSupplierCommsEmail>[0],
      { company: i.company, partnerKind: i.partnerKind, roles: i.roles, message: i.remarks, subject },
      i.signatureHtml,
    );
    return { subject: mail.subject, html: mail.html, text: mail.text };
  }
  // A rates request reminder (no shipment yet): message, reply button, signature.
  const sig = i.signatureHtml?.trim();
  const button = i.rfqToken
    ? emailButtonHtml(`${PUBLIC_APP_URL}/rfq/reply/${i.rfqToken}`, "Reply with your rates", "#02a5aa")
    : "";
  const html =
    `<div style="${EMAIL_BODY_STYLE}">` +
    `<p>Good day ${esc(i.company || "partner")},</p>` +
    `<p>${esc(i.remarks).replace(/\n/g, "<br>")}</p>` +
    (i.quoteRef ? `<p><b>Request for rates:</b> ${esc(i.quoteRef)}</p>` : "") +
    (button ? `<p>${button}</p>` : "") +
    (sig ? `<p>Thank you,</p>${sig}` : `<p>${esc(FALLBACK_SIGN).replace(/\n/g, "<br>")}</p>`) +
    `</div>`;
  const text =
    `Good day ${i.company || "partner"},\n\n${i.remarks}` +
    (i.quoteRef ? `\n\nRequest for rates: ${i.quoteRef}` : "") +
    (i.rfqToken ? `\n\nReply with your rates: ${PUBLIC_APP_URL}/rfq/reply/${i.rfqToken}` : "") +
    `\n\n${sig ? `Thank you,\n${sigText(sig)}` : FALLBACK_SIGN}`;
  return { subject, html, text };
}
