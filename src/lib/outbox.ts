// Mail workflows and the Outbox (0286): customer / supplier mails that
// triggers create, waiting for one-click approval (draft) or scheduled
// (auto). Sent through the same path as a manual Comms mail.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export type WorkflowMode = "off" | "draft" | "auto";

export interface MailWorkflow {
  key: string;
  label: string;
  audience: "customer" | "supplier" | "agent" | "transporter" | "clearing_agent" | "destination_agent";
  event_type: string;
  statuses: string[];
  mode: WorkflowMode;
  delay_minutes: number;
  modes: string[];
  message: string;
  template: "shipment" | "quote" | "supplier" | "invoice" | "ack";
  sort: number;
}

export type OutboxStatus = "waiting" | "scheduled" | "sent" | "cancelled" | "failed";

export interface OutboxItem {
  id: string;
  workflow_key: string;
  job_id: string | null;
  quote_id: string | null;
  client_id: string | null;
  /** Supplier mails (0288): which supplier, its recipients, and extras
   *  (company name, RFQ reply token). */
  /** Accounts mails / website acknowledgement (0289). */
  doc_id?: string | null;
  lead_id?: string | null;
  partner_kind?: string | null;
  partner_id?: string | null;
  to_emails?: string[] | null;
  context?: { company?: string; contact?: string; token?: string; rfq_recipient_id?: string } | null;
  status: OutboxStatus;
  send_at: string;
  remarks: string | null;
  sent_at: string | null;
  sent_by: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

const missing = (m: string) => /mail_outbox|mail_workflows|does not exist|schema cache|PGRST205/i.test(m);

/** Waiting / scheduled, plus the last 30 days of sent / cancelled / failed.
 *  null before 0286. */
export function useOutbox(enabled = true) {
  return useQuery({
    queryKey: ["mail_outbox"],
    enabled,
    retry: false,
    queryFn: async (): Promise<OutboxItem[] | null> => {
      const since = new Date(Date.now() - 30 * 86400000).toISOString();
      const { data, error } = await supabase
        .from("mail_outbox")
        .select("*")
        .or(`status.in.(waiting,scheduled),updated_at.gte.${since}`)
        .order("created_at", { ascending: false })
        .limit(500);
      if (error) {
        if (missing(error.message)) return null;
        throw new Error(error.message);
      }
      return (data ?? []) as OutboxItem[];
    },
  });
}

export function useMailWorkflows() {
  return useQuery({
    queryKey: ["mail_workflows"],
    retry: false,
    queryFn: async (): Promise<MailWorkflow[] | null> => {
      const { data, error } = await supabase.from("mail_workflows").select("*").order("sort");
      if (error) {
        if (missing(error.message)) return null;
        throw new Error(error.message);
      }
      return (data ?? []) as MailWorkflow[];
    },
  });
}

export function useSaveMailWorkflow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { key: string; patch: Partial<Pick<MailWorkflow, "mode" | "delay_minutes" | "modes" | "message">> }) => {
      const { error } = await supabase
        .from("mail_workflows")
        .update({ ...v.patch, updated_at: new Date().toISOString() })
        .eq("key", v.key);
      if (error) throw new Error(error.message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["mail_workflows"] }),
  });
}

export function useUpdateOutbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { ids: string[]; patch: Partial<Pick<OutboxItem, "status" | "remarks" | "sent_at" | "sent_by" | "error">> }) => {
      if (v.ids.length === 0) return;
      const { error } = await supabase
        .from("mail_outbox")
        .update({ ...v.patch, updated_at: new Date().toISOString() })
        .in("id", v.ids);
      if (error) throw new Error(error.message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["mail_outbox"] }),
  });
}

/** Customer contacts ticked for shipment updates (0287), by customer. */
export function useUpdateContacts() {
  return useQuery({
    queryKey: ["client_contacts", "gets_updates"],
    retry: false,
    queryFn: async (): Promise<Map<string, string[]>> => {
      const { data, error } = await supabase.from("client_contacts").select("client_id, email").eq("gets_updates", true);
      const m = new Map<string, string[]>();
      if (error) return m; // before 0287
      for (const c of (data ?? []) as { client_id: string; email: string | null }[]) {
        if (c.email) m.set(c.client_id, [...(m.get(c.client_id) ?? []), c.email]);
      }
      return m;
    },
  });
}

/** Customer contacts ticked "Accounts" (0287), by customer. */
export function useAccountsContacts() {
  return useQuery({
    queryKey: ["client_contacts", "gets_accounts"],
    retry: false,
    queryFn: async (): Promise<Map<string, string[]>> => {
      const { data, error } = await supabase.from("client_contacts").select("client_id, email").eq("gets_accounts", true);
      const m = new Map<string, string[]>();
      if (error) return m;
      for (const c of (data ?? []) as { client_id: string; email: string | null }[]) {
        if (c.email) m.set(c.client_id, [...(m.get(c.client_id) ?? []), c.email]);
      }
      return m;
    },
  });
}

/** Invoice numbers for Outbox rows (0289). */
export function useOutboxDocs(ids: string[]) {
  return useQuery({
    queryKey: ["outbox_docs", ids.join(",")],
    enabled: ids.length > 0,
    retry: false,
    queryFn: async (): Promise<Map<string, { doc_number: string | null; customer_id: string | null; company: string | null }>> => {
      const { data, error } = await supabase
        .from("ar_documents")
        .select("id, doc_number, customer_id, customer:clients(company)")
        .in("id", ids);
      if (error) throw new Error(error.message);
      return new Map(
        ((data ?? []) as unknown as { id: string; doc_number: string | null; customer_id: string | null; customer: { company: string } | null }[]).map(
          (d) => [d.id, { doc_number: d.doc_number, customer_id: d.customer_id, company: d.customer?.company ?? null }],
        ),
      );
    },
  });
}

/** Freight-mode choices for a workflow (prefix match on the shipment mode). */
export const WORKFLOW_MODES: { value: string; label: string }[] = [
  { value: "Air", label: "Air" },
  { value: "Sea", label: "Sea" },
  { value: "Road", label: "Road" },
  { value: "Courier", label: "Courier" },
];

/** "Status: Departed" / "Quotation changed" for a workflow's trigger. */
export function triggerLabel(w: Pick<MailWorkflow, "event_type" | "statuses">): string {
  if (w.event_type === "shipment.status_changed") return `Status set to ${w.statuses.join(" / ")}`;
  if (w.event_type === "quote.changed") return "A sent quotation changes";
  if (w.event_type === "shipment.eta_changed") return "ETA moves 1+ day after departure";
  if (w.event_type === "shipment.docs_missing") return "Commercial invoice / packing list missing 3 days before ETD";
  const SUPPLIER: Record<string, string> = {
    "supplier.accept_pending": "Not accepted 24 h after the shipment was created",
    "supplier.booking_missing": "Accepted 2+ days ago, no MBL / AWB or ETD",
    "shipment.dates_changed": "ExPac changes ETD / ETA / delivery date",
    "supplier.docs_missing": "HBL / HAWB or packing list missing 2 days before ETD",
    "supplier.pod_missing": "Delivered 24 h ago, no proof of delivery",
    "supplier.invoice_status": "Supplier invoice approved, queried or paid",
    "supplier.rfq_reminder": "No reply, rates due tomorrow",
    "invoice.issued": "A tax invoice is finalised",
    "invoice.overdue": "Invoice unpaid 7 days after its due date",
    "quote.expiring": "A sent quotation expires in 3 days",
    "lead.created": "A website form or quote request comes in",
  };
  if (SUPPLIER[w.event_type]) return SUPPLIER[w.event_type];
  return w.event_type;
}
