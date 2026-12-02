import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import {
  useFollowUpLog,
  useJobs,
  useLeads,
  useMailCampaigns,
  useMessagesForJobs,
  useNotificationState,
  useOpsTasks,
  useQuotes,
  useSaveOpsTask,
  useSetNotificationState,
  useSetNotificationStates,
  useShipmentDocumentsForJobs,
} from "../../lib/hooks";
import {
  buildNotifications,
  type NotificationDomain,
  type NotificationItem,
} from "../../lib/notifications";
import { timeAgo } from "../../lib/format";
import TaskEditModal from "./TaskEditModal";
import type { OpsTaskPatch } from "../../lib/types";

const DOMAINS: NotificationDomain[] = ["sales", "shipments", "operations", "mail"];
const DOMAIN_LABEL: Record<NotificationDomain, string> = {
  sales: "Sales",
  shipments: "Shipments",
  operations: "Operations",
  mail: "Mail",
};

const DOMAIN_ICON: Record<NotificationDomain, ReactNode> = {
  sales: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M3 3v18h18" />
      <path d="M7 14l4-4 4 4 5-6" />
    </svg>
  ),
  shipments: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M3 7h13v10H3zM16 10h4l1 3v4h-5" />
      <circle cx="7" cy="18" r="2" />
      <circle cx="18" cy="18" r="2" />
    </svg>
  ),
  operations: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M9 11l3 3L22 4" />
      <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
    </svg>
  ),
  mail: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="M22 6l-10 7L2 6" />
    </svg>
  ),
};

type Filter = "all" | "unread";
type View = "list" | "board";

export default function NotificationsTab() {
  const navigate = useNavigate();
  const { toast, error } = useToast();
  const saveTask = useSaveOpsTask();
  const setStates = useSetNotificationStates();
  const leadsQ = useLeads();
  const quotesQ = useQuotes();
  const jobsQ = useJobs();
  const tasksQ = useOpsTasks();
  const campaignsQ = useMailCampaigns();
  const followUpQ = useFollowUpLog();
  const stateQ = useNotificationState();
  const setState = useSetNotificationState();

  const jobs = useMemo(() => jobsQ.data ?? [], [jobsQ.data]);
  const jobIds = useMemo(() => jobs.map((j) => j.id), [jobs]);
  const messagesQ = useMessagesForJobs(jobIds);
  const documentsQ = useShipmentDocumentsForJobs(jobIds);

  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<View>("board");
  const [showArchived, setShowArchived] = useState(false);
  const [taskDefaults, setTaskDefaults] = useState<Partial<OpsTaskPatch> | null>(
    null,
  );
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Snapshot "now" once per mount, keeps the feed calc pure across re-renders.
  const [now] = useState(() => Date.now());

  const isLoading =
    leadsQ.isLoading ||
    quotesQ.isLoading ||
    jobsQ.isLoading ||
    tasksQ.isLoading ||
    campaignsQ.isLoading ||
    followUpQ.isLoading ||
    stateQ.isLoading;

  const stateByKey = useMemo(() => {
    const m = new Map<string, { read_at: string | null; archived_at: string | null }>();
    for (const s of stateQ.data ?? []) m.set(s.notification_key, s);
    return m;
  }, [stateQ.data]);

  const items = useMemo(() => {
    return buildNotifications(now, {
      leads: leadsQ.data ?? [],
      quotes: quotesQ.data ?? [],
      jobs,
      tasks: tasksQ.data ?? [],
      campaigns: campaignsQ.data ?? [],
      followUps: followUpQ.data ?? [],
      messages: messagesQ.data ?? [],
      documents: documentsQ.data ?? [],
    });
  }, [
    now,
    leadsQ.data,
    quotesQ.data,
    jobs,
    tasksQ.data,
    campaignsQ.data,
    followUpQ.data,
    messagesQ.data,
    documentsQ.data,
  ]);

  const visible = items.filter((n) => {
    const s = stateByKey.get(n.key);
    if (!showArchived && s?.archived_at) return false;
    if (filter === "unread" && s?.read_at) return false;
    return true;
  });

  function markRead(n: NotificationItem, read: boolean) {
    setState.mutate({ key: n.key, patch: { read_at: read ? new Date().toISOString() : null } });
  }
  function archive(n: NotificationItem) {
    setState.mutate({ key: n.key, patch: { archived_at: new Date().toISOString() } });
  }
  function unarchive(n: NotificationItem) {
    setState.mutate({ key: n.key, patch: { archived_at: null } });
  }
  function createTask(n: NotificationItem) {
    setTaskDefaults({
      title: n.text,
      job_id: n.jobId ?? null,
      quote_id: n.quoteId ?? null,
      client_id: n.clientId ?? null,
      source_notification_key: n.key,
    });
    markRead(n, true);
  }

  function toggleSelect(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function toggleSelectAll() {
    setSelected((prev) =>
      prev.size === visible.length && visible.length > 0
        ? new Set()
        : new Set(visible.map((n) => n.key)),
    );
  }
  /** Tick / untick a whole board column. */
  function toggleSelectMany(keys: string[]) {
    setSelected((prev) => {
      const next = new Set(prev);
      const all = keys.length > 0 && keys.every((k) => next.has(k));
      for (const k of keys) {
        if (all) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }
  function bulk(patch: { read_at?: string | null; archived_at?: string | null }, done: string) {
    const keys = [...selected];
    setStates.mutate(
      { keys, patch },
      {
        onSuccess: () => toast(`${keys.length} notification${keys.length === 1 ? "" : "s"} ${done}`),
        onError: (e) => error(e instanceof Error ? e.message : "Could not update"),
      },
    );
    setSelected(new Set());
  }
  function bulkMarkRead(read: boolean) {
    bulk({ read_at: read ? new Date().toISOString() : null }, read ? "marked read" : "marked unread");
  }
  function bulkArchive() {
    bulk({ archived_at: new Date().toISOString(), read_at: new Date().toISOString() }, "archived");
  }
  function bulkUnarchive() {
    bulk({ archived_at: null }, "unarchived");
  }
  async function bulkCreateTasks() {
    const chosen = items.filter((n) => selected.has(n.key));
    for (const n of chosen) {
      await saveTask.mutateAsync({
        values: {
          title: n.text,
          job_id: n.jobId ?? null,
          quote_id: n.quoteId ?? null,
          client_id: n.clientId ?? null,
          source_notification_key: n.key,
        },
      });
      setState.mutate({ key: n.key, patch: { read_at: new Date().toISOString() } });
    }
    toast(`Created ${chosen.length} task${chosen.length === 1 ? "" : "s"}`);
    setSelected(new Set());
  }
  function open(n: NotificationItem) {
    markRead(n, true);
    navigate(n.to, n.navState ? { state: n.navState } : undefined);
  }

  if (isLoading) return <Loading />;

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <h2>Notifications</h2>
          <p>Everything across quotations, shipments, customers and mail.</p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <div className="chips">
            {(["list", "board"] as View[]).map((v) => (
              <button
                key={v}
                className={`chip${view === v ? " on" : ""}`}
                onClick={() => setView(v)}
              >
                {v === "list" ? "List" : "Board"}
              </button>
            ))}
          </div>
          <button
            className={`btn btn-sm${filter === "all" ? "" : " outline"}`}
            onClick={() => setFilter("all")}
          >
            All
          </button>
          <button
            className={`btn btn-sm${filter === "unread" ? "" : " outline"}`}
            onClick={() => setFilter("unread")}
          >
            Unread
          </button>
          <button
            className={`btn btn-sm${showArchived ? "" : " outline"}`}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? "Hide archived" : "Show archived"}
          </button>
        </div>
      </div>

      {visible.length > 0 && (
        <div className="notif-tab-bulkbar">
          <input
            type="checkbox"
            checked={selected.size > 0 && selected.size === visible.length}
            ref={(el) => {
              if (el) {
                el.indeterminate =
                  selected.size > 0 && selected.size < visible.length;
              }
            }}
            onChange={toggleSelectAll}
            aria-label="Select all"
          />
          {selected.size > 0 ? (
            <>
              <span className="muted small">{selected.size} selected</span>
              <button className="btn ghost btn-sm" onClick={() => bulkMarkRead(true)} disabled={setStates.isPending}>
                Mark read
              </button>
              <button className="btn ghost btn-sm" onClick={() => bulkMarkRead(false)} disabled={setStates.isPending}>
                Mark unread
              </button>
              <button className="btn ghost btn-sm" onClick={bulkArchive} disabled={setStates.isPending}>
                Archive
              </button>
              {showArchived && (
                <button className="btn ghost btn-sm" onClick={bulkUnarchive} disabled={setStates.isPending}>
                  Unarchive
                </button>
              )}
              <button className="btn ghost btn-sm" onClick={bulkCreateTasks}>
                Create tasks
              </button>
              <button className="btn ghost btn-sm" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </>
          ) : (
            <span className="muted small">Select all {visible.length}, or tick notifications to mark read or archive them together</span>
          )}
        </div>
      )}

      {visible.length === 0 ? (
        <p className="muted">Nothing here.</p>
      ) : view === "list" ? (
        <>
          <div className="notif-tab-list">
          {visible.map((n) => {
            const s = stateByKey.get(n.key);
            const unread = !s?.read_at;
            const archived = !!s?.archived_at;
            return (
              <div key={n.key} className={`notif-tab-row${unread ? " unread" : ""}`}>
                <input
                  type="checkbox"
                  checked={selected.has(n.key)}
                  onChange={() => toggleSelect(n.key)}
                  aria-label="Select notification"
                />
                <span className={`notif-ico ${n.domain}`}>{DOMAIN_ICON[n.domain]}</span>
                <button className="notif-tab-text" onClick={() => open(n)}>
                  {n.text}
                </button>
                <span className="notif-tab-when">{timeAgo(n.when)}</span>
                <div className="notif-tab-actions">
                  <button
                    className="btn ghost btn-sm"
                    onClick={() => markRead(n, unread ? true : false)}
                  >
                    {unread ? "Mark read" : "Mark unread"}
                  </button>
                  <button className="btn ghost btn-sm" onClick={() => createTask(n)}>
                    Create task
                  </button>
                  {archived ? (
                    <button className="btn ghost btn-sm" onClick={() => unarchive(n)}>
                      Unarchive
                    </button>
                  ) : (
                    <button className="btn ghost btn-sm" onClick={() => archive(n)}>
                      Archive
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          </div>
        </>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${DOMAINS.length}, minmax(240px, 1fr))`,
            gap: 14,
            overflowX: "auto",
          }}
        >
          {DOMAINS.map((domain) => {
            const colItems = visible.filter((n) => n.domain === domain);
            return (
              <div key={domain} className="panel" style={{ margin: 0 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 10,
                  }}
                >
                  <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      disabled={colItems.length === 0}
                      checked={colItems.length > 0 && colItems.every((n) => selected.has(n.key))}
                      onChange={() => toggleSelectMany(colItems.map((n) => n.key))}
                      aria-label={`Select all ${DOMAIN_LABEL[domain]}`}
                    />
                    <strong style={{ fontSize: "0.85rem" }}>
                      {DOMAIN_LABEL[domain]}
                    </strong>
                  </label>
                  <span className="muted small">{colItems.length}</span>
                </div>
                <div className="stack-sm">
                  {colItems.length === 0 ? (
                    <p className="muted small">Nothing here.</p>
                  ) : (
                    colItems.map((n) => {
                      const s = stateByKey.get(n.key);
                      const unread = !s?.read_at;
                      const archived = !!s?.archived_at;
                      return (
                        <div key={n.key} className={`task-card${selected.has(n.key) ? " selected" : ""}`}>
                          <div className="task-card-top">
                            <input
                              type="checkbox"
                              checked={selected.has(n.key)}
                              onChange={() => toggleSelect(n.key)}
                              aria-label="Select notification"
                              style={{ marginTop: 3 }}
                            />
                            <span className={`notif-ico ${n.domain}`}>
                              {DOMAIN_ICON[n.domain]}
                            </span>
                            <button
                              className="task-title"
                              onClick={() => open(n)}
                            >
                              {n.text}
                            </button>
                          </div>
                          <div className="task-card-foot">
                            <span className="due-badge">{timeAgo(n.when)}</span>
                            {unread && <span className="chip sm on">Unread</span>}
                            <button
                              className="btn ghost btn-sm"
                              onClick={() => markRead(n, unread ? true : false)}
                            >
                              {unread ? "Mark read" : "Mark unread"}
                            </button>
                            <button
                              className="btn ghost btn-sm"
                              onClick={() => createTask(n)}
                            >
                              Create task
                            </button>
                            {archived ? (
                              <button
                                className="btn ghost btn-sm"
                                onClick={() => unarchive(n)}
                              >
                                Unarchive
                              </button>
                            ) : (
                              <button
                                className="btn ghost btn-sm"
                                onClick={() => archive(n)}
                              >
                                Archive
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {taskDefaults && (
        <TaskEditModal
          task={null}
          defaults={taskDefaults}
          onClose={() => setTaskDefaults(null)}
        />
      )}
    </div>
  );
}
