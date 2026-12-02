// Control Tower › Notifications › My settings (0283): how each person hears
// about their notifications. The bell always shows everything.
import { useEffect, useState } from "react";
import Modal from "../../components/Modal";
import { ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import type { NotificationDomain } from "../../lib/notifications";
import {
  DEFAULT_PREFS,
  desktopSupported,
  useMyNotificationPrefs,
  useSaveNotificationPrefs,
  type NotificationPrefs,
  type PriorityLevel,
} from "../../lib/notificationFeed";

const LEVELS: { value: PriorityLevel; label: string }[] = [
  { value: "urgent", label: "Urgent only" },
  { value: "high", label: "High and Urgent" },
  { value: "normal", label: "Normal, High and Urgent" },
  { value: "low", label: "Everything" },
  { value: "off", label: "Never" },
];
const GROUPS: { key: NotificationDomain; label: string }[] = [
  { key: "sales", label: "Sales (leads, quotations)" },
  { key: "shipments", label: "Shipments (owner, suppliers, documents)" },
  { key: "operations", label: "Operations (tasks, customer requests, invoices)" },
  { key: "mail", label: "Mail (replies, portal messages)" },
];
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

export default function NotificationPrefsModal({ onClose }: { onClose: () => void }) {
  const { toast, error } = useToast();
  const prefsQ = useMyNotificationPrefs();
  const save = useSaveNotificationPrefs();
  const [p, setP] = useState<NotificationPrefs>(DEFAULT_PREFS);
  const [perm, setPerm] = useState(() => (desktopSupported() ? Notification.permission : "denied"));

  useEffect(() => {
    if (prefsQ.data) setP(prefsQ.data);
  }, [prefsQ.data]);

  const set = <K extends keyof NotificationPrefs>(k: K, v: NotificationPrefs[K]) => setP((x) => ({ ...x, [k]: v }));
  const toggle = (k: "email_off_domains" | "desktop_off_domains", d: NotificationDomain, on: boolean) =>
    set(k, on ? p[k].filter((x) => x !== d) : [...p[k], d]);

  async function allowDesktop() {
    if (!desktopSupported()) return;
    const r = await Notification.requestPermission();
    setPerm(r);
    if (r !== "granted") error("Your browser blocked notifications for Motion. Allow them in the browser's site settings.");
  }

  function submit() {
    save.mutate(p, {
      onSuccess: () => {
        toast("Notification settings saved");
        onClose();
      },
      onError: (e) => error(e instanceof Error ? e.message : "Could not save"),
    });
  }

  const hourSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} style={{ width: "auto" }}>
      {(HOURS.includes(value) ? HOURS : [value, ...HOURS]).map((h) => (
        <option key={h} value={h}>
          {h}
        </option>
      ))}
    </select>
  );

  return (
    <Modal
      title="My notification settings"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" onClick={submit} disabled={save.isPending || prefsQ.data === null}>
            Save
          </button>
        </>
      }
    >
      {prefsQ.isLoading ? (
        <Loading />
      ) : prefsQ.data === null ? (
        <ErrorNote error={new Error("Personal settings need migration 0283 in Supabase.")} />
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          <p className="muted small" style={{ marginTop: 0 }}>
            The bell always shows all your notifications. Choose what else reaches you.
          </p>

          <div className="grid2">
            <div className="field">
              <label>Email me straight away for</label>
              <select value={p.email_priority} onChange={(e) => set("email_priority", e.target.value as PriorityLevel)}>
                {LEVELS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Desktop alerts (while Motion is open) for</label>
              <select value={p.desktop_priority} onChange={(e) => set("desktop_priority", e.target.value as PriorityLevel)}>
                {LEVELS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
              {p.desktop_priority !== "off" && perm !== "granted" && (
                <span className="hint">
                  {desktopSupported() ? (
                    <>
                      This browser hasn't allowed alerts yet.{" "}
                      <button type="button" className="link-btn" onClick={allowDesktop}>
                        Allow desktop alerts
                      </button>
                    </>
                  ) : (
                    "This browser can't show desktop alerts."
                  )}
                </span>
              )}
            </div>
          </div>

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Email</th>
                  <th>Desktop</th>
                </tr>
              </thead>
              <tbody>
                {GROUPS.map((g) => (
                  <tr key={g.key}>
                    <td>{g.label}</td>
                    <td>
                      <input
                        type="checkbox"
                        checked={!p.email_off_domains.includes(g.key)}
                        onChange={(e) => toggle("email_off_domains", g.key, e.target.checked)}
                        aria-label={`Email for ${g.label}`}
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={!p.desktop_off_domains.includes(g.key)}
                        onChange={(e) => toggle("desktop_off_domains", g.key, e.target.checked)}
                        aria-label={`Desktop alerts for ${g.label}`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="field">
            <label>Quiet hours (no emails, except Urgent)</label>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              From {hourSelect(p.quiet_start, (v) => set("quiet_start", v), "Quiet hours from")} to{" "}
              {hourSelect(p.quiet_end, (v) => set("quiet_end", v), "Quiet hours to")}
            </div>
          </div>

          <label className="check">
            <input type="checkbox" checked={p.digest} onChange={(e) => set("digest", e.target.checked)} />
            Daily digest at 07:00 on weekdays: your tasks for the day and what you missed
          </label>
        </div>
      )}
    </Modal>
  );
}
