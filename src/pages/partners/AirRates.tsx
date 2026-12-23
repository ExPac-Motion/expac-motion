// Air rate sheets by airline and GW/VOL ratio (0256). An agent's air freight
// (AF-01) can carry one row of weight breaks per GW/VOL ratio (1:1, ≤1:1.4
// ...), entered in a grid or pasted straight from Excel. "Paste from Excel"
// on the Rate Sheets tab turns a whole block (CARRIER, ROUTE, GW/VOL,
// +100KG ..., FRQ) into one sheet per airline + route in one go.
import DropArea from "../../components/DropArea";
import { useMemo, useState } from "react";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import {
  LINE_CURRENCIES,
  type DensityBand,
  type LineCurrency,
  type PartnerKind,
  type PartnerRateSheet,
  type PartnerRateSheetDraft,
} from "../../lib/types";
import { LOCODES, locodeLabel } from "../../lib/locodes";
import { RATE_FILE_ACCEPT, readRateSheetFiles } from "../../lib/aiRateSheet";

export const AIR_FREIGHT_CODE = "AF-01";
export const DEFAULT_DENSITY_BREAKS = ["+45KG", "+100KG", "+300KG", "+500KG", "+1000KG"];
export const isAirMode = (mode: string) => mode.startsWith("Air");

const fmt = (n: number) => n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "7,46" / "7.46" / " 7.46 " -> 7.46; blank / "-" -> null. */
function num(s: string): number | null {
  const t = s.trim().replace(/\s/g, "").replace(",", ".");
  if (!t || t === "-") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Full-width / Chinese punctuation to plain: "1；1" -> "1:1", "≦1：140" -> "≤1:140". */
export function cleanRatio(s: string): string {
  return s
    .replace(/[；：;]/g, ":")
    .replace(/[≦]/g, "≤")
    .replace(/[≧]/g, "≥")
    .replace(/<=/g, "≤")
    .replace(/>=/g, "≥")
    .replace(/\s+/g, "")
    .toUpperCase();
}

/** Cells of a pasted block: tabs from Excel, else 2+ spaces. */
function splitRow(line: string): string[] {
  return (line.includes("\t") ? line.split("\t") : line.trim().split(/\s{2,}/)).map((c) => c.trim());
}

/** Read a weight-break header: "+100KG", "100KG", "+100", "100-299" -> "+100KG" style kept as typed. */
const isBreakHeader = (h: string) => /\d/.test(h) && !/[:；：]/.test(h);

/** Pasted GW/VOL grid without carrier / route: first column the ratio, then rates. */
export function parseDensityPaste(text: string, fallbackBreaks: string[]): { breaks: string[]; bands: DensityBand[] } | null {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  if (lines.length === 0) return null;
  let rows = lines.map(splitRow);
  let breaks = fallbackBreaks;
  const head = rows[0];
  if (head.slice(1).some((h) => /KG/i.test(h)) || num(head[1] ?? "") == null) {
    breaks = head.slice(1).filter(isBreakHeader).map((h) => h.toUpperCase().replace(/\s/g, ""));
    rows = rows.slice(1);
  }
  const bands = rows
    .filter((r) => r[0])
    .map((r) => ({
      label: cleanRatio(r[0]),
      breaks: breaks.map((label, i) => ({ label, rate: num(r[i + 1] ?? "") })),
    }));
  return bands.length ? { breaks, bands } : null;
}

export interface ParsedAirSheet {
  carrier: string;
  routing: string;
  frequency: string | null;
  breaks: string[];
  bands: DensityBand[];
  origin: string | null;
  destination: string | null;
  tradeRoute: string;
}

/** IATA "SZX" -> its LOCODE (CNSZX), preferring South Africa for the destination. */
function airport(iata: string, preferSa: boolean): (typeof LOCODES)[number] | undefined {
  const hits = LOCODES.filter((l) => l.code.slice(2) === iata.toUpperCase());
  return (preferSa ? hits.find((l) => l.country === "South Africa") : hits.find((l) => l.country !== "South Africa")) ?? hits[0];
}

/**
 * A pasted block of air rates: a header row (CARRIER, ROUTE, GW/VOL, the
 * weight breaks, FRQ in any order) and one row per airline + route + ratio.
 * Rows group into one sheet per airline + route.
 */
export function parseAirRatePaste(text: string): { sheets: ParsedAirSheet[]; problem: string | null } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { sheets: [], problem: "Paste the header row and at least one rate row." };
  const head = splitRow(lines[0]).map((h) => h.toUpperCase());
  const find = (...names: string[]) => head.findIndex((h) => names.some((n) => h.replace(/\s/g, "").includes(n)));
  const iCarrier = find("CARRIER", "AIRLINE");
  const iRoute = find("ROUTE", "ROUTING");
  const iRatio = find("GW/VOL", "GW:VOL", "RATIO", "DENSITY");
  const iFrq = find("FRQ", "FREQ");
  const breakCols = head
    .map((h, i) => ({ h, i }))
    .filter(({ i, h }) => ![iCarrier, iRoute, iRatio, iFrq].includes(i) && /\d/.test(h));
  if (iCarrier < 0 || iRoute < 0 || iRatio < 0 || breakCols.length === 0)
    return {
      sheets: [],
      problem: "Include the header row: CARRIER, ROUTE, GW/VOL and the weight breaks (+100KG, +300KG ...). FRQ is optional.",
    };
  const breaks = breakCols.map(({ h }) => h.replace(/\s/g, ""));

  const by = new Map<string, ParsedAirSheet>();
  for (const line of lines.slice(1)) {
    const r = splitRow(line);
    const carrier = (r[iCarrier] ?? "").toUpperCase();
    const routing = (r[iRoute] ?? "").toUpperCase().replace(/\s/g, "");
    if (!carrier || !routing) continue;
    const key = `${carrier}|${routing}`;
    let s = by.get(key);
    if (!s) {
      const stops = routing.split(/[-–/>]+/).filter(Boolean);
      const o = airport(stops[0] ?? "", false);
      const dst = airport(stops[stops.length - 1] ?? "", true);
      s = {
        carrier,
        routing,
        frequency: iFrq >= 0 ? (r[iFrq] || "").toUpperCase() || null : null,
        breaks,
        bands: [],
        origin: o ? locodeLabel(o) : null,
        destination: dst ? locodeLabel(dst) : null,
        tradeRoute: `${o?.country ?? stops[0] ?? "Origin"} → ${dst?.country ?? "South Africa"}`,
      };
      by.set(key, s);
    }
    s.bands.push({
      label: cleanRatio(r[iRatio] ?? ""),
      breaks: breakCols.map(({ i }, k) => ({ label: breaks[k], rate: num(r[i] ?? "") })),
    });
  }
  const sheets = [...by.values()];
  return { sheets, problem: sheets.length ? null : "No rate rows found under the header." };
}

/* ---------------- Grid editor (inside the sheet editor) ---------------- */

export function DensityGrid({ bands, onChange }: { bands: DensityBand[]; onChange: (b: DensityBand[]) => void }) {
  const labels = bands[0]?.breaks.map((b) => b.label) ?? DEFAULT_DENSITY_BREAKS;
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState("");

  const setLabel = (j: number, label: string) =>
    onChange(bands.map((b) => ({ ...b, breaks: b.breaks.map((x, k) => (k === j ? { ...x, label } : x)) })));
  const addCol = () => onChange(bands.map((b) => ({ ...b, breaks: [...b.breaks, { label: "", rate: null }] })));
  const removeCol = (j: number) => onChange(bands.map((b) => ({ ...b, breaks: b.breaks.filter((_, k) => k !== j) })));
  const addRow = () => onChange([...bands, { label: "", breaks: labels.map((label) => ({ label, rate: null })) }]);

  return (
    <div className="ar-grid">
      <div className="ar-grid-head">
        <b>Rates by GW/VOL</b>
        <span className="hint">Quotes use the first row (1:1) for now.</span>
        <button type="button" className="btn small outline" onClick={() => setPasting((v) => !v)}>
          {pasting ? "Close paste" : "Paste from Excel"}
        </button>
      </div>
      {pasting && (
        <div className="ar-paste">
          <textarea
            rows={5}
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder={"Copy the GW/VOL column and the rates from Excel (with or without the +100KG header row) and paste here."}
          />
          <button
            type="button"
            className="btn small"
            onClick={() => {
              // A full block (with CARRIER / ROUTE) works too: take its first sheet's rows.
              const full = parseAirRatePaste(paste);
              const got = full.sheets[0] ? { bands: full.sheets[0].bands } : parseDensityPaste(paste, labels);
              if (got) {
                onChange(got.bands);
                setPaste("");
                setPasting(false);
              }
            }}
          >
            Fill the grid
          </button>
        </div>
      )}
      <div className="table-wrap">
        <table className="charge-table ar-table">
          <thead>
            <tr>
              <th>GW/VOL</th>
              {labels.map((l, j) => (
                <th key={j}>
                  <div className="ar-colhead">
                    <input value={l} placeholder="+100KG" onChange={(e) => setLabel(j, e.target.value)} />
                    <button type="button" className="row-icon-btn" title="Remove this weight break" onClick={() => removeCol(j)}>
                      ✕
                    </button>
                  </div>
                </th>
              ))}
              <th style={{ width: 90 }}>
                <button type="button" className="btn small ghost" onClick={addCol}>
                  + Break
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {bands.map((b, i) => (
              <tr key={i}>
                <td>
                  <input
                    value={b.label}
                    placeholder="1:1"
                    onChange={(e) => onChange(bands.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))}
                  />
                </td>
                {b.breaks.map((x, j) => (
                  <td key={j}>
                    <input
                      type="number"
                      step="0.001"
                      value={x.rate ?? ""}
                      placeholder="—"
                      onChange={(e) =>
                        onChange(
                          bands.map((y, k) =>
                            k === i
                              ? { ...y, breaks: y.breaks.map((z, m) => (m === j ? { ...z, rate: num(e.target.value) } : z)) }
                              : y,
                          ),
                        )
                      }
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    className="row-icon-btn"
                    title="Remove this GW/VOL row"
                    onClick={() => onChange(bands.filter((_, k) => k !== i))}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="btn small ghost" onClick={addRow}>
        + GW/VOL row
      </button>
    </div>
  );
}

/** Read-only GW/VOL table (sheet card, import preview). */
export function DensityTable({ bands }: { bands: DensityBand[] }) {
  const labels = bands[0]?.breaks.map((b) => b.label) ?? [];
  return (
    <table className="charge-table ar-table ar-readonly">
      <thead>
        <tr>
          <th>GW/VOL</th>
          {labels.map((l) => (
            <th key={l}>
              {l}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {bands.map((b, i) => (
          <tr key={i}>
            <td>{b.label}</td>
            {b.breaks.map((x, j) => (
              <td key={j}>
                {x.rate == null ? "-" : fmt(x.rate)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Clean bands for saving: trimmed labels, empty rows dropped. */
export function cleanBands(bands: DensityBand[] | undefined): DensityBand[] {
  return (bands ?? [])
    .map((b) => ({
      label: b.label.trim(),
      breaks: b.breaks.filter((x) => x.label.trim()).map((x) => ({ label: x.label.trim(), rate: x.rate })),
    }))
    .filter((b) => b.label && b.breaks.some((x) => x.rate != null));
}

/* ---------------- Bulk import (Rate Sheets tab) ---------------- */

export function AirImportModal({
  kind,
  partnerId,
  mode,
  existing,
  initial,
  onClose,
  onSave,
}: {
  kind: PartnerKind;
  partnerId: string;
  mode: string;
  existing: PartnerRateSheet[];
  /** Motion Inbox (0301): rates Motion AI already read from an email's attachment. */
  initial?: { text: string; currency: string | null; warnings: string[]; from: string };
  onClose: () => void;
  onSave: (items: { id?: string; values: PartnerRateSheetDraft }[]) => Promise<void>;
}) {
  const [text, setText] = useState(initial?.text ?? "");
  const [cur, setCur] = useState<LineCurrency>(
    initial?.currency && (LINE_CURRENCIES as readonly string[]).includes(initial.currency) ? (initial.currency as LineCurrency) : "USD",
  );
  const [validFrom, setValidFrom] = useState<string | null>(null);
  const [validUntil, setValidUntil] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const parsed = useMemo(() => (text.trim() ? parseAirRatePaste(text) : null), [text]);
  // Image / PDF: Motion AI reads it into the same paste text (checked below before saving).
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>(initial?.warnings ?? []);
  const [readFrom, setReadFrom] = useState<string | null>(initial?.from ?? null);

  async function readFiles(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    setReading(true);
    setReadError(null);
    setWarnings([]);
    try {
      const r = await readRateSheetFiles(files);
      setText(r.text);
      if (r.currency && (LINE_CURRENCIES as readonly string[]).includes(r.currency)) setCur(r.currency as LineCurrency);
      setWarnings(r.warnings);
      setReadFrom(files.map((f) => f.name).join(", "));
    } catch (e) {
      setReadError(e instanceof Error ? e.message : "Could not read the file");
    } finally {
      setReading(false);
    }
  }

  const match = (s: ParsedAirSheet) =>
    existing.find(
      (e) => e.mode === mode && (e.carrier ?? "").toUpperCase() === s.carrier && (e.routing ?? "").toUpperCase() === s.routing,
    );

  async function save() {
    if (!parsed?.sheets.length) return;
    setSaving(true);
    try {
      await onSave(
        parsed.sheets.map((s) => {
          const ex = match(s);
          const line = {
            buy: null,
            cur,
            unit: "KGS",
            breaks: s.bands[0].breaks.filter((b) => b.rate != null),
            density: s.bands,
          };
          if (ex) {
            const { id, created_at: _c, updated_at: _u, ...rest } = ex;
            void _c;
            void _u;
            return {
              id,
              values: {
                ...rest,
                frequency: s.frequency ?? rest.frequency ?? null,
                valid_from: validFrom ?? rest.valid_from,
                valid_until: validUntil ?? rest.valid_until,
                lines: { ...rest.lines, [AIR_FREIGHT_CODE]: line },
              },
            };
          }
          return {
            values: {
              partner_kind: kind,
              partner_id: partnerId,
              mode,
              route: s.tradeRoute,
              origin: s.origin,
              destination: s.destination,
              valid_from: validFrom,
              valid_until: validUntil,
              notes: null,
              incoterm: "EXW",
              carrier: s.carrier,
              routing: s.routing,
              frequency: s.frequency,
              lines: { [AIR_FREIGHT_CODE]: line },
            },
          };
        }),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      wide
      title="Paste air rates from Excel"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={saving || !parsed?.sheets.length} onClick={save}>
            {saving ? "Saving…" : `Save ${parsed?.sheets.length ?? 0} rate sheet${parsed?.sheets.length === 1 ? "" : "s"}`}
          </button>
        </>
      }
    >
      <p className="hint" style={{ marginTop: 0 }}>
        In Excel, select the block including the header row (CARRIER, ROUTE, GW/VOL, +100KG, +300KG …, FRQ), copy, and
        paste below. Or upload a screenshot, photo or PDF of the rates and Motion AI fills it in. Each airline + route
        becomes its own {mode} sheet with the air freight (AF-01) rates by GW/VOL. A sheet that already exists for that
        airline and route is updated.
      </p>
      <DropArea within=".modal" className="ar-upload">
        <label className={`btn outline${reading ? " disabled" : ""}`}>
          {reading ? "Motion AI is reading…" : "Upload image or PDF"}
          <input
            type="file"
            hidden
            multiple
            accept={RATE_FILE_ACCEPT}
            disabled={reading}
            onChange={(e) => {
              void readFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        <span className="hint">JPG, PNG, WEBP or PDF, up to 4 files.</span>
      </DropArea>
      {readError && <p className="ar-problem">{readError}</p>}
      {readFrom && !readError && (
        <div className="ar-ai-note">
          Read by Motion AI from <b>{readFrom}</b>. Check every rate against the original before saving; you can correct
          the text below.
          {warnings.length > 0 && (
            <ul>
              {warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      <textarea
        className="ar-bulk"
        rows={8}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"CARRIER\tROUTE\tGW/VOL\t+100KG\t+300KG\t+500KG\t+1000KG\tFRQ\nCA\tSZX-JNB\t1:1\t7.46\t7.46\t7.31\t7.31\tD13456"}
      />
      <div className="grid4" style={{ marginTop: 10 }}>
        <div className="field">
          <label>Currency</label>
          <select value={cur} onChange={(e) => setCur(e.target.value as LineCurrency)}>
            {LINE_CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Valid from</label>
          <DateInput value={validFrom} onChange={(v) => setValidFrom(v || null)} />
        </div>
        <div className="field">
          <label>Valid until</label>
          <DateInput value={validUntil} onChange={(v) => setValidUntil(v || null)} />
        </div>
      </div>
      {parsed?.problem && <p className="ar-problem">{parsed.problem}</p>}
      {parsed?.sheets.map((s) => {
        const ex = match(s);
        return (
          <div key={`${s.carrier}-${s.routing}`} className="ar-preview">
            <div className="ar-preview-head">
              <span className="ar-carrier">{s.carrier}</span>
              <b>{s.routing}</b>
              {s.frequency && <span className="hint">· {s.frequency}</span>}
              <span className="hint">
                · {s.origin ?? "origin not recognised"} → {s.destination ?? "destination not recognised"}
              </span>
              <span className={`pc-pill ${ex ? "is-due" : "is-ok"}`}>{ex ? "Updates existing sheet" : "New sheet"}</span>
            </div>
            <DensityTable bands={s.bands} />
          </div>
        );
      })}
    </Modal>
  );
}
