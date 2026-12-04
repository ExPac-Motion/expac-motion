/** Supplier Portal › Supplier Documents (0313). */
import { PageHeader } from "../../components/common";
import SupplierDocumentsShelf from "../../components/SupplierDocumentsShelf";
import type { PartnerKind } from "../../lib/types";

export default function PartnerDocuments({ kind, partnerId, readOnly }: { kind: PartnerKind; partnerId: string; readOnly: boolean }) {
  return (
    <>
      <PageHeader eyebrow="Between you and ExPac" title="Supplier Documents" />
      <p className="hint" style={{ marginTop: 0 }}>
        Documents ExPac shares with you, and anything you'd like to give us.{readOnly ? " (View portal as: look only.)" : ""}
      </p>
      <SupplierDocumentsShelf kind={kind} partnerId={partnerId} side="supplier" readOnly={readOnly} />
    </>
  );
}
