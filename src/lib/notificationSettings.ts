// Settings › Notifications (0281 / 0282): department defaults (who gets work
// when no specific person applies, and who escalations go to) and the
// routing rules behind each notification.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export type Department = "management" | "support" | "sales" | "accounts" | "bdr" | "warehouse";
export const DEPARTMENTS: { key: Department; label: string }[] = [
  { key: "management", label: "Management" },
  { key: "support", label: "Support Division" },
  { key: "sales", label: "Sales Division" },
  { key: "accounts", label: "Accounts Division" },
  { key: "bdr", label: "BDR Division" },
  { key: "warehouse", label: "Warehouse" },
];

export interface DepartmentDefault {
  department: Department;
  default_user_id: string | null;
  manager_user_id: string | null;
  /** Working days overdue before the manager hears (0284); undefined before 0284. */
  escalate_after_days?: number;
}

export interface NotificationRule {
  event_type: string;
  label: string;
  domain: "sales" | "shipments" | "operations" | "mail";
  audience: string[];
  fallback: string | null;
  priority: "low" | "normal" | "high" | "urgent";
  enabled: boolean;
  sort: number;
}

const AUDIENCE_LABEL: Record<string, string> = {
  shipment_owner: "Shipment owner",
  quote_sales: "Quote's sales person",
  client_sales: "Customer's sales person",
  lead_sales: "Lead's sales person",
  assignee: "Task assignee",
  admins: "Admins",
};

/** "Shipment owner, Management" for a rule's audience tokens. */
export function audienceLabel(tokens: string[]): string {
  return tokens
    .map((t) =>
      t.startsWith("dept:")
        ? DEPARTMENTS.find((d) => d.key === t.slice(5))?.label ?? t.slice(5)
        : AUDIENCE_LABEL[t] ?? t,
    )
    .join(", ");
}

function unwrap<T>(r: { data: T | null; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

export function useDepartmentDefaults() {
  return useQuery({
    queryKey: ["department_defaults"],
    retry: false,
    queryFn: async () => unwrap<DepartmentDefault[]>(await supabase.from("department_defaults").select("*")),
  });
}

export function useNotificationRules() {
  return useQuery({
    queryKey: ["notification_rules"],
    retry: false,
    queryFn: async () => unwrap<NotificationRule[]>(await supabase.from("notification_rules").select("*").order("sort")),
  });
}

export function useSaveDepartmentDefault() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { department: Department; patch: Partial<DepartmentDefault> }) => {
      unwrap(
        await supabase
          .from("department_defaults")
          .upsert({ department: v.department, ...v.patch, updated_at: new Date().toISOString() }, { onConflict: "department" }),
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["department_defaults"] }),
  });
}

export function useSaveNotificationRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { event_type: string; patch: Partial<Pick<NotificationRule, "priority" | "enabled">> }) => {
      unwrap(
        await supabase
          .from("notification_rules")
          .update({ ...v.patch, updated_at: new Date().toISOString() })
          .eq("event_type", v.event_type),
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["notification_rules"] }),
  });
}

/** Give every open unassigned task its owner (Admin); returns how many. */
export async function assignUnassignedTasks(): Promise<number> {
  const { data, error } = await supabase.rpc("assign_unassigned_tasks");
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}
