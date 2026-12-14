// Upload a supplier's invoice (PDF / photo): Motion AI reads it, Motion
// matches it to one of that supplier's shipments (shipment no., MAWB / MBL,
// HAWB / HBL, container, PO), compares it with what ExPac expected to pay,
// and saving puts it on the shipment as the supplier's invoice.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import { useAgents, useClearingAgents, useDestinationAgents, useTransporters } from "../../lib/hooks";
import { PARTNER_LABEL } from "../../lib/tariff";
import { money } from "../../lib/arDocuments";
import {
  SUPPLIER_INVOICE_ACCEPT,
  expectedBuy,
  matchJobs,
  readSupplierInvoice,
  saveSupplierInvoice,
  supplierJobs,
  type SupplierInvoiceRead,
} from "../../lib/supplierInvoiceUpload";
import type { PartnerKind } from "../../lib/types";

const today = () => new Date().toISOString().slice(0, 10);
const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .replace(/\b(co|ltd|limited|pty|cc|inc|logistics|shipping|freight|international|group|the)\b/g, " ")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2),
  );

/** Customs duty / customs VAT paid for the customer, from the lines a
 *  disbursement invoice lists (e.g. "Customs VAT", "Customs Duties"). */
function dutyFromLines(lines: SupplierInvoiceRead["lines"] | undefined, part: "duty" | "vat"): string {
  const re = part === "vat" ? /\b(customs|import)\s+vat\b/i : /\b(customs\s+)?dut(y|ies)\b/i;
  const sum = (lines ?? []).filter((l) => re.test(l.description) && l.amount != null).reduce((t, l) => t + Number(l.amount), 0);
  return sum ? sum.toFixed(2) : "";
}

export default function UploadSupplierInvoice({
  kind: fixedKind,
  partnerId: fixedId,
  jobId: fixedJob,
  initialFile,
  initialRead,
  onSaved,
  onClose,
}: {
  kind?: PartnerKind;
  partnerId?: string;
  jobId?: string;
  /** Motion Inbox (0301): the attachment and Motion AI's reading of it. */
  initialFile?: File;
  initialRead?: SupplierInvoiceRead;
  /** After a save, with the invoice number and shipment. */
  onSaved?: (note: string) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const agents = useAgents().data ?? [];
  const transporters = useTransporters().data ?? [];
  const clearing = useClearingAgents().data ?? [];
  const dest = useDestinationAgents().data ?? [];
  const suppliers = useMemo(
    () => [
      ...agents.map((a) => ({ kind: "agent" as PartnerKind, id: a.id, company: a.company })),
      ...transporters.map((a) => ({ kind: "transporter" as PartnerKind, id: a.id, company: a.company })),
      ...clearing.map((a) => ({ kind: "clearing_agent" as PartnerKind, id: a.id, company: a.company })),
      ...dest.map((a) => ({ kind: "destination_agent" as PartnerKind, id: a.id, company: a.company })),
    ],
    [agents, transporters, clearing, dest],
  );

  const [file, setFile] = useState<File | null>(initialFile ?? null);
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<SupplierInvoiceRead | null>(null);
  const [supplier, setSupplier] = useState(fixedKind && fixedId ? `${fixedKind}:${fixedId}` : "");
  const [jobId, setJobId] = useState(fixedJob ?? "");
  const [f, setF] = useState({ invoice_no: "", invoice_date: today(), due_date: "", currency: "USD", amount_excl: "", vat: "", total: "", customs_duty: "", customs_vat: "" });
  const [status, setStatus] = useState<"approved" | "submitted">("approved");
  const [saving, setSaving] = useState(false);
  // Several invoices dropped / chosen at once (e.g. a transporter's three
  // invoices for one shipment): read and saved one after another.
  const [queue, setQueue] = useState<File[]>([]);
  const [batch, setBatch] = useState({ done: 0, total: 1 });
  const [kind, partnerId] = (supplier.split(":") as [PartnerKind, string]) ?? [];

  /** Fills the form from a reading (and suggests the supplier from its name). */
  function applyRead(r: SupplierInvoiceRead) {
      setRead(r);
      setF({
        invoice_no: r.invoice_no || "",
        invoice_date: r.invoice_date || today(),
        due_date: r.due_date || "",
        currency: (r.currency || "USD").toUpperCase(),
        amount_excl: r.amount_excl != null ? String(r.amount_excl) : "",
        vat: r.vat != null ? String(r.vat) : "0",
        total: r.total != null ? String(r.total) : "",
        customs_duty: dutyFromLines(r.lines, "duty"),
        customs_vat: dutyFromLines(r.lines, "vat"),
      });
      // Suggest the supplier from the name on the invoice.
      if (!supplier && r.supplier_name) {
        const want = words(r.supplier_name);
        let best = { key: "", score: 0 };
        for (const s of suppliers) {
          const have = words(s.company);
          const score = [...want].filter((w) => have.has(w)).length;
          if (score > best.score) best = { key: `${s.kind}:${s.id}`, score };
        }
        if (best.key) setSupplier(best.key);
      }
  }
  // Opened from the Inbox with Motion AI's reading: fill in once the
  // supplier list is in (for the name match).
  const [initialApplied, setInitialApplied] = useState(false);
  if (initialRead && !initialApplied && (suppliers.length > 0 || (fixedKind && fixedId))) {
    setInitialApplied(true);
    applyRead(initialRead);
  }

  async function onFile(fl: File | null) {
    if (!fl) return;
    setFile(fl);
    setReading(true);
    try {
      applyRead(await readSupplierInvoice(fl));
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not read the invoice");
    } finally {
      setReading(false);
    }
  }

  // Drag and drop: while the upload box shows, a file dropped anywhere on
  // the screen (from Explorer, Outlook, the desktop…) is taken, not opened
  // by the browser; Ctrl+V of a copied file or screenshot works too.
  const [dragging, setDragging] = useState(false);
  const waiting = !read && !reading;
  useEffect(() => {
    if (!waiting) return;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      takeFile(e.dataTransfer?.files);
    };
    const paste = (e: ClipboardEvent) => {
      if (e.clipboardData?.files.length) {
        e.preventDefault();
        takeFile(e.clipboardData.files);
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("paste", paste);
    };
  });

  /** The PDFs / images of the dropped, pasted or chosen files: the first
   *  is read now, the rest wait their turn. */
  function takeFile(list: FileList | null | undefined) {
    const all = [...(list ?? [])];
    const ok = all.filter((x) => /^(application\/pdf|image\/(jpeg|png|webp))$/.test(x.type) || /\.(pdf|jpe?g|png|webp)$/i.test(x.name));
    if (!ok.length) {
      if (all.length) error("Drop a PDF or a photo (JPG, PNG, WEBP) of the invoice");
      return;
    }
    if (ok.length < all.length) error(`Skipped ${all.length - ok.length} file(s) that aren't a PDF or photo`);
    setQueue(ok.slice(1));
    setBatch({ done: 0, total: ok.length });
    void onFile(ok[0]);
  }

  const jobsQ = useQuery({
    queryKey: ["supplier_jobs", supplier],
    enabled: !!kind && !!partnerId,
    queryFn: () => supplierJobs(kind, partnerId),
  });
  const matches = useMemo(() => matchJobs(read?.references ?? [], jobsQ.data ?? []), [read, jobsQ.data]);
  useEffect(() => {
    if (!jobId && matches[0] && matches[0].score >= 60) setJobId(matches[0].job.id);
  }, [matches, jobId]);
  const job = (jobsQ.data ?? []).find((j) => j.id === jobId);
  const expQ = useQuery({
    queryKey: ["supplier_expected", job?.quote_id, kind],
    enabled: !!job,
    queryFn: () => expectedBuy(job?.quote_id ?? null, kind),
  });
  const expected = expQ.data?.[f.currency];
  const diff = expected != null && Number(f.amount_excl) ? Number(f.amount_excl) - expected : null;

  async function save() {
    if (!file || !kind || !partnerId || !jobId) return;
    if (!f.invoice_no.trim() || !(Number(f.total) > 0)) return error("Invoice number and total are required");
    setSaving(true);
    try {
      await saveSupplierInvoice({
        kind,
        partnerId,
        jobId,
        file,
        invoice_no: f.invoice_no,
        invoice_date: f.invoice_date || today(),
        due_date: f.due_date || null,
        currency: f.currency,
        amount_excl: Number(f.amount_excl) || Number(f.total) - (Number(f.vat) || 0),
        vat: Number(f.vat) || 0,
        total: Number(f.total),
        customs_duty: Number(f.customs_duty) || 0,
        customs_vat: Number(f.customs_vat) || 0,
        status,
      });
      for (const k of ["job_partner_invoices", "creditor_invoices", "staff_partner_invoices", "supplier_account", "shipment_documents"])
        qc.invalidateQueries({ queryKey: [k] });
      toast(`Invoice ${f.invoice_no} saved on ${job?.reference ?? "the shipment"}`);
      onSaved?.(`Invoice ${f.invoice_no} on ${job?.reference ?? "the shipment"}`);
      if (queue.length) {
        // Next invoice: same supplier and shipment, fresh reading.
        const [next, ...rest] = queue;
        setQueue(rest);
        setBatch((b) => ({ ...b, done: b.done + 1 }));
        setRead(null);
        void onFile(next);
        return;
      }
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  return (
    <Modal
      wide
      title={batch.total > 1 ? `Upload supplier invoice (${batch.done + 1} of ${batch.total})` : "Upload supplier invoice"}
      onClose={onClose}
      footer={
        read ? (
          <>
            <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} style={{ width: "auto", marginRight: "auto" }}>
              <option value="approved">Save as Approved</option>
              <option value="submitted">Save as Submitted (check first)</option>
            </select>
            <button type="button" className="btn outline" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn" disabled={saving || !jobId || !supplier} onClick={save}>
              {saving ? "Saving…" : queue.length ? `Save and next (${queue.length} left)` : "Save invoice"}
            </button>
          </>
        ) : undefined
      }
    >
      {!read ? (
        <div className={`si-drop${dragging ? " is-dragging" : ""}`}>
          {reading ? (
            <Loading label={`Motion AI is reading ${file?.name ?? "the invoice"}…`} />
          ) : (
            <>
              <p>
                {dragging ? (
                  <b>Drop the invoice here</b>
                ) : (
                  <>
                    Drag the supplier's invoice (PDF or photo) here from anywhere (an email, a folder, your desktop), or
                    choose the file. Motion AI reads it and finds the shipment. Several invoices? Drop them all at once:
                    you check and save them one after another.
                  </>
                )}
              </p>
              <label className="btn">
                Choose file
                <input type="file" hidden multiple accept={SUPPLIER_INVOICE_ACCEPT} onChange={(e) => takeFile(e.target.files)} />
              </label>
            </>
          )}
        </div>
      ) : (
        <>
          <p className="hint" style={{ marginTop: 0 }}>
            Read from <b>{file?.name}</b>
            {read.supplier_name ? ` · issued by ${read.supplier_name}` : ""}. Check everything against the invoice before saving.
          </p>
          {read.warnings.length > 0 && (
            <ul className="si-warn">
              {read.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          <div className="pb-grid">
            <div className="field wide">
              <label>Supplier</label>
              <select value={supplier} disabled={!!(fixedKind && fixedId)} onChange={(e) => (setSupplier(e.target.value), setJobId(fixedJob ?? ""))}>
                <option value="">— pick the supplier —</option>
                {suppliers.map((s) => (
                  <option key={`${s.kind}:${s.id}`} value={`${s.kind}:${s.id}`}>
                    {s.company} · {PARTNER_LABEL[s.kind]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field wide">
              <label>Shipment</label>
              {jobsQ.isLoading ? (
                <span className="hint">Loading the supplier's shipments…</span>
              ) : (
                <select value={jobId} onChange={(e) => setJobId(e.target.value)} disabled={!supplier}>
                  <option value="">— pick the shipment —</option>
                  {matches.length > 0 && (
                    <optgroup label="Matched from the invoice">
                      {matches.map((m) => (
                        <option key={m.job.id} value={m.job.id}>
                          {m.job.reference} · {m.job.customer ?? ""} · matched on {m.reason}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="All this supplier's shipments">
                    {(jobsQ.data ?? [])
                      .filter((j) => !matches.some((m) => m.job.id === j.id))
                      .map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.reference} · {j.customer ?? ""} · {j.shipment_status ?? ""}
                        </option>
                      ))}
                  </optgroup>
                </select>
              )}
              {supplier && !jobsQ.isLoading && matches.length === 0 && (
                <span className="hint">No reference on the invoice matched; pick the shipment.</span>
              )}
            </div>
            <div className="field">
              <label>Invoice no.</label>
              <input value={f.invoice_no} onChange={(e) => set("invoice_no", e.target.value)} />
            </div>
            <div className="field">
              <label>Invoice date</label>
              <DateInput value={f.invoice_date} onChange={(v) => set("invoice_date", v || today())} />
            </div>
            <div className="field">
              <label>Due date</label>
              <DateInput value={f.due_date || null} onChange={(v) => set("due_date", v || "")} />
            </div>
            <div className="field">
              <label>Currency</label>
              <select value={f.currency} onChange={(e) => set("currency", e.target.value)}>
                {["USD", "ZAR", "EUR", "CNY", "GBP"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Amount excl. VAT</label>
              <input type="number" step="0.01" value={f.amount_excl} onChange={(e) => set("amount_excl", e.target.value)} />
            </div>
            <div className="field">
              <label>VAT</label>
              <input type="number" step="0.01" value={f.vat} onChange={(e) => set("vat", e.target.value)} />
            </div>
            <div className="field">
              <label>Total</label>
              <input type="number" step="0.01" value={f.total} onChange={(e) => set("total", e.target.value)} />
            </div>
            {kind === "clearing_agent" && (
              <>
                <div className="field">
                  <label>of which Customs duty</label>
                  <input type="number" step="0.01" value={f.customs_duty} onChange={(e) => set("customs_duty", e.target.value)} placeholder="0.00" />
                </div>
                <div className="field">
                  <label>of which Customs VAT</label>
                  <input type="number" step="0.01" value={f.customs_vat} onChange={(e) => set("customs_vat", e.target.value)} placeholder="0.00" />
                </div>
              </>
            )}
          </div>
          {job && (
            <div className={`si-compare${diff != null && Math.abs(diff) > 0.5 ? " off" : ""}`}>
              <b>{job.reference}</b> · {job.customer ?? ""} {job.eta ? `· ETA ${formatDate(job.eta)}` : ""}
              <div>
                Expected from {kind ? PARTNER_LABEL[kind].toLowerCase() : "supplier"} buy lines:{" "}
                <b>{expected != null ? money(f.currency, expected) : expQ.isLoading ? "…" : `nothing in ${f.currency}`}</b>
                {diff != null && Math.abs(diff) > 0.5 && (
                  <span>
                    {" "}
                    · invoice is {diff > 0 ? "more" : "less"} by <b>{money(f.currency, Math.abs(diff))}</b>
                  </span>
                )}
                {diff != null && Math.abs(diff) <= 0.5 && <span> · matches</span>}
              </div>
            </div>
          )}
          {read.lines.length > 0 && (
            <details className="si-lines">
              <summary>{read.lines.length} charge line{read.lines.length === 1 ? "" : "s"} on the invoice</summary>
              <table className="charge-table inv-list">
                <tbody>
                  {read.lines.map((l, i) => (
                    <tr key={i}>
                      <td>{l.description}</td>
                      <td>{l.amount != null ? money(f.currency, l.amount) : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </>
      )}
    </Modal>
  );
}
