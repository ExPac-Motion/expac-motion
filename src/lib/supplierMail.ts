// Supplier emails from the Outbox (0288): one house layout for every
// supplier workflow. Used by Control Tower › Outbox (preview + send) and by
// functions/api/outbox-send (automatic), so it stays free of browser code.
// Suppliers never see the customer's name or PO; transporters don't get the
// carrier / vessel / MBL details (as in the Supplier Portal).
import { EMAIL_BODY_STYLE, PUBLIC_APP_URL, emailButtonHtml } from "./mailStyle";
import { statusLabel } from "./steps";

export interface SupplierMailJob {
  id: string;
  reference: string;
  mode: string | null;
  origin: string | null;
  destination: string | null;
  etd: string | null;
  eta: string | null;
  provisional_delivery_date?: string | null;
  shipment_status: string | null;
  vessel_name?: string | null;
  voyage_no?: string | null;
  carrier_name?: string | null;
  awb_mbl?: string | null;
  container_no?: string | null;
}

export interface SupplierMailInput {
  /** Workflow label, e.g. "Documents needed". */
  label: string;
  partnerKind: string;
  company: string;
  remarks: string;
  job?: SupplierMailJob | null;
  /** Rates request reminder: the quotation number and the reply token. */
  quoteRef?: string | null;
  rfqToken?: string | null;
  signatureName?: string | null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const d = (iso: string | null | undefined) => {
  if (!iso) return "-";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
};

/** Website enquiry acknowledgement (0289): a short thank you to the sender. */
export function buildAckEmail(i: { company?: string | null; contact?: string | null; remarks: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const name = (i.contact || "").trim().split(/\s+/)[0] || (i.company || "").trim() || "there";
  const html =
    `<div style="${EMAIL_BODY_STYLE}">` +
    `<p>Dear ${esc(name)},</p>` +
    `<p>${esc(i.remarks).replace(/\n/g, "<br>")}</p>` +
    `<p>Kind regards<br>ExPac Forwarding<br>support@expac.co.za | +27 (0) 11 568 8281</p>` +
    `</div>`;
  const text = `Dear ${name},\n\n${i.remarks}\n\nKind regards\nExPac Forwarding\nsupport@expac.co.za | +27 (0) 11 568 8281`;
  return { subject: "Thank you for your enquiry, ExPac Forwarding", html, text };
}

export function buildSupplierEmail(i: SupplierMailInput): { subject: string; html: string; text: string } {
  const transporter = i.partnerKind === "transporter";
  const j = i.job ?? null;
  const ref = j?.reference ?? i.quoteRef ?? "";
  const facts: [string, string][] = j
    ? [
        ["Shipment", j.reference],
        ["Mode", j.mode || "-"],
        ["Route", `${j.origin || "-"} to ${j.destination || "-"}`],
        ...(transporter
          ? []
          : ([
              ["Vessel / flight", [j.vessel_name, j.voyage_no].filter(Boolean).join(" ") || "-"],
              ["Carrier", j.carrier_name || "-"],
              ["MBL / AWB", j.awb_mbl || "-"],
            ] as [string, string][])),
        ["Container", j.container_no || "-"],
        ["ETD", d(j.etd)],
        ["ETA", d(j.eta)],
        ...(j.provisional_delivery_date ? ([["Delivery date", d(j.provisional_delivery_date)]] as [string, string][]) : []),
        ["Status", statusLabel(j.shipment_status, j.mode) || "Created"],
      ]
    : i.quoteRef
      ? [["Request for rates", i.quoteRef]]
      : [];

  const button = i.rfqToken
    ? emailButtonHtml(`${PUBLIC_APP_URL}/rfq/reply/${i.rfqToken}`, "Reply with your rates", "#02a5aa")
    : j
      ? emailButtonHtml(`${PUBLIC_APP_URL}/partner/shipments/${j.id}`, "Open in Supplier Portal", "#02a5aa")
      : "";
  const sign = i.signatureName?.trim() ? `${i.signatureName.trim()}, ExPac Forwarding` : "ExPac Forwarding";

  const html =
    `<div style="${EMAIL_BODY_STYLE}">` +
    `<p>Dear ${esc(i.company || "partner")},</p>` +
    `<p>${esc(i.remarks).replace(/\n/g, "<br>")}</p>` +
    (facts.length
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 18px;">` +
        facts
          .map(
            ([k, v]) =>
              `<tr><td style="padding:4px 18px 4px 0;font-weight:bold;color:#202426;white-space:nowrap;">${esc(k)}</td>` +
              `<td style="padding:4px 0;">${esc(v)}</td></tr>`,
          )
          .join("") +
        `</table>`
      : "") +
    (button ? `<p>${button}</p>` : "") +
    `<p>Kind regards<br>${esc(sign)}<br>support@expac.co.za</p>` +
    `</div>`;

  const text =
    `Dear ${i.company || "partner"},\n\n${i.remarks}\n\n` +
    facts.map(([k, v]) => `${k}: ${v}`).join("\n") +
    (i.rfqToken
      ? `\n\nReply with your rates: ${PUBLIC_APP_URL}/rfq/reply/${i.rfqToken}`
      : j
        ? `\n\nSupplier Portal: ${PUBLIC_APP_URL}/partner/shipments/${j.id}`
        : "") +
    `\n\nKind regards\n${sign}\nsupport@expac.co.za`;

  return { subject: `${i.label}${ref ? `: ${ref}` : ""}`, html, text };
}
