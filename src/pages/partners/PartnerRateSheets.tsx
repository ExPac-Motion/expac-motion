// Partner rate sheets (migration 0119): an Agent / Transporter / Clearing
// Agent's buy rates on the Quote Builder's code worksheet, one sheet per mode
// + trade route. Tier rate sheets on Rates & Tariff link to these and follow
// them live. Any code can carry weight breaks (AF-01 0-45KG ..., OR-01
// pick-up tiers), picked by the quote's chargeable weight.
import { useState, type FormEvent } from "react";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { useToast } from "../../components/Toast";
import {
  useDeletePartnerRateSheet,
  usePartnerRateSheets,
  usePartnerSheetHistory,
  useSavePartnerRateSheet,
} from "../../lib/hooks";
import { formatDateTime } from "../../lib/format";
import {
  CHARGE_UNITS,
  INCOTERMS_ANY_MODE,
  INCOTERMS_SEA,
  LINE_CURRENCIES,
  QUOTE_MODES,
  type LineCurrency,
  type PartnerKind,
  type PartnerRateSheet,
  type PartnerRateSheetChange,
  type PartnerRateSheetDraft,
  type PartnerSheetLine,
  type TransportBand,
} from "../../lib/types";
import {
  codeSource,
  ddmmyyyy,
  PARTNER_LABEL,
  partnerSectionsForIncoterm,
  transportBands,
  transportLabel,
  worksheetGroups,
} from "../../lib/tariff";
import { itemCur } from "../../lib/chargeCatalog";
import { LOCODES, locodeLabel } from "../../lib/locodes";
import {
  AIR_FREIGHT_CODE,
  AirImportModal,
  cleanBands,
  DEFAULT_DENSITY_BREAKS,
  DensityGrid,
  DensityTable,
  isAirMode,
} from "./AirRates";

/** Trade routes run from the partner's countries to South Africa (for now). */
const HOME_COUNTRY = "South Africa";
const ARROW = " → ";
const KNOWN_COUNTRIES = new Set(LOCODES.map((l) => l.country));
/** "China → South Africa" -> ["China", "South Africa"] (known countries only). */
function routeCountries(route: string): [string | null, string | null] {
  const [from, to] = route.split("→").map((s) => s.trim());
  return [
    from && KNOWN_COUNTRIES.has(from) ? from : null,
    to && KNOWN_COUNTRIES.has(to) ? to : null,
  ];
}
/** Port / airport options in a country ("ZAJNB, Johannesburg (OR Tambo), South Africa"). */
const placesIn = (country: string | null) =>
  LOCODES.filter((l) => !country || l.country === country).map(locodeLabel);

const fmt = (n: number) =>
  n.toLocaleString("en-ZA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  });

const AIR_BREAKS = ["0-45KG", "0-100KG", "0-300KG", "0-500KG", "0-1000KG"];
const TIER_BREAKS = ["1-299KG", "300-499KG", "500-1000KG"];

function emptySheet(kind: PartnerKind, partnerId: string, mode: string): PartnerRateSheetDraft {
  return {
    partner_kind: kind,
    partner_id: partnerId,
    mode,
    route: "",
    origin: null,
    destination: null,
    valid_from: null,
    valid_until: null,
    notes: null,
    incoterm: "EXW",
    lines: {},
  };
}

/** The modes a partner's sheets can use: the modes ticked under its
 *  Coverage (every mode when none are), plus any mode it already has
 *  sheets for. */
function sheetModes(modes: string[] | null | undefined, have: string[] = []): string[] {
  const handled = QUOTE_MODES.filter((m) => (modes ?? []).includes(m));
  const base: string[] = handled.length > 0 ? handled : [...QUOTE_MODES];
  return QUOTE_MODES.filter((m) => base.includes(m) || have.includes(m));
}

/** Codes that carry a rate on the sheet. */
function filledCodes(s: Pick<PartnerRateSheet, "lines">): string[] {
  return Object.entries(s.lines)
    .filter(
      ([, l]) =>
        l.buy != null ||
        (l.breaks ?? []).some((b) => b.rate != null) ||
        (l.density ?? []).length > 0 ||
        transportBands(l).length > 0,
    )
    .map(([code]) => code);
}

export default function PartnerRateSheets({
  kind,
  partnerId,
  partnerName,
  modes,
  countries,
  canDelete = true,
  showHistory = false,
  title = "Rate Sheets",
}: {
  kind: PartnerKind;
  partnerId: string;
  partnerName: string;
  /** The partner's Coverage modes handled, only these get sheets. */
  modes?: string[] | null;
  /** The partner's Coverage countries, each is a trade route to South Africa. */
  countries?: string[] | null;
  /** Partner-portal logins can add and edit, never delete (0121). */
  canDelete?: boolean;
  /** Admin: each sheet's change history (partner_rate_sheet_history). */
  showHistory?: boolean;
  /** Heading, e.g. a linked record's "Transporter Rate Sheets". */
  title?: string;
}) {
  const q = usePartnerRateSheets(kind, partnerId);
  const save = useSavePartnerRateSheet();
  const del = useDeletePartnerRateSheet();
  const { toast, error } = useToast();
  const all = q.data ?? [];
  const tabs = sheetModes(
    modes,
    all.map((s) => s.mode),
  );
  const [picked, setTab] = useState<string>("");
  const tab = tabs.includes(picked) ? picked : tabs[0];
  const shown = all.filter((s) => s.mode === tab);
  const [editing, setEditing] = useState<{
    id?: string;
    draft: PartnerRateSheetDraft;
  } | null>(null);
  // Agents' air freight: paste a whole block of airline rates from Excel (0256).
  const canImportAir = kind === "agent" && !!tab && isAirMode(tab);
  const [importing, setImporting] = useState(false);

  async function onDelete(s: PartnerRateSheet) {
    if (
      !window.confirm(
        `Delete the ${s.mode} rate sheet "${s.route}"? Tier rate sheets linked to it lose these rates.`,
      )
    )
      return;
    try {
      await del.mutateAsync(s.id);
      toast("Rate sheet deleted");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not delete");
    }
  }

  return (
    <section className="rs-wrap">
      <div className="rs-head">
        <h3>{title}</h3>
        <div style={{ display: "flex", gap: 8 }}>
          {canImportAir && (
            <button type="button" className="btn outline" onClick={() => setImporting(true)}>
              Paste from Excel
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => setEditing({ draft: emptySheet(kind, partnerId, tab) })}
          >
            + Add rate sheet
          </button>
        </div>
      </div>
      {importing && canImportAir && (
        <AirImportModal
          kind={kind}
          partnerId={partnerId}
          mode={tab}
          existing={all}
          onClose={() => setImporting(false)}
          onSave={async (items) => {
            try {
              for (const it of items) await save.mutateAsync(it);
              setImporting(false);
              toast(`${items.length} rate sheet${items.length === 1 ? "" : "s"} saved`);
            } catch (e) {
              error(e instanceof Error ? e.message : "Could not save");
            }
          }}
        />
      )}
      <div className="rs-tabs" role="tablist">
        {tabs.map((m) => {
          const n = all.filter((s) => s.mode === m).length;
          return (
            <button
              key={m}
              type="button"
              className={`rs-tab${tab === m ? " on" : ""}`}
              onClick={() => setTab(m)}
            >
              {m}
              {n > 0 && <span className="rs-tab-n">{n}</span>}
            </button>
          );
        })}
      </div>
      {q.isError ? (
        <p className="hint">Rate sheets aren't available yet, run migration 0119 in Supabase.</p>
      ) : shown.length === 0 ? (
        <p className="hint">
          No {tab} rate sheets for {partnerName} yet. Add one per trade route, using the same charge
          codes as the Quote Builder.
        </p>
      ) : (
        shown.map((s) => (
          <SheetCard
            key={s.id}
            s={s}
            onEdit={() => {
              const { id, created_at: _c, updated_at: _u, ...draft } = s;
              void _c;
              void _u;
              setEditing({ id, draft });
            }}
            onDuplicate={() => {
              const { id: _i, created_at: _c, updated_at: _u, ...draft } = s;
              void _i;
              void _c;
              void _u;
              setEditing({ draft: { ...draft, route: `${s.route} (Copy)` } });
            }}
            onDelete={canDelete ? () => onDelete(s) : undefined}
            showHistory={showHistory}
          />
        ))
      )}

      {editing && (
        <PartnerSheetEditor
          kind={kind}
          modes={sheetModes(modes, [editing.draft.mode])}
          routes={[
            ...(countries ?? [])
              .filter((c) => c !== HOME_COUNTRY)
              .map((c) => `${c}${ARROW}${HOME_COUNTRY}`),
            ...all.map((s) => s.route),
          ]}
          initial={editing.draft}
          isNew={!editing.id}
          saving={save.isPending}
          onClose={() => setEditing(null)}
          onSave={async (values) => {
            try {
              await save.mutateAsync({ id: editing.id, values });
              setTab(values.mode);
              setEditing(null);
              toast("Rate sheet saved");
            } catch (e) {
              error(e instanceof Error ? e.message : "Could not save");
            }
          }}
        />
      )}
    </section>
  );
}

function SheetCard({
  s,
  onEdit,
  onDuplicate,
  onDelete,
  showHistory,
}: {
  s: PartnerRateSheet;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete?: () => void;
  showHistory?: boolean;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const codes = new Set(filledCodes(s));
  const expired = !!s.valid_until && s.valid_until < new Date().toISOString().slice(0, 10);
  const groups = worksheetGroups(s.mode, { sellOnly: false })
    .map((g) => ({ ...g, items: g.items.filter((i) => codes.has(i.code)) }))
    .filter((g) => g.items.length > 0);
  return (
    <div className="rs-card">
      <div className="rs-card-head">
        <div>
          <h4>
            {s.carrier && <span className="ar-carrier">{s.carrier}</span>}
            {s.routing ? `${s.routing} · ` : ""}
            {s.route}
          </h4>
          <div className="rs-meta">
            {s.frequency && <span>Frequency {s.frequency}</span>}
            {(s.origin || s.destination) && (
              <span>
                {s.origin || "Any"} → {s.destination || "Any"}
              </span>
            )}
            {s.incoterm && <span>{s.incoterm}</span>}
            {s.valid_from && <span>From {ddmmyyyy(s.valid_from)}</span>}
            {s.valid_until && (
              <span className={expired ? "rs-expired" : undefined}>
                {expired ? "Expired" : "Valid until"} {ddmmyyyy(s.valid_until)}
              </span>
            )}
            <span>Updated {ddmmyyyy(s.updated_at)}</span>
          </div>
        </div>
        <div className="rs-actions">
          <button type="button" className="btn small outline" onClick={onEdit}>
            Edit
          </button>
          <button type="button" className="btn small outline" onClick={onDuplicate}>
            Duplicate
          </button>
          {showHistory && (
            <button
              type="button"
              className="btn small outline"
              onClick={() => setHistoryOpen((v) => !v)}
            >
              {historyOpen ? "Hide history" : "History"}
            </button>
          )}
          {onDelete && (
            <button type="button" className="btn small outline" onClick={onDelete}>
              Delete
            </button>
          )}
        </div>
      </div>
      {historyOpen && <SheetHistory sheetId={s.id} />}
      {groups.length === 0 ? (
        <p className="hint">No rates filled in yet.</p>
      ) : (
        <div className="table-wrap">
          <table className="charge-table tier-table">
            <colgroup>
              <col style={{ width: 110 }} />
              <col />
              <col style={{ width: 90 }} />
              <col style={{ width: 110 }} />
              <col style={{ width: 130 }} />
            </colgroup>
            <thead>
              <tr>
                <th className="c-code">Code</th>
                <th>Description</th>
                <th className="c-cur">Cur</th>
                <th className="c-unit">Unit</th>
                <th className="num">Rate</th>
              </tr>
            </thead>
            <tbody>
              {groups.flatMap((g) =>
                g.items.flatMap((item) => {
                  const l = s.lines[item.code];
                  const breaks = (l.breaks ?? []).filter((b) => b.rate != null);
                  const bands = transportBands(l);
                  if (bands.length > 0)
                    return [
                      <tr key={item.code}>
                        <td className="c-code">{item.code}</td>
                        <td>{item.description}</td>
                        <td className="c-cur">{l.cur}</td>
                        <td className="c-unit">Per shipment</td>
                        <td className="num">
                          <span className="hint">By area / KM ↓</span>
                        </td>
                      </tr>,
                      ...bands.map((b, i) => (
                        <tr key={`${item.code}-t${i}`}>
                          <td />
                          <td className="hint">↳ {b.label}</td>
                          <td className="c-cur">{l.cur}</td>
                          <td className="c-unit" colSpan={2} style={{ textAlign: "right" }}>
                            {transportLabel(b)}
                          </td>
                        </tr>
                      )),
                    ];
                  if ((l.density ?? []).length > 0)
                    return [
                      <tr key={item.code}>
                        <td className="c-code">{item.code}</td>
                        <td>{item.description}</td>
                        <td className="c-cur">{l.cur}</td>
                        <td className="c-unit">{l.unit || item.unit || "—"}</td>
                        <td className="num">
                          <span className="hint">By GW/VOL ↓</span>
                        </td>
                      </tr>,
                      <tr key={`${item.code}-density`}>
                        <td />
                        <td colSpan={4} className="ar-cell">
                          <DensityTable bands={l.density ?? []} />
                        </td>
                      </tr>,
                    ];
                  return [
                    <tr key={item.code}>
                      <td className="c-code">{item.code}</td>
                      <td>{item.description}</td>
                      <td className="c-cur">{l.cur}</td>
                      <td className="c-unit">{l.unit || item.unit || "—"}</td>
                      <td className="num">
                        {breaks.length > 0 ? (
                          <span className="hint">By weight ↓</span>
                        ) : (
                          fmt(Number(l.buy))
                        )}
                      </td>
                    </tr>,
                    ...breaks.map((b, i) => (
                      <tr key={`${item.code}-${i}`}>
                        <td />
                        <td className="hint">↳ {b.label}</td>
                        <td className="c-cur">{l.cur}</td>
                        <td className="c-unit">{l.unit || item.unit || "—"}</td>
                        <td className="num">{fmt(Number(b.rate))}</td>
                      </tr>
                    )),
                  ];
                }),
              )}
            </tbody>
          </table>
        </div>
      )}
      {s.notes && <p className="rs-notes">{s.notes}</p>}
    </div>
  );
}

/** Readable list of what one saved change did to a sheet's rates. */
function describeChange(c: PartnerRateSheetChange): string[] {
  if (c.action === "insert") return ["Sheet created"];
  if (c.action === "delete") return ["Sheet deleted"];
  const o = c.old_row;
  const n = c.new_row;
  if (!o || !n) return [];
  const out: string[] = [];
  const v = (x: number | null | undefined) => (x == null ? "—" : fmt(Number(x)));
  for (const code of new Set([...Object.keys(o.lines ?? {}), ...Object.keys(n.lines ?? {})])) {
    const a = o.lines?.[code];
    const b = n.lines?.[code];
    const labels = new Set([
      ...(a?.breaks ?? []).map((x) => x.label),
      ...(b?.breaks ?? []).map((x) => x.label),
    ]);
    if (labels.size > 0) {
      for (const label of labels) {
        const ra = a?.breaks?.find((x) => x.label === label)?.rate;
        const rb = b?.breaks?.find((x) => x.label === label)?.rate;
        if (ra !== rb) out.push(`${code} ${label}: ${v(ra)} → ${v(rb)}`);
      }
    } else if ((a?.buy ?? null) !== (b?.buy ?? null)) {
      out.push(`${code}: ${v(a?.buy)} → ${v(b?.buy)}`);
    }
    if (a && b && a.cur !== b.cur) out.push(`${code} currency: ${a.cur} → ${b.cur}`);
  }
  if (o.route !== n.route) out.push(`Route: ${o.route} → ${n.route}`);
  if (o.valid_until !== n.valid_until)
    out.push(`Valid until: ${ddmmyyyy(o.valid_until) || "—"} → ${ddmmyyyy(n.valid_until) || "—"}`);
  if (o.valid_from !== n.valid_from)
    out.push(`Valid from: ${ddmmyyyy(o.valid_from) || "—"} → ${ddmmyyyy(n.valid_from) || "—"}`);
  return out.length ? out : ["Saved, no rate changes"];
}

function SheetHistory({ sheetId }: { sheetId: string }) {
  const q = usePartnerSheetHistory(sheetId);
  if (q.isLoading) return <p className="hint">Loading history…</p>;
  if (q.isError) return <p className="hint">History needs migration 0121.</p>;
  const rows = q.data ?? [];
  if (rows.length === 0) return <p className="hint">No changes recorded yet.</p>;
  return (
    <div className="table-wrap" style={{ marginBottom: 10 }}>
      <table className="charge-table">
        <thead>
          <tr>
            <th>When</th>
            <th>By</th>
            <th>Changes</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.id}>
              <td>{formatDateTime(c.changed_at)}</td>
              <td>{c.changed_by_email || "—"}</td>
              <td style={{ whiteSpace: "normal" }}>{describeChange(c).join(" · ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function numOrNull(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function PartnerSheetEditor({
  kind,
  modes,
  routes,
  initial,
  isNew,
  saving,
  onClose,
  onSave,
}: {
  kind: PartnerKind;
  /** The modes the sheet can be for (the partner's coverage). */
  modes: string[];
  /** Trade routes to pick from (coverage countries -> South Africa, plus
   *  the partner's existing sheets' routes). */
  routes: string[];
  initial: PartnerRateSheetDraft;
  isNew: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: (values: PartnerRateSheetDraft) => void;
}) {
  const [d, setD] = useState<PartnerRateSheetDraft>(initial);
  const routeOptions = [...new Set([...routes, ...(d.route ? [d.route] : [])])];
  const [addingRoute, setAddingRoute] = useState(routeOptions.length === 0);
  const [originCountry, destCountry] = routeCountries(d.route);
  const originPlaces = placesIn(originCountry);
  const destPlaces = placesIn(destCountry ?? HOME_COUNTRY);
  const originListId = `ps-origin-${kind}`;
  // Only the codes this partner prices (agent: freight + ex-works, transporter:
  // transport + local warehousing, clearing agent: customs), for the mode.
  const groupsFor = (mode: string) =>
    worksheetGroups(mode, { sellOnly: false })
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => codeSource(i.code, g.category) === kind),
      }))
      .filter((g) => g.items.length > 0);
  const groups = groupsFor(d.mode);
  // The sheet's incoterm decides which of those sections it prices (an
  // agent's EXW sheet = freight + ex-works, FOB = freight + FOB charges).
  const sections = partnerSectionsForIncoterm(kind, d.incoterm);
  const shown = groups.filter((g) => sections.includes(g.category));
  const shownCodes = new Set(shown.flatMap((g) => g.items.map((i) => i.code)));
  const allCodes = (mode: string) => groupsFor(mode).flatMap((g) => g.items.map((i) => i.code));
  // The sheet's lines, like a quote: a new sheet starts with every code, an
  // existing one with the codes it has; + Add line / ✕ change that.
  const [rows, setRows] = useState<string[]>(() => {
    const valid = allCodes(initial.mode);
    const have = valid.filter((c) => c in initial.lines);
    return isNew || have.length === 0 ? valid : have;
  });

  const line = (code: string, cur: LineCurrency): PartnerSheetLine =>
    d.lines[code] ?? { buy: null, cur };
  const setLine = (code: string, cur: LineCurrency, p: Partial<PartnerSheetLine>) =>
    setD((x) => ({
      ...x,
      lines: { ...x.lines, [code]: { ...line(code, cur), ...p } },
    }));

  function changeMode(mode: string) {
    setD({ ...d, mode });
    const valid = allCodes(mode);
    const keep = rows.filter((c) => valid.includes(c));
    setRows(keep.length ? keep : valid);
  }
  function addRow(category: string) {
    const next = groups
      .find((g) => g.category === category)
      ?.items.find((i) => !rows.includes(i.code));
    if (next) setRows([...rows, next.code]);
  }
  function changeRow(from: string, to: string) {
    setRows(rows.map((c) => (c === from ? to : c)));
    setD((x) => {
      const lines = { ...x.lines };
      delete lines[from];
      return { ...x, lines };
    });
  }
  function removeRow(code: string) {
    setRows(rows.filter((c) => c !== code));
    setD((x) => {
      const lines = { ...x.lines };
      delete lines[code];
      return { ...x, lines };
    });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!d.route.trim()) return;
    // Only the sheet's lines, and only real rates (blank codes / breaks dropped).
    const lines: Record<string, PartnerSheetLine> = {};
    for (const code of rows) {
      if (!shownCodes.has(code)) continue;
      const l = d.lines[code];
      if (!l) continue;
      const breaks = (l.breaks ?? []).filter((b) => b.label.trim() && b.rate != null);
      const unit = l.unit ? { unit: l.unit } : {};
      const density = cleanBands(l.density);
      const transport = transportBands(l);
      // Transport by area / distance: priced per shipment from the rows.
      if (transport.length > 0) lines[code] = { buy: null, cur: l.cur, transport, ...unit };
      // GW/VOL rows: quotes price on the first row (1:1) through breaks.
      else if (density.length > 0)
        lines[code] = {
          buy: null,
          cur: l.cur,
          breaks: density[0].breaks.filter((b) => b.rate != null),
          density,
          ...unit,
        };
      else if (breaks.length > 0) lines[code] = { buy: null, cur: l.cur, breaks, ...unit };
      else if (l.buy != null) lines[code] = { buy: l.buy, cur: l.cur, ...unit };
    }
    const air = isAirMode(d.mode);
    const text = (v: string | null | undefined) =>
      air && v?.trim() ? v.trim().toUpperCase() : null;
    onSave({
      ...d,
      route: d.route.trim(),
      carrier: text(d.carrier),
      routing: text(d.routing),
      frequency: text(d.frequency),
      lines,
    });
  }

  return (
    <Modal
      title={`${isNew ? "Add" : "Edit"} ${PARTNER_LABEL[kind]} rate sheet`}
      onClose={onClose}
      wide
    >
      <form onSubmit={submit}>
        <div className="grid4">
          <div className="field">
            <label>Mode</label>
            <select value={d.mode} onChange={(e) => changeMode(e.target.value)}>
              {modes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Trade route</label>
            {addingRoute ? (
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  required
                  autoFocus
                  placeholder={`e.g. China${ARROW}${HOME_COUNTRY}`}
                  value={d.route}
                  onChange={(e) => setD({ ...d, route: e.target.value })}
                />
                {routeOptions.length > 0 && (
                  <button
                    type="button"
                    className="btn small outline"
                    onClick={() => {
                      setAddingRoute(false);
                      if (!routeOptions.includes(d.route)) setD({ ...d, route: "" });
                    }}
                  >
                    List
                  </button>
                )}
              </div>
            ) : (
              <select
                required
                value={d.route}
                onChange={(e) => {
                  if (e.target.value === "__add") {
                    setAddingRoute(true);
                    setD({ ...d, route: "" });
                  } else setD({ ...d, route: e.target.value });
                }}
              >
                <option value="">— trade route —</option>
                {routeOptions.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
                <option value="__add">+ Add trade route</option>
              </select>
            )}
          </div>
          <div className="field">
            <label>Origin</label>
            <input
              list={originListId}
              placeholder={originCountry ? `e.g. a port / airport in ${originCountry}` : undefined}
              value={d.origin ?? ""}
              onChange={(e) => setD({ ...d, origin: e.target.value || null })}
            />
            <datalist id={originListId}>
              {originPlaces.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </div>
          <div className="field">
            <label>Destination</label>
            <select
              value={d.destination ?? ""}
              onChange={(e) => setD({ ...d, destination: e.target.value || null })}
            >
              <option value="">— port / airport —</option>
              {d.destination && !destPlaces.includes(d.destination) && (
                <option value={d.destination}>{d.destination}</option>
              )}
              {destPlaces.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Valid from</label>
            <DateInput
              value={d.valid_from}
              onChange={(v) => setD({ ...d, valid_from: v || null })}
            />
          </div>
          <div className="field">
            <label>Valid until</label>
            <DateInput
              value={d.valid_until}
              onChange={(v) => setD({ ...d, valid_until: v || null })}
            />
          </div>
          <div className="field">
            <label>Incoterms</label>
            <select
              value={d.incoterm ?? "EXW"}
              onChange={(e) => setD({ ...d, incoterm: e.target.value })}
            >
              <optgroup label="Any mode (incl. air)">
                {INCOTERMS_ANY_MODE.map((i) => (
                  <option key={i.code} value={i.code}>
                    {i.code}, {i.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Sea / inland waterway">
                {INCOTERMS_SEA.map((i) => (
                  <option key={i.code} value={i.code}>
                    {i.code}, {i.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          <div className="field">
            <label>Notes</label>
            <input
              value={d.notes ?? ""}
              onChange={(e) => setD({ ...d, notes: e.target.value || null })}
            />
          </div>
          {isAirMode(d.mode) && (
            <>
              <div className="field">
                <label>Airline</label>
                <input
                  placeholder="e.g. CA, SQ, TK, KM"
                  maxLength={3}
                  value={d.carrier ?? ""}
                  onChange={(e) =>
                    setD({
                      ...d,
                      carrier: e.target.value.toUpperCase() || null,
                    })
                  }
                />
              </div>
              <div className="field">
                <label>Routing</label>
                <input
                  placeholder="e.g. CAN-SIN-JNB"
                  value={d.routing ?? ""}
                  onChange={(e) =>
                    setD({
                      ...d,
                      routing: e.target.value.toUpperCase() || null,
                    })
                  }
                />
              </div>
              <div className="field">
                <label>Frequency</label>
                <input
                  placeholder="e.g. DAILY, D13456"
                  value={d.frequency ?? ""}
                  onChange={(e) =>
                    setD({
                      ...d,
                      frequency: e.target.value.toUpperCase() || null,
                    })
                  }
                />
              </div>
            </>
          )}
        </div>

        {shown.length === 0 && (
          <p className="hint">
            ExPac has no {PARTNER_LABEL[kind].toLowerCase()} charges for {d.mode}.
          </p>
        )}
        {shown.map((g) => {
          const codes = g.items.filter((i) => rows.includes(i.code));
          const canAdd = g.items.some((i) => !rows.includes(i.code));
          return (
            <div className="charge-group" key={g.category}>
              <div className="charge-group-head">
                <h3>{g.category.toUpperCase()}</h3>
                <button
                  type="button"
                  className="btn small outline"
                  disabled={!canAdd}
                  title={canAdd ? undefined : "Every code for this section is already on the sheet"}
                  onClick={() => addRow(g.category)}
                >
                  + Add line
                </button>
              </div>
              {codes.length === 0 ? (
                <p className="hint" style={{ padding: "4px 0 10px" }}>
                  No charges in this section.
                </p>
              ) : (
                <div className="table-wrap">
                  <table className="charge-table tier-table">
                    <colgroup>
                      <col style={{ width: "13.7%" }} />
                      <col style={{ width: "21.4%" }} />
                      <col style={{ width: "12.7%" }} />
                      <col style={{ width: "12.7%" }} />
                      <col style={{ width: "13.7%" }} />
                      <col style={{ width: "7%" }} />
                      <col style={{ width: "14.8%" }} />
                      <col style={{ width: "4%" }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th>Code</th>
                        <th>Description</th>
                        <th>Cur</th>
                        <th>Unit</th>
                        <th className="num">Rate</th>
                        <th className="num">VAT</th>
                        <th />
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {codes.flatMap((item) => {
                        const cur = itemCur(item, g.category);
                        const l = line(item.code, cur);
                        const density = l.density;
                        // With GW/VOL rows the grid below holds the rates, not breaks.
                        const transport = l.transport;
                        const breaks = density || transport ? undefined : l.breaks;
                        const canDensity = item.code === AIR_FREIGHT_CODE && isAirMode(d.mode);
                        const unit = l.unit ?? item.unit;
                        const out = [
                          <tr key={item.code}>
                            <td>
                              <select
                                value={item.code}
                                onChange={(e) => changeRow(item.code, e.target.value)}
                                title={item.description}
                              >
                                {g.items.map((c) => {
                                  const taken = c.code !== item.code && rows.includes(c.code);
                                  return (
                                    <option key={c.code} value={c.code} disabled={taken}>
                                      {c.code}
                                      {taken ? " · on sheet" : ""}
                                    </option>
                                  );
                                })}
                              </select>
                            </td>
                            <td title={item.description}>{item.description}</td>
                            <td>
                              <select
                                value={l.cur}
                                onChange={(e) =>
                                  setLine(item.code, cur, {
                                    cur: e.target.value as LineCurrency,
                                  })
                                }
                              >
                                {LINE_CURRENCIES.map((c) => (
                                  <option key={c}>{c}</option>
                                ))}
                              </select>
                            </td>
                            <td>
                              <select
                                value={unit}
                                onChange={(e) =>
                                  setLine(item.code, cur, {
                                    unit: e.target.value === item.unit ? undefined : e.target.value,
                                  })
                                }
                              >
                                <option value="">— unit —</option>
                                {CHARGE_UNITS.map((u) => (
                                  <option key={u} value={u}>
                                    {u}
                                  </option>
                                ))}
                                {unit && !CHARGE_UNITS.includes(unit) && (
                                  <option value={unit}>{unit}</option>
                                )}
                              </select>
                            </td>
                            <td className="num">
                              {density ? (
                                <span className="hint">By GW/VOL ↓</span>
                              ) : transport ? (
                                <span className="hint">By area / KM ↓</span>
                              ) : breaks ? (
                                <span className="hint">By weight ↓</span>
                              ) : (
                                <input
                                  type="number"
                                  step="0.001"
                                  value={l.buy ?? ""}
                                  placeholder="—"
                                  onChange={(e) =>
                                    setLine(item.code, cur, {
                                      buy: numOrNull(e.target.value),
                                    })
                                  }
                                />
                              )}
                            </td>
                            <td className="num" title="VAT ExPac charges on this code">
                              {item.vat_pct ?? 0}%
                            </td>
                            <td>
                              <div className="rs-line-btns">
                                {transport ? (
                                  <button
                                    type="button"
                                    className="btn small ghost"
                                    title="Back to one flat rate"
                                    onClick={() =>
                                      setLine(item.code, cur, {
                                        transport: undefined,
                                      })
                                    }
                                  >
                                    Flat rate
                                  </button>
                                ) : density ? (
                                  <button
                                    type="button"
                                    className="btn small ghost"
                                    title="Back to plain weight breaks"
                                    onClick={() =>
                                      setLine(item.code, cur, {
                                        density: undefined,
                                        breaks: density[0]?.breaks ?? undefined,
                                      })
                                    }
                                  >
                                    Weight breaks
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn small ghost"
                                    title={
                                      breaks
                                        ? "Back to one flat rate"
                                        : "Rates by chargeable weight (e.g. 0-45KG, 0-100KG)"
                                    }
                                    onClick={() =>
                                      setLine(item.code, cur, {
                                        breaks: breaks
                                          ? undefined
                                          : (unit === "KGS" ? AIR_BREAKS : TIER_BREAKS).map(
                                              (label) => ({
                                                label,
                                                rate: null,
                                              }),
                                            ),
                                      })
                                    }
                                  >
                                    {breaks ? "Flat rate" : "Weight breaks"}
                                  </button>
                                )}
                                {kind === "transporter" && !transport && (
                                  <button
                                    type="button"
                                    className="btn small ghost"
                                    title="Rates per area or distance: a minimum for the first KG / CBM, then per KG / CBM"
                                    onClick={() =>
                                      setLine(item.code, cur, {
                                        breaks: undefined,
                                        density: undefined,
                                        transport: DEFAULT_TRANSPORT_BANDS.map((x) => ({ ...x })),
                                      })
                                    }
                                  >
                                    Areas / KM
                                  </button>
                                )}
                                {canDensity && !density && (
                                  <button
                                    type="button"
                                    className="btn small ghost"
                                    title="Rates per GW/VOL ratio (1:1, ≤1:1.4 …) and weight break"
                                    onClick={() =>
                                      setLine(item.code, cur, {
                                        breaks: undefined,
                                        density: [
                                          {
                                            label: "1:1",
                                            breaks: DEFAULT_DENSITY_BREAKS.map((label) => ({
                                              label,
                                              rate: null,
                                            })),
                                          },
                                        ],
                                      })
                                    }
                                  >
                                    GW/VOL
                                  </button>
                                )}
                              </div>
                            </td>
                            <td>
                              <button
                                type="button"
                                className="row-icon-btn"
                                title="Remove this line"
                                onClick={() => removeRow(item.code)}
                              >
                                ✕
                              </button>
                            </td>
                          </tr>,
                        ];
                        if (density) {
                          out.push(
                            <tr key={`${item.code}-density`}>
                              <td colSpan={8} className="ar-cell">
                                <DensityGrid
                                  bands={density}
                                  onChange={(bands) => setLine(item.code, cur, { density: bands })}
                                />
                              </td>
                            </tr>,
                          );
                        }
                        if (transport) {
                          out.push(
                            <tr key={`${item.code}-transport`}>
                              <td colSpan={8} className="ar-cell">
                                <TransportGrid
                                  bands={transport}
                                  cur={l.cur}
                                  onChange={(bands) =>
                                    setLine(item.code, cur, {
                                      transport: bands,
                                    })
                                  }
                                />
                              </td>
                            </tr>,
                          );
                        }
                        if (breaks) {
                          breaks.forEach((b, i) =>
                            out.push(
                              <tr key={`${item.code}-${i}`}>
                                <td />
                                <td>
                                  <input
                                    value={b.label}
                                    placeholder="e.g. 0-45KG"
                                    onChange={(e) =>
                                      setLine(item.code, cur, {
                                        breaks: breaks.map((x, j) =>
                                          j === i ? { ...x, label: e.target.value } : x,
                                        ),
                                      })
                                    }
                                  />
                                </td>
                                <td>{l.cur}</td>
                                <td>{unit || "—"}</td>
                                <td className="num">
                                  <input
                                    type="number"
                                    step="0.001"
                                    value={b.rate ?? ""}
                                    placeholder="—"
                                    onChange={(e) =>
                                      setLine(item.code, cur, {
                                        breaks: breaks.map((x, j) =>
                                          j === i
                                            ? {
                                                ...x,
                                                rate: numOrNull(e.target.value),
                                              }
                                            : x,
                                        ),
                                      })
                                    }
                                  />
                                </td>
                                <td />
                                <td>
                                  {i === breaks.length - 1 && (
                                    <button
                                      type="button"
                                      className="btn small ghost"
                                      onClick={() =>
                                        setLine(item.code, cur, {
                                          breaks: [...breaks, { label: "", rate: null }],
                                        })
                                      }
                                    >
                                      + Add break
                                    </button>
                                  )}
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="row-icon-btn"
                                    title="Remove this break"
                                    onClick={() =>
                                      setLine(item.code, cur, {
                                        breaks: breaks.filter((_, j) => j !== i),
                                      })
                                    }
                                  >
                                    ✕
                                  </button>
                                </td>
                              </tr>,
                            ),
                          );
                        }
                        return out;
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
        <p className="hint">
          Only ExPac's charge codes for your services are listed, add the lines you charge, ✕ the
          ones you don't. Weight breaks are picked by the quote's chargeable weight, 35 kg uses
          0-45KG.
        </p>

        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            gap: 8,
            marginTop: 12,
          }}
        >
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={saving || !d.route.trim()}>
            {saving ? "Saving…" : "Save rate sheet"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const DEFAULT_TRANSPORT_BANDS: TransportBand[] = [
  { label: "Local", min: null, covers: 10, per: "KG", rate: null },
  { label: "City centre", min: null, covers: 10, per: "KG", rate: null },
  { label: "0-30 KM", min: null, covers: 1, per: "CBM", rate: null },
  { label: "0-60 KM", min: null, covers: 1, per: "CBM", rate: null },
  { label: "0-120 KM", min: null, covers: 1, per: "CBM", rate: null },
];

/** Transport rates by area / distance: each row a minimum for the first
 *  KG / CBM, then a rate per KG / CBM after that. The quote picks a row. */
function TransportGrid({
  bands,
  cur,
  onChange,
}: {
  bands: TransportBand[];
  cur: string;
  onChange: (bands: TransportBand[]) => void;
}) {
  const set = (i: number, p: Partial<TransportBand>) =>
    onChange(bands.map((b, j) => (j === i ? { ...b, ...p } : b)));
  return (
    <div className="tr-grid">
      <table className="charge-table">
        <colgroup>
          <col style={{ width: "26%" }} />
          <col style={{ width: "17%" }} />
          <col style={{ width: "17%" }} />
          <col style={{ width: "17%" }} />
          <col style={{ width: "17%" }} />
          <col style={{ width: "6%" }} />
        </colgroup>
        <thead>
          <tr>
            <th>Area / distance</th>
            <th className="num">Minimum ({cur})</th>
            <th className="num">Covers first</th>
            <th>Then per</th>
            <th className="num">Rate ({cur})</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {bands.map((b, i) => (
            <tr key={i}>
              <td>
                <input
                  value={b.label}
                  placeholder="e.g. Local, 0-30 KM"
                  onChange={(e) => set(i, { label: e.target.value })}
                />
              </td>
              <td className="num">
                <input
                  type="number"
                  step="0.01"
                  value={b.min ?? ""}
                  placeholder="—"
                  onChange={(e) => set(i, { min: numOrNull(e.target.value) })}
                />
              </td>
              <td className="num">
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <input
                    type="number"
                    step="0.01"
                    value={b.covers ?? ""}
                    placeholder="0"
                    onChange={(e) => set(i, { covers: numOrNull(e.target.value) })}
                  />
                  <span className="hint">{b.per}</span>
                </div>
              </td>
              <td>
                <select
                  value={b.per}
                  onChange={(e) => set(i, { per: e.target.value as TransportBand["per"] })}
                >
                  <option value="KG">KG</option>
                  <option value="CBM">CBM</option>
                </select>
              </td>
              <td className="num">
                <input
                  type="number"
                  step="0.001"
                  value={b.rate ?? ""}
                  placeholder="—"
                  onChange={(e) => set(i, { rate: numOrNull(e.target.value) })}
                />
              </td>
              <td>
                <button
                  type="button"
                  className="row-icon-btn"
                  title="Remove this row"
                  onClick={() => onChange(bands.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          marginTop: 6,
        }}
      >
        <span className="hint">
          Cost = Minimum + Rate × the KG or CBM above what the minimum covers. No minimum = Rate ×
          all of it. The quote picks the row.
        </span>
        <button
          type="button"
          className="btn small outline"
          onClick={() =>
            onChange([
              ...bands,
              {
                label: "",
                min: null,
                covers: bands.at(-1)?.covers ?? null,
                per: bands.at(-1)?.per ?? "KG",
                rate: null,
              },
            ])
          }
        >
          + Add row
        </button>
      </div>
    </div>
  );
}
