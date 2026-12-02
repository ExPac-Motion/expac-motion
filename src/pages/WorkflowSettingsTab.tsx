// Settings › Workflows (0286): which events email customers / suppliers,
// and how (off, draft for approval in the Outbox, or automatic). Staff can
// see them; only an Admin changes them.
import { useState } from "react";
import { ErrorNote, Loading } from "../components/common";
import { useToast } from "../components/Toast";
import { useMyProfile } from "../lib/hooks";
import {
  WORKFLOW_MODES,
  triggerLabel,
  useMailWorkflows,
  useSaveMailWorkflow,
  type MailWorkflow,
  type WorkflowMode,
} from "../lib/outbox";

const AUDIENCE: Record<MailWorkflow["audience"], string> = {
  customer: "Customer",
  supplier: "Any supplier on the shipment",
  agent: "Agent",
  transporter: "Transporter",
  clearing_agent: "Clearing agent",
  destination_agent: "Destination agent",
};
const DELAYS = [0, 5, 10, 30, 60];

export default function WorkflowSettingsTab() {
  const { toast, error } = useToast();
  const isAdmin = useMyProfile().data?.role === "admin";
  const q = useMailWorkflows();
  const save = useSaveMailWorkflow();
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  if (q.isLoading) return <Loading />;
  if (q.data === null) return <ErrorNote error={new Error("Workflows need migration 0286 in Supabase.")} />;
  if (q.error) return <ErrorNote error={q.error} />;

  const fail = (e: unknown) => error(e instanceof Error ? e.message : "Could not save");
  const patch = (key: string, p: Parameters<typeof save.mutate>[0]["patch"]) =>
    save.mutate({ key, patch: p }, { onSuccess: () => toast("Saved"), onError: fail });

  return (
    <>
      <div className="panel-head">
        <div>
          <h2>Workflows</h2>
          <p>
            When something happens on a shipment or quotation, Motion prepares the email. <b>Draft</b> puts it in Control
            Tower › Outbox for someone to check and send; <b>Send automatically</b> sends it after the delay unless someone cancels it in the Outbox; <b>Off</b> sends nothing. It uses the Shipment / Quotation Comms
            template with the message below at the top, and is sent in the shipment owner's name.
          </p>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Email</th>
              <th>To</th>
              <th>When</th>
              <th>Mode</th>
              <th>Freight modes</th>
              <th>Opening message</th>
            </tr>
          </thead>
          <tbody>
            {(q.data ?? []).map((w) => (
              <tr key={w.key}>
                <td>
                  <b>{w.label}</b>
                </td>
                <td>{AUDIENCE[w.audience]}</td>
                <td>{triggerLabel(w)}</td>
                <td>
                  <select
                    value={w.mode}
                    disabled={!isAdmin || save.isPending}
                    onChange={(e) => patch(w.key, { mode: e.target.value as WorkflowMode })}
                    aria-label={`${w.label} mode`}
                    style={{ width: "auto" }}
                  >
                    <option value="off">Off</option>
                    <option value="draft">Draft for approval</option>
                    <option value="auto" disabled={w.template === "quote" || w.template === "invoice"}>
                      {w.template === "quote" || w.template === "invoice" ? "Send automatically (not with a PDF)" : "Send automatically"}
                    </option>
                  </select>
                  {w.mode === "auto" && (
                    <select
                      value={w.delay_minutes}
                      disabled={!isAdmin || save.isPending}
                      onChange={(e) => patch(w.key, { delay_minutes: Number(e.target.value) })}
                      aria-label={`${w.label} delay`}
                      style={{ width: "auto", marginLeft: 6 }}
                    >
                      {DELAYS.map((d) => (
                        <option key={d} value={d}>
                          after {d} min
                        </option>
                      ))}
                    </select>
                  )}
                </td>
                <td>
                  {w.template === "quote" || w.template === "invoice" || w.template === "ack" || w.event_type === "supplier.rfq_reminder" ? (
                    <span className="muted">All</span>
                  ) : (
                    <div className="chips">
                      {WORKFLOW_MODES.map((m) => {
                        const on = w.modes.length === 0 || w.modes.includes(m.value);
                        return (
                          <button
                            key={m.value}
                            type="button"
                            className={`chip sm${on ? " on" : ""}`}
                            disabled={!isAdmin || save.isPending}
                            onClick={() => {
                              const current = w.modes.length === 0 ? WORKFLOW_MODES.map((x) => x.value) : w.modes;
                              const next = on ? current.filter((x) => x !== m.value) : [...current, m.value];
                              patch(w.key, { modes: next.length === WORKFLOW_MODES.length ? [] : next });
                            }}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </td>
                <td style={{ minWidth: 280 }}>
                  <textarea
                    rows={2}
                    value={drafts[w.key] ?? w.message}
                    disabled={!isAdmin}
                    onChange={(e) => setDrafts((d) => ({ ...d, [w.key]: e.target.value }))}
                    onBlur={() => {
                      const v = drafts[w.key];
                      if (v !== undefined && v !== w.message) patch(w.key, { message: v });
                    }}
                    aria-label={`${w.label} opening message`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!isAdmin && <p className="muted small">Only an Admin can change these.</p>}
    </>
  );
}
