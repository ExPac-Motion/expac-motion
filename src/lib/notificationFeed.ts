/**
 * The notification feed behind the bell and Control Tower › Notifications.
 *
 * Personal (0281): each login's own rows in `notifications`, written by the
 * database when something happens and routed by notification_rules, with
 * that login's own read / archived state. Tasks due today or overdue are
 * still worked out here (until the reminders step), for tasks assigned to
 * you or to nobody.
 *
 * Fallback: until 0281 has run, the old computed feed (team-wide).
 */
import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";
import {
  useFollowUpLog,
  useJobs,
  useLeads,
  useMailCampaigns,
  useMyProfile,
  useNotificationState,
  useOpsTasks,
  useQuotes,
} from "./hooks";
import { buildNotifications, type NotificationDomain, type NotificationItem } from "./notifications";
import { setNotificationStates } from "./db";
import { useNotificationRules } from "./notificationSettings";

export type NotificationPriority = "low" | "normal" | "high" | "urgent";

export interface FeedItem extends NotificationItem {
  read: boolean;
  archived: boolean;
  priority: NotificationPriority;
}

interface NotificationRow {
  id: string;
  event_type: string;
  domain: NotificationDomain;
  priority: NotificationPriority;
  title: string;
  link: string | null;
  job_id: string | null;
  quote_id: string | null;
  client_id: string | null;
  lead_id: string | null;
  read_at: string | null;
  archived_at: string | null;
  created_at: string;
}

const ROW_PREFIX = "n:";

/** Own notifications from the last 60 days; null when 0281 hasn't run. */
async function listMyNotifications(): Promise<NotificationRow[] | null> {
  const since = new Date(Date.now() - 60 * 86400000).toISOString();
  const { data, error } = await supabase
    .from("notifications")
    .select("id, event_type, domain, priority, title, link, job_id, quote_id, client_id, lead_id, read_at, archived_at, created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) {
    if (/notifications|does not exist|schema cache|PGRST205/i.test(error.message)) return null;
    throw new Error(error.message);
  }
  return (data ?? []) as NotificationRow[];
}

/** Your own notification rows (shared by the bell, the tab and desktop alerts). */
export function useMyNotificationRows(enabled = true) {
  return useQuery({ queryKey: ["my_notifications"], queryFn: listMyNotifications, enabled });
}

/* ---------- Personal delivery settings (0283) ---------- */

export type PriorityLevel = "off" | NotificationPriority;
export interface NotificationPrefs {
  email_priority: PriorityLevel;
  desktop_priority: PriorityLevel;
  email_off_domains: NotificationDomain[];
  desktop_off_domains: NotificationDomain[];
  quiet_start: string;
  quiet_end: string;
  digest: boolean;
}
export const DEFAULT_PREFS: NotificationPrefs = {
  email_priority: "high",
  desktop_priority: "normal",
  email_off_domains: [],
  desktop_off_domains: [],
  quiet_start: "18:00",
  quiet_end: "07:00",
  digest: true,
};
const RANK: Record<PriorityLevel, number> = { low: 1, normal: 2, high: 3, urgent: 4, off: 99 };

/** Your settings, or the defaults when you haven't saved any (null before 0283). */
export function useMyNotificationPrefs() {
  const meQ = useMyProfile();
  const me = meQ.data?.id;
  return useQuery({
    queryKey: ["notification_prefs", me],
    enabled: !!me,
    retry: false,
    queryFn: async (): Promise<NotificationPrefs | null> => {
      const { data, error } = await supabase.from("notification_prefs").select("*").eq("user_id", me as string).maybeSingle();
      if (error) {
        if (/notification_prefs|does not exist|schema cache|PGRST205/i.test(error.message)) return null;
        throw new Error(error.message);
      }
      if (!data) return DEFAULT_PREFS;
      return {
        ...DEFAULT_PREFS,
        ...data,
        quiet_start: String(data.quiet_start ?? DEFAULT_PREFS.quiet_start).slice(0, 5),
        quiet_end: String(data.quiet_end ?? DEFAULT_PREFS.quiet_end).slice(0, 5),
      } as NotificationPrefs;
    },
  });
}

export function useSaveNotificationPrefs() {
  const qc = useQueryClient();
  const me = useMyProfile().data?.id;
  return useMutation({
    mutationFn: async (p: NotificationPrefs) => {
      const { error } = await supabase
        .from("notification_prefs")
        .upsert({ user_id: me, ...p, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      if (error) throw new Error(error.message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["notification_prefs"] }),
  });
}

/** Does this notification get a desktop alert under these settings? */
export function wantsDesktop(p: NotificationPrefs, n: { priority: NotificationPriority; domain: NotificationDomain }): boolean {
  return RANK[n.priority] >= RANK[p.desktop_priority] && !p.desktop_off_domains.includes(n.domain);
}

export const desktopSupported = (): boolean => typeof window !== "undefined" && "Notification" in window;

/** One desktop alert; the tag stops several open Motion tabs repeating it. */
export function showDesktopAlert(n: { id: string; title: string; priority: NotificationPriority }, onOpen: () => void): void {
  if (!desktopSupported() || Notification.permission !== "granted") return;
  try {
    const a = new Notification(n.priority === "urgent" ? "Urgent, Motion" : n.priority === "high" ? "Motion, needs you" : "Motion", {
      body: n.title,
      tag: `motion-notif-${n.id}`,
      icon: "/expac-favicon.png",
    });
    a.onclick = () => {
      window.focus();
      onOpen();
      a.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

export function useNotificationFeed(now: number) {
  const qc = useQueryClient();
  const rowsQ = useMyNotificationRows();
  const meQ = useMyProfile();
  const tasksQ = useOpsTasks();
  const stateQ = useNotificationState();
  const rulesQ = useNotificationRules();
  const legacy = rowsQ.data === null;
  // Only needed for the fallback feed; cached and shared with other pages.
  const leadsQ = useLeads();
  const quotesQ = useQuotes();
  const jobsQ = useJobs();
  const campaignsQ = useMailCampaigns();
  const followUpQ = useFollowUpLog();

  const stateByKey = useMemo(() => {
    const m = new Map<string, { read_at: string | null; archived_at: string | null }>();
    for (const s of stateQ.data ?? []) m.set(s.notification_key, s);
    return m;
  }, [stateQ.data]);

  const items = useMemo<FeedItem[]>(() => {
    const withState = (n: NotificationItem): FeedItem => {
      const s = stateByKey.get(n.key);
      return { ...n, read: !!s?.read_at, archived: !!s?.archived_at, priority: n.key.startsWith("task-") ? "normal" : "low" };
    };
    if (legacy) {
      return buildNotifications(now, {
        leads: leadsQ.data ?? [],
        quotes: quotesQ.data ?? [],
        jobs: jobsQ.data ?? [],
        tasks: tasksQ.data ?? [],
        campaigns: campaignsQ.data ?? [],
        followUps: followUpQ.data ?? [],
      }).map(withState);
    }
    // Once the database sends task reminders / overdue notices (0284), the
    // browser stops working them out (no doubles).
    const dbTasks = (rulesQ.data ?? []).some((r) => r.event_type === "task.overdue");
    const me = meQ.data?.id;
    const myTasks = dbTasks ? [] : (tasksQ.data ?? []).filter((t) => !t.assigned_to || t.assigned_to === me);
    const taskItems = buildNotifications(now, { tasks: myTasks })
      .filter((n) => n.key.startsWith("task-"))
      .map(withState);
    const rowItems: FeedItem[] = (rowsQ.data ?? []).map((r) => ({
      key: ROW_PREFIX + r.id,
      domain: r.domain,
      text: r.title,
      when: r.created_at,
      to: r.link || "/ops?tab=notifications",
      jobId: r.job_id,
      quoteId: r.quote_id,
      clientId: r.client_id,
      leadId: r.lead_id,
      read: !!r.read_at,
      archived: !!r.archived_at,
      priority: r.priority,
    }));
    return [...rowItems, ...taskItems].sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());
  }, [now, legacy, rowsQ.data, meQ.data, tasksQ.data, rulesQ.data, stateByKey, leadsQ.data, quotesQ.data, jobsQ.data, campaignsQ.data, followUpQ.data]);

  /** Read / archive changes for any mix of personal rows and computed items. */
  const update = useMutation({
    mutationFn: async (v: { keys: string[]; patch: { read_at?: string | null; archived_at?: string | null } }) => {
      const ids = v.keys.filter((k) => k.startsWith(ROW_PREFIX)).map((k) => k.slice(ROW_PREFIX.length));
      const computed = v.keys.filter((k) => !k.startsWith(ROW_PREFIX));
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await supabase.from("notifications").update(v.patch).in("id", ids.slice(i, i + 200));
        if (error) throw new Error(error.message);
      }
      await setNotificationStates(computed, v.patch);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["my_notifications"] });
      qc.invalidateQueries({ queryKey: ["notification_state"] });
    },
  });

  const isLoading =
    rowsQ.isLoading ||
    tasksQ.isLoading ||
    stateQ.isLoading ||
    (legacy && (leadsQ.isLoading || quotesQ.isLoading || jobsQ.isLoading));

  return {
    items,
    legacy,
    isLoading,
    error: rowsQ.error,
    update,
    setRead: (keys: string[], read: boolean) =>
      update.mutateAsync({ keys, patch: { read_at: read ? new Date().toISOString() : null } }),
    setArchived: (keys: string[], archived: boolean) =>
      update.mutateAsync({
        keys,
        patch: archived ? { archived_at: new Date().toISOString(), read_at: new Date().toISOString() } : { archived_at: null },
      }),
  };
}
