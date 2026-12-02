// Motion Inbox: the reader's side panel (sender, linked shipment, next steps).
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import Modal from "../../components/Modal";
import { useToast } from "../../components/Toast";
import {
  useSaveAgent,
  useSaveClearingAgent,
  useSaveDestinationAgent,
  useSaveSupplier,
  useSaveTransporter,
  useSaveLead,
  useCan,
  useQuotes,
} from "../../lib/hooks";
import { formatDate, formatDateTime } from "../../lib/format";
import type {
  InboxMessage,
  InboxMessagePatch,
  Job,
} from "../../lib/types";
import { isShipmentComplete } from "../../lib/types";
import { useQueryClient } from "@tanstack/react-query";
import { CATEGORY_LABEL, RECORD_ROUTE, cat, jobLabel } from "./shared";

/** Beside the email: who the sender is in Motion, the shipment it's on,
 *  their open shipments and quotes, and what to do next. */
export function SenderPanel({
  msg,
  jobs,
  text,
  needs,
  replied,
  patch,
  onTask,
  onAddAs,
}: {
  msg: InboxMessage;
  jobs: Job[];
  /** The email's text (for Motion AI). */
  text: string;
  needs: boolean;
  replied: boolean;
  patch: (p: InboxMessagePatch, done: string) => Promise<void>;
  onTask: () => void;
  onAddAs: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const saveLead = useSaveLead();
  const quotesQ = useQuotes();
  const { toast, error } = useToast();
  const c = cat(msg);
  const rid = msg.record_id;
  const kind = msg.record_kind;
  const incoming = msg.direction === "in";
  const who = incoming ? msg.from_name || msg.from_email : msg.to_emails[0];

  const theirJobs = rid
    ? jobs
        .filter((j) => !isShipmentComplete(j) && (kind === "client" ? j.client_id === rid : kind === "supplier" ? j.supplier_id === rid : false))
        .slice(0, 6)
    : [];
  const theirQuotes = rid
    ? (quotesQ.data ?? [])
        .filter((q) => (kind === "client" && q.client_id === rid) || (kind === "lead" && q.lead_id === rid))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 5)
    : [];
  const linked = msg.job_id ? jobs.find((j) => j.id === msg.job_id) : undefined;

  /** The sender as a new lead (Other / Unknown). */
  async function createLeadFromSender(): Promise<{ id: string; company: string }> {
    const email = msg.from_email ?? "";
    const domain = email.split("@")[1] ?? "";
    const company = msg.from_name && !msg.from_name.includes("@") ? msg.from_name : domain || email;
    const lead = await saveLead.mutateAsync({ patch: { company, contact: msg.from_name || null, email, source: "Email" } });
    return { id: lead.id, company };
  }
  async function makeLead() {
    try {
      const { company } = await createLeadFromSender();
      qc.invalidateQueries({ queryKey: ["inbox"] });
      toast(`${company} added as a lead`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not create the lead");
    }
  }
  /** The Quote Builder on this customer / lead (an unknown sender becomes a lead first). */
  async function createQuotation() {
    try {
      let leadId = kind === "lead" ? rid : null;
      const clientId = kind === "client" ? rid : null;
      if (!leadId && !clientId) leadId = (await createLeadFromSender()).id;
      navigate("/quotes/new", { state: { prefill: clientId ? { clientId } : { leadId } } });
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not start the quotation");
    }
  }
  /** Motion AI's panel, opened with this email ready to ask about. */
  function askAi() {
    const head = `About this email from ${who ?? "someone"}${msg.from_email && incoming ? ` <${msg.from_email}>` : ""}, "${msg.subject || "(no subject)"}" (${formatDateTime(msg.sent_at)}):`;
    const body = text.replace(/\s+\n/g, "\n").trim().slice(0, 3000);
    window.dispatchEvent(new CustomEvent("motion-ai:ask", { detail: { text: `${head}\n\n${body}\n\n` } }));
  }

  return (
    <div className="inbox-side-in">
      <section>
        <h4>{incoming ? "From" : "To"}</h4>
        <div className="inbox-side-who">
          <strong>{who || "—"}</strong>
          {incoming && msg.from_name && <div className="muted inbox-side-email">{msg.from_email}</div>}
        </div>
        <div className="inbox-side-tags">
          <span className={`inbox-chip cat-${c}`}>
            {CATEGORY_LABEL[c]}
            {msg.record_name ? `: ${msg.record_name}` : ""}
          </span>
          {msg.is_bulk && <span className="inbox-chip">Bulk / automated</span>}
        </div>
        {kind && rid ? (
          <button type="button" className="link-btn" onClick={() => navigate(`${RECORD_ROUTE[kind]}/${rid}?tab=mail`)}>
            Open {CATEGORY_LABEL[c].toLowerCase()} record ›
          </button>
        ) : (
          c === "unknown" &&
          incoming &&
          msg.from_email && (
            <div className="inbox-side-actions">
              <button type="button" className="btn small outline" onClick={makeLead} disabled={saveLead.isPending}>
                + Make a lead
              </button>
              <button type="button" className="btn small outline" onClick={onAddAs} title="Add as a shipper, agent, transporter, clearing or destination agent">
                + Add as…
              </button>
            </div>
          )
        )}
      </section>

      <section>
        <h4>Shipment</h4>
        <select
          className="inbox-job"
          value={msg.job_id ?? ""}
          onChange={(e) =>
            patch(
              // A hand-picked (or cleared) link is never overwritten by auto-linking.
              { job_id: e.target.value || null, job_linked_by: "manual" },
              e.target.value ? "Linked to the shipment" : "Unlinked from the shipment",
            )
          }
          title="Shipment this email belongs to"
        >
          <option value="">Not linked to a shipment</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {jobLabel(j)}
            </option>
          ))}
        </select>
        {linked && (
          // Motion Inbox context card: the linked shipment at a glance.
          <div className="inbox-side-card">
            <div className="inbox-side-card-top">
              <strong>{linked.reference}</strong>
              {(linked.shipment_status || linked.milestone) && <span className="inbox-chip job">{linked.shipment_status || linked.milestone}</span>}
            </div>
            {linked.client?.company && <div>{linked.client.company}</div>}
            {(linked.origin || linked.destination) && (
              <div className="muted">
                {linked.origin || "?"} → {linked.destination || "?"}
              </div>
            )}
            {(linked.etd || linked.eta) && (
              <div className="muted">
                {linked.etd ? `ETD ${formatDate(linked.etd)}` : ""}
                {linked.etd && linked.eta ? " · " : ""}
                {linked.eta ? `ETA ${formatDate(linked.eta)}` : ""}
              </div>
            )}
            {linked.awb_mbl && <div className="muted">AWB / BL {linked.awb_mbl}</div>}
            <button type="button" className="link-btn" onClick={() => navigate(`/jobs/${linked.id}?comms=1`)}>
              Open shipment ›
            </button>
          </div>
        )}
      </section>

      {theirJobs.length > 0 && (
        <section>
          <h4>Their open shipments</h4>
          <ul className="inbox-side-list">
            {theirJobs.map((j) => (
              <li key={j.id}>
                <button type="button" className="link-btn" onClick={() => navigate(`/jobs/${j.id}`)} title="Open the shipment">
                  {j.reference}
                </button>
                <span className="muted"> {j.shipment_status || j.milestone}</span>
                {j.id === msg.job_id ? (
                  <span className="inbox-chip job">Linked</span>
                ) : (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => patch({ job_id: j.id, job_linked_by: "manual" }, `Linked to ${j.reference}`)}
                    title="Link this email to the shipment"
                  >
                    Link
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {theirQuotes.length > 0 && (
        <section>
          <h4>Their quotes</h4>
          <ul className="inbox-side-list">
            {theirQuotes.map((q) => (
              <li key={q.id}>
                <button type="button" className="link-btn" onClick={() => navigate(`/quotes/${q.id}/view`)}>
                  {q.reference}
                </button>
                <span className="muted"> {QUOTE_STATUS_LABEL[q.status] ?? q.status}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {incoming && (
        <section>
          <h4>Reply</h4>
          <p className="inbox-side-status">
            {replied ? "Replied" : needs ? <span className="inbox-chip needs">Needs reply</span> : msg.done_at ? "No reply needed" : "No reply expected"}
          </p>
        </section>
      )}

      <section>
        <h4>Next</h4>
        <div className="inbox-side-actions">
          {incoming && msg.from_email && (c === "unknown" || c === "lead" || c === "customer") && (
            <button type="button" className="btn small outline" onClick={createQuotation} disabled={saveLead.isPending}>
              Create quotation
            </button>
          )}
          <button type="button" className="btn small outline" onClick={onTask}>
            Create task
          </button>
          {can("motion_ai") && (
            <button type="button" className="btn small outline" onClick={askAi} title="Open Motion AI with this email, then ask your question">
              ✦ Ask Motion AI
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

const QUOTE_STATUS_LABEL: Record<string, string> = {
  open: "New lead",
  sent: "Quote sent",
  accepted: "Accepted",
  completed: "Completed",
  lost: "Not proceeding",
};

type PartnerType = "supplier" | "agent" | "transporter" | "clearing_agent" | "destination_agent";
const PARTNER_TYPES: { key: PartnerType; label: string }[] = [
  { key: "supplier", label: "Shipper" },
  { key: "agent", label: "Agent" },
  { key: "transporter", label: "Transporter" },
  { key: "clearing_agent", label: "Clearing Agent" },
  { key: "destination_agent", label: "Destination Agent" },
];
const FREE_MAIL = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|icloud|me|aol|proton|protonmail|mweb|telkomsa|webmail|vodamail|iafrica|qq|163|126|gmx|zoho|yandex)\./i;

/** "Add as…": the sender as one or more supplier / partner records, filled
 *  from the email (company from the domain, contact, email, a phone number
 *  found in the message), all editable before saving. */
export function AddPartnerModal({ msg, text, onClose }: { msg: InboxMessage; text: string; onClose: () => void }) {
  const saves: Record<PartnerType, ReturnType<typeof useSaveAgent>> = {
    supplier: useSaveSupplier() as unknown as ReturnType<typeof useSaveAgent>,
    agent: useSaveAgent(),
    transporter: useSaveTransporter() as unknown as ReturnType<typeof useSaveAgent>,
    clearing_agent: useSaveClearingAgent() as unknown as ReturnType<typeof useSaveAgent>,
    destination_agent: useSaveDestinationAgent() as unknown as ReturnType<typeof useSaveAgent>,
  };
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const email = (msg.from_email ?? "").toLowerCase();
  const domain = email.split("@")[1] ?? "";
  const fromDomain = domain && !FREE_MAIL.test(domain)
    ? domain.split(".")[0].replace(/[-_]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase())
    : "";
  // A phone number from the signature (prefer lines that say tel / cell / contact).
  const phone = (() => {
    const lines = text.split(/\n/);
    const rx = /(\+?\d[\d ()-]{7,}\d)/;
    const labelled = lines.find((l) => /(tel|phone|cell|mobile|mob|contact|whatsapp)/i.test(l) && rx.test(l));
    return ((labelled ?? lines.find((l) => rx.test(l)) ?? "").match(rx)?.[1] ?? "").trim();
  })();
  const [company, setCompany] = useState(fromDomain || msg.from_name || "");
  const [contact, setContact] = useState(msg.from_name && msg.from_name !== company ? msg.from_name : "");
  const [mail, setMail] = useState(email);
  const [tel, setTel] = useState(phone);
  const [address, setAddress] = useState("");
  const [types, setTypes] = useState<PartnerType[]>([]);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!company.trim()) {
      error("Enter the company name");
      return;
    }
    if (types.length === 0) {
      error("Tick at least one: shipper, agent, transporter, clearing or destination agent");
      return;
    }
    setSaving(true);
    try {
      for (const t of types) {
        await saves[t].mutateAsync({
          values: {
            company: company.trim(),
            contact: contact.trim() || null,
            email: mail.trim() || null,
            phone: tel.trim() || null,
            address: address.trim() || null,
          },
        });
      }
      qc.invalidateQueries({ queryKey: ["inbox"] });
      toast(
        `${company.trim()} added as ${types
          .map((t) => PARTNER_TYPES.find((p) => p.key === t)?.label)
          .join(" and ")}, this email now sits under Suppliers & Agents`,
      );
      onClose();
    } catch (err) {
      error(err instanceof Error ? err.message : "Could not add the record");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title="Add the sender as…" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="field">
          <label>Type (tick all that apply)</label>
          <div className="chips">
            {PARTNER_TYPES.map((p) => {
              const on = types.includes(p.key);
              return (
                <button
                  key={p.key}
                  type="button"
                  className={`chip${on ? " on" : ""}`}
                  onClick={() => setTypes(on ? types.filter((x) => x !== p.key) : [...types, p.key])}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="grid2">
          <div className="field">
            <label>Company name</label>
            <input value={company} onChange={(e) => setCompany(e.target.value)} />
          </div>
          <div className="field">
            <label>Contact person</label>
            <input value={contact} onChange={(e) => setContact(e.target.value)} />
          </div>
          <div className="field">
            <label>Email</label>
            <input value={mail} onChange={(e) => setMail(e.target.value)} />
          </div>
          <div className="field">
            <label>Phone</label>
            <input value={tel} onChange={(e) => setTel(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>Address</label>
          <textarea rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
        <span className="hint">Filled from the email, check and correct before saving. Coverage can be added on the record.</span>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={saving}>
            {saving ? "Saving…" : "Add"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

