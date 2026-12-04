/**
 * Which uploaded document types fill a checklist slot. A slot is named by
 * one type, but the same paper is often saved under another name: a master
 * B/L as "MBL", a customs release as "Customs". Exact type always counts.
 */
const STAFF_ALIASES: Record<string, string[]> = {
  // Staff checklist: this slot is the master (HBL / HAWB have their own).
  "Bill of Lading / AWB": ["MBL", "MAWB"],
  Customs: ["Customs Release Note", "Customs Entry", "Customs Release"],
};
const SUPPLIER_ALIASES: Record<string, string[]> = {
  // A supplier's B/L slot takes either bill (they may issue the house).
  "Bill of Lading / AWB": ["MBL", "MAWB", "HBL", "HAWB"],
  "Customs Release Note": ["Customs Release", "Customs"],
  "Customs Entry": ["Customs Entry (SAD500)"],
};

export function docFillsSlot(
  slot: string,
  docType: string | null | undefined,
  who: "staff" | "supplier" = "staff",
): boolean {
  if (!docType) return false;
  if (docType === slot) return true;
  return ((who === "supplier" ? SUPPLIER_ALIASES : STAFF_ALIASES)[slot] ?? []).includes(docType);
}
