import { currencySymbol } from "../lib/format";
import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import Modal from "../components/Modal";
import DataTable, { type DataColumn } from "../components/DataTable";
import {
  BulkEditModal,
  EmptyState,
  ErrorNote,
  Loading,
  PageHeader,
  PageTools,
  RowActions,
  RowActionsHead,
  SearchInput,
  useRowSelection,
} from "../components/common";
import { useToast } from "../components/Toast";
import {
  useDeleteRateSheetItem,
  useRateSheet,
  useSaveRateSheetItem,
  useTariffSheets,
  useUpdateRateSheetItemsBulk,
} from "../lib/hooks";
import TradeRoutesList from "./rates/TradeRoutesList";
import {
  CHARGE_CATEGORIES,
  LINE_CURRENCIES,
  QUOTE_MODES,
  type ChargeCategory,
  type LineCurrency,
  type QuoteMode,
  type RateSheetItem,
  type RateSheetPatch,
} from "../lib/types";

export default function RatesPage() {
  const { data, isLoading, isError, error } = useRateSheet();
  const save = useSaveRateSheetItem();
  const remove = useDeleteRateSheetItem();
  const bulkUpdate = useUpdateRateSheetItemsBulk();
  const { toast, error: toastError } = useToast();
  const [editing, setEditing] = useState<RateSheetItem | "new" | null>(null);
  const [modeFilter, setModeFilter] = useState<QuoteMode | "All">("All");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  // Trade routes (tier sheets, 0119) first; the earlier flat list second.
  const [tab, setTab] = useState<"routes" | "earlier">("routes");
  const tariffQ = useTariffSheets();

  const rows = useMemo(() => {
    const list = data ?? [];
    const byMode =
      modeFilter === "All" ? list : list.filter((r) => r.mode === modeFilter);
    const q = search.trim().toLowerCase();
    if (!q) return byMode;
    return byMode.filter((r) =>
      [r.origin, r.destination, r.carrier, r.category, r.code, r.description, r.unit]
        .some((v) => (v ?? "").toLowerCase().includes(q)),
    );
  }, [data, modeFilter, search]);

  const sel = useRowSelection(data ?? [], rows);

  const columns = useMemo<DataColumn<RateSheetItem>[]>(
    () => [
      {
        key: "actions",
        fixed: true,
        width: 180,
        header: (
          <RowActionsHead
            checked={sel.allChecked}
            indeterminate={sel.someChecked}
            onToggle={sel.toggleAll}
          />
        ),
        render: (r) => (
          <RowActions
            selected={sel.isSelected(r.id)}
            onSelectToggle={() => sel.toggle(r.id)}
            onView={() => setEditing(r)}
            onEdit={() => setEditing(r)}
            onDelete={() => onDelete(r)}
            onDuplicate={() => onDuplicate(r)}
          />
        ),
      },
      { key: "mode", header: "Mode", width: 150, sortValue: (r) => r.mode, render: (r) => r.mode },
      {
        key: "lane",
        header: "Lane",
        width: 170,
        sortValue: (r) => `${r.origin ?? ""}${r.destination ?? ""}`,
        render: (r) => `${r.origin || "Any"} → ${r.destination || "Any"}`,
      },
      { key: "carrier", header: "Carrier", width: 150, sortValue: (r) => r.carrier ?? "", render: (r) => r.carrier || "—" },
      { key: "category", header: "Category", width: 170, sortValue: (r) => r.category, render: (r) => r.category },
      {
        key: "description",
        header: "Description",
        width: 280,
        sortValue: (r) => `${r.code ?? ""} ${r.description}`,
        render: (r) => `${r.code ? `${r.code} - ` : ""}${r.description}`,
      },
      { key: "unit", header: "Unit", width: 120, sortValue: (r) => r.unit ?? "", render: (r) => r.unit || "—" },
      {
        key: "buy",
        header: "Buy",
        width: 120,
        sortValue: (r) => r.buy,
        render: (r) => `${currencySymbol(r.cur)} ${r.buy.toFixed(2)}`,
      },
      { key: "margin", header: "Margin", width: 100, sortValue: (r) => r.margin, render: (r) => `${r.margin}%` },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sel],
  );

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const patch: RateSheetPatch = {
      mode: fd.get("mode") as QuoteMode,
      origin: String(fd.get("origin") || "").trim().toUpperCase() || null,
      destination: String(fd.get("destination") || "").trim().toUpperCase() || null,
      carrier: String(fd.get("carrier") || "").trim() || null,
      category: fd.get("category") as ChargeCategory,
      code: String(fd.get("code") || "").trim() || null,
      description: String(fd.get("description") || "").trim(),
      unit: String(fd.get("unit") || "").trim() || null,
      cur: fd.get("cur") as LineCurrency,
      buy: Number(fd.get("buy")) || 0,
      margin: Number(fd.get("margin")) || 0,
      notes: String(fd.get("notes") || "").trim() || null,
    };
    if (!patch.description) {
      toastError("Description is required");
      return;
    }
    try {
      await save.mutateAsync({
        id: editing && editing !== "new" ? editing.id : undefined,
        patch,
      });
      setEditing(null);
      toast("Saved");
    } catch (e2) {
      toastError(e2 instanceof Error ? e2.message : "Could not save");
    }
  }

  async function onDelete(row: RateSheetItem) {
    if (!window.confirm(`Remove this rate for "${row.description}"?`)) return;
    try {
      await remove.mutateAsync(row.id);
      toast("Rate removed");
    } catch (e2) {
      toastError(e2 instanceof Error ? e2.message : "Could not remove");
    }
  }

  async function onDuplicate(row: RateSheetItem) {
    const { id: _id, created_at: _c, updated_at: _u, ...rest } = row;
    try {
      await save.mutateAsync({ patch: rest });
      toast("Rate duplicated");
    } catch (e2) {
      toastError(e2 instanceof Error ? e2.message : "Could not duplicate");
    }
  }

  const current = editing === "new" ? null : editing;

  const tabs = (
    <div className="rs-tabs" role="tablist">
      <button
        type="button"
        className={`rs-tab${tab === "routes" ? " on" : ""}`}
        onClick={() => setTab("routes")}
      >
        Trade routes
        {tariffQ.data ? <span className="rs-tab-n">{tariffQ.data.length}</span> : null}
      </button>
      <button
        type="button"
        className={`rs-tab${tab === "earlier" ? " on" : ""}`}
        onClick={() => setTab("earlier")}
      >
        Earlier rate list
        {data ? <span className="rs-tab-n">{data.length}</span> : null}
      </button>
    </div>
  );

  if (tab === "routes") {
    return (
      <>
        <PageHeader eyebrow="Rates & Tariff" title="Rate list" />
        <TradeRoutesList tabs={tabs} />
      </>
    );
  }

  return (
    <>
      <PageHeader eyebrow="Rates & Tariff" title="Rate list" />
      <PageTools
        search={
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search lane, carrier, description…"
          />
        }
        filters={
          <select
            value={modeFilter}
            onChange={(e) => setModeFilter(e.target.value as QuoteMode | "All")}
            style={{ maxWidth: 220 }}
          >
            <option value="All">All modes</option>
            {QUOTE_MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        }
        count={isLoading ? undefined : `${rows.length} rate${rows.length === 1 ? "" : "s"}`}
        hint="The earlier flat rate list, new rates go on the tier rate sheets."
        onToolsSlot={setToolsSlot}
        primary={
          <Link className="btn" to="/rates">
            Tier rate sheets
          </Link>
        }
      >
        <button
          className="btn outline bulk"
          onClick={() => setBulkOpen(true)}
          disabled={sel.count === 0}
          title={
            sel.count === 0
              ? "Tick rows in the Actions column to bulk edit"
              : undefined
          }
        >
          Bulk Edit{sel.count ? ` (${sel.count})` : ""}
        </button>
      </PageTools>

      <div className="panel">
        {tabs}
        {isLoading ? (
          <Loading />
        ) : isError ? (
          <ErrorNote error={error} />
        ) : rows.length === 0 ? (
          <EmptyState>No rates yet. Add your first one.</EmptyState>
        ) : (
          <DataTable
            tableKey="rate-sheet"
            className="table--compact"
            toolsPortal={toolsSlot}
            columns={columns}
            rows={rows}
            rowKey={(r) => r.id}
          />
        )}
      </div>

      {editing !== null && (
        <Modal
          title={current ? "Edit rate" : "Add rate"}
          onClose={() => setEditing(null)}
        >
          <form onSubmit={onSubmit}>
            <div className="grid2">
              <div className="field">
                <label>Mode</label>
                <select name="mode" defaultValue={current?.mode ?? QUOTE_MODES[0]}>
                  {QUOTE_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Category</label>
                <select
                  name="category"
                  defaultValue={current?.category ?? CHARGE_CATEGORIES[0]}
                >
                  {CHARGE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid2">
              <div className="field">
                <label>Origin (LOCODE, blank = any)</label>
                <input name="origin" defaultValue={current?.origin ?? ""} />
              </div>
              <div className="field">
                <label>Destination (LOCODE, blank = any)</label>
                <input name="destination" defaultValue={current?.destination ?? ""} />
              </div>
            </div>
            <div className="field">
              <label>Carrier</label>
              <input name="carrier" defaultValue={current?.carrier ?? ""} />
            </div>
            <div className="grid2">
              <div className="field">
                <label>Code</label>
                <input name="code" defaultValue={current?.code ?? ""} />
              </div>
              <div className="field">
                <label>Unit</label>
                <input name="unit" defaultValue={current?.unit ?? ""} />
              </div>
            </div>
            <div className="field">
              <label>Description</label>
              <input
                name="description"
                defaultValue={current?.description ?? ""}
                autoFocus
              />
            </div>
            <div className="grid3">
              <div className="field">
                <label>Currency</label>
                <select name="cur" defaultValue={current?.cur ?? "USD"}>
                  {LINE_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Buy</label>
                <input
                  name="buy"
                  type="number"
                  step="0.01"
                  defaultValue={current?.buy ?? 0}
                />
              </div>
              <div className="field">
                <label>Margin %</label>
                <input
                  name="margin"
                  type="number"
                  step="0.01"
                  defaultValue={current?.margin ?? 0}
                />
              </div>
            </div>
            <div className="field">
              <label>Notes</label>
              <textarea name="notes" rows={2} defaultValue={current?.notes ?? ""} />
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 8,
                marginTop: 8,
              }}
            >
              <button
                type="button"
                className="btn outline"
                onClick={() => setEditing(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn" disabled={save.isPending}>
                {save.isPending ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {bulkOpen && (
        <BulkEditModal
          title={`Bulk edit ${sel.count} rate${sel.count === 1 ? "" : "s"}`}
          count={sel.count}
          noun="rate"
          busy={bulkUpdate.isPending}
          fields={[
            {
              key: "category",
              label: "Category",
              type: "select",
              allowClear: false,
              options: CHARGE_CATEGORIES.map((c) => ({ value: c, label: c })),
            },
            {
              key: "cur",
              label: "Currency",
              type: "select",
              allowClear: false,
              options: LINE_CURRENCIES.map((c) => ({ value: c, label: c })),
            },
            { key: "carrier", label: "Carrier", type: "text" },
            {
              key: "margin",
              label: "Margin %",
              type: "number",
              allowClear: false,
            },
          ]}
          onApply={async (patch) => {
            const n = sel.count;
            try {
              await bulkUpdate.mutateAsync({
                ids: sel.ids,
                patch: patch as unknown as RateSheetPatch,
              });
              toast(`Updated ${n} rate${n === 1 ? "" : "s"}`);
              sel.clear();
              setBulkOpen(false);
            } catch (e2) {
              toastError(
                e2 instanceof Error ? e2.message : "Could not update rates",
              );
            }
          }}
          onClose={() => setBulkOpen(false)}
        />
      )}
    </>
  );
}
