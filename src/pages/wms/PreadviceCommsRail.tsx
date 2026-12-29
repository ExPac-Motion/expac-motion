// Motion WMS › Warehouse Receipt › Expected goods › envelope: email the
// customer about a pre-advice, in the Shipment Comms panel's layout
// (recipients, CC, Reply / Full Update, remarks, files, preview, thread).
import { useMemo, useRef, useState } from "react";
import AttachDocumentPicker from "../../components/AttachDocumentPicker";
import { Loading } from "../../components/common";
import ExpacCcPicks from "../../components/ExpacCcPicks";
import MergeCodeMenu from "../../components/MergeCodeMenu";
import { useToast } from "../../components/Toast";
import { draftShipmentComms } from "../../lib/db";
import { formatDate, formatDateTime } from "../../lib/format";
import { useClientContacts, useCompanySettings } from "../../lib/hooks";
import type { MergeCode } from "../../lib/mailMerge";
import {
  buildPreadviceEmail,
  preadviceStatusText,
  useAddPreadviceNote,
  usePreadviceMessages,
  useSendPreadviceMail,
  type PreadviceTemplate,
} from "../../lib/preadviceMail";
import type { ShipmentAttachmentPick } from "../../lib/shipmentAttachments";
import type { Client } from "../../lib/types";
import { packageTotals, type WmsPreadvice } from "../../lib/wms";

const CODES: MergeCode[] = [
  { token: "{{ contact.name }}", label: "Contact name" },
  { token: "{{ customer.name }}", label: "Customer name" },
  { token: "{{ supplier.name }}", label: "Supplier name" },
  { token: "{{ today }}", label: "Today’s date" },
];

export default function PreadviceCommsRail({
  preadvice,
  customer,
  shipmentRef,
  onClose,
}: {
  preadvice: WmsPreadvice;
  customer: Client | undefined;
  /** Its shipment's number, once booked. */
  shipmentRef: string | null;
  onClose: () => void;
}) {
  return (
    <aside className="comms-rail">
      <div className="comms-rail-head">
        <div>
          <div className="comms-rail-eyebrow">Activity Panel</div>
          <strong>{[preadvice.preadvice_no, shipmentRef ?? preadvice.shipment_no].filter(Boolean).join(" · ")}</strong>
          {customer?.company && <div className="hint">{customer.company}</div>}
        </div>
        <button className="x" onClick={onClose} aria-label="Close panel">
          ›
        </button>
      </div>
      <div className="comms-rail-body">
        <Panel key={preadvice.id} p={preadvice} customer={customer} shipmentRef={shipmentRef} />
      </div>
    </aside>
  );
}

function Panel({ p, customer, shipmentRef }: { p: WmsPreadvice; customer: Client | undefined; shipmentRef: string | null }) {
  const { toast, error } = useToast();
  const { data: settings } = useCompanySettings();
  const contactsQ = useClientContacts(p.client_id);
  const msgsQ = usePreadviceMessages(p.id);
  const send = useSendPreadviceMail(p, customer, shipmentRef);
  const addNote = useAddPreadviceNote(p.id);

  const [tab, setTab] = useState<"email" | "note">("email");
  const [template, setTemplate] = useState<PreadviceTemplate>("update");
  const [remarks, setRemarks] = useState("");
  const remarksRef = useRef<HTMLTextAreaElement>(null);
  const [ccText, setCcText] = useState("");
  const [picks, setPicks] = useState<ShipmentAttachmentPick[]>([]);
  const [note, setNote] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAsk, setAiAsk] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiUndo, setAiUndo] = useState<string | null>(null);

  const main = (customer?.email ?? "").trim();
  const recipients = useMemo(() => {
    const out: { label: string; email: string }[] = [];
    const add = (label: string, email: string | null | undefined) => {
      const e = (email ?? "").trim();
      if (e && !out.some((r) => r.email.toLowerCase() === e.toLowerCase())) out.push({ label, email: e });
    };
    add("Customer", main);
    for (const c of contactsQ.data ?? []) add(`Customer · ${c.name}${c.role ? ` (${c.role})` : ""}`, c.email);
    return out;
  }, [main, contactsQ.data]);
  // Everyone starts unticked but the main address, also when it loads late.
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const isOn = (email: string) => ticks[email] ?? email === main;
  const tickAll = (on: boolean) => setTicks(Object.fromEntries(recipients.map((r) => [r.email, on])));

  const preview = useMemo(
    () => buildPreadviceEmail(p, customer, remarks, template, settings?.mail_signature_html, shipmentRef).text,
    [p, customer, remarks, template, settings, shipmentRef],
  );
  const messages = msgsQ.data ?? [];

  async function aiDraft() {
    const t = packageTotals(p.packages);
    setAiBusy(true);
    try {
      const text = await draftShipmentComms({
        template,
        shipment: {
          reference: `Pre-advice ${p.preadvice_no}`,
          status: preadviceStatusText(p),
          customer: customer?.company,
          contact: customer?.contact,
          shipper: p.supplier,
          eta: p.eta ? formatDate(p.eta) : "not given by the customer",
          eta_source: p.eta ? "given by the customer" : null,
          notes: [
            p.description,
            t.pieces ? `${t.pieces} packages` : null,
            t.kg ? null : "no weight given",
            p.carrier ? `delivered by ${p.carrier}` : "no delivering carrier given",
            p.inbound_ref ? `waybill ${p.inbound_ref}` : "no waybill or tracking number given",
            p.notes,
          ]
            .filter(Boolean)
            .join(", "),
        },
        messages: messages
          .filter((m) => m.kind === "email" && m.status !== "failed")
          .slice(0, 8)
          .reverse()
          .map((m) => ({ direction: "out" as const, date: formatDateTime(m.created_at), subject: m.subject ?? "", text: m.remarks || m.body })),
        instruction: [
          "This is a warehouse pre-advice, not a booked shipment: the customer told us these goods are coming to our warehouse and they have not arrived yet.",
          aiAsk.trim() || "Ask for whatever is still missing (arrival date, weight, delivering carrier, waybill or tracking number).",
        ].join(" "),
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

  async function onSend() {
    const to = recipients.map((r) => r.email).filter(isOn);
    if (to.length === 0) return error("Pick at least one recipient");
    const cc = ccText
      .split(/[,\s;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const kept = await send.mutateAsync({ remarks, to, cc, template, picks });
      toast(kept ? "Message sent" : "Message sent, but it could not be added to the history below");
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
      await addNote.mutateAsync(note.trim());
      setNote("");
      toast("Note added");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not add note");
    }
  }

  return (
    <>
      <div className="comms-actions">
        <button className={`chip${tab === "email" ? " on" : ""}`} onClick={() => setTab("email")}>
          ✉ Customer Message
        </button>
        <button className={`chip${tab === "note" ? " on" : ""}`} onClick={() => setTab("note")}>
          + Private Note
        </button>
      </div>

      {tab === "email" ? (
        <div className="comms-compose">
          <div className="comms-recipients">
            {recipients.length === 0 && <span className="hint">No email on the customer's record.</span>}
            {recipients.length > 1 && (
              <div className="hint" style={{ margin: "0 0 4px" }}>
                <button type="button" className="link-btn" onClick={() => tickAll(true)}>
                  All customer contacts
                </button>{" "}
                ·{" "}
                <button type="button" className="link-btn" onClick={() => tickAll(false)}>
                  clear
                </button>
              </div>
            )}
            {recipients.map((r) => (
              <label key={r.email} className="check">
                <input type="checkbox" checked={isOn(r.email)} onChange={(e) => setTicks((v) => ({ ...v, [r.email]: e.target.checked }))} />
                {r.label}, {r.email}
              </label>
            ))}
          </div>
          <div className="field">
            <label>CC</label>
            <input value={ccText} onChange={(e) => setCcText(e.target.value)} placeholder="extra@address.com, …" />
            <ExpacCcPicks value={ccText} onChange={setCcText} />
          </div>
          <div className="comms-actions" style={{ marginBottom: 6 }}>
            <button
              type="button"
              className={`chip${template === "reply" ? " on" : ""}`}
              onClick={() => setTemplate("reply")}
              title="A quick chat-style message, without the pre-advice details"
            >
              Reply
            </button>
            <button
              type="button"
              className={`chip${template === "update" ? " on" : ""}`}
              onClick={() => setTemplate("update")}
              title="Your message with the pre-advice details above it"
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
                title="Let Motion AI draft this message from the pre-advice and the emails so far"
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
                  placeholder="What should it say? Optional, e.g. ask for the arrival date and tracking number"
                  spellCheck
                  lang="en"
                />
                <div className="comms-ai-row">
                  <button type="button" className="btn btn-sm" onClick={() => void aiDraft()} disabled={aiBusy}>
                    {aiBusy ? "Drafting…" : remarks.trim() ? "Redraft" : "Draft"}
                  </button>
                  <button type="button" className="link-btn" onClick={() => setAiOpen(false)} disabled={aiBusy}>
                    Cancel
                  </button>
                  <span className="muted small">Check it before sending.</span>
                </div>
              </div>
            )}
            <div className="merge-code-row">
              <label>Remarks (your message)</label>
              <MergeCodeMenu targetRef={remarksRef} onChange={setRemarks} codes={CODES} />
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
          <AttachDocumentPicker job={null} quote={null} picks={picks} onChange={setPicks} />
          {showPreview && <pre className="msg-preview">{preview}</pre>}
          <div className="comms-send-row">
            <button className="link-btn" onClick={() => setShowPreview((v) => !v)}>
              {showPreview ? "Hide" : "Preview"} email
            </button>
            <button className="btn" onClick={onSend} disabled={send.isPending || (template === "reply" && !remarks.trim())}>
              {send.isPending ? "Sending…" : template === "reply" ? "Send Reply" : "Send Update"}
            </button>
          </div>
        </div>
      ) : (
        <div className="comms-compose">
          <div className="field">
            <label>Private note (internal only)</label>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} placeholder="Not emailed to anyone." spellCheck lang="en" />
          </div>
          <button className="btn" onClick={onAddNote} disabled={addNote.isPending}>
            {addNote.isPending ? "Saving…" : "Add Note"}
          </button>
        </div>
      )}

      <div className="msg-thread">
        {msgsQ.isLoading ? (
          <Loading />
        ) : msgsQ.isError ? (
          <p className="hint">The message history can't be shown (it needs migration 0338). Emails can still be sent.</p>
        ) : messages.length === 0 ? (
          <p className="hint">No messages yet.</p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`msg${m.kind === "note" ? " note" : ""}`}>
              <div className="msg-top">
                <span className="msg-kind">{m.kind === "note" ? "Private note" : "Email"}</span>
                {m.kind === "email" && <span className={`ms-tag tone-${m.status === "failed" ? "alert" : "mid"}`}>{m.status}</span>}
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
                <button className="link-btn" onClick={() => navigator.clipboard?.writeText(m.body)}>
                  Copy
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </>
  );
}
