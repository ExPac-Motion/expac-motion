// Motion Inbox rules (0299): when a new email matches, Motion acts on it
// (assign, status, label, link, archive, no reply needed, acknowledge).
import { useState } from "react";
import Modal from "../../components/Modal";
import { EmptyState, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDateTime } from "../../lib/format";
import {
  useAgents,
  useClearingAgents,
  useClients,
  useDeleteInboxRule,
  useDestinationAgents,
  useInboxRules,
  useSaveInboxRule,
  useSuppliers,
  useTransporters,
} from "../../lib/hooks";
import type { InboxRule, Mailbox } from "../../lib/types";
import { personName, useStaff } from "./shared";

const CATEGORY: Record<string, string> = { customer: "Customers", lead: "Leads", partner: "Suppliers & Agents", unknown: "Other / Unknown" };

/** One line saying what a rule does. */
function summary(r: InboxRule, staffName: (id: string) => string): string {
  const when: string[] = [];
  if (r.cond_from) when.push(`from contains ${r.cond_from}`);
  if (r.cond_subject) when.push(`subject contains ${r.cond_subject}`);
  if (r.cond_to) when.push(`sent to ${r.cond_to}`);
  if (r.cond_category) when.push(`sender is in ${CATEGORY[r.cond_category]}`);
  if (r.cond_attachments != null) when.push(r.cond_attachments ? "has attachments" : "no attachments");
  const then: string[] = [];
  if (r.act_assign) then.push(`assign to ${staffName(r.act_assign)}`);
  if (r.act_status) then.push(`mark ${r.act_status === "done" ? "Done" : "Waiting"}`);
  if (r.act_label) then.push(`label "${r.act_label}"`);
  if (r.act_link_kind && r.act_link_id) then.push(`link to a ${r.act_link_kind === "client" ? "customer" : "supplier / creditor"}`);
  if (r.act_archive) then.push("archive");
  if (r.act_no_reply) then.push("no reply needed");
  if (r.act_ack) then.push("send an acknowledgement");
  return `When ${when.join(" and ") || "(no conditions)"}: ${then.join(", ") || "(nothing)"}${r.stop_after ? ". Then stop." : ""}`;
}

export function RulesModal({ mailbox, canManage, onClose }: { mailbox: Mailbox; canManage: boolean; onClose: () => void }) {
  const q = useInboxRules(mailbox.id);
  const save = useSaveInboxRule();
  const del = useDeleteInboxRule();
  const staff = useStaff();
  const { toast, error } = useToast();
  const [editing, setEditing] = useState<Partial<InboxRule> | null>(null);
  const rules = q.data ?? [];
  const staffName = (id: string) => personName(staff.find((p) => p.id === id));

  function toggle(r: InboxRule) {
    save.mutate(
      { id: r.id, mailbox_id: r.mailbox_id, enabled: !r.enabled },
      { onSuccess: () => toast(r.enabled ? "Rule switched off" : "Rule switched on"), onError: (e) => error(e instanceof Error ? e.message : "Could not save") },
    );
  }
  function move(r: InboxRule, dir: -1 | 1) {
    const i = rules.findIndex((x) => x.id === r.id);
    const other = rules[i + dir];
    if (!other) return;
    // Swap positions (renumbered in tens so there's room).
    const a = (i + dir + 1) * 10;
    const b = (i + 1) * 10;
    save.mutate({ id: r.id, mailbox_id: r.mailbox_id, sort: a });
    save.mutate({ id: other.id, mailbox_id: other.mailbox_id, sort: b });
  }

  if (editing)
    return (
      <RuleEditor
        mailbox={mailbox}
        rule={editing}
        onCancel={() => setEditing(null)}
        onSaved={() => setEditing(null)}
      />
    );

  return (
    <Modal title={`Rules for ${mailbox.display_name || mailbox.email}`} onClose={onClose}>
      <p className="hint">
        Run in order on every new email from outside ExPac (not on mail older than 3 days). The first matching rule with
        "stop" ends the list.
      </p>
      {q.isLoading ? (
        <Loading />
      ) : rules.length === 0 ? (
        <EmptyState>No rules yet.</EmptyState>
      ) : (
        <div className="inbox-rules">
          {rules.map((r, i) => (
            <div key={r.id} className={`inbox-rule${r.enabled ? "" : " off"}`}>
              <div className="inbox-rule-top">
                <label className="inbox-check-row" title={r.enabled ? "On" : "Off"}>
                  <input type="checkbox" checked={r.enabled} disabled={!canManage || save.isPending} onChange={() => toggle(r)} />
                  <strong>{r.name}</strong>
                </label>
                {canManage && (
                  <span className="inbox-rule-tools">
                    <button type="button" className="btn ghost small" disabled={i === 0} onClick={() => move(r, -1)} aria-label="Move up">
                      ↑
                    </button>
                    <button type="button" className="btn ghost small" disabled={i === rules.length - 1} onClick={() => move(r, 1)} aria-label="Move down">
                      ↓
                    </button>
                    <button type="button" className="btn ghost small" onClick={() => setEditing(r)}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn ghost small warn"
                      onClick={() => {
                        if (!window.confirm(`Delete the rule "${r.name}"?`)) return;
                        del.mutate(r.id, { onSuccess: () => toast("Rule deleted"), onError: (e) => error(e instanceof Error ? e.message : "Could not delete") });
                      }}
                    >
                      Delete
                    </button>
                  </span>
                )}
              </div>
              <div className="muted inbox-rule-sum">{summary(r, staffName)}</div>
              <div className="muted inbox-rule-sum">
                {r.match_count ? `Matched ${r.match_count} email${r.match_count === 1 ? "" : "s"}, last ${formatDateTime(r.last_matched_at)}` : "Not matched yet"}
              </div>
            </div>
          ))}
        </div>
      )}
      {canManage ? (
        <div style={{ marginTop: 12 }}>
          <button type="button" className="btn" onClick={() => setEditing({ enabled: true, sort: (rules.length + 1) * 10 })}>
            + New rule
          </button>
        </div>
      ) : (
        <p className="hint">The mailbox owner or an admin changes the rules.</p>
      )}
    </Modal>
  );
}

function RuleEditor({
  mailbox,
  rule,
  onCancel,
  onSaved,
}: {
  mailbox: Mailbox;
  rule: Partial<InboxRule>;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const save = useSaveInboxRule();
  const staff = useStaff();
  const { toast, error } = useToast();
  const [r, setR] = useState<Partial<InboxRule>>(rule);
  const set = (p: Partial<InboxRule>) => setR((x) => ({ ...x, ...p }));
  const clients = useClients().data ?? [];
  const parties = [
    ...(useSuppliers().data ?? []).map((x) => ({ kind: "supplier", id: x.id, company: x.company, group: "Shipper" })),
    ...(useAgents().data ?? []).map((x) => ({ kind: "agent", id: x.id, company: x.company, group: "Agent" })),
    ...(useTransporters().data ?? []).map((x) => ({ kind: "transporter", id: x.id, company: x.company, group: "Transporter" })),
    ...(useClearingAgents().data ?? []).map((x) => ({ kind: "clearing_agent", id: x.id, company: x.company, group: "Clearing Agent" })),
    ...(useDestinationAgents().data ?? []).map((x) => ({ kind: "destination_agent", id: x.id, company: x.company, group: "Destination Agent" })),
  ];
  const groups = [...new Set(parties.map((p) => p.group))];
  const hasCondition = !!(r.cond_from?.trim() || r.cond_subject?.trim() || r.cond_to?.trim() || r.cond_category || r.cond_attachments != null);

  function submit() {
    if (!r.name?.trim()) return error("Give the rule a name");
    if (!hasCondition) return error("Add at least one condition");
    if (r.act_ack && (!r.ack_subject?.trim() || !r.ack_body?.trim())) return error("The acknowledgement needs a subject and a message");
    save.mutate(
      {
        ...r,
        mailbox_id: mailbox.id,
        name: r.name.trim(),
        cond_from: r.cond_from?.trim() || null,
        cond_subject: r.cond_subject?.trim() || null,
        cond_to: r.cond_to?.trim() || null,
        act_label: r.act_label?.trim() || null,
      },
      {
        onSuccess: () => {
          toast("Rule saved");
          onSaved();
        },
        onError: (e) => error(e instanceof Error ? e.message : "Could not save the rule"),
      },
    );
  }

  return (
    <Modal title={r.id ? "Edit rule" : "New rule"} onClose={onCancel}>
      <div className="inbox-rule-form">
        <label className="field">
          <span>Name</span>
          <input value={r.name ?? ""} onChange={(e) => set({ name: e.target.value })} maxLength={120} autoFocus />
        </label>

        <h3>When a new email…</h3>
        <p className="hint">Each box takes words separated by commas; any one of them is enough. Everything you fill in must match.</p>
        <label className="field">
          <span>From contains</span>
          <input value={r.cond_from ?? ""} onChange={(e) => set({ cond_from: e.target.value })} placeholder="e.g. @maersk.com, bookings" />
        </label>
        <label className="field">
          <span>Subject contains</span>
          <input value={r.cond_subject ?? ""} onChange={(e) => set({ cond_subject: e.target.value })} placeholder="e.g. quote, quotation, rfq" />
        </label>
        <label className="field">
          <span>Sent to (To or Cc) contains</span>
          <input value={r.cond_to ?? ""} onChange={(e) => set({ cond_to: e.target.value })} placeholder="e.g. accounts@" />
        </label>
        <div className="inbox-rule-row">
          <label className="field">
            <span>Sender is in</span>
            <select value={r.cond_category ?? ""} onChange={(e) => set({ cond_category: (e.target.value || null) as InboxRule["cond_category"] })}>
              <option value="">Anyone</option>
              {Object.entries(CATEGORY).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Attachments</span>
            <select
              value={r.cond_attachments == null ? "" : r.cond_attachments ? "yes" : "no"}
              onChange={(e) => set({ cond_attachments: e.target.value === "" ? null : e.target.value === "yes" })}
            >
              <option value="">Either</option>
              <option value="yes">Has attachments</option>
              <option value="no">No attachments</option>
            </select>
          </label>
        </div>

        <h3>Then</h3>
        <div className="inbox-rule-row">
          <label className="field">
            <span>Assign to</span>
            <select value={r.act_assign ?? ""} onChange={(e) => set({ act_assign: e.target.value || null })}>
              <option value="">Nobody</option>
              {staff.map((p) => (
                <option key={p.id} value={p.id}>
                  {personName(p)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Status</span>
            <select value={r.act_status ?? ""} onChange={(e) => set({ act_status: (e.target.value || null) as InboxRule["act_status"] })}>
              <option value="">Leave as Open</option>
              <option value="waiting">Waiting</option>
              <option value="done">Done</option>
            </select>
          </label>
          <label className="field">
            <span>Label</span>
            <input value={r.act_label ?? ""} onChange={(e) => set({ act_label: e.target.value })} maxLength={40} placeholder="e.g. Quote request" />
          </label>
        </div>
        <label className="field">
          <span>Link to</span>
          <select
            value={r.act_link_kind && r.act_link_id ? `${r.act_link_kind}:${r.act_link_id}` : ""}
            onChange={(e) => {
              const [k, id] = e.target.value ? e.target.value.split(":") : [null, null];
              set({ act_link_kind: (k || null) as InboxRule["act_link_kind"], act_link_id: id || null });
            }}
          >
            <option value="">Nothing (Motion links it itself)</option>
            <optgroup label="Customers">
              {[...clients]
                .sort((a, b) => (a.company ?? "").localeCompare(b.company ?? ""))
                .map((c) => (
                  <option key={c.id} value={`client:${c.id}`}>
                    {c.company}
                  </option>
                ))}
            </optgroup>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {parties
                  .filter((p) => p.group === g)
                  .sort((a, b) => (a.company ?? "").localeCompare(b.company ?? ""))
                  .map((p) => (
                    <option key={p.id} value={`${p.kind}:${p.id}`}>
                      {p.company}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="inbox-check-row">
          <input type="checkbox" checked={!!r.act_archive} onChange={(e) => set({ act_archive: e.target.checked })} /> Archive it (out of the Inbox)
        </label>
        <label className="inbox-check-row">
          <input type="checkbox" checked={!!r.act_no_reply} onChange={(e) => set({ act_no_reply: e.target.checked })} /> No reply needed (off Needs reply)
        </label>
        <label className="inbox-check-row">
          <input type="checkbox" checked={!!r.act_ack} onChange={(e) => set({ act_ack: e.target.checked })} /> Send an automatic acknowledgement
        </label>
        {r.act_ack && (
          <div className="inbox-rule-ack">
            <label className="field">
              <span>Acknowledgement subject</span>
              <input value={r.ack_subject ?? ""} onChange={(e) => set({ ack_subject: e.target.value })} placeholder="Your request is being processed" />
            </label>
            <label className="field">
              <span>Message (a blank line starts a new paragraph)</span>
              <textarea rows={7} value={r.ack_body ?? ""} onChange={(e) => set({ ack_body: e.target.value })} />
            </label>
            <p className="hint">
              Sent from this mailbox as a reply, marked as automatic. Never to suppliers, ExPac addresses, bulk mail or
              auto-replies, once per conversation and once per sender a day. The email still shows as needing a reply.
            </p>
          </div>
        )}
        <label className="inbox-check-row">
          <input type="checkbox" checked={!!r.stop_after} onChange={(e) => set({ stop_after: e.target.checked })} /> Stop here (no later rules for this email)
        </label>
        <div className="inbox-rule-actions">
          <button type="button" className="btn outline" onClick={onCancel}>
            Back
          </button>
          <button type="button" className="btn" disabled={save.isPending} onClick={submit}>
            {save.isPending ? "Saving…" : "Save rule"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
