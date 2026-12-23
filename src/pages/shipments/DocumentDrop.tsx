import { useImperativeHandle, useState, type ReactNode, type Ref } from "react";
import DropArea from "../../components/DropArea";
import { guessDocType } from "../../lib/docTypeGuess";
import { useFileDrop } from "../../lib/useFileDrop";
import { DOCUMENT_TYPES } from "../../lib/types";

interface Pending {
  key: string;
  file: File;
  docType: string;
  failed?: string;
}
export interface DocumentDropHandle {
  /** Puts files in the list to check, e.g. several picked with + Upload. */
  add: (files: File[]) => void;
}

/** Drop files anywhere on the page (or paste them), check the type of each,
 *  then upload them together. Shipment documents by default; also customer
 *  and supplier documents, with their own types and wording. */
export default function DocumentDrop({
  onUpload,
  note,
  types = DOCUMENT_TYPES,
  guess = guessDocType,
  prompt,
  dropText = "Drop the files to add them to this shipment",
  ref,
}: {
  onUpload: (file: File, docType: string) => Promise<void>;
  /** Who will see these files. */
  note: string;
  /** Types to choose from; an empty list shows no type. */
  types?: readonly string[];
  /** First type for a file; "" leaves it to be chosen. */
  guess?: (fileName: string) => string;
  /** What to drop here. */
  prompt?: ReactNode;
  dropText?: string;
  ref?: Ref<DocumentDropHandle>;
}) {
  const [pending, setPending] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);

  const add = (files: File[]) =>
    setPending((p) => [...p, ...files.map((file) => ({ key: crypto.randomUUID(), file, docType: guess(file.name) }))]);
  useImperativeHandle(ref, () => ({ add }));
  const dragging = useFileDrop(add, !busy);

  const patch = (key: string, v: Partial<Pending>) => setPending((p) => p.map((x) => (x.key === key ? { ...x, ...v } : x)));
  const drop = (key: string) => setPending((p) => p.filter((x) => x.key !== key));

  async function uploadAll() {
    setBusy(true);
    // One at a time; what fails stays in the list with the reason.
    for (const p of pending) {
      try {
        await onUpload(p.file, p.docType);
        drop(p.key);
      } catch (e) {
        patch(p.key, { failed: e instanceof Error ? e.message : "Could not upload" });
      }
    }
    setBusy(false);
  }

  return (
    <DropArea onFiles={add} disabled={busy} className={`doc-drop${dragging ? " on" : ""}`}>
      <span className="hint">
        {dragging ? (
          <b>{dropText}</b>
        ) : (
          prompt ?? (
            <>
              <b>Drag and drop documents here</b>, such as export documents, certificates and lodgements.
            </>
          )
        )}
      </span>
      {pending.length > 0 && (
        <>
          <ul>
            {pending.map((p) => (
              <li key={p.key}>
                <span className="doc-drop-name" title={p.file.name}>
                  {p.file.name}
                  {p.failed && <em>{p.failed}</em>}
                </span>
                {types.length > 0 && (
                  <select
                    value={p.docType}
                    onChange={(e) => patch(p.key, { docType: e.target.value })}
                    disabled={busy}
                    aria-label={`Document type of ${p.file.name}`}
                  >
                    {!p.docType && <option value="">Choose type…</option>}
                    {types.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                )}
                <button type="button" className="row-icon-btn danger" title="Don't upload this file" disabled={busy} onClick={() => drop(p.key)}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <div className="doc-drop-foot">
            <span className="hint">{note}</span>
            <button type="button" className="btn outline small" disabled={busy} onClick={() => setPending([])}>
              Cancel
            </button>
            <button type="button" className="btn small" disabled={busy} onClick={() => void uploadAll()}>
              {busy ? "Uploading…" : `Upload ${pending.length} document${pending.length === 1 ? "" : "s"}`}
            </button>
          </div>
        </>
      )}
    </DropArea>
  );
}
