import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useSaveTablePrefs, useTablePrefs } from "../lib/hooks";

export interface DataColumn<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  /** Default column width in px. */
  width?: number;
  minWidth?: number;
  cellClass?: string;
  /** Fixed columns (e.g. the row-actions cell) never move or resize and
   *  always render first. */
  fixed?: boolean;
  /** When set, the header is clickable to sort by this value (asc → desc → off). */
  sortValue?: (row: T) => string | number | null | undefined;
  /** Column starts hidden; the user can show it from "Table settings". */
  defaultHidden?: boolean;
  /** For a column added later: people with a saved layout get it right after
   *  this column instead of at the far end. */
  placeAfter?: string;
  /** Plain-text name for the "Table settings" list (defaults to a string header). */
  label?: string;
}

interface Props<T> {
  /** Stable id used to store this table's per-user column layout. */
  tableKey: string;
  columns: DataColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  rowClass?: (row: T) => string | undefined;
  /** Extra controls rendered at the start of the toolbar, before "Save Grid". */
  toolbar?: ReactNode;
  /**
   * Where the Save Grid / Reset / Table-settings row sits.
   *  - "pull" (default): tucked up level with the panel heading (for pages
   *    whose header has nothing on the right).
   *  - "row": its own row below the header (for pages with a search box or
   *    "+ New …" button on the right, which "pull" would overlap).
   * Ignored when `toolsPortal` is set.
   */
  headerTools?: "pull" | "row";
  /** Renders the Save Grid / Reset / Table-settings controls into this DOM
   *  node instead of directly above the table, e.g. a slot in the page's
   *  own header row, next to its "+ New …" button, so a page with a search
   *  bar doesn't need a whole separate row just for these. The table still
   *  owns all the underlying state; this only moves where the buttons draw. */
  toolsPortal?: HTMLElement | null;
  /** Saved layout to start from while this tableKey has none of its own
   *  (e.g. a filtered tab starting from the main grid's layout). */
  prefsFallbackKey?: string;
  /** Extra classes on the <table> (e.g. "table--compact"). */
  className?: string;
}

const DEFAULT_WIDTH = 150;

export default function DataTable<T>({
  tableKey,
  columns,
  rows,
  rowKey,
  onRowClick,
  rowClass,
  className,
  toolbar,
  headerTools = "pull",
  toolsPortal,
  prefsFallbackKey,
}: Props<T>) {
  const ownPrefsQ = useTablePrefs(tableKey);
  const fallbackPrefsQ = useTablePrefs(prefsFallbackKey ?? tableKey);
  const ownEmpty = !!ownPrefsQ.data && Object.keys(ownPrefsQ.data).length === 0;
  const prefsQ = prefsFallbackKey && ownEmpty ? fallbackPrefsQ : ownPrefsQ;
  const savePrefs = useSaveTablePrefs(tableKey);

  const fixed = useMemo(() => columns.filter((c) => c.fixed), [columns]);
  const movableKeys = useMemo(
    () => columns.filter((c) => !c.fixed).map((c) => c.key),
    [columns],
  );
  const movableSig = movableKeys.join("|");
  const byKey = useMemo(
    () => new Map(columns.map((c) => [c.key, c])),
    [columns],
  );
  const defaultHidden = useMemo(
    () => columns.filter((c) => !c.fixed && c.defaultHidden).map((c) => c.key),
    [columns],
  );

  const [order, setOrder] = useState<string[]>(movableKeys);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(
    null,
  );
  const [hidden, setHidden] = useState<string[]>(defaultHidden);

  // keep the latest values reachable from window event handlers
  const orderRef = useRef(order);
  const widthsRef = useRef(widths);
  const sortRef = useRef(sort);
  const hiddenRef = useRef(hidden);
  orderRef.current = order;
  widthsRef.current = widths;
  sortRef.current = sort;
  hiddenRef.current = hidden;

  // hydrate from the saved layout (and re-merge when the column set changes)
  useEffect(() => {
    const saved = prefsQ.data;
    const savedOrder = (saved?.order ?? []).filter((k) =>
      movableKeys.includes(k),
    );
    const merged = [...savedOrder];
    for (const k of movableKeys) {
      if (savedOrder.includes(k)) continue;
      const after = savedOrder.length ? columns.find((c) => c.key === k)?.placeAfter : undefined;
      const at = after ? merged.indexOf(after) : -1;
      if (at >= 0) merged.splice(at + 1, 0, k);
      else merged.push(k);
    }
    setOrder(merged);
    setWidths(saved?.widths ?? {});
    setSort(saved?.sort ?? null);
    // A column added after the layout was saved keeps its default (hidden
    // ones stay hidden until picked in Table settings).
    const savedHidden = saved?.hidden
      ? [...saved.hidden, ...defaultHidden.filter((k) => saved.order?.length && !saved.order.includes(k))]
      : defaultHidden;
    setHidden(savedHidden.filter((k) => movableKeys.includes(k)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefsQ.data, movableSig]);

  const [dirty, setDirty] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [showCols, setShowCols] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showCols) return;
    const onDoc = (e: MouseEvent) => {
      if (!settingsRef.current?.contains(e.target as Node)) setShowCols(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [showCols]);

  function saveGrid() {
    savePrefs.mutate({
      order: orderRef.current,
      widths: widthsRef.current,
      sort: sortRef.current,
      hidden: hiddenRef.current,
    });
    setDirty(false);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1500);
  }

  function toggleColumn(key: string) {
    setHidden((h) =>
      h.includes(key) ? h.filter((k) => k !== key) : [...h, key],
    );
    setDirty(true);
  }

  function toggleSort(key: string) {
    setSort((s) => {
      if (!s || s.key !== key) return { key, dir: "asc" };
      if (s.dir === "asc") return { key, dir: "desc" };
      return null;
    });
    setDirty(true);
  }

  const orderedCols = useMemo(() => {
    const movable = order
      .map((k) => byKey.get(k))
      .filter((c): c is DataColumn<T> => !!c && !hidden.includes(c.key));
    return [...fixed, ...movable];
  }, [order, byKey, fixed, hidden]);

  /** Every non-fixed column, in display order, for the settings list. */
  const allMovable = useMemo(
    () =>
      order
        .map((k) => byKey.get(k))
        .filter((c): c is DataColumn<T> => !!c),
    [order, byKey],
  );

  const widthOf = (c: DataColumn<T>) =>
    widths[c.key] ?? c.width ?? DEFAULT_WIDTH;

  // The table is exactly as wide as the sum of its columns, so resizing one
  // column grows the table (and the wrapper scrolls) instead of the browser
  // redistributing width across every other column.
  const totalWidth = orderedCols.reduce((s, c) => s + widthOf(c), 0);

  /* ---- resize ---- */
  const resizeRef = useRef<{ key: string; startX: number; startW: number } | null>(
    null,
  );
  function onResizeMove(e: PointerEvent) {
    const r = resizeRef.current;
    if (!r) return;
    const min = byKey.get(r.key)?.minWidth ?? 60;
    const w = Math.max(min, Math.round(r.startW + (e.clientX - r.startX)));
    setWidths((prev) => ({ ...prev, [r.key]: w }));
  }
  function endResize() {
    window.removeEventListener("pointermove", onResizeMove);
    window.removeEventListener("pointerup", endResize);
    window.removeEventListener("pointercancel", endResize);
    if (resizeRef.current) {
      resizeRef.current = null;
      setDirty(true);
    }
  }
  function startResize(e: ReactPointerEvent, c: DataColumn<T>) {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = { key: c.key, startX: e.clientX, startW: widthOf(c) };
    window.addEventListener("pointermove", onResizeMove);
    window.addEventListener("pointerup", endResize);
    window.addEventListener("pointercancel", endResize);
  }

  /* ---- reorder ---- */
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  function drop(targetKey: string) {
    const dk = dragKey;
    setDragKey(null);
    setOverKey(null);
    if (!dk || dk === targetKey) return;
    const next = order.filter((k) => k !== dk);
    next.splice(next.indexOf(targetKey), 0, dk);
    setOrder(next);
    setDirty(true);
  }

  function resetLayout() {
    setOrder(movableKeys);
    setWidths({});
    setSort(null);
    setHidden(defaultHidden);
    savePrefs.mutate({
      order: movableKeys,
      widths: {},
      sort: null,
      hidden: defaultHidden,
    });
    setDirty(false);
  }

  const sortedRows = useMemo(() => {
    if (!sort) return rows;
    const col = byKey.get(sort.key);
    if (!col?.sortValue) return rows;
    const get = col.sortValue;
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (typeof va === "number" && typeof vb === "number")
        return (va - vb) * dir;
      return String(va).localeCompare(String(vb), undefined, {
        numeric: true,
        sensitivity: "base",
      }) * dir;
    });
  }, [rows, sort, byKey]);

  const toolsEl = (
    <div
      className={
        toolsPortal
          ? "dt-tools dt-tools--portal"
          : `dt-tools${headerTools === "row" ? " dt-tools--row" : ""}`
      }
    >
      {toolbar}
        <button
          type="button"
          className={`btn btn-sm${dirty ? "" : " outline"}`}
          onClick={saveGrid}
          title="Save this column order and widths to your account"
        >
          {justSaved ? "Saved ✓" : "Save Grid"}
        </button>
        <button
          type="button"
          className="btn ghost btn-sm"
          onClick={resetLayout}
          title="Restore the default columns, order and widths"
        >
          Reset columns
        </button>
        <div className="dt-settings" ref={settingsRef}>
          <button
            type="button"
            className="btn ghost btn-sm"
            onClick={() => setShowCols((v) => !v)}
            title="Choose which columns to show"
          >
            Table settings ▾
          </button>
          {showCols && (
            <div className="dt-colmenu">
              <div className="dt-colmenu-head">Show columns</div>
              {allMovable.map((c) => (
                <label key={c.key} className="dt-colmenu-row">
                  <input
                    type="checkbox"
                    checked={!hidden.includes(c.key)}
                    onChange={() => toggleColumn(c.key)}
                  />
                  <span>
                    {c.label ??
                      (typeof c.header === "string" ? c.header : c.key)}
                  </span>
                </label>
              ))}
            </div>
          )}
        </div>
    </div>
  );

  return (
    <div className="dt-wrap">
      {toolsPortal ? createPortal(toolsEl, toolsPortal) : toolsEl}
      <div className="table-wrap">
        <table
          className={`dt${className ? " " + className : ""}`}
          style={{ width: totalWidth }}
        >
          <colgroup>
            {orderedCols.map((c) => (
              <col key={c.key} style={{ width: widthOf(c) }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              {orderedCols.map((c) => (
                <th
                  key={c.key}
                  className={[
                    c.fixed ? "dt-fixed" : "dt-th",
                    c.sortValue ? "dt-sortable" : "",
                    dragKey === c.key ? "dt-drag" : "",
                    overKey === c.key ? "dt-over" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={
                    c.sortValue ? () => toggleSort(c.key) : undefined
                  }
                  draggable={!c.fixed}
                  onDragStart={(e) => {
                    if (c.fixed || resizeRef.current) {
                      e.preventDefault();
                      return;
                    }
                    // Firefox won't start a drag unless dataTransfer is set.
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", c.key);
                    setDragKey(c.key);
                  }}
                  onDragEnd={() => {
                    setDragKey(null);
                    setOverKey(null);
                  }}
                  onDragEnter={
                    c.fixed ? undefined : (e) => e.preventDefault()
                  }
                  onDragOver={
                    c.fixed
                      ? undefined
                      : (e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (overKey !== c.key) setOverKey(c.key);
                        }
                  }
                  onDrop={
                    c.fixed
                      ? undefined
                      : (e) => {
                          e.preventDefault();
                          drop(c.key);
                        }
                  }
                >
                  <span className="dt-th-label">
                    {c.header}
                    {c.sortValue && (
                      <SortIcon
                        dir={sort?.key === c.key ? sort.dir : undefined}
                      />
                    )}
                  </span>
                  {!c.fixed && (
                    <span
                      className="dt-rz"
                      onPointerDown={(e) => startResize(e, c)}
                      onClick={(e) => e.stopPropagation()}
                      onDragStart={(e) => e.preventDefault()}
                    />
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => {
              const rc = [
                onRowClick ? "clickable" : "",
                rowClass?.(row) ?? "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <tr
                  key={rowKey(row)}
                  className={rc || undefined}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                >
                  {orderedCols.map((c) => (
                    <td
                      key={c.key}
                      className={
                        [c.fixed ? "dt-cell-fixed" : "", c.cellClass ?? ""]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                    >
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SortIcon({ dir }: { dir?: "asc" | "desc" }) {
  return (
    <svg className="dt-sort-icon" viewBox="0 0 10 14" aria-hidden="true">
      <path d="M5 0 9 5H1z" opacity={dir === "asc" ? 1 : 0.32} />
      <path d="M5 14 9 9H1z" opacity={dir === "desc" ? 1 : 0.32} />
    </svg>
  );
}
