// MAWB Instruction and HAWB Instruction: the user's own Excel templates, line
// for line (lib/awbTemplates.ts), not ExPac's document layout. The boxes fill
// from the shipment; a box typed over (on the page, or all of them in "Edit
// Instruction") keeps the typed text for this shipment
// only. Those are stored as JSON in the document's own row (0327,
// shipment_document_remarks), so a box nobody typed in stays in step with
// the shipment.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import BackButton from "../../components/BackButton";
import DateInput from "../../components/DateInput";
import Modal from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { HAWB_TEMPLATE, MAWB_TEMPLATE } from "../../lib/awbTemplates";
import { packingTotals, volumetricFactor } from "../../lib/calc";
import { useCustomerConsignees } from "../../lib/customers";
import { useDocRemarks, useSaveDocRemarks } from "../../lib/docRemarks";
import { docName, formatDate, portCode } from "../../lib/format";
import { useAgents, useCompanySettings, useDocumentTypes, useJobs, useQuote } from "../../lib/hooks";
import { AIRPORT_COORDS } from "../../lib/places";
import type { Job, Quote } from "../../lib/types";

type FieldKey =
  | "shipper"
  | "consignee"
  | "departure"
  | "to"
  | "destination"
  | "coll_weight"
  | "coll_other"
  | "pieces"
  | "gross"
  | "chargeable"
  | "nature"
  | "mawb_no"
  | "hawb_no"
  | "currency"
  | "value_carriage"
  | "value_customs"
  | "insurance"
  | "flight_no"
  | "flight_date"
  | "total"
  | "shipper_signature"
  | "executed_date"
  | "executed_place"
  | "carrier_signature";
type Fields = Record<FieldKey, string>;

interface FieldBox {
  key: FieldKey;
  label: string;
  /** Position in template units: x, y, width, height. */
  at: [number, number, number, number];
  size: number;
  bold?: boolean;
  align?: "left" | "center" | "right";
  /** Several lines, from the top of the box. */
  multi?: boolean;
  /** Collect or prepaid: a list instead of typing. */
  charge?: boolean;
  /** An ISO date, printed dd/mm/yyyy; chosen in the Edit Instruction form. */
  date?: boolean;
  /** Printed while the box is empty, as on the template. */
  empty?: string;
  /** A second place the same value prints, not typed there. */
  show?: (v: string) => string;
}

/** "618-59678135" as the airline prefix and the serial number. */
const awbParts = (v: string) => /^\s*(\d{3})[-\s]?(\d{4}\s?\d{4})\s*$/.exec(v);
const dash = (v: string) => v || "-";

const MAWB_FIELDS: FieldBox[] = [
  { key: "mawb_no", label: "Master Air Waybill Number", at: [73, 17, 41, 19], size: 12, bold: true, align: "center", show: (v) => awbParts(v)?.[1] ?? "-" },
  { key: "to", label: "To", at: [115, 17, 55, 19], size: 12, bold: true, align: "center", show: dash },
  { key: "mawb_no", label: "Master Air Waybill Number", at: [171, 17, 67, 19], size: 12, bold: true, align: "center", show: (v) => awbParts(v)?.[2] ?? "-" },
  { key: "mawb_no", label: "Master Air Waybill Number", at: [626, 17, 135, 19], size: 12, bold: true, align: "right", empty: "-" },
  { key: "shipper", label: "Shipper's Name and Address", at: [73, 60, 344, 86], size: 10.05, bold: true, multi: true },
  { key: "consignee", label: "Consignee's Name and Address", at: [73, 168, 344, 86], size: 10.05, bold: true, multi: true },
  { key: "departure", label: "Airport of Departure", at: [73, 327.5, 344, 16.5], size: 12, bold: true },
  { key: "to", label: "To", at: [73, 371, 41, 23], size: 12, bold: true },
  { key: "coll_weight", label: "COLL (weight)", at: [518, 382.5, 17, 11.5], size: 10.05, bold: true, align: "center", charge: true },
  { key: "coll_other", label: "COLL (other)", at: [554, 382.5, 17, 11.5], size: 10.05, bold: true, align: "center", charge: true },
  { key: "destination", label: "Airport of Destination", at: [73, 420, 118, 15], size: 12, bold: true },
  { key: "pieces", label: "No. of Pieces", at: [73, 507, 41, 14.5], size: 11.03, align: "center" },
  { key: "gross", label: "Gross Weight", at: [115, 507, 76, 14.5], size: 11.03, align: "center" },
  { key: "chargeable", label: "Chargeable Weight", at: [310, 507, 73, 14.5], size: 11.03, align: "center" },
  { key: "nature", label: "Nature and Quantity of Goods", at: [626, 507, 135.5, 241], size: 10.05, multi: true },
  { key: "currency", label: "Currency", at: [419,366,59,20], size: 10.05, bold: true, align: "center" },
  { key: "value_carriage", label: "Declared Value for Carriage", at: [572,366,94,20], size: 10.05, bold: true, align: "center" },
  { key: "value_customs", label: "Declared Value for Customs", at: [667,366,95,20], size: 10.05, bold: true, align: "center" },
  { key: "insurance", label: "Amount of Insurance", at: [419,409.2,134,24], size: 11.03, bold: true, align: "center" },
  { key: "flight_no", label: "Flight/ID", at: [193,420,104,15], size: 12, bold: true, align: "center", empty: "-" },
  { key: "flight_date", label: "Flight Date", at: [310,420,108,15], size: 12, bold: true, align: "center", empty: "-", date: true },
  { key: "total", label: "Total", at: [479,507,134,13.6], size: 10.05, align: "center" },
  { key: "shipper_signature", label: "Signature of Shipper or his Agent", at: [322,907,440,12.5], size: 10.05, bold: true, align: "center", empty: "-" },
  { key: "executed_date", label: "Executed on (date)", at: [322,964,144,12.4], size: 12, bold: true, align: "center", empty: "-", date: true },
  { key: "executed_place", label: "Executed at (place)", at: [467,964,105,12.4], size: 12, bold: true, align: "center", empty: "-" },
  { key: "carrier_signature", label: "Signature of issuing Carrier or its Agent", at: [573,964,189,12.4], size: 12, bold: true, align: "center", empty: "-" },
  { key: "mawb_no", label: "Master Air Waybill Number", at: [480, 994, 281, 29], size: 12, align: "right", show: dash },
];

const HAWB_FIELDS: FieldBox[] = [
  { key: "departure", label: "Airport of Departure", at: [60, 28, 139, 12], size: 12, bold: true, align: "center", show: (v) => v },
  { key: "destination", label: "Airport of Destination", at: [200, 28, 206, 12], size: 12, bold: true, align: "center", show: (v) => v },
  { key: "mawb_no", label: "Master Air Waybill Number", at: [407, 28, 179, 12], size: 12, bold: true, align: "center", empty: "-" },
  { key: "hawb_no", label: "Air Waybill Number", at: [587, 28, 188, 12], size: 12, bold: true, align: "center", empty: "-" },
  { key: "shipper", label: "Shipper's Name and Address", at: [60, 63, 345, 86], size: 10.05, bold: true, multi: true },
  { key: "consignee", label: "Consignee's Name and Address", at: [60, 172, 345, 86], size: 10.05, bold: true, multi: true },
  { key: "departure", label: "Airport of Departure", at: [60, 324, 345, 27], size: 12, bold: true },
  { key: "to", label: "To", at: [60, 364, 41.5, 22], size: 12, bold: true },
  { key: "coll_weight", label: "COLL (weight)", at: [516, 374.7, 22, 11.3], size: 10.05, bold: true, align: "center", charge: true },
  { key: "coll_other", label: "COLL (other)", at: [563, 374.7, 23, 11.3], size: 10.05, bold: true, align: "center", charge: true },
  { key: "destination", label: "Airport of Destination", at: [60, 410, 116, 15], size: 12, bold: true },
  { key: "pieces", label: "No. of Pieces", at: [60, 491, 41.5, 15], size: 11.03, align: "center" },
  { key: "gross", label: "Gross Weight", at: [103, 491, 73, 15], size: 11.03, align: "center" },
  { key: "chargeable", label: "Chargeable Weight", at: [300, 491, 70, 15], size: 11.03, align: "center" },
  { key: "nature", label: "Nature and Quantity of Goods", at: [640, 491, 134.5, 266], size: 10.05, multi: true },
  { key: "currency", label: "Currency", at: [407,359,60,20], size: 10.05, bold: true, align: "center" },
  { key: "value_carriage", label: "Declared Value for Carriage", at: [587,359,93,20], size: 10.05, bold: true, align: "center" },
  { key: "value_customs", label: "Declared Value for Customs", at: [681,359,94,20], size: 10.05, bold: true, align: "center" },
  { key: "insurance", label: "Amount of Insurance", at: [407,400,155,23], size: 11.03, bold: true, align: "center" },
  { key: "flight_no", label: "Flight/ID", at: [177,410,110,15], size: 12, bold: true, align: "center", empty: "-" },
  { key: "flight_date", label: "Flight Date", at: [300,410,107,15], size: 12, bold: true, align: "center", empty: "-", date: true },
  { key: "total", label: "Total", at: [469,491.5,159,13.5], size: 10.05, align: "center" },
  { key: "shipper_signature", label: "Signature of Shipper or his Agent", at: [312,916.5,463,12], size: 10.05, bold: true, align: "center" },
  { key: "executed_date", label: "Executed on (date)", at: [312,973.5,155,12], size: 12, bold: true, align: "center", date: true },
  { key: "executed_place", label: "Executed at (place)", at: [468,973.5,118,12], size: 12, bold: true, align: "center" },
  { key: "carrier_signature", label: "Signature of issuing Carrier or its Agent", at: [587,973.5,188,12], size: 12, bold: true, align: "center" },
  { key: "hawb_no", label: "Air Waybill Number", at: [469, 1003, 306, 29], size: 12, align: "right", show: dash },
];

/** The Edit Instruction form, in the template's order. */
const FORM: { title: string; keys: FieldKey[] }[] = [
  { title: "Air waybill", keys: ["mawb_no", "hawb_no"] },
  { title: "Parties", keys: ["shipper", "consignee"] },
  { title: "Routing", keys: ["departure", "to", "destination", "flight_no", "flight_date"] },
  { title: "Currency and charges", keys: ["currency", "coll_weight", "coll_other", "value_carriage", "value_customs", "insurance"] },
  { title: "Goods", keys: ["pieces", "gross", "chargeable", "total", "nature"] },
  { title: "Signatures", keys: ["shipper_signature", "executed_date", "executed_place", "carrier_signature"] },
];

// ExPac as on the template's Notify Party.
const EXPAC_ADDRESS = "ADD: ECO PARK BLVD, WITCH-HAZEL AVE, HIGHVELD\nCENTURION, 0144, SOUTH AFRICA";

interface Party {
  company?: string | null;
  address?: string | null;
  contact?: string | null;
  phone?: string | null;
  email?: string | null;
}
function party(p: Party | null | undefined): string {
  if (!p?.company) return "";
  const line = (label: string, v: string | null | undefined) => (v?.trim() ? `${label}: ${v.trim()}` : null);
  return [p.company, line("ADD", p.address), line("ATTN", p.contact), line("TEL", p.phone), line("EMAIL", p.email)]
    .filter(Boolean)
    .join("\n")
    .toUpperCase();
}

/** "CNSZX, Shenzhen, China" -> SZX. */
function airport(place: string | null | undefined): string {
  const code = portCode(place);
  if (code === "—") return "";
  return code.length === 5 ? code.slice(2) : code;
}
/** "CNSZX, Shenzhen, China" -> SHENZHEN, as the template's HONG KONG. */
function airportCity(place: string | null | undefined): string {
  const named = (place ?? "").split(",")[1]?.trim();
  const iata = airport(place);
  return (named || AIRPORT_COORDS[iata]?.[2] || iata).toUpperCase();
}
const kg = (n: number) => (n > 0 ? String(+n.toFixed(2)) : "");

function fromShipment(
  master: boolean,
  job: Job,
  quote: Quote | null | undefined,
  agent: Party | undefined,
  consignee: Party | undefined,
  company: { legal_name: string; tel: string; email: string } | undefined,
): Fields {
  const pack = packingTotals(quote?.packing_list_items ?? [], volumetricFactor(job.mode));
  const commodity = quote?.commodity?.trim().toUpperCase() ?? "";
  const dest = airport(job.destination);
  return {
    shipper: party(master ? agent : job.supplier),
    consignee: master
      ? [
          (company?.legal_name ?? "ExPac Forwarding").toUpperCase(),
          EXPAC_ADDRESS,
          `TEL: ${company?.tel ?? "+27 (0) 11 568 8281"}`,
          `EMAIL: ${(company?.email ?? "support@expac.co.za").toUpperCase()}`,
        ].join("\n")
      : party(consignee ?? (job.client ? { ...job.client, phone: job.client.company_phone || job.client.phone } : null)),
    departure: airportCity(job.origin),
    to: dest,
    destination: dest,
    coll_weight: "CC",
    coll_other: "CC",
    pieces: String(pack.qty || pack.pcs || ""),
    gross: kg(pack.totalActual),
    chargeable: kg(pack.chargeable),
    nature: master
      ? "CONSOLIDATION AS\nPER ATTACHED MANIFEST"
      : [commodity, pack.totalCbm > 0 ? `${+pack.totalCbm.toFixed(3)} CBM` : ""].filter(Boolean).join("\n"),
    mawb_no: (quote?.mawb_no || job.awb_mbl || "").trim(),
    hawb_no: (quote?.hawb_no || job.house_no || "").trim(),
    currency: "USD",
    value_carriage: "NVD",
    value_customs: "NCV",
    insurance: "NIL",
    flight_no: (quote?.flight_no ?? "").trim(),
    flight_date: quote?.flight_date?.slice(0, 10) ?? "",
    total: "AS AGREED",
    shipper_signature: "",
    executed_date: "",
    executed_place: "",
    carrier_signature: "",
  };
}

function parseTyped(s: string | null | undefined): Partial<Fields> {
  if (!s) return {};
  try {
    const v: unknown = JSON.parse(s);
    return v && typeof v === "object" ? (v as Partial<Fields>) : {};
  } catch {
    return {};
  }
}

let measure: CanvasRenderingContext2D | null = null;
/** A one-line value, drawn on the template itself so it sits on the same text
 *  line on screen, on paper and in the emailed PDF. Squeezed when too long. */
function LineText({ box, text }: { box: FieldBox; text: string }) {
  if (!text) return null;
  const [x, y, w, h] = box.at;
  const pad = 1.5;
  measure ??= document.createElement("canvas").getContext("2d");
  let tooLong = false;
  if (measure) {
    measure.font = `${box.bold ? 700 : 400} ${box.size}px "Times New Roman", Times, serif`;
    tooLong = measure.measureText(text).width > w - 2 * pad;
  }
  const align = box.align ?? "left";
  return (
    <text
      x={align === "left" ? x + pad : align === "right" ? x + w - pad : x + w / 2}
      y={y + h / 2 + box.size * 0.34}
      textAnchor={align === "left" ? "start" : align === "right" ? "end" : "middle"}
      fontSize={box.size}
      fontWeight={box.bold ? 700 : 400}
      {...(tooLong ? { textLength: w - 2 * pad, lengthAdjust: "spacingAndGlyphs" } : {})}
    >
      {text}
    </text>
  );
}

/** An address or goods box, made smaller when it would not fit (a long address
 *  must never be cut off without anyone seeing it). */
function FitText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const span = ref.current;
    const box = span?.parentElement;
    if (!span || !box) return;
    span.style.fontSize = "";
    for (let pct = 95; pct >= 45 && span.offsetHeight > box.clientHeight; pct -= 5) {
      span.style.fontSize = `${pct}%`;
    }
  }, [text]);
  return <span ref={ref}>{text}</span>;
}

export default function AwbInstructionPage({ jobId, slug }: { jobId: string | undefined; slug: string }) {
  const master = slug === "mawb-instruction";
  const navigate = useNavigate();
  const { toast, error: toastError } = useToast();
  const jobsQ = useJobs();
  const job = jobsQ.data?.find((j) => j.id === jobId);
  const quoteQ = useQuote(job?.quote_id ?? undefined);
  const agentsQ = useAgents();
  const consigneesQ = useCustomerConsignees(job?.client_id ?? undefined);
  const settingsQ = useCompanySettings();
  const typedQ = useDocRemarks(job?.id, slug);
  const save = useSaveDocRemarks();
  const def = useDocumentTypes().find((d) => d.slug === slug);
  /** The Edit Instruction form while it is open. */
  const [form, setForm] = useState<Fields | null>(null);
  const [editing, setEditing] = useState<{ key: FieldKey; value: string } | null>(null);

  // What was typed here, at once: the next box saved must build on it, also
  // while the first is still on its way.
  const [local, setLocal] = useState<Partial<Fields> | null>(null);

  // The name "Save as PDF" offers.
  const reference = job?.reference;
  const title = def?.title;
  useEffect(() => {
    if (!title || !reference) return;
    const previous = document.title;
    document.title = docName(title, reference);
    return () => {
      document.title = previous;
    };
  }, [title, reference]);

  // Ctrl+P with a box still open: close (and save) it before the page prints.
  useEffect(() => {
    const close = () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    };
    window.addEventListener("beforeprint", close);
    return () => window.removeEventListener("beforeprint", close);
  }, []);

  if (jobsQ.isLoading) return <div className="center-note">Loading shipment…</div>;
  if (!job) return <div className="center-note">Shipment not found</div>;

  const loading =
    quoteQ.isLoading || agentsQ.isLoading || consigneesQ.isLoading || settingsQ.isLoading || typedQ.isLoading;
  const template = master ? MAWB_TEMPLATE : HAWB_TEMPLATE;
  const boxes = master ? MAWB_FIELDS : HAWB_FIELDS;
  const synced = fromShipment(
    master,
    job,
    quoteQ.data,
    agentsQ.data?.find((a) => a.id === quoteQ.data?.agent_id),
    consigneesQ.data?.find((c) => c.id === quoteQ.data?.client_consignee_id),
    settingsQ.data,
  );
  const typed = local ?? parseTyped(typedQ.data?.remarks);
  const fields: Fields = { ...synced, ...typed };
  const hasTyped = Object.keys(typed).length > 0;

  async function store(next: Partial<Fields>, message: string) {
    const before = local;
    setLocal(next);
    try {
      await save.mutateAsync({
        jobId: job!.id,
        slug,
        remarks: Object.keys(next).length ? JSON.stringify(next) : null,
      });
      toast(message);
      return true;
    } catch (e) {
      setLocal((now) => (now === next ? before : now));
      toastError(e instanceof Error ? e.message : "Could not save");
      return false;
    }
  }
  async function commit(key: FieldKey, value: string) {
    const v = value.replace(/\s+$/, "");
    // Close at once (the page shows the new text while it saves), so a box is
    // never still open when Print is clicked.
    setEditing((e) => (e?.key === key ? null : e));
    if (v !== fields[key]) {
      const next = { ...typed, [key]: v };
      // Back to what the shipment says: follow the shipment again.
      if (v === synced[key]) delete next[key];
      // Not saved: open the box again with what was typed.
      if (!(await store(next, "Saved on this document"))) setEditing((e) => e ?? { key, value });
    }
  }

  async function saveForm() {
    if (!form) return;
    const next: Partial<Fields> = {};
    for (const b of boxes) {
      const v = form[b.key].replace(/\s+$/, "");
      if (v !== synced[b.key]) next[b.key] = v;
    }
    if (await store(next, "Instruction saved")) setForm(null);
  }
  /** One box in the form, by its first editable place on the template. */
  function formField(key: FieldKey) {
    const b = boxes.find((x) => x.key === key && !x.show);
    if (!b || !form) return null;
    const id = `awbi-${key}`;
    const set = (v: string) => setForm({ ...form, [key]: v });
    return (
      <div key={key} className={`field${b.multi ? " multi" : ""}`}>
        <label htmlFor={id}>{b.label}</label>
        {b.multi ? (
          <textarea id={id} rows={6} value={form[key]} onChange={(e) => set(e.target.value)} />
        ) : b.charge ? (
          <select id={id} value={form[key]} onChange={(e) => set(e.target.value)}>
            <option value="CC">CC (collect)</option>
            <option value="PP">PP (prepaid)</option>
          </select>
        ) : b.date ? (
          <DateInput value={form[key]} onChange={set} title={b.label} />
        ) : (
          <input
            id={id}
            list={key === "currency" ? "awbi-currencies" : undefined}
            value={form[key]}
            onChange={(e) => set(e.target.value)}
          />
        )}
      </div>
    );
  }

  const [vx, vy, vw] = template.view;
  const shown = (b: FieldBox) =>
    b.show
      ? b.show(fields[b.key])
      : (b.date && fields[b.key] ? formatDate(fields[b.key]) : fields[b.key]) || (b.empty ?? "");
  const mm = (n: number) => `${((n * 210) / vw).toFixed(3)}mm`;

  return (
    <div className="qs-wrap">
      {/* The template fills the whole A4 page, with its own margins. */}
      <style>{"@media print { @page { size: A4 portrait; margin: 0; } }"}</style>
      <div className="qs-toolbar">
        <BackButton onClick={() => navigate(-1)} />
        <button
          type="button"
          className="btn outline"
          disabled={loading}
          title="Add or change the details. Saved for this shipment's document only; you can also click a box on the page."
          onClick={() => {
            setEditing(null);
            setForm(fields);
          }}
        >
          Edit Instruction
        </button>
        {hasTyped && (
          <button
            type="button"
            className="btn outline"
            disabled={save.isPending}
            onClick={() => void store({}, "Back to the shipment's details")}
          >
            Use the shipment&apos;s details
          </button>
        )}
        <button className="btn" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {form && (
        <Modal
          wide
          title={`Edit ${title ?? "Instruction"} - ${job.reference}`}
          onClose={() => setForm(null)}
          footer={
            <>
              <button type="button" className="btn outline" onClick={() => setForm(null)}>
                Cancel
              </button>
              <button type="button" className="btn" disabled={save.isPending} onClick={() => void saveForm()}>
                {save.isPending ? "Saving…" : "Save"}
              </button>
            </>
          }
        >
          <p className="hint" style={{ marginTop: 0 }}>
            Saved for this document only. The shipment itself is not changed.
          </p>
          <datalist id="awbi-currencies">
            {["USD", "CNY", "HKD", "EUR", "GBP", "ZAR"].map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          {FORM.map((g) => (
            <fieldset key={g.title} className="awbi-group">
              <legend>{g.title}</legend>
              <div className="awbi-form">{g.keys.map(formField)}</div>
            </fieldset>
          ))}
        </Modal>
      )}
      <div className="qs-sheet awbi-sheet" data-ready={loading ? undefined : "1"}>
        <svg viewBox={template.view.join(" ")} width="100%" height="100%" aria-hidden="true">
          {template.shapes.map(([fill, stroke, d], i) => (
            <path key={i} d={d} fill={fill ?? "none"} stroke={stroke ?? "none"} strokeWidth={0.75} />
          ))}
          {template.dotted.map(([x1, y, x2]) => (
            <line key={y} x1={x1} x2={x2} y1={y} y2={y} stroke="#000" strokeWidth={1} strokeDasharray="1.3 1.3" />
          ))}
          {template.texts.map(([x, y, size, bold, width, t]) => (
            <text
              key={`${x}-${y}`}
              x={x}
              y={y}
              fontSize={size}
              fontWeight={bold ? 700 : 400}
              textLength={width}
              xmlSpace="preserve"
            >
              {t}
            </text>
          ))}
          {!loading &&
            boxes.map((b, i) => (b.multi ? null : <LineText key={`v${i}`} box={b} text={shown(b)} />))}
        </svg>
        {!loading &&
          boxes.map((b, i) => {
            const [x, y, w, h] = b.at;
            const style = {
              left: mm(x - vx),
              top: mm(y - vy),
              width: mm(w),
              height: mm(h),
              fontSize: mm(b.size),
              fontWeight: b.bold ? 700 : 400,
              textAlign: b.align ?? "left",
            } as const;
            const cls = `awbi-f${b.multi ? " multi" : ""}`;
            if (b.show) return null; // drawn on the template, not typed here
            if (b.charge) {
              return (
                <div key={i} className={`${cls} edit`} style={style} title={`${b.label}: CC or PP`}>
                  <select
                    aria-label={b.label}
                    value={fields[b.key]}
                    disabled={save.isPending}
                    onChange={(e) => void commit(b.key, e.target.value)}
                  >
                    <option value="CC">CC</option>
                    <option value="PP">PP</option>
                  </select>
                </div>
              );
            }
            if (editing?.key === b.key) {
              const shared = {
                className: `${cls} typing`,
                style,
                autoFocus: true,
                "aria-label": b.label,
                value: editing.value,
                onBlur: () => void commit(b.key, editing.value),
              };
              return b.multi ? (
                <textarea
                  key={i}
                  {...shared}
                  onChange={(e) => setEditing({ key: b.key, value: e.target.value })}
                  onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
                />
              ) : (
                <input
                  key={i}
                  {...shared}
                  onChange={(e) => setEditing({ key: b.key, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") setEditing(null);
                  }}
                />
              );
            }
            const open = () => (b.date ? setForm(fields) : setEditing({ key: b.key, value: fields[b.key] }));
            return (
              <div
                key={i}
                role="button"
                tabIndex={0}
                className={`${cls} edit`}
                style={style}
                title={`Change ${b.label}`}
                aria-label={`${b.label}: ${fields[b.key] || "empty"}`}
                onClick={open}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    open();
                  }
                }}
              >
                {b.multi && <FitText text={fields[b.key]} />}
              </div>
            );
          })}
      </div>
    </div>
  );
}
