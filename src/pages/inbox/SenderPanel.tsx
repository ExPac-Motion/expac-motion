// Motion Inbox: the reader's side panel (sender, linked shipment, next steps).
import { useState, type FormEvent, type ReactNode } from "react";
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
  useLinkInbox,
  useClients,
  useSuppliers,
  useAgents,
  useTransporters,
  useClearingAgents,
  useDestinationAgents,
  useInboxAcks,
  useUpdateInboxMessage,
} from "../../lib/hooks";
import { formatDate, formatDateTime } from "../../lib/format";
import type { InboxLinkKind, InboxMessage, InboxSupplierKind, Job } from "../../lib/types";
import { isShipmentComplete } from "../../lib/types";
import { useQueryClient } from "@tanstack/react-query";
import { ExtractCards } from "./ExtractCards";
import { AI_CATEGORY_LABEL, CATEGORY_LABEL, RECORD_ROUTE, cat, jobLabel } from "./shared";

/** Beside the email: who the sender is in Motion, the shipment it's on,
 *  their open shipments and quotes, and what to do next. */
export function SenderPanel({
  msg,
  jobs,
  text,
  needs,
  replied,
  onTask,
  onAddAs,
}: {
  msg: InboxMessage;
  jobs: Job[];
  /** The email's text (for Motion AI). */
  text: string;
  needs: boolean;
  replied: boolean;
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
  // Links beyond the shipment (0296).
  const link = useLinkInbox();
  const clients = [...(useClients().data ?? [])].sort((a, b) => (a.company ?? "").localeCompare(b.company ?? ""));
  const quotes = [...(quotesQ.data ?? [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const linkedQuote = msg.quote_id ? quotes.find((q) => q.id === msg.quote_id) : undefined;
  const sup = useSuppliers().data ?? [];
  const agt = useAgents().data ?? [];
  const trn = useTransporters().data ?? [];
  const clr = useClearingAgents().data ?? [];
  const dst = useDestinationAgents().data ?? [];
  const suppliers: { kind: InboxSupplierKind; id: string; company: string }[] = [
    ...sup.map((r) => ({ kind: "supplier" as const, id: r.id, company: r.company })),
    ...agt.map((r) => ({ kind: "agent" as const, id: r.id, company: r.company })),
    ...trn.map((r) => ({ kind: "transporter" as const, id: r.id, company: r.company })),
    ...clr.map((r) => ({ kind: "clearing_agent" as const, id: r.id, company: r.company })),
    ...dst.map((r) => ({ kind: "destination_agent" as const, id: r.id, company: r.company })),
  ].sort((a, b) => (a.company ?? "").localeCompare(b.company ?? ""));
  // Labels (0299) and a rule's automatic acknowledgement.
  const updateMsg = useUpdateInboxMessage();
  const [newLabel, setNewLabel] = useState("");
  const labels = msg.labels ?? [];
  const labelsOn = "labels" in msg;
  const ack = (useInboxAcks().data ?? []).find((a) => a.message_id === msg.id);
  function setLabels(next: string[], done: string) {
    updateMsg.mutate(
      { id: msg.id, patch: { labels: next } },
      { onSuccess: () => toast(done), onError: (e) => error(e instanceof Error ? e.message : "Could not save the label") },
    );
  }
  /** Link (or unlink, with an empty id) the whole conversation. */
  function linkTo(kind: InboxLinkKind, id: string, name: string | undefined) {
    link.mutate(
      { messageId: msg.id, kind, id: id || null },
      {
        onSuccess: () => toast(id ? `Conversation linked${name ? ` to ${name}` : ""}` : "Link removed from the conversation"),
        onError: (e) => error(e instanceof Error ? e.message : "Could not link"),
      },
    );
  }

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
        <h4>Linked to</h4>
        <p className="hint inbox-link-hint">For the whole conversation. Motion links these itself; change any by hand.</p>
        <LinkRow label="Shipment" by={msg.job_linked_by} value={msg.job_id ?? ""} onPick={(v) => linkTo("job", v, jobs.find((j) => j.id === v)?.reference)}>
          <option value="">Not linked</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>
              {jobLabel(j)}
            </option>
          ))}
        </LinkRow>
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
        <LinkRow label="Quotation" by={msg.quote_linked_by} value={msg.quote_id ?? ""} onPick={(v) => linkTo("quote", v, quotes.find((q) => q.id === v)?.reference)}>
          <option value="">Not linked</option>
          {quotes.map((q) => (
            <option key={q.id} value={q.id}>
              {q.reference}
              {q.client?.company || q.lead?.company ? ` · ${q.client?.company || q.lead?.company}` : ""}
              {` · ${QUOTE_STATUS_LABEL[q.status] ?? q.status}`}
            </option>
          ))}
        </LinkRow>
        {linkedQuote && (
          <div className="inbox-side-card quote">
            <div className="inbox-side-card-top">
              <strong>{linkedQuote.reference}</strong>
              <span className="inbox-chip quote">{QUOTE_STATUS_LABEL[linkedQuote.status] ?? linkedQuote.status}</span>
            </div>
            {(linkedQuote.client?.company || linkedQuote.lead?.company) && <div>{linkedQuote.client?.company || linkedQuote.lead?.company}</div>}
            {(linkedQuote.origin || linkedQuote.destination) && (
              <div className="muted">
                {linkedQuote.mode ? `${linkedQuote.mode} · ` : ""}
                {linkedQuote.origin || "?"} → {linkedQuote.destination || "?"}
              </div>
            )}
            <button type="button" className="link-btn" onClick={() => navigate(`/quotes/${linkedQuote.id}/view`)}>
              Open quotation ›
            </button>
          </div>
        )}
        <LinkRow label="Customer" by={msg.client_linked_by} value={msg.client_id ?? ""} onPick={(v) => linkTo("client", v, clients.find((x) => x.id === v)?.company)}>
          <option value="">Not linked</option>
          {clients.map((x) => (
            <option key={x.id} value={x.id}>
              {x.company}
            </option>
          ))}
        </LinkRow>
        {msg.client_id && (
          <button type="button" className="link-btn inbox-link-open" onClick={() => navigate(`/clients/${msg.client_id}?tab=mail`)}>
            Open customer ›
          </button>
        )}
        <LinkRow
          label="Supplier / Creditor"
          by={msg.supplier_linked_by}
          value={msg.supplier_id && msg.supplier_kind ? `${msg.supplier_kind}:${msg.supplier_id}` : ""}
          onPick={(v) => {
            if (!v) return linkTo((msg.supplier_kind ?? "supplier") as InboxSupplierKind, "", undefined);
            const [k, id] = v.split(":");
            linkTo(k as InboxSupplierKind, id, suppliers.find((s) => s.kind === k && s.id === id)?.company);
          }}
        >
          <option value="">Not linked</option>
          {PARTNER_TYPES.map((p) => {
            const rows = suppliers.filter((s) => s.kind === p.key);
            return rows.length ? (
              <optgroup key={p.key} label={p.label}>
                {rows.map((s) => (
                  <option key={s.id} value={`${s.kind}:${s.id}`}>
                    {s.company}
                  </option>
                ))}
              </optgroup>
            ) : null;
          })}
        </LinkRow>
        {msg.supplier_id && msg.supplier_kind && (
          <button type="button" className="link-btn inbox-link-open" onClick={() => navigate(`${RECORD_ROUTE[msg.supplier_kind as string]}/${msg.supplier_id}?tab=mail`)}>
            Open supplier / creditor ›
          </button>
        )}
      </section>

      {msg.ai_summary && (
        <section className="inbox-side-ai">
          <h4>✦ Motion AI</h4>
          <div className="inbox-side-tags">
            {msg.ai_priority === "high" && <span className="inbox-chip ai-high">High priority</span>}
            {msg.ai_category && <span className={`inbox-chip ai ai-${msg.ai_category}`}>{AI_CATEGORY_LABEL[msg.ai_category]}</span>}
            {msg.ai_needs_reply === false && <span className="inbox-chip">No reply needed</span>}
          </div>
          <p>{msg.ai_summary}</p>
          {msg.ai_ask && (
            <p>
              <b>Asks:</b> {msg.ai_ask}
            </p>
          )}
        </section>
      )}
      <ExtractCards msg={msg} />
      {labelsOn && (
        <section>
          <h4>Labels</h4>
          <div className="inbox-side-tags">
            {labels.map((l) => (
              <span key={l} className="inbox-chip label">
                {l}
                <button
                  type="button"
                  className="inbox-chip-x"
                  aria-label={`Remove the label ${l}`}
                  onClick={() => setLabels(labels.filter((x) => x !== l), `Label "${l}" removed`)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <form
            className="inbox-label-add"
            onSubmit={(e) => {
              e.preventDefault();
              const v = newLabel.trim().slice(0, 40);
              if (!v || labels.some((x) => x.toLowerCase() === v.toLowerCase())) return;
              setLabels([...labels, v], `Labelled "${v}"`);
              setNewLabel("");
            }}
          >
            <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="Add a label" maxLength={40} />
            <button type="submit" className="btn ghost small" disabled={!newLabel.trim()}>
              Add
            </button>
          </form>
        </section>
      )}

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
                    onClick={() => linkTo("job", j.id, j.reference)}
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
          {ack && (
            <p className="muted inbox-side-status">
              {ack.status === "sent"
                ? `Acknowledged automatically ${formatDateTime(ack.sent_at ?? ack.created_at)}`
                : ack.status === "failed"
                  ? `Automatic acknowledgement not sent: ${ack.error ?? "unknown problem"}`
                  : "Automatic acknowledgement on its way"}
            </p>
          )}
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

/** One "Linked to" row: the record, and whether Motion found it or a person set it. */
function LinkRow({
  label,
  by,
  value,
  onPick,
  children,
}: {
  label: string;
  by: "auto" | "manual" | null | undefined;
  value: string;
  onPick: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="inbox-link-row">
      <span className="inbox-link-label">
        {label}
        {value && by && <span className="muted"> · {by === "auto" ? "found by Motion" : "set by hand"}</span>}
      </span>
      <select className="inbox-job" value={value} onChange={(e) => onPick(e.target.value)} title={`${label} this conversation belongs to`}>
        {children}
      </select>
    </label>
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

