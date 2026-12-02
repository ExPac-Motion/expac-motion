// Settings › Notifications & tasks (0281 / 0282): department defaults and
// the routing rules. Everyone on staff can see them; only an Admin changes them.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorNote, Loading } from "../components/common";
import { useToast } from "../components/Toast";
import { useMyProfile, useProfiles } from "../lib/hooks";
import {
  DEPARTMENTS,
  assignUnassignedTasks,
  audienceLabel,
  useDepartmentDefaults,
  useNotificationRules,
  useSaveDepartmentDefault,
  useSaveNotificationRule,
  type Department,
  type NotificationRule,
} from "../lib/notificationSettings";

const PRIORITIES: NotificationRule["priority"][] = ["low", "normal", "high", "urgent"];
const DOMAIN_LABEL: Record<NotificationRule["domain"], string> = {
  sales: "Sales",
  shipments: "Shipments",
  operations: "Operations",
  mail: "Mail",
};

export default function NotificationSettingsTab() {
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const isAdmin = useMyProfile().data?.role === "admin";
  const staff = (useProfiles().data ?? []).filter((p) => p.role === "admin" || p.role === "user");
  const defaultsQ = useDepartmentDefaults();
  const rulesQ = useNotificationRules();
  const saveDefault = useSaveDepartmentDefault();
  const saveRule = useSaveNotificationRule();
  const [assigning, setAssigning] = useState(false);

  if (defaultsQ.isLoading || rulesQ.isLoading) return <Loading />;
  if (defaultsQ.error || rulesQ.error) {
    return (
      <ErrorNote
        error={new Error(`Notification settings aren't available: ${(defaultsQ.error ?? rulesQ.error)?.message}. They need migrations 0281 and 0282 in Supabase.`)}
      />
    );
  }

  const byDept = new Map((defaultsQ.data ?? []).map((d) => [d.department, d]));
  // The escalation delay arrives with 0284.
  const hasEscalation = (defaultsQ.data ?? []).some((d) => d.escalate_after_days != null);
  const fail = (e: unknown) => error(e instanceof Error ? e.message : "Could not save");

  function setDefault(department: Department, key: "default_user_id" | "manager_user_id", value: string) {
    saveDefault.mutate({ department, patch: { [key]: value || null } }, { onSuccess: () => toast("Saved"), onError: fail });
  }

  async function assignNow() {
    setAssigning(true);
    try {
      const n = await assignUnassignedTasks();
      qc.invalidateQueries({ queryKey: ["ops_tasks"] });
      toast(n === 0 ? "No unassigned tasks could be given an owner" : `${n} task${n === 1 ? "" : "s"} assigned`);
    } catch (e) {
      fail(e);
    } finally {
      setAssigning(false);
    }
  }

  const person = (value: string | null, onChange: (v: string) => void, label: string) => (
    <select value={value ?? ""} disabled={!isAdmin || saveDefault.isPending} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">Not set</option>
      {staff.map((p) => (
        <option key={p.id} value={p.id}>
          {p.full_name || "Unnamed"}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <div className="panel-head">
        <div>
          <h2>Departments</h2>
          <p>
            The <b>default person</b> gets a department's work when no specific person applies (e.g. Accounts gets supplier
            invoices, Warehouse gets release requests). The <b>manager</b> receives escalations, and covers when no default
            person is set.
          </p>
        </div>
        {isAdmin && (
          <button type="button" className="btn outline" onClick={assignNow} disabled={assigning}>
            {assigning ? "Assigning…" : "Assign unassigned tasks"}
          </button>
        )}
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Department</th>
              <th>Default person</th>
              <th>Manager</th>
              {hasEscalation && <th>Escalate overdue tasks after</th>}
            </tr>
          </thead>
          <tbody>
            {DEPARTMENTS.map((d) => {
              const row = byDept.get(d.key);
              return (
                <tr key={d.key}>
                  <td>{d.label}</td>
                  <td>{person(row?.default_user_id ?? null, (v) => setDefault(d.key, "default_user_id", v), `${d.label} default person`)}</td>
                  <td>{person(row?.manager_user_id ?? null, (v) => setDefault(d.key, "manager_user_id", v), `${d.label} manager`)}</td>
                  {hasEscalation && (
                    <td>
                      <select
                        value={row?.escalate_after_days ?? 2}
                        disabled={!isAdmin || saveDefault.isPending}
                        onChange={(e) =>
                          saveDefault.mutate(
                            { department: d.key, patch: { escalate_after_days: Number(e.target.value) } },
                            { onSuccess: () => toast("Saved"), onError: fail },
                          )
                        }
                        aria-label={`${d.label} escalation delay`}
                        style={{ width: "auto" }}
                      >
                        {[1, 2, 3, 5, 10].map((n) => (
                          <option key={n} value={n}>
                            {n} working day{n === 1 ? "" : "s"}
                          </option>
                        ))}
                      </select>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="panel-head" style={{ marginTop: 28 }}>
        <div>
          <h2>Who hears about what</h2>
          <p>
            Each event notifies only the people it concerns, never the person who did it. Switch a notification off, or
            change its priority (High and Urgent are flagged in the bell).
          </p>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Notification</th>
              <th>Group</th>
              <th>Goes to</th>
              <th>If nobody</th>
              <th>Priority</th>
              <th>On</th>
            </tr>
          </thead>
          <tbody>
            {(rulesQ.data ?? []).map((r) => (
              <tr key={r.event_type}>
                <td>{r.label}</td>
                <td>{DOMAIN_LABEL[r.domain]}</td>
                <td>{audienceLabel(r.audience)}</td>
                <td>{r.fallback ? audienceLabel([r.fallback]) : "Admins"}</td>
                <td>
                  <select
                    value={r.priority}
                    disabled={!isAdmin || saveRule.isPending}
                    onChange={(e) =>
                      saveRule.mutate(
                        { event_type: r.event_type, patch: { priority: e.target.value as NotificationRule["priority"] } },
                        { onSuccess: () => toast("Saved"), onError: fail },
                      )
                    }
                    aria-label={`${r.label} priority`}
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p[0].toUpperCase() + p.slice(1)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={r.enabled}
                    disabled={!isAdmin || saveRule.isPending}
                    onChange={(e) =>
                      saveRule.mutate(
                        { event_type: r.event_type, patch: { enabled: e.target.checked } },
                        { onSuccess: () => toast(e.target.checked ? "Switched on" : "Switched off"), onError: fail },
                      )
                    }
                    aria-label={`${r.label} on`}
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
