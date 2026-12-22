import { useImperativeHandle, useState, type Ref } from "react";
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

/** Shipment › Documents: drop files anywhere on the page (or paste them),
 *  check the type of each, then upload them together. */
export default function DocumentDrop({
  onUpload,
  note,
  ref,
}: {
  onUpload: (file: File, docType: string) => Promise<void>;
  /** Who will see these files. */
  note: string;
  ref?: Ref<DocumentDropHandle>;
}) {
  const [pending, setPending] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);

  const add = (files: File[]) =>
    setPending((p) => [...p, ...files.map((file) => ({ key: crypto.randomUUID(), file, docType: guessDocType(file.name) }))]);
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
    <div className={`doc-drop${dragging ? " on" : ""}`}>
      <span className="hint">
        {dragging ? (
          <b>Drop the files to add them to this shipment</b>
        ) : (
          <>
            <b>Drag and drop documents here</b>, such as export documents, certificates and lodgements.
          </>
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
                <select
                  value={p.docType}
                  onChange={(e) => patch(p.key, { docType: e.target.value })}
                  disabled={busy}
                  aria-label={`Document type of ${p.file.name}`}
                >
                  {DOCUMENT_TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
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
    </div>
  );
}
