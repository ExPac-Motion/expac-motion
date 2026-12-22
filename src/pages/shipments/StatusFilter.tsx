import { useEffect, useRef, useState } from "react";

/** Status dropdown with tick boxes: show shipments in any of the ticked statuses. */
export default function StatusFilter({
  options,
  total,
  picked,
  pickedLabels,
  pickedCount,
  onChange,
}: {
  options: { value: string; label: string; count: number }[];
  total: number;
  picked: string[];
  pickedLabels: string[];
  pickedCount: number;
  onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const text =
    picked.length === 0
      ? `All statuses (${total})`
      : `${picked.length === 1 ? pickedLabels[0] : `${picked.length} statuses`} (${pickedCount})`;
  return (
    <div className="ui-pop status-filter" ref={ref}>
      <button
        type="button"
        className={`status-filter-btn${picked.length ? " on" : ""}`}
        aria-expanded={open}
        aria-label={`Filter by status: ${text}`}
        title={picked.length ? pickedLabels.join(", ") : "Tick one or more statuses to show"}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{text}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="ui-pop-menu" role="group" aria-label="Statuses">
          <label className="status-filter-row all">
            <input type="checkbox" checked={picked.length === 0} onChange={() => onChange([])} />
            <span>All statuses ({total})</span>
          </label>
          {options.map((o) => (
            <label key={o.value} className={`status-filter-row${o.count === 0 ? " none" : ""}`}>
              <input
                type="checkbox"
                checked={picked.includes(o.value)}
                onChange={(e) => onChange(e.target.checked ? [...picked, o.value] : picked.filter((v) => v !== o.value))}
              />
              <span>
                {o.label} ({o.count})
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
