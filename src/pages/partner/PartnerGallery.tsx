/**
 * Supplier Portal › Gallery (0310): ExPac's marketing images, the ones staff
 * put in Sales CRM › Media › Supplier Gallery, so suppliers see what we do.
 */
import { useEffect, useState } from "react";
import { Loading, PageHeader } from "../../components/common";
import { usePartnerGallery } from "../../lib/hub";

export default function PartnerGallery() {
  const q = usePartnerGallery();
  const items = q.data ?? [];
  const [open, setOpen] = useState<number | null>(null);
  const cur = open == null ? null : items[open];

  useEffect(() => {
    if (open == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      if (e.key === "ArrowRight") setOpen((i) => (i == null ? i : (i + 1) % items.length));
      if (e.key === "ArrowLeft") setOpen((i) => (i == null ? i : (i - 1 + items.length) % items.length));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items.length]);

  return (
    <>
      <PageHeader eyebrow="Help & resources" title="Gallery" />
      <p className="hint" style={{ marginTop: 0 }}>
        A look at what ExPac does: our services, facilities and the cargo we move.
      </p>
      {q.isLoading ? (
        <Loading />
      ) : items.length === 0 ? (
        <p className="hint">Nothing here yet.</p>
      ) : (
        <div className="pt-gallery">
          {items.map((g, i) => (
            <button key={g.id} type="button" className="pt-gallery-item" onClick={() => setOpen(i)} title={g.title}>
              <img src={g.url} alt={g.title} loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {cur && open != null && (
        <div className="pt-lightbox" onClick={() => setOpen(null)} role="dialog" aria-label="Gallery">
          <img src={cur.url} alt={cur.title} />
          {items.length > 1 && (
            <>
              <button
                type="button"
                className="pt-gallery-nav prev"
                aria-label="Previous"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen((open - 1 + items.length) % items.length);
                }}
              >
                ‹
              </button>
              <button
                type="button"
                className="pt-gallery-nav next"
                aria-label="Next"
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen((open + 1) % items.length);
                }}
              >
                ›
              </button>
            </>
          )}
          <button type="button" className="pt-lightbox-x" aria-label="Close">
            ✕
          </button>
        </div>
      )}
    </>
  );
}
