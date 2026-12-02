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

export function useNotificationFeed(now: number) {
  const qc = useQueryClient();
  const rowsQ = useQuery({ queryKey: ["my_notifications"], queryFn: listMyNotifications });
  const meQ = useMyProfile();
  const tasksQ = useOpsTasks();
  const stateQ = useNotificationState();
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
    const me = meQ.data?.id;
    const myTasks = (tasksQ.data ?? []).filter((t) => !t.assigned_to || t.assigned_to === me);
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
  }, [now, legacy, rowsQ.data, meQ.data, tasksQ.data, stateByKey, leadsQ.data, quotesQ.data, jobsQ.data, campaignsQ.data, followUpQ.data]);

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
