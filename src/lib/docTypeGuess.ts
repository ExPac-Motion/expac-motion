// Shipment documents: the most likely document type from a file's name, as a
// starting point the user can change before uploading.
import type { DOCUMENT_TYPES } from "./types";

type DocType = (typeof DOCUMENT_TYPES)[number];

/** First match wins, so the specific names come before the general ones. */
const RULES: [RegExp, DocType][] = [
  [/\b(pod|proof of delivery)\b/, "Proof of Delivery"],
  [/\b(dro|delivery release)\b/, "Delivery Release Order"],
  [/\b(customs release|release note)\b/, "Customs Release Note"],
  [/\b(lodge?ments?|lodged)\b/, "Customs Lodgement"],
  [/\beur ?1\b/, "EUR1 Certificate"],
  [/\bicasa\b/, "ICASA Certificate"],
  [/\b(nrcs|loa|letter of authority)\b/, "NRCS Letter of Authority"],
  [/\b(certificate of origin|cert of origin|coo)\b/, "Certificate of Origin"],
  [/\b(certificates?|cert|msds|coa|fumigation|phytosanitary)\b/, "Certificate"],
  [/\b(sad ?500|customs entry|bill of entry)\b/, "Customs Entry"],
  [/\b(duty|vat) (vat )?invoice\b/, "Duty / VAT Invoice"],
  [/\b(anf|arrival noti\w*)\b/, "Arrival Notification (ANF)"],
  [/\b(packing list|packlist|pl)\b/, "Packing List"],
  [/\bexport\b/, "Export Documents"],
  [/\b(commercial invoice|ci)\b/, "Commercial Invoice"],
  [/\bmawb\b/, "MAWB"],
  [/\bhawb\b/, "HAWB"],
  [/\bmbl\b/, "MBL"],
  [/\bhbl\b/, "HBL"],
  [/\b(bill of lading|bol|bl|awb|air ?waybill)\b/, "Bill of Lading / AWB"],
  [/\bmanifest\b/, "Manifest"],
  [/\bcustoms\b/, "Customs"],
  [/\binvoice\b/, "Invoice"],
];

export function guessDocType(fileName: string): DocType {
  const name = fileName
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return RULES.find(([re]) => re.test(name))?.[1] ?? "Other";
}
