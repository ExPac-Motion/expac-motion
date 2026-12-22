import type { VaultBudgetDraft, VaultBudgetEntry, VaultBudgetScope, VaultNote, VaultNoteDraft, VaultTodo } from "./types";
import { ensureAgentRfq } from "./rfqDb";
import { useEffect } from "react";
import { documentTypes } from "./docTemplates";
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as db from "./db";
import { supabase } from "./supabase";
import { applyTierMargins } from "./types";
import { DEFAULT_ROLE_PERMISSIONS, type PermKey } from "./permissions";
import type {
  ClientSupplierInput,
  InboxMessage,
  InboxMessagePatch,
  InboxLinkKind,
  InboxScheduled,
  InboxRule,
  InboxSearchFilters,
  Mailbox,
  MailboxFolder,
  MailboxPatch,
  InboxThread,
  RateTierId,
  MailCampaignPatch,
  Client,
  CompanySettingsPatch,
  Contact,
  ImportDutyDraft,
  Job,
  JobInsert,
  JobPatch,
  Milestone,
  NotificationState,
  OpsTaskPatch,
  Profile,
  ProfilePatch,
  PortalAnnouncement,
  Quote,
  QuoteDraft,
  RateSheetPatch,
  TariffSheetDraft,
  LeadPatch,
  LeadContactDraft,
  LeadStatusPatch,
  LeadSourcePatch,
  OpportunityPatch,
  MailTemplatePatch,
  FollowUpRulePatch,
  WebFormPatch,
  ShipmentDocument,
  Supplier,
  PartnerKind,
  UiTableLayout,
  JobTracking,
} from "./types";
import { fetchRoutePath, fetchTracking, trackableRef, trackingEventRowsFrom, trackingRowFrom } from "./tracking";
import {
  buildShipmentEmail,
  buildShipmentReply,
  buildQuoteCommsEmail,
  buildQuoteCommsReply,
} from "./mailTemplates";
import { resolveMergeFields, htmlToText } from "./mailMerge";
import { sendMail, SUPPORT_BCC } from "./mail";
import { buildQuotePdf } from "./quotePdf";
import { linkifyHtml, PUBLIC_APP_URL } from "./mailStyle";
import {
  resolveShipmentAttachments,
  type ShipmentAttachmentPick,
} from "./shipmentAttachments";

/* ---------- Clients ---------- */
export function useClients() {
  return useQuery({ queryKey: ["clients"], queryFn: db.listClients });
}
export function useSaveClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: Omit<Client, "id" | "created_at">;
    }) =>
      input.id
        ? db.updateClient(input.id, input.values)
        : db.createClient(input.values),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["clients"] }),
  });
}
export function useDeleteClient() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteClient,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["clients"] });
      qc.invalidateQueries({ queryKey: ["quotes"] });
    },
  });
}
export function useClientContacts(clientId: string | undefined) {
  return useQuery({
    queryKey: ["client_contacts", clientId],
    queryFn: () => db.listClientContacts(clientId as string),
    enabled: !!clientId,
  });
}
export function useReplaceClientContacts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { clientId: string; contacts: LeadContactDraft[] }) =>
      db.replaceClientContacts(input.clientId, input.contacts),
    onSuccess: (_d, input) =>
      qc.invalidateQueries({ queryKey: ["client_contacts", input.clientId] }),
  });
}

const CONTACT_TABLE_BY_KIND = {
  client: "clients",
  supplier: "suppliers",
  agent: "agents",
  transporter: "transporters",
  clearing_agent: "clearing_agents",
  destination_agent: "destination_agents",
} as const;

/** Bulk Edit for any of the contact books (Customers / Shippers / Agents / …). */
export function useUpdateContactsBulk(
  kind: keyof typeof CONTACT_TABLE_BY_KIND,
) {
  const qc = useQueryClient();
  const table = CONTACT_TABLE_BY_KIND[kind];
  return useMutation({
    mutationFn: (input: {
      ids: string[];
      patch: Partial<Omit<Contact, "id" | "created_at">>;
    }) => db.updateContactsBulk(table, input.ids, input.patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [table] });
      // agents ⇄ clearing agents mirror each other; clearing agents → transporters
      if (table === "agents" || table === "clearing_agents") {
        qc.invalidateQueries({ queryKey: ["agents"] });
        qc.invalidateQueries({ queryKey: ["clearing_agents"] });
        qc.invalidateQueries({ queryKey: ["transporters"] });
      }
    },
  });
}

/* ---------- Suppliers ---------- */
export function useSuppliers() {
  return useQuery({ queryKey: ["suppliers"], queryFn: db.listSuppliers });
}
export function useSaveSupplier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: Omit<Supplier, "id" | "created_at">;
    }) =>
      input.id
        ? db.updateSupplier(input.id, input.values)
        : db.createSupplier(input.values),
    // Shippers belong to a customer: refresh its Shippers list too.
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["suppliers"] }),
        qc.invalidateQueries({ queryKey: ["customer"] }),
      ]),
  });
}
export function useDeleteSupplier() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteSupplier,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["suppliers"] });
      qc.invalidateQueries({ queryKey: ["quotes"] });
    },
  });
}

/* ---------- Agents ---------- */
export function useAgents() {
  return useQuery({ queryKey: ["agents"], queryFn: db.listAgents });
}
/** Saving / deleting an agent or clearing agent may add or drop a mirror
 *  row (agent ⇄ clearing agent, clearing agent → transporter). */
function invalidateAgentPair(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["agents"] });
  qc.invalidateQueries({ queryKey: ["clearing_agents"] });
  qc.invalidateQueries({ queryKey: ["transporters"] });
}
export function useSaveAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: Omit<Contact, "id" | "created_at">;
    }) =>
      input.id
        ? db.updateAgent(input.id, input.values)
        : db.createAgent(input.values),
    onSuccess: () => invalidateAgentPair(qc),
  });
}
export function useDeleteAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteAgent,
    onSuccess: () => invalidateAgentPair(qc),
  });
}

/* ---------- Transporters ---------- */
export function useTransporters() {
  return useQuery({
    queryKey: ["transporters"],
    queryFn: db.listTransporters,
  });
}
export function useSaveTransporter() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: Omit<Contact, "id" | "created_at">;
    }) =>
      input.id
        ? db.updateTransporter(input.id, input.values)
        : db.createTransporter(input.values),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["transporters"] }),
  });
}
export function useDeleteTransporter() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteTransporter,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["transporters"] }),
  });
}

/* ---------- Destination handling agents (0124) ---------- */
export function useDestinationAgents() {
  return useQuery({ queryKey: ["destination_agents"], queryFn: db.listDestinationAgents });
}
export function useSaveDestinationAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; values: Omit<Contact, "id" | "created_at"> }) =>
      input.id
        ? db.updateDestinationAgent(input.id, input.values)
        : db.createDestinationAgent(input.values),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["destination_agents"] }),
  });
}
export function useDeleteDestinationAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteDestinationAgent,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["destination_agents"] }),
  });
}

/* ---------- Customs: clearance files (0230) ---------- */
export function useCustomsFiles() {
  return useQuery({ queryKey: ["customs", "files"], queryFn: db.listCustomsFiles });
}
export function useCustomsEvents(fileId: string | undefined) {
  return useQuery({
    queryKey: ["customs", "events", fileId],
    queryFn: () => db.listCustomsEvents(fileId as string),
    enabled: Boolean(fileId),
  });
}
export function useUpdateCustomsFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: Parameters<typeof db.updateCustomsFile>[1] }) =>
      db.updateCustomsFile(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["customs"] }),
  });
}
export function useCustomsAgentStats(days = 180) {
  return useQuery({ queryKey: ["customs", "agent_stats", days], queryFn: () => db.listCustomsAgentStats(days) });
}
export function useBrokerFiles() {
  return useQuery({ queryKey: ["broker_files"], queryFn: db.listBrokerFiles });
}
export function useBrokerUpdate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.brokerUpdate,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["broker_files"] }),
  });
}
export function useBrokerUpload() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { fileId: string; file: File; docType: string }) => db.brokerUploadDocument(input.fileId, input.file, input.docType),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["broker_files"] }),
  });
}
export function useAddCustomsEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { fileId: string; kind: "note" | "handover"; note: string }) =>
      db.addCustomsEvent(input.fileId, input.kind, input.note),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["customs"] }),
  });
}

/* ---------- Clearing agents ---------- */
export function useClearingAgents() {
  return useQuery({
    queryKey: ["clearing_agents"],
    queryFn: db.listClearingAgents,
  });
}
export function useSaveClearingAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: Omit<Contact, "id" | "created_at">;
    }) =>
      input.id
        ? db.updateClearingAgent(input.id, input.values)
        : db.createClearingAgent(input.values),
    onSuccess: () => invalidateAgentPair(qc),
  });
}
export function useDeleteClearingAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteClearingAgent,
    onSuccess: () => invalidateAgentPair(qc),
  });
}

/* ---------- Quotes ---------- */
export function useQuotes() {
  return useQuery({ queryKey: ["quotes"], queryFn: db.listQuotes });
}
export function useQuote(id: string | undefined) {
  return useQuery({
    queryKey: ["quotes", id],
    queryFn: () => db.getQuote(id as string),
    enabled: Boolean(id),
  });
}
export function useSaveQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: QuoteDraft) => {
      const id = await db.saveQuote(draft);
      // An agent on the quote gets a rate request on their portal (no email).
      // Never fails the save.
      if (draft.agent_id) {
        try {
          if (await ensureAgentRfq(await db.getQuote(id))) qc.invalidateQueries({ queryKey: ["quote_rfqs", id] });
        } catch (err) {
          console.warn("Portal rate request not created", err);
        }
      }
      return id;
    },
    onSuccess: () => refreshShipmentData(qc),
  });
}
export function useConfirmQuoteMode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => db.confirmQuoteMode(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quotes"] }),
  });
}
/** Re-date a duplicated quote (and its shipment) on its first builder save. */
export function useFinalizeCopiedQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.finalizeCopiedQuote,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}
export function useDeleteQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteQuote,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}
/** TEMP (0052): manual Opportunities-board value on a quote. */
export function useSetQuoteOpportunityValue() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; value: number | null }) =>
      db.setQuoteOpportunityValue(input.id, input.value),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quotes"] }),
  });
}
/** Internal follow-up notes on a quote (Quote view popup, blur-commit). */
export function useSetQuoteNotes() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; notes: string | null }) =>
      db.setQuoteNotes(input.id, input.notes),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quotes"] }),
  });
}
export function useUpdateQuotesBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      ids: string[];
      patch: { status?: string; sales_person_id?: string | null };
    }) => db.updateQuotesBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quotes"] }),
  });
}
export function useAcceptQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.acceptQuote,
    onSuccess: () => {
      // accept_quote also promotes a linked lead into a real customer.
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
      qc.invalidateQueries({ queryKey: ["job_timeline"] });
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
      qc.invalidateQueries({ queryKey: ["opportunities"] });
    },
  });
}

/* ---------- Import VAT / Duty Output ---------- */
export function useImportVatDuty(quoteId: string | undefined) {
  return useQuery({
    queryKey: ["import_vat_duty", quoteId],
    queryFn: () => db.getImportVatDuty(quoteId as string),
    enabled: Boolean(quoteId),
  });
}
export function useSaveImportVatDuty() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (draft: ImportDutyDraft) => db.saveImportVatDuty(draft),
    onSuccess: (_id, draft) =>
      qc.invalidateQueries({ queryKey: ["import_vat_duty", draft.quote_id] }),
  });
}
export function useAddCustomsLineToQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      quoteId: string;
      code: "CU-02" | "CU-03" | "DIS-01";
      amount: number;
      feeRate?: number | null;
    }) =>
      db.addCustomsLineToQuote(
        input.quoteId,
        input.code,
        input.amount,
        input.feeRate,
      ),
    onSuccess: (_v, input) => {
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["quotes", input.quoteId] });
    },
  });
}

/** A shipment and its quotation share fields (synced both ways in the
 *  database, 0198) and the timeline follows the shipment's dates and
 *  status, so a save on any of them refreshes all of them. */
export function refreshShipmentData(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["jobs"] });
  qc.invalidateQueries({ queryKey: ["job_timeline"] });
  qc.invalidateQueries({ queryKey: ["quotes"] });
  qc.invalidateQueries({ queryKey: ["nav_counts"] });
}

/** Which cached queries a change to each table refreshes. A key is a query-key
 *  prefix joined with "/" ("wms" refreshes every ["wms", …] query). */
type LiveKeys = Record<string, readonly string[]>;

const SHIPMENT_LIVE_KEYS: LiveKeys = {
  jobs: ["jobs", "job_timeline", "quotes", "nav_counts", "my_jobs"],
  quotes: ["quotes", "jobs", "nav_counts", "my_quotes"],
  quote_lines: ["quotes"],
  packing_list_items: ["quotes"],
  job_timeline_steps: ["job_timeline", "jobs", "my_timeline"],
  job_events: ["jobs"],
  ops_tasks: ["ops_tasks", "nav_counts"],
  shipment_documents: ["shipment_documents", "my_documents"],
  // Live Inbox (0203); the polls on the inbox queries stay as a fallback.
  inbox_messages: ["inbox", "inbox_unread", "inbox_search", "inbox_sent", "inbox_outstanding"],
  inbox_followups: ["inbox_followups"],
  inbox_scheduled: ["inbox_scheduled"],
  inbox_rules: ["inbox_rules"],
  inbox_acks: ["inbox_acks"],
  inbox_extractions: ["inbox_extractions"],
  inbox_drafts: ["inbox_drafts"],
  inbox_state: ["inbox_state"],
  // Own mailbox and its folders (0227).
  mailboxes: ["my_mailbox", "my_mailboxes", "inbox_state"],
  mailbox_folders: ["mailbox_folders"],
  // Motion Inbox team work (0295).
  inbox_threads: ["inbox_threads"],
  inbox_notes: ["inbox_notes"],
};

/** Live WMS (0212). The WMS screens and the portal's warehouse pages all read
 *  ["wms", …] queries (RLS narrows them to the customer's own rows), and the
 *  portal's receipt journey reads the client_wms_tracker view. */
const WMS_ALL = ["wms", "portal/wms-tracker"] as const;
const WMS_LIVE_KEYS: LiveKeys = {
  wms_warehouses: ["wms"],
  wms_locations: ["wms"],
  wms_receipts: WMS_ALL,
  wms_receipt_images: ["wms/images"],
  wms_stock_moves: WMS_ALL,
  wms_movements: ["wms"],
  wms_releases: WMS_ALL,
  wms_release_lines: WMS_ALL,
  wms_release_requests: ["wms/release-requests"],
  wms_preadvices: ["wms/preadvices"],
  wms_consols: WMS_ALL,
  wms_consol_houses: WMS_ALL,
  wms_counts: ["wms/counts"],
  wms_count_lines: ["wms/counts"],
  wms_billing_runs: ["wms/billing"],
  wms_service_requests: ["wms/services"],
};

/** Subscribes to Realtime changes on the given tables and refreshes the mapped
 *  queries. A burst of changes (one save touches several tables) refreshes once. */
function useRealtimeRefresh(name: string, keys: LiveKeys, enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const bump = (table: string) => {
      for (const k of keys[table] ?? []) pending.add(k);
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        for (const k of pending) qc.invalidateQueries({ queryKey: k.split("/") });
        pending.clear();
      }, 400);
    };
    // Random channel name per mount (StrictMode double-mount, see useTrackingRealtime).
    let channel = supabase.channel(`${name}-${Math.random().toString(36).slice(2)}`);
    for (const table of Object.keys(keys)) {
      channel = channel.on("postgres_changes", { event: "*", schema: "public", table }, () => bump(table));
    }
    channel.subscribe();
    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [name, keys, enabled, qc]);
}

/** Staff also follow shipment hubs (0213), and a status change moves the
 *  hubs' sync check even when nothing is booked in or out. */
const STAFF_LIVE_KEYS: LiveKeys = {
  // Outbox (0286).
  mail_outbox: ["mail_outbox"],
  // Notes on records (0285).
  record_notes: ["record_notes"],
  // Your own notifications (0281) arrive live.
  notifications: ["my_notifications"],
  ...SHIPMENT_LIVE_KEYS,
  ...WMS_LIVE_KEYS,
  jobs: [...SHIPMENT_LIVE_KEYS.jobs, "wms/hub-sync"],
  job_hubs: ["wms"],
  // Motion AI approval cards and autonomy levels (0215).
  ai_actions: ["ai_actions", "ai_scorecard"],
  ai_action_policies: ["ai_policies"],
  ai_events: ["ai_events"],
  ai_triggers: ["ai_triggers"],
  // Customs files (0230): opened / moved by shipment and document changes too.
  customs_files: ["customs"],
  shipment_documents: [...SHIPMENT_LIVE_KEYS.shipment_documents, "customs"],
};

/** Live updates (0198, 0203, 0212): any change to shipments, quotes, the
 *  timeline, tasks, documents, history, the Inbox or the WMS, by anyone,
 *  refreshes what's on screen. */
export function useLiveSync(enabled: boolean) {
  useRealtimeRefresh("motion-live", STAFF_LIVE_KEYS, enabled);
}

/** Customer portal: the warehouse pages, journey tracker and dashboard
 *  follow WMS changes live (0212), e.g. a receipt checked or a release
 *  request approved by ExPac shows without a reload. */
export function useWmsLiveSync(enabled: boolean) {
  useRealtimeRefresh("portal-wms-live", WMS_LIVE_KEYS, enabled);
}

/* ---------- Ops Control Tower: Tasks & Notes ---------- */
export function useOpsTasks() {
  return useQuery({ queryKey: ["ops_tasks"], queryFn: db.listOpsTasks });
}
export function useSaveOpsTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; values: OpsTaskPatch & { title?: string } }) =>
      input.id
        ? db.updateOpsTask(input.id, input.values)
        : db.createOpsTask(
            input.values as OpsTaskPatch & { title: string },
          ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ops_tasks"] }),
  });
}
export function useDeleteOpsTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteOpsTask,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ops_tasks"] }),
  });
}
export function useUpdateOpsTasksBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: OpsTaskPatch }) =>
      db.updateOpsTasksBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ops_tasks"] }),
  });
}
export function useDeleteOpsTasksBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteOpsTasksBulk,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ops_tasks"] }),
  });
}

/* ---------- Ops Control Tower: Notifications ---------- */
export function useNotificationState() {
  return useQuery({
    queryKey: ["notification_state"],
    queryFn: db.listNotificationState,
  });
}
export function useSetNotificationState() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      key: string;
      patch: Partial<Pick<NotificationState, "read_at" | "archived_at">>;
    }) => db.setNotificationState(input.key, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notification_state"] }),
  });
}

/** Bulk: the same read / archive change on many notifications at once. */
export function useSetNotificationStates() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      keys: string[];
      patch: Partial<Pick<NotificationState, "read_at" | "archived_at">>;
    }) => db.setNotificationStates(input.keys, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notification_state"] }),
  });
}

/* ---------- Ops Control Tower: Live Tracking ---------- */

/** Live subscription: the ShipsGo webhook writes job_tracking / tracking_events
 *  with the service-role key, so we lean on Supabase Realtime to refresh the
 *  affected queries the instant a push lands (no manual Refresh). */
function useTrackingRealtime(queryKeys: string[][]) {
  const qc = useQueryClient();
  useEffect(() => {
    // Unique channel name per mount, supabase-js caches channels by name and
    // rejects .on() after .subscribe(), which StrictMode's double-mount trips.
    const bump = () =>
      queryKeys.forEach((k) => qc.invalidateQueries({ queryKey: k }));
    // Random channel name per mount, supabase-js caches channels by name and
    // throws if .on() runs on one already subscribed (StrictMode double-mount).
    const channel = supabase
      .channel(`tracking-live-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "job_tracking" },
        bump,
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "tracking_events" },
        bump,
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function useJobTracking() {
  useTrackingRealtime([["job_tracking"], ["tracking_events"]]);
  return useQuery({ queryKey: ["job_tracking"], queryFn: db.listJobTracking });
}

export function useTrackingEvents(jobId: string | undefined) {
  return useQuery({
    queryKey: ["tracking_events", jobId],
    queryFn: () => db.listTrackingEvents(jobId as string),
    enabled: Boolean(jobId),
  });
}

export function useRefreshTracking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { job: Job; shipsgoId: string | null }) => {
      const ref = trackableRef(input.job);
      if (!ref) throw new Error("This shipment has no AWB / MBL / container number.");
      const normalised = await fetchTracking(ref, input.shipsgoId);
      // The real route for the map (0202); kept as it was when ShipsGo has none.
      const routePath = await fetchRoutePath(ref, normalised.shipsgo_id);
      const row = await db.upsertJobTracking({
        ...trackingRowFrom(input.job.id, ref, normalised),
        ...(routePath ? { route_path: routePath, route_synced_at: new Date().toISOString() } : {}),
      });
      // Same event rows the webhook writes, so the map + movements fill in
      // straight away instead of waiting for ShipsGo's next push.
      await db.upsertTrackingEvents(trackingEventRowsFrom(input.job.id, normalised));
      // Shipment progress follows the confirmed events (0206).
      await supabase.rpc("timeline_from_tracking", { p_job: input.job.id });
      return row;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job_tracking"] });
      qc.invalidateQueries({ queryKey: ["tracking_events"] });
    },
  });
}

/* ---------- Shipment Comms ---------- */
export function useMessages(jobId: string | undefined) {
  return useQuery({
    queryKey: ["messages", jobId],
    queryFn: () => db.listMessages(jobId as string),
    enabled: Boolean(jobId),
  });
}

/** Unread customer replies, polled so one sent from the portal lights up
 *  the mail icon (and the notif bell) here without a manual refresh. */
/** Shipment emails sent today (the board's "no comms sent yet today" envelope). */
export function useEmailsSentToday() {
  return useQuery({
    queryKey: ["messages", "sent-today"],
    queryFn: db.listEmailsSentToday,
    refetchInterval: 60_000,
  });
}
export function useUnreadMessages() {
  return useQuery({
    queryKey: ["unread_messages"],
    queryFn: db.listUnreadMessages,
    refetchInterval: 45_000,
  });
}

export function useMarkJobMessagesRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) => db.markJobMessagesRead(jobId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["unread_messages"] }),
  });
}

export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      job: Job;
      remarks: string;
      to: string[];
      cc: string[];
      /** 'reply' = quick chat-style message (Settings -> Shipment Replies),
       *  no shipment-data block. Defaults to the full status-update template. */
      template?: "update" | "reply";
      /** Shipment documents / vault files / quotation to attach. */
      attachments?: ShipmentAttachmentPick[];
      /** Triggered mails (Outbox): sender name and reply-to instead of Settings'. */
      fromName?: string;
      replyTo?: string;
    }) => {
      const { job, remarks, to, cc, template = "update", attachments: picks = [] } = input;
      const settings = await db.getCompanySettings().catch(() => null);
      const mail =
        template === "reply"
          ? buildShipmentReply(job, remarks, settings?.shipment_replies, settings?.mail_signature_html)
          : buildShipmentEmail(
              job,
              // The tracking row (transshipment legs, 0239), from the board's cache.
              qc.getQueryData<JobTracking[]>(["job_tracking"])?.find((t) => t.job_id === job.id),
              remarks,
              settings?.shipment_comms,
              settings?.mail_signature_html,
            );
      // The thread keeps a note of what went out attached (not in the email).
      const body = picks.length
        ? `${mail.text}

[Attached: ${picks.map((p) => p.label).join(", ")}]`
        : mail.text;
      try {
        const attachments = picks.length
          ? await resolveShipmentAttachments(picks)
          : undefined;
        const { id } = await sendMail({
          jobId: job.id,
          to,
          cc,
          bcc: SUPPORT_BCC,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          attachments,
          fromName: input.fromName || settings?.mail_sender_name || undefined,
          replyTo: input.replyTo || settings?.mail_reply_to || undefined,
        });
        return db.createMessage({
          job_id: job.id,
          kind: "email",
          direction: "out",
          to_emails: to,
          cc_emails: cc,
          subject: mail.subject,
          body,
          remarks,
          status: "sent",
          provider_id: id,
          sent_at: new Date().toISOString(),
        });
      } catch (e) {
        // Still record the attempt so the thread shows it failed.
        await db.createMessage({
          job_id: job.id,
          kind: "email",
          direction: "out",
          to_emails: to,
          cc_emails: cc,
          subject: mail.subject,
          body,
          remarks,
          status: "failed",
          error: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    },
    onSuccess: (_m, input) => {
      qc.invalidateQueries({ queryKey: ["messages", input.job.id] });
      qc.invalidateQueries({ queryKey: ["messages", "sent-today"] });
    },
    onError: (_e, input) =>
      qc.invalidateQueries({ queryKey: ["messages", input.job.id] }),
  });
}

export function useAddNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { jobId: string; body: string }) =>
      db.createMessage({
        job_id: input.jobId,
        kind: "note",
        direction: "out",
        body: input.body,
        status: "sent",
      }),
    onSuccess: (_m, input) =>
      qc.invalidateQueries({ queryKey: ["messages", input.jobId] }),
  });
}

/* ---------- Quotation Comms ---------- */
export function useQuoteMessages(quoteId: string | undefined) {
  return useQuery({
    queryKey: ["quote_messages", quoteId],
    queryFn: () => db.listQuoteMessages(quoteId as string),
    enabled: Boolean(quoteId),
  });
}

/** Unread customer replies, polled so one sent from the portal lights up
 *  the mail icon (and the notif bell) here without a manual refresh. */
export function useUnreadQuoteMessages() {
  return useQuery({
    queryKey: ["unread_quote_messages"],
    queryFn: db.listUnreadQuoteMessages,
    refetchInterval: 45_000,
  });
}

/** Quote emails sent today (the Quotations "no mail sent yet today" envelope). */
export function useQuoteEmailsSentToday() {
  return useQuery({
    queryKey: ["quote_messages", "sent-today"],
    queryFn: db.listQuoteEmailsSentToday,
    refetchInterval: 60_000,
  });
}

export function useMarkQuoteMessagesRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (quoteId: string) => db.markQuoteMessagesRead(quoteId),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ["unread_quote_messages"] }),
  });
}

export function useSendQuoteMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      quote: Quote;
      remarks: string;
      to: string[];
      cc: string[];
      /** 'reply' = quick chat-style message (Settings -> Quotation Replies),
       *  no quotation-data block. Defaults to the full status-update template. */
      template?: "update" | "reply";
      /** Attach the customer quotation PDF (same render as Quotation document). */
      attachQuote?: boolean;
      /** Shipment documents / vault files / files from the computer. */
      attachments?: ShipmentAttachmentPick[];
      /** Triggered mails (Outbox): sender name and reply-to instead of Settings'. */
      fromName?: string;
      replyTo?: string;
    }) => {
      const {
        quote,
        remarks,
        to,
        cc,
        template = "update",
        attachQuote,
        attachments: picks = [],
      } = input;
      const settings = await db.getCompanySettings().catch(() => null);
      const mail =
        template === "reply"
          ? buildQuoteCommsReply(quote, remarks, settings?.quotation_replies, settings?.mail_signature_html)
          : buildQuoteCommsEmail(quote, remarks, settings?.quotation_comms, settings?.mail_signature_html);
      const attachedNames = [
        ...(attachQuote ? ["Quotation"] : []),
        ...picks.map((p) => p.label),
      ];
      const body = attachedNames.length
        ? `${mail.text}

[Attached: ${attachedNames.join(", ")}]`
        : mail.text;
      try {
        const built = [
          ...(attachQuote ? [await buildQuotePdf(quote.id, quote.reference)] : []),
          ...(picks.length ? await resolveShipmentAttachments(picks) : []),
        ];
        const attachments = built.length ? built : undefined;
        const { id } = await sendMail({
          to,
          cc,
          bcc: SUPPORT_BCC,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          attachments,
          fromName: input.fromName || settings?.mail_sender_name || undefined,
          replyTo: input.replyTo || settings?.mail_reply_to || undefined,
        });
        return db.createQuoteMessage({
          quote_id: quote.id,
          kind: "email",
          direction: "out",
          to_emails: to,
          cc_emails: cc,
          subject: mail.subject,
          body,
          remarks,
          status: "sent",
          provider_id: id,
          sent_at: new Date().toISOString(),
        });
      } catch (e) {
        // Still record the attempt so the thread shows it failed.
        await db.createQuoteMessage({
          quote_id: quote.id,
          kind: "email",
          direction: "out",
          to_emails: to,
          cc_emails: cc,
          subject: mail.subject,
          body,
          remarks,
          status: "failed",
          error: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    },
    onSuccess: (_m, input) => {
      qc.invalidateQueries({ queryKey: ["quote_messages", input.quote.id] });
      qc.invalidateQueries({ queryKey: ["quote_messages", "sent-today"] });
    },
    onError: (_e, input) =>
      qc.invalidateQueries({ queryKey: ["quote_messages", input.quote.id] }),
  });
}

export function useAddQuoteNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { quoteId: string; body: string }) =>
      db.createQuoteMessage({
        quote_id: input.quoteId,
        kind: "note",
        direction: "out",
        body: input.body,
        status: "sent",
      }),
    onSuccess: (_m, input) =>
      qc.invalidateQueries({ queryKey: ["quote_messages", input.quoteId] }),
  });
}

/* ---------- Customer Portal ---------- */
export function useMyProfile() {
  return useQuery({ queryKey: ["my_profile"], queryFn: db.getMyProfile });
}
export function useCreateClientInvite() {
  return useMutation({
    mutationFn: ({ clientId, email }: { clientId: string; email?: string | null }) =>
      db.createClientInvite(clientId, email),
  });
}
export function useInvite(token: string | undefined) {
  return useQuery({
    queryKey: ["invite", token],
    queryFn: () => db.getInvite(token as string),
    enabled: Boolean(token),
    retry: false,
  });
}
export function usePendingPortalSignups() {
  return useQuery({
    queryKey: ["pending_portal_signups"],
    queryFn: db.listPendingPortalSignups,
  });
}
export function useApprovePortalSignup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ profileId, clientId }: { profileId: string; clientId: string }) =>
      db.approvePortalSignup(profileId, clientId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pending_portal_signups"] }),
  });
}
export function useRejectPortalSignup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (profileId: string) => db.rejectPortalSignup(profileId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["pending_portal_signups"] }),
  });
}
export function usePortalUsers() {
  return useQuery({ queryKey: ["portal_users"], queryFn: db.listPortalUsers });
}
export function useRevokePortalAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (profileId: string) => db.revokePortalAccess(profileId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["portal_users"] }),
  });
}
export function useRestorePortalAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (profileId: string) => db.restorePortalAccess(profileId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["portal_users"] }),
  });
}
export function useSetPortalPermissions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      profileId,
      permissions,
    }: {
      profileId: string;
      permissions: Profile["portal_permissions"];
    }) => db.setPortalPermissions(profileId, permissions),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["portal_users"] }),
  });
}
export function useSendPortalPasswordReset() {
  return useMutation({ mutationFn: (email: string) => db.sendPortalPasswordReset(email) });
}
export function useAnnouncements() {
  return useQuery({ queryKey: ["announcements"], queryFn: db.listAnnouncements });
}
export function usePublishedAnnouncements() {
  return useQuery({
    queryKey: ["published_announcements"],
    queryFn: db.listPublishedAnnouncements,
  });
}
export function useCreateAnnouncement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { title: string; body?: string | null; image_url?: string | null }) =>
      db.createAnnouncement(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["announcements"] }),
  });
}
export function useUpdateAnnouncement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      patch,
    }: {
      id: string;
      patch: Partial<Pick<PortalAnnouncement, "title" | "body" | "image_url" | "published">>;
    }) => db.updateAnnouncement(id, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["announcements"] }),
  });
}
export function useDeleteAnnouncement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => db.deleteAnnouncement(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["announcements"] }),
  });
}
export function useMyQuotes() {
  return useQuery({ queryKey: ["my_quotes"], queryFn: db.listMyQuotes });
}
export function useMyQuoteLines(quoteId: string | undefined) {
  return useQuery({
    queryKey: ["my_quote_lines", quoteId],
    queryFn: () => db.listMyQuoteLines(quoteId as string),
    enabled: Boolean(quoteId),
  });
}
export function useMyJobs() {
  return useQuery({ queryKey: ["my_jobs"], queryFn: db.listMyJobs });
}
/** Portal tracking, polled (a client can't subscribe to job_tracking under
 *  RLS; refetching every 2 min is plenty for a customer view). */
export function useMyJobTracking() {
  return useQuery({
    queryKey: ["my_job_tracking"],
    queryFn: db.listMyJobTracking,
    refetchInterval: 120_000,
  });
}
export function useUploadMyShipmentDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { jobId: string; file: File; docType: string; houseId?: string | null }) =>
      db.uploadMyShipmentDocument(v.jobId, v.file, v.docType, v.houseId),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["my_documents", v.jobId] });
      qc.invalidateQueries({ queryKey: ["my_documents_all"] });
    },
  });
}
export function useDeleteMyShipmentDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; jobId: string }) => db.deleteMyShipmentDocument(v.id),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["my_documents", v.jobId] });
      qc.invalidateQueries({ queryKey: ["my_documents_all"] });
    },
  });
}
/** When each Shipment Status was set (client_job_status_history, 0166). */
export function useMyStatusHistory(jobId: string | undefined) {
  return useQuery({
    queryKey: ["my_status_history", jobId],
    enabled: Boolean(jobId),
    queryFn: async () => {
      const r = await supabase
        .from("client_job_status_history")
        .select("status, changed_at")
        .eq("job_id", jobId as string)
        .order("changed_at", { ascending: true });
      if (r.error) return [] as { status: string; changed_at: string }[]; // before 0166
      return (r.data ?? []) as { status: string; changed_at: string }[];
    },
  });
}
export function useMyJobEvents(jobId: string | undefined) {
  return useQuery({
    queryKey: ["my_job_events", jobId],
    queryFn: () => db.listMyJobEvents(jobId as string),
    enabled: Boolean(jobId),
  });
}
export function useMyTrackingEvents(jobId: string | undefined) {
  return useQuery({
    queryKey: ["my_tracking_events", jobId],
    queryFn: () => db.listMyTrackingEvents(jobId as string),
    enabled: Boolean(jobId),
    refetchInterval: 120_000,
  });
}
export function useMyMessages(jobId: string | undefined) {
  return useQuery({
    queryKey: ["my_messages", jobId],
    queryFn: () => db.listMyMessages(jobId as string),
    enabled: Boolean(jobId),
  });
}
export function useSendMyMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { jobId: string; body: string }) =>
      db.sendMyMessage(input.jobId, input.body),
    onSuccess: (_v, input) =>
      qc.invalidateQueries({ queryKey: ["my_messages", input.jobId] }),
  });
}
export function useMyDocuments(jobId: string | undefined) {
  return useQuery({
    queryKey: ["my_documents", jobId],
    queryFn: () => db.listMyDocuments(jobId as string),
    enabled: Boolean(jobId),
  });
}
/** Every document across all of this client's shipments, Invoices tab. */
export function useMyDocumentsAll() {
  return useQuery({
    queryKey: ["my_documents_all"],
    queryFn: db.listMyDocumentsAll,
  });
}
/** "Customer Party", shippers used on this client's own shipments. */
export function useMySuppliers() {
  return useQuery({ queryKey: ["my_suppliers"], queryFn: db.listMySuppliers });
}
export function useSaveMyShipper() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: ClientSupplierInput }) => db.saveMyShipper(id, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["my_suppliers"] }),
  });
}
export function useDeleteMyShipper() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteMyShipper,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["my_suppliers"] }),
  });
}
/** "Tariff Sheet", the internal rate sheet, sell-only. */
export function useMyRateSheet() {
  return useQuery({ queryKey: ["my_rate_sheet"], queryFn: db.listMyRateSheet });
}

/* ---------- Rates & Tariff Sheet ---------- */
export function useRateSheet() {
  return useQuery({ queryKey: ["rate_sheet"], queryFn: db.listRateSheet });
}
export function useSaveRateSheetItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: RateSheetPatch }) =>
      db.saveRateSheetItem(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rate_sheet"] }),
  });
}
export function useDeleteRateSheetItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteRateSheetItem,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rate_sheet"] }),
  });
}
export function useUpdateRateSheetItemsBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: RateSheetPatch }) =>
      db.updateRateSheetItemsBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["rate_sheet"] }),
  });
}

/* ---------- Sales CRM: Leads ---------- */
export function useLeadStatuses() {
  return useQuery({ queryKey: ["lead_statuses"], queryFn: db.listLeadStatuses });
}
export function useSaveLeadStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: LeadStatusPatch }) =>
      db.saveLeadStatus(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["lead_statuses"] }),
  });
}
export function useDeleteLeadStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteLeadStatus,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["lead_statuses"] }),
  });
}
export function useLeadSources() {
  return useQuery({ queryKey: ["lead_sources"], queryFn: db.listLeadSources });
}
export function useSaveLeadSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: LeadSourcePatch }) =>
      db.saveLeadSource(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["lead_sources"] }),
  });
}
export function useDeleteLeadSource() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteLeadSource,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["lead_sources"] }),
  });
}
export function useLeads() {
  return useQuery({ queryKey: ["leads"], queryFn: db.listLeads });
}
export function useSaveLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: LeadPatch }) =>
      db.saveLead(input.id, input.patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
    },
  });
}
export function useDeleteLead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteLead,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["leads"] }),
  });
}
export function useUpdateLeadsBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: LeadPatch }) =>
      db.updateLeadsBulk(input.ids, input.patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leads"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
    },
  });
}
export function useCreateLeadsBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.createLeadsBulk,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["leads"] }),
  });
}
export function useLeadContacts(leadId: string | undefined) {
  return useQuery({
    queryKey: ["lead_contacts", leadId],
    queryFn: () => db.listLeadContacts(leadId as string),
    enabled: !!leadId,
  });
}
export function useReplaceLeadContacts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { leadId: string; contacts: LeadContactDraft[] }) =>
      db.replaceLeadContacts(input.leadId, input.contacts),
    onSuccess: (_d, input) =>
      qc.invalidateQueries({ queryKey: ["lead_contacts", input.leadId] }),
  });
}

/* ---------- Sales CRM: Opportunities ---------- */
export function useOpportunities() {
  return useQuery({ queryKey: ["opportunities"], queryFn: db.listOpportunities });
}
export function useCreateOpportunity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: OpportunityPatch) => db.createOpportunity(patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["opportunities"] }),
  });
}
export function useUpdateOpportunity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: OpportunityPatch }) =>
      db.updateOpportunity(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["opportunities"] }),
  });
}
export function useDeleteOpportunity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteOpportunity,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["opportunities"] }),
  });
}

/* ---------- Sales CRM: Mail Templates ---------- */
export function useMailTemplates() {
  return useQuery({ queryKey: ["mail_templates"], queryFn: db.listMailTemplates });
}
export function useSaveMailTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: MailTemplatePatch }) =>
      db.saveMailTemplate(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail_templates"] }),
  });
}
export function useDeleteMailTemplate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteMailTemplate,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail_templates"] }),
  });
}
export function useUploadMailAsset() {
  return useMutation({ mutationFn: db.uploadMailAsset });
}

/* ---------- Sales CRM: Media library ---------- */
export function useMediaAssets() {
  return useQuery({ queryKey: ["media_assets"], queryFn: db.listMediaAssets });
}
export function useUploadMediaAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { file: File; folder: string }) =>
      db.uploadMediaAsset(input.file, input.folder),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_assets"] }),
  });
}
export function useRecordMediaAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.recordMediaAsset,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_assets"] }),
  });
}
export function useDeleteMediaAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteMediaAsset,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_assets"] }),
  });
}
export function useRenameMediaAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      db.renameMediaAsset(input.id, input.name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_assets"] }),
  });
}
export function useMoveMediaAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; folder: string }) =>
      db.moveMediaAsset(input.id, input.folder),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_assets"] }),
  });
}
export function useCopyMediaAsset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { asset: Parameters<typeof db.copyMediaAsset>[0]; folder: string }) => db.copyMediaAsset(input.asset, input.folder),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_assets"] }),
  });
}
export function useMediaFolders() {
  return useQuery({ queryKey: ["media_folders"], queryFn: db.listMediaFolders });
}
export function useCreateMediaFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.createMediaFolder,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_folders"] }),
  });
}
export function useRenameMediaFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { oldName: string; newName: string }) =>
      db.renameMediaFolder(input.oldName, input.newName),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["media_folders"] });
      qc.invalidateQueries({ queryKey: ["media_assets"] });
    },
  });
}
export function useDeleteMediaFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteMediaFolder,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["media_folders"] }),
  });
}

/* ---------- Sales CRM: Mail Campaigns ---------- */
export function useMailCampaigns() {
  return useQuery({ queryKey: ["mail_campaigns"], queryFn: db.listMailCampaigns });
}
export function useMailCampaignRecipients(campaignId: string | undefined) {
  return useQuery({
    queryKey: ["mail_campaign_recipients", campaignId],
    queryFn: () => db.listMailCampaignRecipients(campaignId as string),
    enabled: !!campaignId,
  });
}
export function useAllCampaignRecipients() {
  return useQuery({
    queryKey: ["mail_campaign_recipients", "all"],
    queryFn: db.listAllCampaignRecipients,
  });
}
export function useDeleteMailCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteMailCampaign,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail_campaigns"] }),
  });
}

/* ---------- Sales CRM: Follow-up workflows ---------- */
export function useFollowUpRules() {
  return useQuery({ queryKey: ["follow_up_rules"], queryFn: db.listFollowUpRules });
}
export function useSaveFollowUpRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: FollowUpRulePatch }) =>
      db.saveFollowUpRule(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["follow_up_rules"] }),
  });
}
export function useDeleteFollowUpRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteFollowUpRule,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["follow_up_rules"] }),
  });
}
export function useUpdateFollowUpRulesBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: FollowUpRulePatch }) =>
      db.updateFollowUpRulesBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["follow_up_rules"] }),
  });
}
export function useFollowUpLog() {
  return useQuery({ queryKey: ["follow_up_log"], queryFn: db.listFollowUpLog });
}
export function useRunDueFollowUps() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.runDueFollowUps,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["follow_up_log"] }),
  });
}

/* ---------- Sales CRM: Web contact forms ---------- */
export function useWebForms() {
  return useQuery({ queryKey: ["web_forms"], queryFn: db.listWebForms });
}
export function useSaveWebForm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; patch: WebFormPatch }) =>
      db.saveWebForm(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["web_forms"] }),
  });
}
export function useDeleteWebForm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteWebForm,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["web_forms"] }),
  });
}
export function useWebFormSubmissions(formId: string | undefined) {
  return useQuery({
    queryKey: ["web_form_submissions", formId],
    queryFn: () => db.listWebFormSubmissions(formId as string),
    enabled: !!formId,
  });
}

interface ScheduleCampaignInput {
  templateId: string | null;
  name: string;
  subject: string;
  body: string;
  recipients: Array<{ leadId: string; email: string; name: string; company: string }>;
  /** ISO timestamp the server should send at. */
  scheduledAt: string;
}

/** Schedules a campaign for server-side sending (migration 0116): renders
 *  every recipient's final subject / HTML / text now (merge fields,
 *  signature, unsubscribe link), stores them, then marks the campaign
 *  'scheduled' -- pg_cron delivers it at scheduledAt, no tab needs to stay
 *  open. */
export function useScheduleCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: ScheduleCampaignInput) => {
      const { templateId, name, subject, body, recipients, scheduledAt } = input;
      const settings = await db.getCompanySettings().catch(() => null);
      const bodyWithSig =
        settings && settings.mail_signature_html.trim()
          ? `${body}<br><br>${settings.mail_signature_html}`
          : body;
      // Draft first, so the cron job can't pick it up half-rendered.
      const campaign = await db.createMailCampaign({
        template_id: templateId,
        name,
        subject,
        body,
        status: "draft",
        recipient_filter: {},
        scheduled_at: scheduledAt,
        from_name: settings?.mail_sender_name || null,
        reply_to: settings?.mail_reply_to || null,
      });
      try {
        const rows = await db.createMailCampaignRecipients(
          recipients.map((r) => ({
            campaign_id: campaign.id,
            lead_id: r.leadId,
            email: r.email,
          })),
        );
        await db.saveRenderedCampaignRecipients(
          rows.map((row) => {
            const recipient = recipients.find((r) => r.leadId === row.lead_id);
            const mergeCtx = {
              name: recipient?.name || "",
              company: recipient?.company || "",
              unsubscribeUrl: `${PUBLIC_APP_URL}/unsubscribe?r=${row.id}`,
            };
            const html = linkifyHtml(resolveMergeFields(bodyWithSig, mergeCtx));
            return {
              id: row.id,
              campaign_id: campaign.id,
              email: row.email,
              subject: resolveMergeFields(subject, mergeCtx),
              html,
              body_text: htmlToText(html),
            };
          }),
        );
        await db.updateMailCampaign(campaign.id, { status: "scheduled" });
      } catch (e) {
        await db.deleteMailCampaign(campaign.id).catch(() => undefined);
        throw e;
      }
      return campaign;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mail_campaigns"] });
      qc.invalidateQueries({ queryKey: ["mail_campaign_recipients"] });
    },
  });
}

/** Reschedule / send-now / cancel a scheduled campaign. */
export function useUpdateMailCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: MailCampaignPatch }) =>
      db.updateMailCampaign(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mail_campaigns"] }),
  });
}

interface SendCampaignInput {
  templateId: string | null;
  name: string;
  subject: string;
  body: string;
  recipients: Array<{ leadId: string; email: string; name: string; company: string }>;
  onProgress?: (sent: number, total: number) => void;
}

/** Creates the campaign + recipient rows, then sends one email per
 *  recipient (small concurrency window) through the same Resend proxy
 *  Shipment Comms uses. Runs entirely from the browser -- the tab must
 *  stay open until it finishes; there's no server-side queue yet. */
export function useSendCampaign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: SendCampaignInput) => {
      const { templateId, name, subject, body, recipients, onProgress } = input;
      const settings = await db.getCompanySettings().catch(() => null);
      const fromName = settings?.mail_sender_name || undefined;
      const replyTo = settings?.mail_reply_to || undefined;
      const bodyWithSig =
        settings && settings.mail_signature_html.trim()
          ? `${body}<br><br>${settings.mail_signature_html}`
          : body;
      const campaign = await db.createMailCampaign({
        template_id: templateId,
        name,
        subject,
        body,
        status: "sending",
        recipient_filter: {},
      });
      const rows = await db.createMailCampaignRecipients(
        recipients.map((r) => ({
          campaign_id: campaign.id,
          lead_id: r.leadId,
          email: r.email,
        })),
      );

      let sentCount = 0;
      let failedCount = 0;
      const CONCURRENCY = 5;
      let cursor = 0;
      async function worker() {
        while (cursor < rows.length) {
          const i = cursor++;
          const row = rows[i];
          const recipient = recipients.find((r) => r.leadId === row.lead_id);
          const unsubscribeUrl = `${PUBLIC_APP_URL}/unsubscribe?r=${row.id}`;
          const mergeCtx = {
            name: recipient?.name || "",
            company: recipient?.company || "",
            unsubscribeUrl,
          };
          const html = linkifyHtml(resolveMergeFields(bodyWithSig, mergeCtx));
          const finalSubject = resolveMergeFields(subject, mergeCtx);
          try {
            const { id } = await sendMail({
              to: [row.email],
              subject: finalSubject,
              html,
              text: htmlToText(html),
              fromName,
              replyTo,
              unsubscribeUrl: `${PUBLIC_APP_URL}/api/unsubscribe?r=${row.id}`,
            });
            await db.updateMailCampaignRecipient(row.id, {
              status: "sent",
              provider_id: id,
              sent_at: new Date().toISOString(),
            });
          } catch (e) {
            failedCount++;
            await db.updateMailCampaignRecipient(row.id, {
              status: "failed",
              error: e instanceof Error ? e.message : "Send failed",
            });
          }
          sentCount++;
          onProgress?.(sentCount, rows.length);
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker),
      );

      // "failed" only when NOTHING went out -- a partial failure still
      // means real mail was sent, so the campaign counts as sent overall
      // (the per-recipient breakdown in the detail view shows the rest).
      await db.updateMailCampaign(campaign.id, {
        status: failedCount === rows.length ? "failed" : "sent",
        sent_at: new Date().toISOString(),
      });
      return campaign;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["mail_campaigns"] });
      qc.invalidateQueries({ queryKey: ["mail_campaign_recipients"] });
    },
  });
}

/* ---------- CRM ---------- */
export function useMessagesForJobs(jobIds: string[]) {
  return useQuery({
    queryKey: ["messages", "byJobs", jobIds],
    queryFn: () => db.listMessagesForJobs(jobIds),
    enabled: jobIds.length > 0,
  });
}
export function useShipmentDocumentsForJobs(jobIds: string[]) {
  return useQuery({
    queryKey: ["shipment_documents", "byJobs", jobIds],
    queryFn: () => db.listShipmentDocumentsForJobs(jobIds),
    enabled: jobIds.length > 0,
  });
}

/* ---------- Settings ---------- */
export function useCompanySettings() {
  return useQuery({
    queryKey: ["company_settings"],
    queryFn: db.getCompanySettings,
  });
}
/** Company settings with the editable tier margins (0130) applied to
 *  RATE_TIERS, call in any page that shows or uses a tier's margin. */
export function useTierMargins() {
  const q = useCompanySettings();
  if (q.data?.tier_margins) applyTierMargins(q.data.tier_margins);
  return q;
}
/** The signed-in login's permissions (0131): `can("rates")` etc. Admin is
 *  always allowed; until the RPC answers (or before 0131 is applied) the
 *  role's built-in default is used. */
export function useCan() {
  const profileQ = useMyProfile();
  const q = useQuery({ queryKey: ["my_permissions"], queryFn: db.getMyPermissions, retry: false });
  const role = profileQ.data?.role;
  return (key: PermKey): boolean => {
    if (role === "admin") return true;
    const v = q.data?.[key];
    if (typeof v === "boolean") return v;
    if (role === "user") return (DEFAULT_ROLE_PERMISSIONS.user as Record<string, boolean>)[key] ?? false;
    if (role === "partner")
      return (DEFAULT_ROLE_PERMISSIONS.partner as Record<string, boolean>)[key] ?? false;
    return false;
  };
}
/** Changes a tier's margin; every trade-route sheet of that tier follows. */
export function useSetTierMargin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ tier, margin }: { tier: RateTierId; margin: number }) =>
      db.setTierMargin(tier, margin),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["company_settings"] });
      qc.invalidateQueries({ queryKey: ["tariff_sheets"] });
    },
  });
}
/** Document Vault document types with the company's edited titles (0140). */
export function useDocumentTypes() {
  const q = useCompanySettings();
  return documentTypes(q.data?.doc_titles);
}
export function useUpdateCompanySettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: CompanySettingsPatch) => db.updateCompanySettings(patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["company_settings"] }),
  });
}
export function useProfiles() {
  return useQuery({ queryKey: ["profiles"], queryFn: db.listProfiles });
}
export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: ProfilePatch }) =>
      db.updateProfile(input.id, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["profiles"] }),
  });
}
export function useDeleteLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => db.deleteLogin(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["profiles"] });
      qc.invalidateQueries({ queryKey: ["pending_portal_signups"] });
      qc.invalidateQueries({ queryKey: ["portal_users"] });
    },
  });
}
export function useUpdateProfilesBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: ProfilePatch }) =>
      db.updateProfilesBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["profiles"] }),
  });
}

/* ---------- Document Vault ---------- */
export function useShipmentDocuments(jobId: string | undefined) {
  return useQuery({
    queryKey: ["shipment_documents", jobId],
    queryFn: () => db.listShipmentDocuments(jobId as string),
    enabled: Boolean(jobId),
  });
}
export function useUploadShipmentDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      jobId: string;
      file: File;
      docType?: string | null;
      visibleToClient?: boolean;
    }) =>
      db.uploadShipmentDocument(
        input.jobId,
        input.file,
        input.docType,
        input.visibleToClient,
      ),
    onSuccess: (_d, input) =>
      qc.invalidateQueries({ queryKey: ["shipment_documents", input.jobId] }),
  });
}
export function useUpdateShipmentDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      jobId: string;
      patch: Parameters<typeof db.updateShipmentDocument>[1];
    }) => db.updateShipmentDocument(input.id, input.patch),
    onSuccess: (_d, input) =>
      qc.invalidateQueries({ queryKey: ["shipment_documents", input.jobId] }),
  });
}
export function useDeleteShipmentDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (doc: ShipmentDocument) => db.deleteShipmentDocument(doc),
    onSuccess: (_v, doc) =>
      qc.invalidateQueries({ queryKey: ["shipment_documents", doc.job_id] }),
  });
}

/* ---------- Jobs ---------- */
export function useJobs() {
  return useQuery({ queryKey: ["jobs"], queryFn: db.listJobs });
}
export function useUpdateJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: JobPatch }) =>
      db.updateJob(input.id, input.patch),
    onSuccess: () => refreshShipmentData(qc),
  });
}
export function useDeleteJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteJob,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["jobs"] }),
  });
}
/** Shipment back to Quote Sent (removes it from Active Shipments). */
export function useRevertJobToQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.revertJobToQuote,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["jobs"] });
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["ops_tasks"] });
    },
  });
}
export function useUpdateJobsBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: JobPatch }) =>
      db.updateJobsBulk(input.ids, input.patch),
    onSuccess: () => refreshShipmentData(qc),
  });
}
/** Duplicate a shipment together with its quote (see db.duplicateJobQuote). */
export function useDuplicateJobQuote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (job: Job) => db.duplicateJobQuote(job),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}
/** Give a quote-less shipment its own linked quote (see db.createQuoteForJob). */
export function useCreateQuoteForJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (job: Job) => db.createQuoteForJob(job),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["quotes"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}
export function useCreateJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: JobInsert) => db.createJob(values),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["jobs"] }),
  });
}
export function useSetJobMilestone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { jobId: string; milestone: Milestone; note?: string }) =>
      db.setJobMilestone(input.jobId, input.milestone, input.note),
    onSuccess: () => refreshShipmentData(qc),
  });
}

/* ---------- Per-user table column layout ---------- */

export function useTablePrefs(tableKey: string) {
  return useQuery({
    queryKey: ["ui_table_prefs", tableKey],
    queryFn: () => db.getTablePrefs(tableKey),
    staleTime: 5 * 60_000,
  });
}
export function useSaveTablePrefs(tableKey: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (layout: UiTableLayout) => db.saveTablePrefs(tableKey, layout),
    onMutate: (layout) => {
      qc.setQueryData(["ui_table_prefs", tableKey], layout);
    },
  });
}

/* ---------- Partner rate structures ---------- */

export function usePartnerRateStructures(kind: PartnerKind, partnerId: string | null) {
  return useQuery({
    queryKey: ["partner_rate_structures", kind, partnerId],
    queryFn: () => db.listPartnerRateStructures(kind, partnerId as string),
    enabled: !!partnerId,
  });
}
export function useSavePartnerRateStructure() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.savePartnerRateStructure,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["partner_rate_structures"] }),
  });
}
/* ---------- Partner rate sheets + tier rate sheets (0119) ---------- */

export function usePartnerRateSheets(kind: PartnerKind, partnerId: string | null) {
  return useQuery({
    queryKey: ["partner_rate_sheets", kind, partnerId],
    queryFn: () => db.listPartnerRateSheets(kind, partnerId as string),
    enabled: !!partnerId,
  });
}
/* ---------- Admin Inbox (0134) ---------- */
/** After a change in the Inbox: make it on the mail server straight away
 *  when the mailbox is two-way (0227); the every-minute sync is the fallback. */
let pushTimer: number | undefined;
function schedulePush(qc: QueryClient) {
  const mb = qc.getQueryData<Mailbox | null>(["my_mailbox"]);
  if (!mb?.write_back) return;
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    void db.pushInbox().then(() => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["my_mailbox"] });
    });
  }, 1200);
}
/** Your own mailbox (0227): null when none is connected; an error before 0227. */
export function useMyMailbox(enabled = true) {
  return useQuery({ queryKey: ["my_mailbox"], queryFn: db.getMyMailbox, enabled, retry: false, refetchInterval: 60_000 });
}
export function useMailboxFolders(mailboxId: string | null | undefined) {
  return useQuery({
    queryKey: ["mailbox_folders", mailboxId],
    queryFn: () => db.listMailboxFolders(mailboxId as string),
    enabled: !!mailboxId,
    refetchInterval: 120_000,
  });
}
export function useUpdateMailbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: MailboxPatch }) => db.updateMailbox(input.id, input.patch),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["my_mailbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_state"] });
    },
  });
}
export function useSetFolderHidden() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { mailboxId: string; path: string; hidden: boolean }) =>
      db.setFolderHidden(input.mailboxId, input.path, input.hidden),
    onMutate: ({ mailboxId, path, hidden }) => {
      qc.setQueryData<MailboxFolder[]>(["mailbox_folders", mailboxId], (rows) =>
        rows?.map((f) => (f.path === path ? { ...f, hidden_by_user: hidden } : f)),
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["mailbox_folders"] }),
  });
}
export function useCreateMailFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.createMailFolder,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mailbox_folders"] }),
  });
}
export function useConnectMailbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.connectMailbox,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my_mailbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_state"] });
      qc.invalidateQueries({ queryKey: ["inbox"] });
    },
  });
}
export function useInbox(enabled = true) {
  // Every 30s while open: the server syncs the mailbox every minute (0183).
  return useQuery({ queryKey: ["inbox"], queryFn: db.listInbox, enabled, refetchInterval: 30_000 });
}
export function useSentMail(enabled = true) {
  return useQuery({ queryKey: ["inbox_sent"], queryFn: db.listSentMail, enabled, refetchInterval: 60_000 });
}
export function useInboxState(enabled = true) {
  return useQuery({ queryKey: ["inbox_state"], queryFn: db.getInboxState, enabled, refetchInterval: 60_000 });
}
export function useUpdateInboxMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; patch: InboxMessagePatch }) =>
      db.updateInboxMessage(input.id, input.patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_unread"] });
      schedulePush(qc);
    },
  });
}
/** One change on several messages, shown at once (the list updates before
 *  the server answers, and rolls back if it fails). */
export function useUpdateInboxMessages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: InboxMessagePatch }) => db.updateInboxMessages(input.ids, input.patch),
    onMutate: async ({ ids, patch }) => {
      await qc.cancelQueries({ queryKey: ["inbox"] });
      const before = qc.getQueryData<InboxMessage[]>(["inbox"]);
      const set = new Set(ids);
      qc.setQueryData<InboxMessage[]>(["inbox"], (rows) => rows?.map((m) => (set.has(m.id) ? { ...m, ...patch } : m)));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(["inbox"], ctx.before);
    },
    onSuccess: () => schedulePush(qc),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_unread"] });
      qc.invalidateQueries({ queryKey: ["inbox_search"] });
    },
  });
}
/** Link a whole conversation to a shipment, quotation, customer or supplier (0296). */
export function useLinkInbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { messageId: string; kind: InboxLinkKind; id: string | null }) => db.linkInbox(input.messageId, input.kind, input.id),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_search"] });
      qc.invalidateQueries({ queryKey: ["mail_history"] });
    },
  });
}
/* ---------- Rules, acknowledgements, filtered search (0299) ---------- */
export function useInboxRules(mailboxId: string | null | undefined) {
  return useQuery({ queryKey: ["inbox_rules", mailboxId], queryFn: () => db.listInboxRules(mailboxId as string), enabled: !!mailboxId });
}
export function useSaveInboxRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (row: Partial<InboxRule> & { mailbox_id: string }) => db.saveInboxRule(row),
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox_rules"] }),
  });
}
export function useDeleteInboxRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => db.deleteInboxRule(id),
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox_rules"] }),
  });
}
/** Motion AI's attachment readings for a conversation (0301). */
export function useInboxExtractions(mailboxId: string | null | undefined, threadKey: string | null | undefined) {
  return useQuery({
    queryKey: ["inbox_extractions", mailboxId, threadKey],
    queryFn: () => db.listInboxExtractions(mailboxId as string, threadKey as string),
    enabled: !!mailboxId && !!threadKey,
    staleTime: 30_000,
  });
}
export function useMarkInboxExtraction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; status: "used" | "dismissed" | "done"; note?: string }) => db.markInboxExtraction(v.id, v.status, v.note),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["inbox_extractions"] }),
  });
}
/** Unanswered asks per conversation (0300). */
export function useInboxOutstanding(enabled = true) {
  return useQuery({ queryKey: ["inbox_outstanding"], queryFn: db.listInboxOutstanding, enabled, staleTime: 60_000 });
}
export function useInboxAcks(enabled = true) {
  return useQuery({ queryKey: ["inbox_acks"], queryFn: db.listInboxAcks, enabled, staleTime: 60_000 });
}
/** Server search with filters: on when there are 3+ letters or any filter. */
export function useInboxSearchFiltered(term: string, filters: InboxSearchFilters, serverFilters: boolean, mailboxId: string | null) {
  return useQuery({
    queryKey: ["inbox_search", term, filters, mailboxId],
    queryFn: () => db.searchInboxFiltered(term, filters, mailboxId),
    enabled: term.length >= 3 || serverFilters,
    staleTime: 60_000,
  });
}
/* ---------- Follow-ups and scheduled send (0297) ---------- */
export function useInboxFollowups(enabled = true) {
  return useQuery({ queryKey: ["inbox_followups"], queryFn: db.listInboxFollowups, enabled, refetchInterval: 120_000 });
}
export function useSetInboxFollowup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (i: { messageId: string; due: string | null; ifNoReply?: boolean }) => db.setInboxFollowup(i.messageId, i.due, i.ifNoReply ?? true),
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox_followups"] }),
  });
}
export function useDoneInboxFollowup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => db.doneInboxFollowup(id),
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox_followups"] }),
  });
}
export function useInboxScheduled(enabled = true) {
  return useQuery({ queryKey: ["inbox_scheduled"], queryFn: db.listInboxScheduled, enabled, refetchInterval: 60_000 });
}
export function useCancelInboxScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: InboxScheduled) => db.cancelInboxScheduled(s),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["inbox_scheduled"] });
      qc.invalidateQueries({ queryKey: ["inbox_drafts"] });
    },
  });
}
export function useDeleteInboxScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: InboxScheduled) => db.deleteInboxScheduled(s),
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox_scheduled"] }),
  });
}
export function useSyncInbox() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.syncInbox,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["inbox_unread"] });
      qc.invalidateQueries({ queryKey: ["inbox_state"] });
    },
  });
}
/** Unread Inbox mail, polled every minute on every page (nav badge, alerts). */
export function useInboxUnread(enabled: boolean) {
  return useQuery({
    queryKey: ["inbox_unread"],
    queryFn: db.listInboxUnread,
    enabled,
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    retry: false,
  });
}
/** Menu counts (0184), every minute on every page; until 0184 is run the
 *  call fails and the menu simply shows no counts. */
export function useNavCounts() {
  return useQuery({
    queryKey: ["nav_counts"],
    queryFn: db.getNavCounts,
    refetchInterval: 60_000,
    retry: false,
  });
}
/** Inbox search across the whole history (3+ characters). */
export function useInboxSearch(term: string) {
  return useQuery({
    queryKey: ["inbox_search", term],
    queryFn: () => db.searchInbox(term),
    enabled: term.length >= 3,
    staleTime: 60_000,
  });
}
/** Inbox drafts (0180). Errors (migration not run yet) just mean no drafts. */
export function useInboxDrafts(enabled = true) {
  return useQuery({ queryKey: ["inbox_drafts"], queryFn: db.listInboxDrafts, enabled, retry: false });
}
export function useDeleteInboxDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteInboxDraft,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["inbox_drafts"] }),
  });
}

/** Every partner rate sheet, loaded only when `enabled` (Rate list route filter). */
export function useAllPartnerRateSheets(enabled: boolean) {
  return useQuery({
    queryKey: ["partner_rate_sheets", "all"],
    queryFn: db.listAllPartnerRateSheets,
    enabled,
  });
}
export function useSavePartnerRateSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.savePartnerRateSheet,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["partner_rate_sheets"] });
      qc.invalidateQueries({ queryKey: ["partner_sheet_history"] });
      // Saving a sheet adds its ports / route country to the partner's
      // coverage (trigger, 0127).
      for (const k of ["agents", "transporters", "clearing_agents", "destination_agents", "my_partner"])
        qc.invalidateQueries({ queryKey: [k] });
    },
  });
}
export function useDeletePartnerRateSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deletePartnerRateSheet,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["partner_rate_sheets"] }),
  });
}
/* ---------- Partner portal (0121) ---------- */

export function useMyPartner(enabled = true) {
  return useQuery({ queryKey: ["my_partner"], queryFn: db.getMyPartner, enabled });
}
export function usePartnerInvites(kind: PartnerKind, partnerId: string) {
  return useQuery({
    queryKey: ["partner_invites", kind, partnerId],
    queryFn: () => db.listPartnerInvites(kind, partnerId),
  });
}
export function useCreatePartnerInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.createPartnerInvite,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["partner_invites"] }),
  });
}
export function useDeletePartnerInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deletePartnerInvite,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["partner_invites"] }),
  });
}
export function usePartnerUsers(kind: PartnerKind, partnerId: string) {
  return useQuery({
    queryKey: ["partner_users", kind, partnerId],
    queryFn: () => db.listPartnerUsers(kind, partnerId),
  });
}
/** Under "profiles" so a permission change (useUpdateProfile) refreshes it. */
export function useSupplierLogins() {
  return useQuery({
    queryKey: ["profiles", "supplier_logins"],
    queryFn: () => db.listSupplierLogins(),
    retry: false,
  });
}
export function usePartnerLoginActivity(kind: PartnerKind, partnerId: string) {
  return useQuery({
    queryKey: ["partner_login_activity", kind, partnerId],
    queryFn: () => db.listPartnerLoginActivity(kind, partnerId),
    retry: false,
  });
}
export function useSetPartnerAccess() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { profileId: string; enabled: boolean }) =>
      db.setPartnerAccess(input.profileId, input.enabled),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["partner_users"] }),
  });
}
export function usePartnerSheetHistory(sheetId: string | null) {
  return useQuery({
    queryKey: ["partner_sheet_history", sheetId],
    queryFn: () => db.listPartnerSheetHistory(sheetId as string),
    enabled: !!sheetId,
  });
}

export function useTariffSheets() {
  return useQuery({ queryKey: ["tariff_sheets"], queryFn: db.listTariffSheets });
}
export function useSaveTariffSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.saveTariffSheet,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tariff_sheets"] }),
  });
}
export function useUpdateTariffSheetsBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { ids: string[]; patch: Partial<TariffSheetDraft> }) =>
      db.updateTariffSheetsBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tariff_sheets"] }),
  });
}
export function useDeleteTariffSheetsBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteTariffSheetsBulk,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tariff_sheets"] }),
  });
}
export function useDeleteTariffSheet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteTariffSheet,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["tariff_sheets"] }),
  });
}

export function useDeletePartnerRateStructure() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deletePartnerRateStructure,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["partner_rate_structures"] }),
  });
}

/* ---------- Personal Vault (Control Tower) ---------- */

export function useVaultBudget() {
  return useQuery({ queryKey: ["vault_budget"], queryFn: db.listVaultBudget });
}
export function useSaveVaultBudgetEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: VaultBudgetDraft & { scope?: VaultBudgetEntry["scope"] };
    }) => db.saveVaultBudgetEntry(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vault_budget"] }),
  });
}
export function useDeleteVaultBudgetEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteVaultBudgetEntry,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vault_budget"] }),
  });
}

export function useVaultTodos() {
  return useQuery({ queryKey: ["vault_todos"], queryFn: db.listVaultTodos });
}
export function useAddVaultTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      title: string;
      forecasted: number;
      transferred_to: string;
      scope: VaultBudgetScope;
    }) => db.addVaultTodo(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vault_todos"] });
      qc.invalidateQueries({ queryKey: ["vault_budget"] });
    },
  });
}
export function useUpdateVaultTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id: string;
      patch: Partial<
        Pick<
          VaultTodo,
          "title" | "forecasted" | "transferred_to" | "done" | "sort_order"
        >
      >;
    }) => db.updateVaultTodo(input.id, input.patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vault_todos"] });
      qc.invalidateQueries({ queryKey: ["vault_budget"] });
    },
  });
}
export function useDeleteVaultTodo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteVaultTodo,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["vault_todos"] });
      qc.invalidateQueries({ queryKey: ["vault_budget"] });
    },
  });
}

export function useVaultNotes() {
  return useQuery({ queryKey: ["vault_notes"], queryFn: db.listVaultNotes });
}
export function useSaveVaultNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      id?: string;
      values: Partial<VaultNoteDraft> & { title?: string; scope?: VaultBudgetScope };
    }) => db.saveVaultNote(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vault_notes"] }),
  });
}
export function useDeleteVaultNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteVaultNote,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vault_notes"] }),
  });
}
export function useUpdateVaultNotesBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      ids: string[];
      patch: Partial<Pick<VaultNote, "status" | "priority" | "due_date">>;
    }) => db.updateVaultNotesBulk(input.ids, input.patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vault_notes"] }),
  });
}
export function useDeleteVaultNotesBulk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.deleteVaultNotesBulk,
    onSuccess: () => qc.invalidateQueries({ queryKey: ["vault_notes"] }),
  });
}


/* ---------- Motion Inbox team work (0295) ---------- */
/** Every mailbox you work in (your own + shared ones you're a member of). */
export function useMyMailboxes(enabled = true) {
  return useQuery({ queryKey: ["my_mailboxes"], queryFn: db.listMyMailboxes, enabled, retry: false, refetchInterval: 120_000 });
}
/** Owners and statuses of conversations (empty before 0295). */
export function useInboxThreads(enabled = true) {
  return useQuery({ queryKey: ["inbox_threads"], queryFn: db.listInboxThreads, enabled, refetchInterval: 30_000 });
}
export function useSaveInboxThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.saveInboxThread,
    // Instant: the list and the rail counts follow the pick straight away.
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: ["inbox_threads"] });
      const prev = qc.getQueryData<InboxThread[]>(["inbox_threads"]);
      const list = prev ?? [];
      const i = list.findIndex((t) => t.mailbox_id === input.mailbox_id && t.thread_key === input.thread_key);
      const base: InboxThread =
        i >= 0
          ? list[i]
          : { mailbox_id: input.mailbox_id, thread_key: input.thread_key, assigned_to: null, assigned_at: null, status: "open", status_at: new Date().toISOString(), subject: input.subject };
      const next = { ...base, ...input.patch };
      qc.setQueryData<InboxThread[]>(["inbox_threads"], i >= 0 ? list.map((t, k) => (k === i ? next : t)) : [...list, next]);
      return { prev };
    },
    onError: (_e, _i, ctx) => {
      if (ctx?.prev) qc.setQueryData(["inbox_threads"], ctx.prev);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["inbox_threads"] }),
  });
}
export function useInboxNotes(mailboxId: string | null | undefined, threadKey: string | null | undefined) {
  return useQuery({
    queryKey: ["inbox_notes", mailboxId, threadKey],
    queryFn: () => db.listInboxNotes(mailboxId as string, threadKey as string),
    enabled: !!mailboxId && !!threadKey,
    refetchInterval: 30_000,
  });
}
export function useAddInboxNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: db.addInboxNote,
    onSettled: (_d, _e, v) => qc.invalidateQueries({ queryKey: ["inbox_notes", v.mailbox_id, v.thread_key] }),
  });
}
export function useDeleteInboxNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; mailbox_id: string; thread_key: string }) => db.deleteInboxNote(input.id),
    onSettled: (_d, _e, v) => qc.invalidateQueries({ queryKey: ["inbox_notes", v.mailbox_id, v.thread_key] }),
  });
}
export function useMailboxMembers(mailboxId: string | null | undefined) {
  return useQuery({
    queryKey: ["mailbox_members", mailboxId],
    queryFn: () => db.listMailboxMembers(mailboxId as string),
    enabled: !!mailboxId,
  });
}
export function useSetMailboxMembers() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { mailboxId: string; users: string[] }) => db.setMailboxMembers(input.mailboxId, input.users),
    onSettled: (_d, _e, v) => {
      qc.invalidateQueries({ queryKey: ["mailbox_members", v.mailboxId] });
      qc.invalidateQueries({ queryKey: ["my_mailboxes"] });
    },
  });
}
