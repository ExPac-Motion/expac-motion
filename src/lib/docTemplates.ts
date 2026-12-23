import { formatDate, portCode } from "./format";
import type { Consignee } from "./customers";
import type { Job, JobTracking, Quote } from "./types";
import { statusLabel } from "./steps";

export interface DocumentTypeDef {
  slug: string;
  title: string;
  /** Letter-style documents also show a free-text body section (job.notes)
   *  between Shipment Information and the Packing List, every other
   *  document is shipment info + packing list + sign-off only. */
  showNotes?: boolean;
  /** Heading for that free-text section. Defaults to `title` when unset. */
  notesLabel?: string;
  /** A document with its own sections after Shipment Information instead
   *  of the standard notes / remarks / Received By blocks.
   *  "handover": partner-specific, prints the agent / transporter / clearing
   *  agent the shipment is handed over to, and has no Received By block. */
  layout?: "pre-alert" | "handover";
  /** Offered on air (and courier) shipments only. */
  airOnly?: boolean;
}

export const DOCUMENT_TYPES_LIST: DocumentTypeDef[] = [
  { slug: "delivery-release-order", title: "Delivery Release Order" },
  {
    slug: "delivery-instruction",
    title: "Delivery Instruction",
    showNotes: true,
    notesLabel: "Delivery Instructions",
  },
  { slug: "delivery-note", title: "Delivery Note" },
  { slug: "airline-draw-letter", title: "Airline Draw Letter", showNotes: true },
  { slug: "authorization-letter", title: "Authorization Letter", showNotes: true },
  { slug: "arrival-notification", title: "Arrival Notification" },
  // Partner-specific: names the agent the shipment is handed over to.
  { slug: "booking-confirmation", title: "Booking Confirmation", layout: "handover" },
  // For the clearing agent: the shipment in transit to them + their clearing
  // instruction (Customs Bill of Entry Instructions and declaration).
  { slug: "import-pre-alert", title: "Import Pre-Alert", layout: "pre-alert" },
  // The user's own Excel templates, printed as they are (AwbInstructionPage).
  { slug: "mawb-instruction", title: "MAWB Instruction", airOnly: true },
  { slug: "hawb-instruction", title: "HAWB Instruction", airOnly: true },
];

/** Whether a shipment of this mode gets the document. */
export function docFitsMode(d: DocumentTypeDef, mode: string | null | undefined): boolean {
  return !d.airOnly || /^(Air|Courier)/.test(mode ?? "");
}

export function docTypeBySlug(slug: string | undefined): DocumentTypeDef | undefined {
  return DOCUMENT_TYPES_LIST.find((d) => d.slug === slug);
}

/** The document types with ExPac's own titles applied (company_settings.doc_titles, 0140). */
export function documentTypes(titles: Record<string, string> | null | undefined): DocumentTypeDef[] {
  return DOCUMENT_TYPES_LIST.map((d) => {
    const t = titles?.[d.slug]?.trim();
    // A letter's notes heading followed its title when it had none of its own.
    return t ? { ...d, title: t, notesLabel: d.notesLabel ?? t } : d;
  });
}

/** A party's company name, then "Add:", "Attn:" and "Tel:" lines (printed
 *  with white-space: pre-line); any missing line is simply left out. */
export function partyBlock(
  company: string | null | undefined,
  address: string | null | undefined,
  contact: string | null | undefined,
  tel: string | null | undefined,
): string {
  if (!company) return "—";
  const line = (label: string, v: string | null | undefined) =>
    v && v.trim() ? `${label} ${v.trim()}` : null;
  return [company, line("Add:", address), line("Attn:", contact), line("Tel:", tel)]
    .filter(Boolean)
    .join("\n");
}

/** A company name, then labelled lines (printed with white-space: pre-line);
 *  a line with no value is left out. The Delivery Release Order's parties. */
export function labelledBlock(
  company: string | null | undefined,
  lines: [string, string | null | undefined][],
): string {
  const rest = lines
    .filter(([, v]) => v && v.trim())
    .map(([label, v]) => `${label} ${(v as string).trim()}`);
  return [company?.trim() || "—", ...rest].join("\n");
}

/** Delivery Release Order (0326): its own four-column Shipment Information,
 *  in this order. No vessel, voyage, shipping line, ports, ETD or ETA. */
export function droInfoRows(
  job: Job,
  quote:
    | Pick<
        Quote,
        "mbl_no" | "hbl_no" | "mawb_no" | "hawb_no" | "customer_reference" | "incoterms" | "delivery_terms" | "commodity"
      >
    | null
    | undefined,
  dro: {
    dro_no: string | null;
    issued_at: string | null;
    release_status: string | null;
    collection_date: string | null;
    delivery_date: string | null;
  } | null,
  preparedBy?: string | null,
): [string, string][] {
  const sea = usesSeaLayout(job.mode);
  return [
    ["Shipment Reference", job.reference],
    ["DRO Reference", dro?.dro_no || "Draft"],
    ["Date Issued", formatDate(dro?.issued_at ? dro.issued_at.slice(0, 10) : new Date().toISOString().slice(0, 10))],
    ["Prepared By", preparedBy || "—"],
    ["Shipment Mode", job.mode || "—"],
    ["Commodity", quote?.commodity || "—"],
    ["Customer Reference", job.po_no || quote?.customer_reference || "—"],
    ["Release Status", dro?.release_status || "—"],
    [sea ? "MBL No." : "MAWB No.", (sea ? quote?.mbl_no : quote?.mawb_no) || job.awb_mbl || "—"],
    [sea ? "HBL No." : "HAWB No.", (sea ? quote?.hbl_no : quote?.hawb_no) || "—"],
    ["Container No.", job.container_no || "—"],
    ["Seal No.", job.seal_no || "—"],
    ["Collection Date", formatDate(dro?.collection_date)],
    ["Delivery Date", formatDate(dro?.delivery_date)],
    ["Delivery Terms", quote?.delivery_terms || "—"],
    ["Incoterms", quote?.incoterms || "—"],
  ];
}

/** Sea-style fields (vessel, container, MBL/HBL) vs Air-style (flight, MAWB/
 *  HAWB). Road Freight uses the Sea layout until it gets its own; Air and
 *  Courier (CX) share the Air layout. Drives both the shipment documents and
 *  which fields the Quote Builder shows. */
export function usesSeaLayout(mode: string | null | undefined): boolean {
  const m = mode ?? "";
  return m.startsWith("Sea Freight") || m.startsWith("Road Freight");
}

/** Label for the `shipping_line` field: "Shipping Line" on every mode. */
export function carrierLabel(mode: string | null | undefined): string {
  // "Shipping Line" on every mode (user, 2026-10-06: the old Carrier label is retired).
  void mode;
  return "Shipping Line";
}

/** Top row of Shipment Information: Shipper / Exporter then Customer /
 *  Consignee, printed on their own two-column row above the main grid.
 *  When the quote picked one of the customer's own consignees (0179), that
 *  consignee prints instead of the customer. */
export function shipmentPartyRows(
  job: Job,
  consignee?: Pick<Consignee, "company" | "address" | "contact" | "phone"> | null,
): [string, string][] {
  return [
    [
      "Shipper / Exporter",
      partyBlock(
        job.supplier?.company,
        job.supplier?.address,
        job.supplier?.contact,
        job.supplier?.phone,
      ),
    ],
    consignee
      ? [
          "Consignee",
          partyBlock(consignee.company, consignee.address, consignee.contact, consignee.phone),
        ]
      : [
          "Customer / Consignee",
          partyBlock(
            job.client?.company,
            job.client?.address,
            job.client?.contact,
            job.client?.company_phone || job.client?.phone,
          ),
        ],
  ];
}

/** Every shipment field worth printing on operational paperwork, deliberately
 *  excludes commercial value / insurance (those only ever live on the quote,
 *  and never belong on ops-facing documents). Sea and Air each print a fixed
 *  sequence using the Quote Builder's labels: Sea has Shipping Line, Vessel,
 *  Voyage No, Container No/Type, MBL No, HBL No; Air (Air Freight + Courier CX; Road uses Sea for now) has
 *  Airline, Flight No/Date, Routing, Transit Time, MAWB No, HAWB No. Both then share
 *  Incoterms → Prepared By (the quote's sales person). */
export function shipmentInfoRows(
  job: Job,
  quote?: Pick<
    Quote,
    | "mbl_no"
    | "hbl_no"
    | "mawb_no"
    | "hawb_no"
    | "voyage_no"
    | "routing"
    | "transit_time"
    | "carrier_name"
    | "customer_reference"
    | "incoterms"
    | "delivery_terms"
    | "commodity"
    | "flight_no"
    | "flight_date"
  > | null,
  /** The ExPac controller / sales person on the quote (profile full name). */
  preparedBy?: string | null,
  /** Live tracking row for this job. Its vessel / voyage / carrier / ETD / ETA
   *  win over the typed values, so a document printed before the webhook's
   *  write-back lands is still current. */
  tracking?: Pick<JobTracking, "vessel_name" | "voyage" | "carrier" | "etd" | "eta"> | null,
): [string, string][] {
  const t = tracking ?? null;
  const isSea = usesSeaLayout(job.mode);
  const head: [string, string][] = [
    ["Shipment Reference", job.reference],
    ["Mode", job.mode],
    ["Port of Load", portCode(job.origin)],
    ["Port of Discharge", portCode(job.destination)],
  ];
  const middle: [string, string][] = isSea
    ? [
        ["Shipping Line", t?.carrier || job.shipping_line || "—"],
        ["Vessel", t?.vessel_name || job.vessel_name || "—"],
        ["Voyage No", t?.voyage || quote?.voyage_no || "—"],
        ["Container No", [job.container_no, job.seal_no && `Seal ${job.seal_no}`].filter(Boolean).join(" / ") || "—"],
        ["Container Type", job.container_type || "—"],
        ["MBL No", quote?.mbl_no || job.awb_mbl || "—"],
        ["HBL No", quote?.hbl_no || "—"],
      ]
    : [
        ["Airline", t?.carrier || quote?.carrier_name || job.carrier_name || "—"],
        ["Flight No", quote?.flight_no || "—"],
        ["Flight Date", formatDate(quote?.flight_date)],
        ["Routing", quote?.routing || "—"],
        ["Transit Time", quote?.transit_time || "—"],
        ["MAWB No", quote?.mawb_no || job.awb_mbl || "—"],
        ["HAWB No", quote?.hawb_no || "—"],
      ];
  const tail: [string, string][] = [
    ["Incoterms", quote?.incoterms || "—"],
    ["Shipment Status", statusLabel(job.shipment_status, job.mode) || "—"],
    ["Customer Reference", job.po_no || quote?.customer_reference || "—"],
    ["Delivery Terms", quote?.delivery_terms || "—"],
    ["Commodity", quote?.commodity || "—"],
    ["ETD", formatDate(t?.etd || job.etd)],
    ["ETA", formatDate(t?.eta || job.eta)],
    ["Provisional Delivery Date", formatDate(job.provisional_delivery_date)],
    ["Prepared By", preparedBy || "—"],
  ];
  const rows = [...head, ...middle, ...tail];
  return rows;
}
