import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "../../components/Toast";
import { useFileDrop } from "../../lib/useFileDrop";
import { deleteReceiptImage, uploadReceiptImages, useReceiptImages } from "../../lib/wms";

/** Images a browser can show (iPhone HEIC photos are not). */
const isImage = (f: File) =>
  (/^image\//.test(f.type) && !/hei[cf]/i.test(f.type)) || (!f.type && /\.(jpe?g|png|webp|gif)$/i.test(f.name));

/** Photos of the goods on a warehouse receipt (0147). Staff upload / delete;
 *  the customer sees the same gallery on the receipt in the portal. */
export default function ReceiptImages({ receiptId, editable }: { receiptId: string; editable: boolean }) {
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const q = useReceiptImages(receiptId);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const images = q.data ?? [];

  /** Chosen, dropped or pasted files. */
  async function addFiles(all: File[]) {
    if (busy) return error("Still uploading, try again in a moment");
    const files = all.filter(isImage);
    if (files.length === 0) return error("Only photos can be added here (JPG, PNG or WEBP)");
    if (files.length < all.length) error(`Skipped ${all.length - files.length} file(s) that aren't a JPG, PNG or WEBP photo`);
    setBusy(true);
    try {
      await uploadReceiptImages(receiptId, files);
      toast(`${files.length} image${files.length === 1 ? "" : "s"} added`);
    } catch (er) {
      error(er instanceof Error ? er.message : "Could not upload");
    } finally {
      setBusy(false);
      qc.invalidateQueries({ queryKey: ["wms", "images", receiptId] });
    }
  }

  const dragging = useFileDrop((files) => void addFiles(files), editable);

  return (
    <div className="rc-images">
      {editable && (
        <div className={`rc-images-head rc-images-drop${dragging ? " on" : ""}`}>
          <button type="button" className="btn outline btn-sm" onClick={() => fileRef.current?.click()} disabled={busy}>
            {busy ? "Uploading…" : "+ Add images"}
          </button>
          <span className="hint">
            {dragging ? (
              <b>Drop the photos to add them to this receipt</b>
            ) : (
              <>
                <b>Drag and drop photos here</b>, or copy one and press Ctrl+V. The customer sees them on the portal.
              </>
            )}
          </span>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) void addFiles(files);
            }}
          />
        </div>
      )}
      {q.isLoading ? (
        <p className="hint">Loading images…</p>
      ) : images.length === 0 ? (
        <p className="hint">No images yet.</p>
      ) : (
        <div className="rc-images-grid">
          {images.map((img) => (
            <figure key={img.id}>
              <button type="button" onClick={() => setZoom(img.url)} title="View full size">
                <img src={img.url} alt={img.name ?? "Goods received"} loading="lazy" />
              </button>
              {editable && (
                <button
                  type="button"
                  className="rc-images-del"
                  title="Delete image"
                  onClick={async () => {
                    if (!confirm("Delete this image?")) return;
                    try {
                      await deleteReceiptImage(img);
                      qc.invalidateQueries({ queryKey: ["wms", "images", receiptId] });
                    } catch (er) {
                      error(er instanceof Error ? er.message : "Could not delete");
                    }
                  }}
                >
                  ✕
                </button>
              )}
            </figure>
          ))}
        </div>
      )}
      {zoom && (
        <div className="pt-lightbox" onClick={() => setZoom(null)} role="dialog" aria-label="Image">
          <img src={zoom} alt="Goods received" />
          <button type="button" className="pt-lightbox-x" aria-label="Close">
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
