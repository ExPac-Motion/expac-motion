/**
 * Supplier Documents (0313), shared by the Supplier Portal page and the
 * supplier record's tab in Motion: two lists (from ExPac, from the
 * supplier) and an Add document form for whichever side is looking.
 */
import { useRef, useState } from "react";
import Modal from "./Modal";
import { EmptyState, ErrorNote, Loading } from "./common";
import { useToast } from "./Toast";
import { formatDate } from "../lib/format";
import type { PartnerKind } from "../lib/types";
import {
  fileSize,
  openSupplierDocument,
  useAddSupplierDocument,
  useDeleteSupplierDocument,
  useSupplierDocuments,
  type SupplierDocDirection,
  type SupplierDocument,
} from "../lib/supplierDocuments";

export default function SupplierDocumentsShelf({
  kind,
  partnerId,
  side,
  readOnly,
  company,
}: {
  kind: PartnerKind;
  partnerId: string;
  /** Who is looking: staff add "from ExPac", a supplier adds "from supplier". */
  side: "staff" | "supplier";
  /** View portal as: look only. */
  readOnly?: boolean;
  company?: string;
}) {
  const q = useSupplierDocuments(kind, partnerId);
  const mine: SupplierDocDirection = side === "staff" ? "from_expac" : "from_supplier";
  const [adding, setAdding] = useState(false);
  const del = useDeleteSupplierDocument();
  const { toast, error } = useToast();
  const docs = q.data ?? [];
  const fromExpac = docs.filter((d) => d.direction === "from_expac");
  const fromSupplier = docs.filter((d) => d.direction === "from_supplier");
  const who = company || "the supplier";

  async function open(d: SupplierDocument) {
    try {
      await openSupplierDocument(d);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the document");
    }
  }
  async function remove(d: SupplierDocument) {
    if (!window.confirm(`Remove "${d.title}"? The file is deleted too.`)) return;
    try {
      await del.mutateAsync(d);
      toast("Removed");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not remove it");
    }
  }

  const canRemove = (d: SupplierDocument) => !readOnly && (side === "staff" || d.direction === "from_supplier");

  const list = (rows: SupplierDocument[], empty: string) =>
    rows.length === 0 ? (
      <EmptyState>{empty}</EmptyState>
    ) : (
      <ul className="sdoc-list">
        {rows.map((d) => (
          <li key={d.id}>
            <span className="sdoc-ico" aria-hidden>
              📄
            </span>
            <div className="sdoc-main">
              <button type="button" className="link-btn sdoc-title" onClick={() => open(d)} title="Open">
                {d.title}
              </button>
              <span className="hint">
                {d.file_name}
                {d.size_bytes != null ? ` · ${fileSize(d.size_bytes)}` : ""} · {formatDate(d.created_at)}
              </span>
              {d.notes && <span className="sdoc-notes">{d.notes}</span>}
            </div>
            <div className="sdoc-actions">
              <button type="button" className="btn small outline" onClick={() => open(d)}>
                Open
              </button>
              {canRemove(d) && (
                <button type="button" className="btn small ghost danger" onClick={() => remove(d)} disabled={del.isPending}>
                  Remove
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    );

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorNote error={q.error} />;

  const expacPanel = (
    <div className="panel sdoc-panel">
      <div className="panel-head">
        <h3>{side === "staff" ? `From ExPac to ${who}` : "From ExPac"}</h3>
        {side === "staff" && !readOnly && (
          <button type="button" className="btn small" onClick={() => setAdding(true)}>
            + Add document
          </button>
        )}
      </div>
      <p className="hint sdoc-sub">
        {side === "staff"
          ? "Shows on their Supplier Portal under Supplier Documents, e.g. their agency agreement signed by ExPac."
          : "Documents ExPac has shared with you, such as agreements you sent us, signed by ExPac."}
      </p>
      {list(fromExpac, side === "staff" ? "Nothing shared yet." : "Nothing from ExPac yet.")}
    </div>
  );
  const supplierPanel = (
    <div className="panel sdoc-panel">
      <div className="panel-head">
        <h3>{side === "staff" ? `From ${who}` : "From you"}</h3>
        {side === "supplier" && !readOnly && (
          <button type="button" className="btn small" onClick={() => setAdding(true)}>
            + Add document
          </button>
        )}
      </div>
      <p className="hint sdoc-sub">
        {side === "staff"
          ? "What they uploaded for ExPac on their portal. You're notified when they add something."
          : "Anything you'd like to give ExPac: your agency agreement for signing, company documents, certificates or terms."}
      </p>
      {list(fromSupplier, side === "staff" ? "Nothing from them yet." : "You haven't added anything yet.")}
    </div>
  );

  return (
    <>
      <div className="sdoc-grid">
        {side === "staff" ? supplierPanel : expacPanel}
        {side === "staff" ? expacPanel : supplierPanel}
      </div>
      {adding && <AddDocModal kind={kind} partnerId={partnerId} direction={mine} onClose={() => setAdding(false)} />}
    </>
  );
}

function AddDocModal({
  kind,
  partnerId,
  direction,
  onClose,
}: {
  kind: PartnerKind;
  partnerId: string;
  direction: SupplierDocDirection;
  onClose: () => void;
}) {
  const add = useAddSupplierDocument(kind, partnerId, direction);
  const { toast, error } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function save() {
    if (!file) return error("Choose a file");
    if (file.size > 25 * 1024 * 1024) return error("That file is over 25 MB");
    try {
      await add.mutateAsync({ file, title, notes });
      toast(direction === "from_expac" ? "Shared on their portal" : "Sent to ExPac");
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not upload");
    }
  }

  return (
    <Modal
      title="Add document"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose} disabled={add.isPending}>
            Cancel
          </button>
          <button type="button" className="btn" onClick={save} disabled={add.isPending || !file}>
            {add.isPending ? "Uploading…" : direction === "from_expac" ? "Share" : "Send to ExPac"}
          </button>
        </>
      }
    >
      <div>
        <div className="field">
          <label>File</label>
          <input
            ref={fileRef}
            type="file"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f && !title) setTitle(f.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " "));
            }}
          />
        </div>
        <div className="field">
          <label>Title</label>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Agency agreement" maxLength={200} />
        </div>
        <div className="field">
          <label>Note (optional)</label>
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}
