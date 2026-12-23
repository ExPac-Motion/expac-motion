// Attachments on a customer document (0265): proof of payment, the
// supplier's invoice, correspondence ... uploaded, opened and removed here.
import { useState } from "react";
import Modal from "../../components/Modal";
import DropArea from "../../components/DropArea";
import { EmptyState, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDateTime } from "../../lib/format";
import {
  ATTACHMENT_KIND_LABEL,
  documentPdfUrl,
  useDeleteAttachment,
  useDocAttachments,
  useUploadAttachment,
  type ArAttachment,
  type ArDocument,
} from "../../lib/arDocuments";

const size = (n: number | null) => (!n ? "" : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export default function AttachmentsModal({ doc, onClose }: { doc: ArDocument; onClose: () => void }) {
  const q = useDocAttachments(doc.id);
  const upload = useUploadAttachment();
  const del = useDeleteAttachment();
  const { toast, error } = useToast();
  const [kind, setKind] = useState<ArAttachment["kind"]>("proof_of_payment");
  const [note, setNote] = useState("");

  async function onFiles(list: FileList | null) {
    const files = Array.from(list ?? []);
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) {
        error(`${file.name} is over 20 MB`);
        continue;
      }
      try {
        await upload.mutateAsync({ docId: doc.id, file, kind, note });
        toast(`${file.name} attached`);
      } catch (e) {
        error(e instanceof Error ? e.message : `Could not upload ${file.name}`);
      }
    }
    setNote("");
  }

  async function open(a: ArAttachment) {
    try {
      window.open(await documentPdfUrl(a.storage_path), "_blank", "noopener");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the file");
    }
  }

  return (
    <Modal wide title={`Attachments, ${doc.doc_number ?? "draft"} · ${doc.customer?.company ?? ""}`} onClose={onClose}>
      <DropArea within=".modal" className="att-upload">
        <select value={kind} onChange={(e) => setKind(e.target.value as ArAttachment["kind"])} aria-label="What is it">
          {(Object.keys(ATTACHMENT_KIND_LABEL) as ArAttachment["kind"][]).map((k) => (
            <option key={k} value={k}>
              {ATTACHMENT_KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
        <label className={`btn${upload.isPending ? " disabled" : ""}`}>
          {upload.isPending ? "Uploading…" : "Upload file(s)"}
          <input
            type="file"
            hidden
            multiple
            disabled={upload.isPending}
            onChange={(e) => {
              void onFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
      </DropArea>
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <p className="hint">Attachments need migration 0265 in Supabase.</p>
      ) : (q.data ?? []).length === 0 ? (
        <EmptyState>Nothing attached yet.</EmptyState>
      ) : (
        <table className="charge-table inv-list">
          <thead>
            <tr>
              <th>File</th>
              <th>Type</th>
              <th>Note</th>
              <th>Added</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((a) => (
              <tr key={a.id}>
                <td>
                  <button type="button" className="ref-link" onClick={() => void open(a)}>
                    {a.file_name}
                  </button>{" "}
                  <span className="hint">{size(a.size_bytes)}</span>
                </td>
                <td>{ATTACHMENT_KIND_LABEL[a.kind]}</td>
                <td>{a.note ?? ""}</td>
                <td>{formatDateTime(a.created_at)}</td>
                <td style={{ textAlign: "right" }}>
                  <button
                    type="button"
                    className="row-icon-btn"
                    title="Remove"
                    onClick={async () => {
                      if (!window.confirm(`Remove ${a.file_name}?`)) return;
                      try {
                        await del.mutateAsync(a);
                      } catch (e) {
                        error(e instanceof Error ? e.message : "Could not remove");
                      }
                    }}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
