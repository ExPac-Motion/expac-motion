import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { useSaveOpsTask } from "../../lib/hooks";
import type { NotificationDomain } from "../../lib/notifications";
import { useNotificationFeed, type FeedItem } from "../../lib/notificationFeed";
import { timeAgo } from "../../lib/format";
import TaskEditModal from "./TaskEditModal";
import NotificationPrefsModal from "./NotificationPrefsModal";
import type { OpsTaskPatch } from "../../lib/types";

const DOMAINS: NotificationDomain[] = ["sales", "shipments", "operations", "mail"];
const DOMAIN_LABEL: Record<NotificationDomain, string> = {
  sales: "Sales",
  shipments: "Shipments",
  operations: "Operations",
  mail: "Mail",
};

export const DOMAIN_ICON: Record<NotificationDomain, ReactNode> = {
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

/** High / urgent marker next to a notification. */
export function PriorityTag({ n }: { n: FeedItem }) {
  if (n.priority !== "high" && n.priority !== "urgent") return null;
  return <span className={`notif-prio ${n.priority}`}>{n.priority === "urgent" ? "Urgent" : "High"}</span>;
}

type Filter = "all" | "unread";
type View = "list" | "board";

export default function NotificationsTab() {
  const navigate = useNavigate();
  const { toast, error } = useToast();
  const saveTask = useSaveOpsTask();
  // Snapshot "now" once per mount, keeps the feed calc pure across re-renders.
  const [now] = useState(() => Date.now());
  const feed = useNotificationFeed(now);

  const [filter, setFilter] = useState<Filter>("all");
  const [view, setView] = useState<View>("board");
  const [showArchived, setShowArchived] = useState(false);
  const [taskDefaults, setTaskDefaults] = useState<Partial<OpsTaskPatch> | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [prefsOpen, setPrefsOpen] = useState(false);

  const visible = feed.items.filter((n) => {
    if (!showArchived && n.archived) return false;
    if (filter === "unread" && n.read) return false;
    return true;
  });

  const fail = (e: unknown) => error(e instanceof Error ? e.message : "Could not update");
  function markRead(n: FeedItem, read: boolean) {
    feed.setRead([n.key], read).catch(fail);
  }
  function archive(n: FeedItem, archived: boolean) {
    feed.setArchived([n.key], archived).catch(fail);
  }
  function createTask(n: FeedItem) {
    setTaskDefaults({
      title: n.text,
      job_id: n.jobId ?? null,
      quote_id: n.quoteId ?? null,
      client_id: n.clientId ?? null,
      source_notification_key: n.key,
    });
    if (!n.read) markRead(n, true);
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
      prev.size === visible.length && visible.length > 0 ? new Set() : new Set(visible.map((n) => n.key)),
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
  function bulk(run: (keys: string[]) => Promise<unknown>, done: string) {
    const keys = [...selected];
    run(keys).then(
      () => toast(`${keys.length} notification${keys.length === 1 ? "" : "s"} ${done}`),
      fail,
    );
    setSelected(new Set());
  }
  async function bulkCreateTasks() {
    const chosen = feed.items.filter((n) => selected.has(n.key));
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
    }
    await feed.setRead(chosen.map((n) => n.key), true).catch(fail);
    toast(`Created ${chosen.length} task${chosen.length === 1 ? "" : "s"}`);
    setSelected(new Set());
  }
  function open(n: FeedItem) {
    if (!n.read) markRead(n, true);
    navigate(n.to, n.navState ? { state: n.navState } : undefined);
  }

  if (feed.isLoading) return <Loading />;
  const busy = feed.update.isPending;

  const actions = (n: FeedItem) => (
    <>
      <button className="btn ghost btn-sm" onClick={() => markRead(n, !n.read)}>
        {n.read ? "Mark unread" : "Mark read"}
      </button>
      <button className="btn ghost btn-sm" onClick={() => createTask(n)}>
        Create task
      </button>
      <button className="btn ghost btn-sm" onClick={() => archive(n, !n.archived)}>
        {n.archived ? "Unarchive" : "Archive"}
      </button>
    </>
  );

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <h2>Notifications</h2>
          <p>
            {feed.legacy
              ? "Everything across quotations, shipments, customers and mail."
              : "What concerns you: your shipments, customers, leads and tasks."}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <div className="chips">
            {(["list", "board"] as View[]).map((v) => (
              <button key={v} className={`chip${view === v ? " on" : ""}`} onClick={() => setView(v)}>
                {v === "list" ? "List" : "Board"}
              </button>
            ))}
          </div>
          <button className={`btn btn-sm${filter === "all" ? "" : " outline"}`} onClick={() => setFilter("all")}>
            All
          </button>
          <button className={`btn btn-sm${filter === "unread" ? "" : " outline"}`} onClick={() => setFilter("unread")}>
            Unread
          </button>
          <button className={`btn btn-sm${showArchived ? "" : " outline"}`} onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? "Hide archived" : "Show archived"}
          </button>
          {!feed.legacy && (
            <button className="btn btn-sm outline" onClick={() => setPrefsOpen(true)}>
              My settings
            </button>
          )}
        </div>
      </div>

      {feed.error && <ErrorNote error={feed.error} />}

      {visible.length > 0 && (
        <div className="notif-tab-bulkbar">
          <input
            type="checkbox"
            checked={selected.size > 0 && selected.size === visible.length}
            ref={(el) => {
              if (el) el.indeterminate = selected.size > 0 && selected.size < visible.length;
            }}
            onChange={toggleSelectAll}
            aria-label="Select all"
          />
          {selected.size > 0 ? (
            <>
              <span className="muted small">{selected.size} selected</span>
              <button className="btn ghost btn-sm" disabled={busy} onClick={() => bulk((k) => feed.setRead(k, true), "marked read")}>
                Mark read
              </button>
              <button className="btn ghost btn-sm" disabled={busy} onClick={() => bulk((k) => feed.setRead(k, false), "marked unread")}>
                Mark unread
              </button>
              <button className="btn ghost btn-sm" disabled={busy} onClick={() => bulk((k) => feed.setArchived(k, true), "archived")}>
                Archive
              </button>
              {showArchived && (
                <button className="btn ghost btn-sm" disabled={busy} onClick={() => bulk((k) => feed.setArchived(k, false), "unarchived")}>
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
        <div className="notif-tab-list">
          {visible.map((n) => (
            <div key={n.key} className={`notif-tab-row${n.read ? "" : " unread"}`}>
              <input type="checkbox" checked={selected.has(n.key)} onChange={() => toggleSelect(n.key)} aria-label="Select notification" />
              <span className={`notif-ico ${n.domain}`}>{DOMAIN_ICON[n.domain]}</span>
              <button className="notif-tab-text" onClick={() => open(n)}>
                <PriorityTag n={n} />
                {n.text}
              </button>
              <span className="notif-tab-when">{timeAgo(n.when)}</span>
              <div className="notif-tab-actions">{actions(n)}</div>
            </div>
          ))}
        </div>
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
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      disabled={colItems.length === 0}
                      checked={colItems.length > 0 && colItems.every((n) => selected.has(n.key))}
                      onChange={() => toggleSelectMany(colItems.map((n) => n.key))}
                      aria-label={`Select all ${DOMAIN_LABEL[domain]}`}
                    />
                    <strong style={{ fontSize: "0.85rem" }}>{DOMAIN_LABEL[domain]}</strong>
                  </label>
                  <span className="muted small">{colItems.length}</span>
                </div>
                <div className="stack-sm">
                  {colItems.length === 0 ? (
                    <p className="muted small">Nothing here.</p>
                  ) : (
                    colItems.map((n) => (
                      <div key={n.key} className={`task-card${selected.has(n.key) ? " selected" : ""}`}>
                        <div className="task-card-top">
                          <input
                            type="checkbox"
                            checked={selected.has(n.key)}
                            onChange={() => toggleSelect(n.key)}
                            aria-label="Select notification"
                            style={{ marginTop: 3 }}
                          />
                          <span className={`notif-ico ${n.domain}`}>{DOMAIN_ICON[n.domain]}</span>
                          <button className="task-title" onClick={() => open(n)}>
                            <PriorityTag n={n} />
                            {n.text}
                          </button>
                        </div>
                        <div className="task-card-foot">
                          <span className="due-badge">{timeAgo(n.when)}</span>
                          {!n.read && <span className="chip sm on">Unread</span>}
                          {actions(n)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {taskDefaults && <TaskEditModal task={null} defaults={taskDefaults} onClose={() => setTaskDefaults(null)} />}
      {prefsOpen && <NotificationPrefsModal onClose={() => setPrefsOpen(false)} />}
    </div>
  );
}
