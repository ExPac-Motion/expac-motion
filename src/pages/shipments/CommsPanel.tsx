import { useMemo, useRef, useState } from "react";
import { Loading } from "../../components/common";
import ExpacCcPicks from "../../components/ExpacCcPicks";
import MergeCodeMenu from "../../components/MergeCodeMenu";
import { useToast } from "../../components/Toast";
import {
  useAddNote,
  useAgents,
  useClearingAgents,
  useClientContacts,
  useQuote,
  useTransporters,
  useCompanySettings,
  useMessages,
  useSendMessage,
  useJobTracking,
} from "../../lib/hooks";
import { draftShipmentComms } from "../../lib/db";
import AttachDocumentPicker from "../../components/AttachDocumentPicker";
import type { ShipmentAttachmentPick } from "../../lib/shipmentAttachments";
import { buildShipmentEmail, buildShipmentReply } from "../../lib/mailTemplates";
import { formatDate, formatDateTime } from "../../lib/format";
import type { Job, Message, MessageStatus } from "../../lib/types";

function statusTone(s: MessageStatus): string {
  if (s === "failed" || s === "bounced") return "alert";
  if (s === "delivered" || s === "opened") return "done";
  if (s === "sent") return "mid";
  return "start";
}

export interface Recipient {
  label: string;
  email: string;
}

/** The activity/comms body for one shipment, compose + full message thread.
 *  Hosted by CommsRail (docked panel) on the Shipments board, and by the
 *  partner email dialog, there `to` replaces the customer / shipper
 *  recipients with the agent / transporter / clearing agent, and the message
 *  still lands on the shipment's thread. */
export default function CommsPanel({
  job,
  to,
  initialRemarks,
}: {
  job: Job;
  to?: Recipient[];
  /** Pre-filled message, e.g. from Notify customer on a step move. */
  initialRemarks?: string;
}) {
  const { toast, error } = useToast();
  const msgsQ = useMessages(job.id);
  const send = useSendMessage();
  const addNote = useAddNote();
  const { data: settings } = useCompanySettings();

  const [tab, setTab] = useState<"email" | "note">("email");
  // 'update' (default) = the full per-mode status-update template (Settings ->
  // Shipment Comms). 'reply' = quick chat-style message, no shipment-data
  // block, picked by hand when answering the customer.
  const [template, setTemplate] = useState<"update" | "reply">("update");
  const [remarks, setRemarks] = useState(initialRemarks ?? "");
  const remarksRef = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState("");
  // Motion AI draft: optional instruction, busy flag, the text it replaced.
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAsk, setAiAsk] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiUndo, setAiUndo] = useState<string | null>(null);
  const trackingQ = useJobTracking();

  async function aiDraft() {
    const t = (trackingQ.data ?? []).find((r) => r.job_id === job.id);
    const live = !!(t?.eta && job.eta && t.eta.slice(0, 10) === job.eta.slice(0, 10));
    const d = (v: string | null | undefined) => (v ? formatDate(v) : null);
    const msgs = [...(msgsQ.data ?? [])]
      .filter((m) => m.kind === "email" && m.status !== "failed")
      .sort((a, b) => (a.sent_at ?? a.created_at).localeCompare(b.sent_at ?? b.created_at))
      .slice(-8)
      .map((m) => ({
        direction: m.direction,
        date: formatDateTime(m.sent_at ?? m.created_at),
        subject: m.subject ?? "",
        text: (m.direction === "out" ? m.remarks || m.body : m.body) ?? "",
      }));
    setAiBusy(true);
    try {
      const text = await draftShipmentComms({
        template,
        shipment: {
          reference: job.reference,
          mode: job.mode,
          status: job.shipment_status,
          customer: job.client?.company,
          contact: job.client?.contact,
          shipper: job.supplier?.company,
          customer_reference: job.po_no,
          origin: job.origin,
          destination: job.destination,
          vessel: job.vessel_name,
          container: job.container_no,
          bill: job.awb_mbl,
          etd: d(job.etd),
          eta: d(job.eta),
          eta_source: !job.eta
            ? null
            : live
              ? "live from the shipping line"
              : t && !t.eta
                ? "typed in, tracking has no ETA yet"
                : "typed in",
          eta_told:
            job.eta_told && job.eta && job.eta_told.slice(0, 10) !== job.eta.slice(0, 10)
              ? `${d(job.eta_told)} (on ${d(job.eta_told_at)})`
              : null,
          eta_prev: job.eta_prev && job.eta_changed_at ? `${d(job.eta_prev)} (changed ${d(job.eta_changed_at)})` : null,
          etb: d(job.etb),
          pdd: d(job.provisional_delivery_date),
          tracking_status: t?.status ?? null,
          incoterms: quoteQ.data?.incoterms ?? null,
          notes: job.notes,
        },
        messages: msgs,
        instruction: aiAsk.trim() || undefined,
      });
      if (!text) throw new Error("Motion AI returned an empty draft, try again.");
      setAiUndo(remarks);
      setRemarks(text);
      setAiOpen(false);
    } catch (e) {
      error(e instanceof Error ? e.message : "Motion AI couldn't draft this.");
    } finally {
      setAiBusy(false);
    }
  }
  const [ccText, setCcText] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const contactsQ = useClientContacts(job.client_id ?? undefined);

  // The agent, clearing agent and transporter on the shipment's quotation
  // (internal only), offered as one-click recipients under the ExPac picks.
  // Not in the partner dialog, which is already addressed to one partner.
  const quoteQ = useQuote(to ? undefined : (job.quote_id ?? undefined));
  const agentsQ = useAgents();
  const clearingQ = useClearingAgents();
  const transportersQ = useTransporters();
  const partners = useMemo<(Recipient & { company: string })[]>(() => {
    const qt = quoteQ.data;
    if (to || !qt) return [];
    const pick = (label: string, id: string | null | undefined, list?: { id: string; company: string | null; email: string | null }[]) => {
      const p = id ? (list ?? []).find((c) => c.id === id) : undefined;
      return p ? [{ label, company: p.company ?? "", email: (p.email ?? "").trim() }] : [];
    };
    return [
      ...pick("Agent", qt.agent_id, agentsQ.data),
      ...pick("Clearing Agent", qt.clearing_agent_id, clearingQ.data),
      ...pick("Transporter", qt.transporter_id, transportersQ.data),
    ];
  }, [to, quoteQ.data, agentsQ.data, clearingQ.data, transportersQ.data]);
  // Partners added as recipients (by email), shown in the list with a tick.
  const [partnerOn, setPartnerOn] = useState<string[]>([]);

  // Attach document (shared picker): this shipment's generated documents,
  // its Document Vault uploads, the linked quotation, or files from the
  // computer -- each goes out as an attachment on the next email.
  const [picks, setPicks] = useState<ShipmentAttachmentPick[]>([]);
  const attachJob = useMemo(() => ({ id: job.id, reference: job.reference }), [job.id, job.reference]);
  const attachQuote = useMemo(
    () => (job.quote_id ? { id: job.quote_id, reference: job.reference } : null),
    [job.quote_id, job.reference],
  );

  // Customer (primary + every extra contact with an email) then the shipper,
  // de-duplicated by address.
  const recipients = useMemo<Recipient[]>(() => {
    if (to) return to.filter((r) => r.email.trim());
    const out: Recipient[] = [];
    const seen = new Set<string>();
    const add = (label: string, email: string | null | undefined) => {
      const e = (email ?? "").trim();
      if (!e || seen.has(e.toLowerCase())) return;
      seen.add(e.toLowerCase());
      out.push({ label, email: e });
    };
    add("Customer", job.client?.email);
    for (const c of contactsQ.data ?? []) {
      add(
        `Customer · ${c.name}${c.role ? ` (${c.role})` : ""}`,
        c.email,
      );
    }
    add("Shipper", job.supplier?.email);
    for (const p of partners)
      if (partnerOn.includes(p.email)) add(`${p.label} · ${p.company}`, p.email);
    return out;
  }, [to, job.client?.email, job.supplier?.email, contactsQ.data, partners, partnerOn]);

  function togglePartner(email: string) {
    const on = partnerOn.includes(email);
    setPartnerOn((prev) => (on ? prev.filter((e) => e !== email) : [...prev, email]));
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.delete(email);
      else next.add(email);
      return next;
    });
  }

  const customerEmails = useMemo(
    () => recipients.filter((r) => r.label.startsWith("Customer")).map((r) => r.email),
    [recipients],
  );

  const [checked, setChecked] = useState<Set<string>>(
    () =>
      new Set(
        to ? to.map((r) => r.email).filter(Boolean) : job.client?.email ? [job.client.email] : [],
      ),
  );
  function toggle(email: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(email)) next.delete(email);
      else next.add(email);
      return next;
    });
  }

  const preview = useMemo(
    () =>
      template === "reply"
        ? buildShipmentReply(job, remarks, settings?.shipment_replies, settings?.mail_signature_html).text
        : buildShipmentEmail(job, (trackingQ.data ?? []).find((r) => r.job_id === job.id), remarks, settings?.shipment_comms, settings?.mail_signature_html)
            .text,
    [job, remarks, settings, template, trackingQ.data],
  );

  const messages = msgsQ.data ?? [];

  async function onSend() {
    const to = recipients.map((r) => r.email).filter((e) => checked.has(e));
    if (to.length === 0) {
      error("Pick at least one recipient");
      return;
    }
    const cc = ccText
      .split(/[,\s;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await send.mutateAsync({ job, remarks, to, cc, template, attachments: picks });
      toast(picks.length ? `Message sent with ${picks.length} attachment${picks.length === 1 ? "" : "s"}` : "Message sent");
      setRemarks("");
      setAiUndo(null);
      setPicks([]);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not send");
    }
  }

  async function onAddNote() {
    if (!note.trim()) return;
    try {
      await addNote.mutateAsync({ jobId: job.id, body: note.trim() });
      setNote("");
      toast("Note added");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not add note");
    }
  }

  async function onResend(m: Message) {
    try {
      await send.mutateAsync({
        job,
        remarks: m.remarks ?? "",
        to: m.to_emails,
        cc: m.cc_emails,
      });
      toast("Resent");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not resend");
    }
  }

  return (
    <>
      <div className="comms-actions">
        <button
          className={`chip${tab === "email" ? " on" : ""}`}
          onClick={() => setTab("email")}
        >
          {to ? `✉ ${to[0]?.label ?? "Supplier"} Message` : "✉ Customer Message"}
        </button>
        <button
          className={`chip${tab === "note" ? " on" : ""}`}
          onClick={() => setTab("note")}
        >
          + Private Note
        </button>
      </div>

      {tab === "email" ? (
        <div className="comms-compose">
          <div className="comms-recipients">
            {recipients.length === 0 && (
              <span className="hint">
                {to
                  ? "No email on this supplier's record, add one first."
                  : "No email on the customer or shipper record."}
              </span>
            )}
            {customerEmails.length > 1 && (
              <div className="hint" style={{ margin: "0 0 4px" }}>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      customerEmails.forEach((e) => next.add(e));
                      return next;
                    })
                  }
                >
                  CC all customer contacts
                </button>{" "}
                ·{" "}
                <button
                  type="button"
                  className="link-btn"
                  onClick={() =>
                    setChecked((prev) => {
                      const next = new Set(prev);
                      customerEmails.forEach((e) => next.delete(e));
                      return next;
                    })
                  }
                >
                  clear
                </button>
              </div>
            )}
            {recipients.map((r) => (
              <label key={r.email} className="check">
                <input
                  type="checkbox"
                  checked={checked.has(r.email)}
                  onChange={() => toggle(r.email)}
                />
                {r.label}, {r.email}
              </label>
            ))}
          </div>
          <div className="field">
            <label>CC</label>
            <input
              value={ccText}
              onChange={(e) => setCcText(e.target.value)}
              placeholder="extra@address.com, …"
            />
            <ExpacCcPicks value={ccText} onChange={setCcText} />
            {partners.length > 0 && (
              <div className="inbox-dept-picks">
                <span className="muted">Suppliers:</span>
                {partners.map((p) => {
                  const on = partnerOn.includes(p.email);
                  return (
                    <button
                      key={p.label}
                      type="button"
                      className={`inbox-dept${on ? " on" : ""}`}
                      disabled={!p.email}
                      onClick={() => togglePartner(p.email)}
                      title={
                        !p.email
                          ? `No email on ${p.company}'s record`
                          : on
                            ? `Remove ${p.company} (${p.email})`
                            : `Send to ${p.company} (${p.email}), untick the customer to email only them`
                      }
                    >
                      {on ? "✓ " : "+ "}
                      {p.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="comms-actions" style={{ marginBottom: 6 }}>
            <button
              type="button"
              className={`chip${template === "reply" ? " on" : ""}`}
              onClick={() => setTemplate("reply")}
              title="A quick chat-style message, no shipment-data block"
            >
              Reply
            </button>
            <button
              type="button"
              className={`chip${template === "update" ? " on" : ""}`}
              onClick={() => setTemplate("update")}
              title="The full status-update template (Settings → Shipment Comms)"
            >
              Full Update
            </button>
          </div>
          <div className="field">
            <div className="comms-ai-top">
              <button
                type="button"
                className="link-btn comms-ai-btn"
                onClick={() => setAiOpen((v) => !v)}
                disabled={aiBusy}
                title="Let Motion AI draft this message from the shipment's details and the emails so far"
              >
                {aiBusy ? "✦ Drafting…" : "✦ Draft with Motion AI"}
              </button>
            </div>
            {aiOpen && (
              <div className="comms-ai-panel">
                <textarea
                  value={aiAsk}
                  onChange={(e) => setAiAsk(e.target.value)}
                  rows={2}
                  placeholder="What should it say? Optional, e.g. ETA moved a day, balance due before release"
                  spellCheck
                  lang="en"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void aiDraft();
                    }
                  }}
                />
                <div className="comms-ai-row">
                  <button type="button" className="btn btn-sm" onClick={() => void aiDraft()} disabled={aiBusy}>
                    {aiBusy ? "Drafting…" : remarks.trim() ? "Redraft" : "Draft"}
                  </button>
                  <button type="button" className="link-btn" onClick={() => setAiOpen(false)} disabled={aiBusy}>
                    Cancel
                  </button>
                  <span className="muted small">
                    {template === "reply" ? "Short message, no shipment block." : "Goes above the shipment details."} Check it before sending.
                  </span>
                </div>
              </div>
            )}
            <div className="merge-code-row">
              <label>Remarks (your message)</label>
              <MergeCodeMenu targetRef={remarksRef} onChange={setRemarks} />
            </div>
            <textarea
              ref={remarksRef}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="Good day, …"
              rows={10}
              style={{ height: 225 }}
              spellCheck
              lang="en"
            />
            {aiUndo !== null && (
              <div className="comms-ai-row">
                <span className="muted small">✦ Drafted by Motion AI, edit as needed.</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setRemarks(aiUndo);
                    setAiUndo(null);
                  }}
                >
                  Undo
                </button>
              </div>
            )}
          </div>

          <AttachDocumentPicker
            job={attachJob}
            quote={attachQuote}
            picks={picks}
            onChange={setPicks}
          />
          {showPreview && <pre className="msg-preview">{preview}</pre>}
          <div className="comms-send-row">
            <button
              className="link-btn"
              onClick={() => setShowPreview((v) => !v)}
            >
              {showPreview ? "Hide" : "Preview"} email
            </button>
            <button className="btn" onClick={onSend} disabled={send.isPending}>
              {send.isPending
                ? picks.length
                  ? "Attaching & sending…"
                  : "Sending…"
                : template === "reply"
                  ? "Send Reply"
                  : "Send Update"}
            </button>
          </div>
        </div>
      ) : (
        <div className="comms-compose">
          <div className="field">
            <label>Private note (internal only)</label>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={4}
              placeholder="Not emailed to anyone."
              spellCheck
              lang="en"
            />
          </div>
          <button
            className="btn"
            onClick={onAddNote}
            disabled={addNote.isPending}
          >
            {addNote.isPending ? "Saving…" : "Add Note"}
          </button>
        </div>
      )}

      <div className="msg-thread">
        {msgsQ.isLoading ? (
          <Loading />
        ) : messages.length === 0 ? (
          <p className="hint">No messages yet.</p>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`msg${m.kind === "note" ? " note" : ""}${
                m.direction === "in" ? " in" : ""
              }`}
            >
              <div className="msg-top">
                <span className="msg-kind">
                  {m.kind === "note"
                    ? "Private note"
                    : m.direction === "in"
                      ? "Reply"
                      : "Email"}
                </span>
                {m.kind === "email" && (
                  <span className={`ms-tag tone-${statusTone(m.status)}`}>
                    {m.status}
                  </span>
                )}
                <span className="msg-when">{formatDateTime(m.created_at)}</span>
              </div>
              {m.subject && <div className="msg-subject">{m.subject}</div>}
              {m.kind === "email" && (
                <div className="hint">
                  To: {m.to_emails.join(", ") || "—"}
                  {m.cc_emails.length > 0 && ` · CC: ${m.cc_emails.join(", ")}`}
                </div>
              )}
              {m.error && <div className="msg-err">{m.error}</div>}
              <pre className="msg-body">{m.body}</pre>
              <div className="msg-foot">
                <button
                  className="link-btn"
                  onClick={() => navigator.clipboard?.writeText(m.body)}
                >
                  Copy
                </button>
                {m.kind === "email" &&
                  m.direction === "out" &&
                  m.status === "failed" && (
                    <button className="link-btn" onClick={() => onResend(m)}>
                      Resend
                    </button>
                  )}
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
