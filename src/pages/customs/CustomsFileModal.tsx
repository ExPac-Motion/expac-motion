/**
 * One customs file (0230): documents checklist, clearing agent, handover
 * (clearing instruction email with the documents attached), quick
 * milestones and the file's history.
 */
import DropArea from "../../components/DropArea";
import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import Modal from "../../components/Modal";
import QuickMailModal, { ATTACH_LIST_TOKEN } from "../../components/QuickMailModal";
import { useToast } from "../../components/Toast";
import {
  useAddCustomsEvent,
  useClearingAgents,
  useCustomsEvents,
  useDeleteShipmentDocument,
  useProfiles,
  useShipmentDocuments,
  useUpdateCustomsFile,
  useUpdateJob,
  useUploadShipmentDocument,
} from "../../lib/hooks";
import { extractCustomsDocuments, getJobTransporter, getShipmentDocumentUrl } from "../../lib/db";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import CustomsDataPanel from "./CustomsDataPanel";
import { extractionCsvRows } from "../../lib/customs";
import { toCsv } from "../../lib/zip";
import { CUSTOMS_STAGES, SET_DOC_TYPES, WITH_AGENT, anfWaiting, checklist, daysBetween, fmtDays, requiredDocType, stageLabel } from "../../lib/customs";
import { formatDate, formatDateTime } from "../../lib/format";
import type { ShipmentAttachmentPick } from "../../lib/shipmentAttachments";
import { DOCUMENT_TYPES, type CustomsFile, type CustomsStage, type ShipmentDocument } from "../../lib/types";
import { CustomsStagePill } from "./CustomsPage";

const esc = (s: string | null | undefined) =>
  (s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export default function CustomsFileModal({ file, onClose }: { file: CustomsFile; onClose: () => void }) {
  const job = file.job;
  const ownDocsQ = useShipmentDocuments(file.job_id);
  const masterDocsQ = useShipmentDocuments(job?.master_job_id ?? undefined);
  const docs = useMemo(() => [...(ownDocsQ.data ?? []), ...(masterDocsQ.data ?? [])], [ownDocsQ.data, masterDocsQ.data]);
  const list = checklist(file, docs);
  const missing = list.filter((i) => i.required && i.docs.length === 0);
  const agentsQ = useClearingAgents();
  const eventsQ = useCustomsEvents(file.id);
  const profilesQ = useProfiles();
  const update = useUpdateCustomsFile();
  const addEvent = useAddCustomsEvent();
  const updateJob = useUpdateJob();
  const upload = useUploadShipmentDocument();
  const delDoc = useDeleteShipmentDocument();
  const qcNc = useQueryClient();
  const { toast: ncToast, error: ncError } = useToast();
  // Not clearing (0270): off the Customs board, file closed with the reason; undo brings it back.
  async function toggleNotClearing() {
    if (!job) return;
    let reason: string | null = null;
    if (!job.no_customs) {
      reason = window.prompt(
        "Remove " + job.reference + " from Customs? Why isn't ExPac clearing it?",
        "Full service DDP, cleared by the agent",
      );
      if (reason === null) return;
    }
    const { error: e } = await supabase
      .from("jobs")
      .update({ no_customs: !job.no_customs, no_customs_reason: job.no_customs ? null : reason?.trim() || null })
      .eq("id", job.id);
    if (e) return ncError(e.message);
    qcNc.invalidateQueries({ queryKey: ["customs"] });
    qcNc.invalidateQueries({ queryKey: ["jobs"] });
    ncToast(job.no_customs ? job.reference + " is back on the Customs board" : job.reference + " removed from Customs");
    onClose();
  }
  const { toast, error } = useToast();
  const [handover, setHandover] = useState(false);
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState<null | "query" | "cleared" | "lodged">(null);
  const [entryNo, setEntryNo] = useState(file.entry_no ?? "");
  const [queryNote, setQueryNote] = useState("");
  const [alsoRelease, setAlsoRelease] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploadType, setUploadType] = useState<string>("");
  const closed = !!file.closed_at;
  const [reading, setReading] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const transporterQ = useQuery({
    queryKey: ["customs", "transporter", file.job_id],
    queryFn: () => getJobTransporter(file.job_id),
    enabled: file.stage === "cleared",
  });
  async function readDocuments() {
    setReading(true);
    try {
      const ext = await extractCustomsDocuments(file.id);
      await update.mutateAsync({ id: file.id, patch: { extraction: ext } });
      toast(ext.warnings?.length ? "Documents read: check the warnings" : "Documents read: check the data");
    } catch (e) {
      error(e instanceof Error ? e.message : "Motion AI couldn't read the documents");
    } finally {
      setReading(false);
    }
  }

  async function save(patch: Parameters<typeof update.mutateAsync>[0]["patch"], done?: string) {
    try {
      await update.mutateAsync({ id: file.id, patch });
      if (done) toast(done);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }

  async function openDoc(d: ShipmentDocument) {
    try {
      window.open(await getShipmentDocumentUrl(d.storage_path), "_blank", "noopener");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not open the document");
    }
  }

  async function removeDoc(d: ShipmentDocument) {
    if (!window.confirm(`Remove "${d.name}"? It is deleted from the shipment's Document Vault and cannot be undone.`)) return;
    try {
      await delDoc.mutateAsync(d);
      toast("Document removed");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not remove the document");
    }
  }
  const removeBtn = (d: ShipmentDocument) =>
    closed ? null : (
      <button
        type="button"
        className="link-btn customs-doc-remove"
        title={`Delete ${d.name} from the Document Vault`}
        aria-label={`Delete ${d.name}`}
        onClick={() => void removeDoc(d)}
        disabled={delDoc.isPending}
      >
        ✕
      </button>
    );

  function pickUpload(docType: string) {
    setUploadType(docType);
    fileInput.current?.click();
  }
  async function onFiles(files: FileList | File[] | null, docType = uploadType) {
    if (!files?.length) return;
    try {
      for (const f of Array.from(files)) await upload.mutateAsync({ jobId: file.job_id, file: f, docType });
      toast(files.length === 1 ? "Document added" : `${files.length} documents added`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not upload");
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function setStage(stage: CustomsStage, patch: Parameters<typeof update.mutateAsync>[0]["patch"] = {}) {
    await save({ ...patch, stage }, stageLabel(stage));
  }

  async function confirmAsk() {
    if (asking === "lodged") await setStage("lodged", { entry_no: entryNo.trim() || null });
    if (asking === "query") {
      if (!queryNote.trim()) return error("Say what the query is about");
      await setStage("query", { query_note: queryNote.trim() });
      await addEvent.mutateAsync({ fileId: file.id, kind: "note", note: `Query: ${queryNote.trim()}` });
    }
    if (asking === "cleared") {
      await setStage("cleared", { entry_no: entryNo.trim() || file.entry_no });
      if (alsoRelease && job) {
        try {
          await updateJob.mutateAsync({ id: job.id, patch: { shipment_status: "Released" } });
        } catch (e) {
          error(e instanceof Error ? e.message : "Cleared, but the shipment status could not be changed");
        }
      }
    }
    setAsking(null);
    setQueryNote("");
  }

  const agents = agentsQ.data ?? [];
  const agent = agents.find((a) => a.id === file.clearing_agent_id) ?? file.agent ?? null;
  const people = new Map((profilesQ.data ?? []).map((p) => [p.id, p.full_name || "Someone"]));

  // Handover email: the shipment details and the documents, attached.
  // In set order (Pre-Alert, CI, PL, HB/L, MB/L, ANF, then extras), then any
  // other document on the shipment is left for the attach picker.
  // The Import Pre-Alert is generated by Motion (sent as PDF) unless one was
  // uploaded; its key matches the attach picker's so it shows ticked there.
  const genPick = (slug: string, title: string): ShipmentAttachmentPick | null =>
    job ? { key: `gen:${slug}`, label: title, kind: "generated", slug, title, jobId: job.id, reference: job.reference } : null;
  const seen = new Set<string>();
  const initialFiles: ShipmentAttachmentPick[] = list.flatMap((i): ShipmentAttachmentPick[] => {
    if (!i.docs.length && i.generated) {
      const g = genPick(i.generated, i.label);
      return g ? [g] : [];
    }
    return i.docs
      .filter((d) => !seen.has(d.id) && (seen.add(d.id), true))
      .map((d) => ({ key: `file-${d.id}`, label: d.name, kind: "file", doc: d }));
  });
  const ext = file.extraction ?? null;
  if (ext && job) {
    const csv = new File([toCsv(extractionCsvRows(job.reference, ext))], `${job.reference} customs data.csv`, { type: "text/csv" });
    initialFiles.push({ key: "customs-data-csv", label: csv.name, kind: "local", file: csv });
  }
  const subject = `Import Pre-Alert: ${job?.reference ?? ""}`;
  const row = (k: string, v: string | null | undefined) =>
    v ? `<tr><td style="padding:3px 12px 3px 0;color:#666">${esc(k)}</td><td style="padding:3px 0"><b>${esc(v)}</b></td></tr>` : "";
  const body =
    `<p>Good day${agent?.contact ? ` ${esc(agent.contact.split(" ")[0])}` : ""},</p>` +
    `<p>Please find import pre-alert for clearance on the below on our behalf. The documents are attached.</p>` +
    `<table style="border-collapse:collapse;font-size:14px">` +
    row("Our reference", job?.reference) +
    row("Importer", job?.client?.company) +
    row("Mode", job?.mode) +
    row(job?.mode?.startsWith("Air") ? "AWB" : "B/L", job?.awb_mbl) +
    row("Container", job?.container_no) +
    row(job?.mode?.startsWith("Air") ? "Airline" : "Vessel", job?.mode?.startsWith("Air") ? job?.carrier_name : job?.vessel_name) +
    row("Origin", job?.origin) +
    row("Destination", job?.destination) +
    row("ETA", job?.eta ? formatDate(job.eta) : null) +
    row("Customer PO", job?.po_no) +
    `</table>` +
    (ext
      ? `<p>Invoice data (also attached as CSV, HS codes to confirm):</p><table style="border-collapse:collapse;font-size:14px">` +
        row("Invoice", [ext.invoice_no, ext.invoice_date].filter(Boolean).join(", ")) +
        row("Value", ext.invoice_total != null ? `${ext.currency ?? ""} ${ext.invoice_total.toLocaleString("en-ZA", { minimumFractionDigits: 2 })}`.trim() : null) +
        row("Incoterm", ext.incoterm) +
        row("Packages", ext.packages != null ? `${ext.packages} ${ext.package_type ?? ""}`.trim() : null) +
        row("Gross / net kg", ext.gross_kg != null || ext.net_kg != null ? `${ext.gross_kg ?? "—"} / ${ext.net_kg ?? "—"}` : null) +
        row("Origin", ext.country_of_origin) +
        `</table>`
      : "") +
    `<p>Documents attached:</p><p>${ATTACH_LIST_TOKEN}</p>` +
    `<p>Please may you confirm receipt, and send us your clearing instruction link to complete, our reference is ${esc(job?.reference)}.</p>`;

  /** "Documents attached" in the email, from what is attached right now:
   *  each set item in order (required ones not attached say "to follow"),
   *  then anything else attached. */
  const attachList = (files: ShipmentAttachmentPick[]) => {
    const attachedIds = new Set(files.flatMap((f) => (f.kind === "file" ? [f.doc.id] : [])));
    const itemDocIds = new Set(list.flatMap((i) => i.docs.map((d) => d.id)));
    const genKeys = new Set(files.flatMap((f) => (f.kind === "generated" ? [f.slug] : [])));
    const lines = list.flatMap((i) => {
      if (i.docs.some((d) => attachedIds.has(d.id))) return [`<li>${esc(i.label)}</li>`];
      if (i.generated && genKeys.has(i.generated)) return [`<li>${esc(i.label)}</li>`];
      return i.required ? [`<li>${esc(i.label)} – <i>to follow</i></li>`] : [];
    });
    for (const f of files) {
      if (f.kind === "file" && itemDocIds.has(f.doc.id)) continue;
      if (f.kind === "generated" && list.some((i) => i.generated === f.slug)) continue;
      if (f.key === "customs-data-csv") lines.push(`<li>Customs data (CSV)</li>`);
      else if (f.kind === "file") lines.push(`<li>${esc(f.doc.doc_type ? `${f.doc.doc_type}: ${f.label}` : f.label)}</li>`);
      else lines.push(`<li>${esc(f.label)}</li>`);
    }
    return lines.length ? `<ul>${lines.join("")}</ul>` : "<p><i>No documents attached</i></p>";
  };

  const stageAt: Partial<Record<CustomsStage, string | null>> = {
    handed_over: file.handed_over_at,
    lodged: file.lodged_at,
    query: file.query_at,
    cleared: file.cleared_at,
  };
  const order = CUSTOMS_STAGES.map((s) => s.key);
  const at = order.indexOf(file.stage);
  const withAgent = daysBetween(file.handed_over_at, file.cleared_at);

  return (
    <Modal
      title={`Customs – ${job?.reference ?? ""}`}
      onClose={onClose}
      wide
      headerActions={
        job ? (
          <>
            <button
              type="button"
              className={`btn small ${job.no_customs ? "" : "outline warn"}`}
              title={job.no_customs ? "ExPac clears this shipment after all" : "Remove from Customs: ExPac isn't clearing this shipment (e.g. full-service DDP by the agent)"}
              onClick={() => void toggleNotClearing()}
            >
              {job.no_customs ? "Back to ExPac clearing" : "Not clearing"}
            </button>
            <Link className="btn ghost small" to={`/jobs/${job.id}`}>
              Open shipment
            </Link>
          </>
        ) : undefined
      }
    >
      <div className="customs-file">
        <div className="customs-file-head">
          <div>
            <strong>{job?.client?.company ?? "—"}</strong>
            <div className="hint">
              {[job?.mode, job?.awb_mbl, job?.container_no, job?.eta ? `ETA ${formatDate(job.eta)}` : null, job?.shipment_status]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
          <CustomsStagePill stage={file.stage} />
        </div>
        {closed && <p className="customs-note">This file is closed ({file.stage === "cleared" ? "cleared" : "shipment completed"}).</p>}

        <ol className="customs-steps">
          {CUSTOMS_STAGES.map((s, i) => (
            <li key={s.key} className={i < at ? "done" : i === at ? "now" : ""}>
              <span className="customs-step-dot">{i < at ? "✓" : i + 1}</span>
              <span>
                {s.short}
                {stageAt[s.key] && <span className="hint"> {formatDateTime(stageAt[s.key])}</span>}
              </span>
            </li>
          ))}
        </ol>

        <div className="customs-file-grid">
          <section>
            <h4>Documents</h4>
            <ul className="customs-check">
              {list.map((i) => (
                <DropArea
                  as="li"
                  key={i.key}
                  disabled={closed || upload.isPending}
                  onFiles={(files) => void onFiles(files, requiredDocType(i.key, job?.mode))}
                  className={i.docs.length || i.generated ? "ok" : i.required ? "missing" : "optional"}
                >
                  <span className="customs-check-mark">{i.docs.length || i.generated ? "✓" : i.required ? "✗" : "–"}</span>
                  <span className="customs-check-label">
                    {i.label}
                    {!i.docs.length && i.generated && job && (
                      <a
                        className="link-btn customs-doc"
                        href={`/jobs/${job.id}/documents/${i.generated}/print`}
                        target="_blank"
                        rel="noopener"
                        title="Generated by Motion from the shipment; it goes with the handover as a PDF"
                      >
                        Motion document · Open
                      </a>
                    )}
                    {i.docs.map((d) => (
                      <span key={d.id} className="customs-doc-wrap">
                        <button type="button" className="link-btn customs-doc" onClick={() => void openDoc(d)}>
                          {d.name}
                        </button>
                        {removeBtn(d)}
                      </span>
                    ))}
                  </span>
                  {!i.docs.length && !i.generated && !closed && (
                    <button type="button" className="btn ghost small" onClick={() => pickUpload(requiredDocType(i.key, job?.mode))} disabled={upload.isPending}>
                      Upload
                    </button>
                  )}
                  {!i.set && !closed && (
                    <button
                      type="button"
                      className="link-btn customs-not-needed"
                      title="Take this document off the list for this file (the uploaded file itself stays in the Document Vault)"
                      onClick={() => void save({ required_docs: file.required_docs.filter((k) => k !== i.key) })}
                    >
                      Not needed
                    </button>
                  )}
                </DropArea>
              ))}
            </ul>
            {!closed && (
              <div className="customs-row-tools">
                <select
                  value=""
                  onChange={(e) => e.target.value && void save({ required_docs: [...file.required_docs, e.target.value] })}
                  aria-label="Add a required document"
                >
                  <option value="">+ Require another document…</option>
                  {DOCUMENT_TYPES.filter((t) => !SET_DOC_TYPES.includes(t))
                    .filter((t) => !file.required_docs.includes(t))
                    .map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                </select>
                <button type="button" className="btn ghost small" onClick={() => pickUpload("Customs Release Note")} disabled={upload.isPending}>
                  Upload release note
                </button>
              </div>
            )}
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => void onFiles(e.target.files)} />
            {docs.filter((d) => !list.some((i) => i.docs.includes(d))).length > 0 && (
              <>
                <h5>Other documents on the shipment</h5>
                <ul className="customs-other-docs">
                  {docs
                    .filter((d) => !list.some((i) => i.docs.includes(d)))
                    .map((d) => (
                      <li key={d.id}>
                        <button type="button" className="link-btn" onClick={() => void openDoc(d)}>
                          {d.name}
                        </button>{" "}
                        <span className="hint">{d.doc_type || "No type"}</span> {removeBtn(d)}
                      </li>
                    ))}
                </ul>
              </>
            )}
            <p className="hint">Documents live in the shipment's Document Vault; give each one its type so it ticks off here.</p>
          </section>

          <section>
            <h4>Clearing agent</h4>
            <select
              value={file.clearing_agent_id ?? ""}
              disabled={closed}
              onChange={(e) => void save({ clearing_agent_id: e.target.value || null }, "Clearing agent saved")}
            >
              <option value="">Not assigned</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.company}
                </option>
              ))}
            </select>
            {agent && (
              <p className="hint">
                {[agent.contact, agent.email, agent.phone].filter(Boolean).join(" · ") || "No contact details on the agent yet"}
              </p>
            )}

            <h4>Carrier arrival notification (ANF)</h4>
            {file.anf_at ? (
              <div className={`customs-anf-box${anfWaiting(file) ? " waiting" : ""}`}>
                <strong>ANF received {formatDateTime(file.anf_at)}</strong>
                {file.anf_source && <div className="hint">{file.anf_source}</div>}
                {anfWaiting(file) && <div>Not handed over to the agent yet.</div>}
                {!closed && (
                  <button type="button" className="link-btn" onClick={() => void save({ anf_at: null }, "ANF removed")}>
                    Remove
                  </button>
                )}
              </div>
            ) : (
              <div className="customs-actions">
                <span className="hint">Not received yet.</span>
                {!closed && (
                  <>
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => void save({ anf_at: new Date().toISOString(), anf_source: "Marked by hand" }, "ANF marked as received")}
                    >
                      Mark ANF received
                    </button>
                    <button type="button" className="btn ghost small" onClick={() => pickUpload("Arrival Notification (ANF)")} disabled={upload.isPending}>
                      Upload ANF
                    </button>
                  </>
                )}
              </div>
            )}
            <p className="hint">Arrival notice emails linked to this shipment in Motion Inbox mark it by themselves.</p>

            <h4>Customs</h4>
            <label className="customs-field">
              Entry no. (MRN)
              <input
                value={entryNo}
                disabled={closed}
                onChange={(e) => setEntryNo(e.target.value)}
                onBlur={() => entryNo.trim() !== (file.entry_no ?? "") && void save({ entry_no: entryNo.trim() || null }, "Entry number saved")}
              />
            </label>
            {file.stage === "query" && file.query_note && <p className="customs-note">Query: {file.query_note}</p>}
            {file.handed_over_at && (
              <p className="hint">
                Handed over {formatDateTime(file.handed_over_at)}
                {file.handover_to ? ` to ${file.handover_to}` : ""} · with the agent {fmtDays(withAgent)}
              </p>
            )}

            {!closed && (
              <div className="customs-actions">
                {(file.stage === "docs_pending" || file.stage === "ready") && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      if (!agent?.email) return error("Assign a clearing agent with an email address first");
                      if (missing.length && !window.confirm(`Still missing: ${missing.map((m) => m.label).join(", ")}. Hand over anyway?`)) return;
                      setHandover(true);
                    }}
                  >
                    Hand over to agent
                  </button>
                )}
                {WITH_AGENT.includes(file.stage) && file.stage !== "lodged" && (
                  <button type="button" className="btn outline" onClick={() => setAsking("lodged")}>
                    Entry lodged
                  </button>
                )}
                {WITH_AGENT.includes(file.stage) && (
                  <button type="button" className="btn outline" onClick={() => setAsking("query")}>
                    Query raised
                  </button>
                )}
                {file.stage !== "cleared" && (
                  <button type="button" className="btn outline" onClick={() => setAsking("cleared")}>
                    Customs cleared
                  </button>
                )}
                {WITH_AGENT.includes(file.stage) && (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => window.confirm("Take this file back from the agent (back to documents)?") && void setStage("ready")}
                  >
                    Undo handover
                  </button>
                )}
              </div>
            )}
            {file.stage === "cleared" && !closed && (
              <button type="button" className="btn ghost small" onClick={() => void setStage("lodged")}>
                Not cleared after all
              </button>
            )}

            {asking && (
              <div className="customs-ask">
                {asking === "query" ? (
                  <label className="customs-field">
                    What is the query?
                    <textarea rows={2} value={queryNote} onChange={(e) => setQueryNote(e.target.value)} autoFocus />
                  </label>
                ) : (
                  <label className="customs-field">
                    Entry no. (MRN){asking === "cleared" ? ", if you have it" : ""}
                    <input value={entryNo} onChange={(e) => setEntryNo(e.target.value)} autoFocus />
                  </label>
                )}
                {asking === "cleared" && (
                  <label className="customs-check-line">
                    <input type="checkbox" checked={alsoRelease} onChange={(e) => setAlsoRelease(e.target.checked)} /> Also set the shipment
                    to Released
                  </label>
                )}
                <div className="customs-actions">
                  <button type="button" className="btn" onClick={() => void confirmAsk()} disabled={update.isPending}>
                    {asking === "lodged" ? "Mark entry lodged" : asking === "query" ? "Mark query raised" : "Mark customs cleared"}
                  </button>
                  <button type="button" className="btn ghost small" onClick={() => setAsking(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            <h4>Notes and history</h4>
            <div className="customs-note-add">
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (call with the agent, ETA change…)" />
              <button
                type="button"
                className="btn ghost small"
                disabled={!note.trim() || addEvent.isPending}
                onClick={async () => {
                  await addEvent.mutateAsync({ fileId: file.id, kind: "note", note: note.trim() });
                  setNote("");
                }}
              >
                Add
              </button>
            </div>
            <ul className="customs-history">
              {(eventsQ.data ?? []).map((e) => (
                <li key={e.id}>
                  <span className="hint">{formatDateTime(e.at)}</span>{" "}
                  <span>
                    {e.kind === "stage" && e.stage ? stageLabel(e.stage) : e.kind === "opened" ? "File opened" : e.kind === "closed" ? "File closed" : e.kind === "reopened" ? "File reopened" : e.kind === "agent" ? "Clearing agent" : e.kind === "handover" ? "Handed over" : e.kind === "anf" ? "ANF" : e.kind === "extract" ? "Customs data" : e.kind === "release" ? "Release" : e.kind === "docs" ? "Documents" : "Note"}
                    {e.note && e.kind !== "stage" ? `: ${e.note}` : ""}
                  </span>{" "}
                  {e.by && <span className="hint">– {people.get(e.by) ?? "Someone"}</span>}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section className="customs-wide">
          <div className="customs-wide-head">
            <h4>Customs data (Motion AI)</h4>
            {!closed && (
              <button type="button" className="btn small outline" onClick={() => void readDocuments()} disabled={reading || docs.length === 0}>
                {reading ? "Reading the documents…" : file.extraction ? "✦ Read again" : "✦ Read the documents"}
              </button>
            )}
          </div>
          {file.extraction ? (
            <>
              <p className="hint">
                Saved {file.extracted_at ? formatDateTime(file.extracted_at) : ""}. It goes with the handover (as a CSV) and shows on the
                agent's Broker Desk.
              </p>
              <CustomsDataPanel
                key={file.extracted_at ?? "x"}
                reference={job?.reference ?? "customs"}
                value={file.extraction}
                editable={!closed}
                saving={update.isPending}
                onSave={(v) => void save({ extraction: v }, "Customs data saved")}
              />
            </>
          ) : (
            <p className="hint">
              Motion AI reads the commercial invoice, packing list and B/L or AWB, and fills in the values, weights, packages and each
              line with a suggested HS code, so the clearing agent doesn't retype them. Takes about half a minute.
            </p>
          )}
        </section>

        {file.stage === "cleared" && (
          <section className="customs-wide">
            <h4>After clearance</h4>
            <ul className="customs-check">
              <li className={file.release_sent_at ? "ok" : "missing"}>
                <span className="customs-check-mark">{file.release_sent_at ? "✓" : "1"}</span>
                <span className="customs-check-label">
                  Release note to the transporter
                  {file.release_sent_at && (
                    <span className="hint">
                      Sent {formatDateTime(file.release_sent_at)}
                      {file.release_sent_to ? ` to ${file.release_sent_to}` : ""}
                    </span>
                  )}
                  {!file.release_sent_at && transporterQ.data === null && <span className="hint">No transporter on the shipment's quote.</span>}
                </span>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setReleasing(true)}
                  title={transporterQ.data?.email ? `To ${transporterQ.data.email}` : "Choose who to send it to"}
                >
                  {file.release_sent_at ? "Send again" : "Send release"}
                </button>
              </li>
              <li className={file.delivery_note_at ? "ok" : "missing"}>
                <span className="customs-check-mark">{file.delivery_note_at ? "✓" : "2"}</span>
                <span className="customs-check-label">
                  Delivery note
                  {file.delivery_note_at && <span className="hint">Issued {formatDateTime(file.delivery_note_at)}</span>}
                </span>
                {job && (
                  <button
                    type="button"
                    className="btn small outline"
                    onClick={() => {
                      window.open(`/jobs/${job.id}/documents/delivery-note/print`, "_blank", "noopener");
                      if (!file.delivery_note_at) void save({ delivery_note_at: new Date().toISOString() });
                    }}
                  >
                    {file.delivery_note_at ? "Open again" : "Issue delivery note"}
                  </button>
                )}
              </li>
              <li className={job?.shipment_status && ["Released", "On-Delivery", "Delivered"].includes(job.shipment_status) ? "ok" : "missing"}>
                <span className="customs-check-mark">
                  {job?.shipment_status && ["Released", "On-Delivery", "Delivered"].includes(job.shipment_status) ? "✓" : "3"}
                </span>
                <span className="customs-check-label">
                  Customer portal and tracking
                  <span className="hint">Shipment status: {job?.shipment_status ?? "—"}</span>
                </span>
                {job && !["Released", "On-Delivery", "Delivered"].includes(job.shipment_status ?? "") && (
                  <button type="button" className="btn small outline" onClick={() => void updateJob.mutateAsync({ id: job.id, patch: { shipment_status: "Released" } })}>
                    Set to Released
                  </button>
                )}
              </li>
            </ul>
          </section>
        )}
      </div>

      {releasing && (
        <QuickMailModal
          to={transporterQ.data?.email ?? ""}
          company={transporterQ.data?.company ?? "Transporter"}
          name={transporterQ.data?.contact}
          job={job ? { id: job.id, reference: job.reference } : null}
          initialSubject={`Customs release – ${job?.reference ?? ""}${job?.client?.company ? ` – ${job.client.company}` : ""}`}
          initialBody={
            `<p>Good day${transporterQ.data?.contact ? ` ${esc(transporterQ.data.contact.split(" ")[0])}` : ""},</p>` +
            `<p>The shipment below is customs cleared. The release note is attached; please arrange collection and delivery.</p>` +
            `<table style="border-collapse:collapse;font-size:14px">` +
            row("Our reference", job?.reference) +
            row("Consignee", job?.client?.company) +
            row(job?.mode?.startsWith("Air") ? "AWB" : "B/L", job?.awb_mbl) +
            row("Container", job?.container_no) +
            row("Entry no.", file.entry_no) +
            `</table><p>Thank you</p>`
          }
          initialFiles={docs
            .filter((d) => /release/i.test(d.doc_type ?? ""))
            .map((d) => ({ key: `file-${d.id}`, label: d.name, kind: "file" as const, doc: d }))}
          onClose={() => setReleasing(false)}
          onSent={async (info) => {
            await save({ release_sent_at: new Date().toISOString(), release_sent_to: info.to });
            toast("Release sent to the transporter");
          }}
        />
      )}

      {handover && agent?.email && (
        <QuickMailModal
          to={agent.email}
          company={agent.company}
          name={agent.contact}
          job={job ? { id: job.id, reference: job.reference } : null}
          initialSubject={subject}
          initialBody={body}
          initialFiles={initialFiles}
          attachList={attachList}
          startInPreview
          onClose={() => setHandover(false)}
          onSent={async (info) => {
            await save({ stage: "handed_over", handover_to: info.to });
            await addEvent.mutateAsync({ fileId: file.id, kind: "handover", note: `Clearing instruction sent to ${info.to}` });
            toast("Handed over to the clearing agent");
          }}
        />
      )}
    </Modal>
  );
}
