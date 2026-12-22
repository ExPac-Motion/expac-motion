import type { VaultBudgetEntry, VaultBudgetDraft, VaultNote, VaultNoteDraft, VaultTodo } from "./types";
import { supabase, brandPublicUrl, brandStorageUrl } from "./supabase";
import type { PermKey } from "./permissions";
import type { InboxAck, InboxExtraction, InboxFollowup, InboxLinkKind, InboxOutstanding, InboxRule, InboxScheduled, InboxSearchFilters } from "./types";
import { duplicateQuoteDraft, quoteDraftFromJob } from "./quoteDraft";
import {
  insuranceAmount,
  packingTotals,
  resolveLines,
  volumetricFactor,
} from "./calc";
import type {
  SentMail,
  InboxMessage,
  InboxMessagePatch,
  InboxState,
  Mailbox,
  MailboxFolder,
  MailboxPatch,
  InboxThread,
  InboxNote,
  InboxDraft,
  InboxDraftFile,
  InboxDraftPatch,
  PartnerKind,
  PartnerRateStructure,
  PartnerRateStructureDraft,
  PartnerRateSheet,
  PartnerRateSheetChange,
  PartnerRateSheetDraft,
  PartnerInvite,
  PartnerUser,
  PartnerLoginActivity,
  SupplierLogin,
  MyPartner,
  RateTierId,
  TariffSheet,
  TariffSheetDraft,
  Client,
  CompanySettings,
  CompanySettingsPatch,
  Contact,
  ImportDutyDraft,
  ImportVatDuty,
  Job,
  JobInsert,
  JobPatch,
  JobTracking,
  TrackingEvent,
  ClientJobTracking,
  ClientTrackingEvent,
  TrackedShipment,
  Message,
  MessagePatch,
  QuoteMessage,
  QuoteMessagePatch,
  Milestone,
  NotificationState,
  OpsTask,
  OpsTaskPatch,
  ClientContact,
  PartnerContact,
  ClientDocument,
  ClientInvite,
  ClientJob,
  ClientMessage,
  ClientQuote,
  ClientQuoteLine,
  ClientRateSheetItem,
  ClientSupplier,
  ClientSupplierInput,
  ClientJobEvent,
  Profile,
  ProfilePatch,
  PortalUser,
  PortalAnnouncement,
  Quote,
  QuoteDraft,
  RateSheetItem,
  RateSheetPatch,
  ShipmentDocument,
  Supplier,
  Lead,
  LeadPatch,
  LeadContact,
  LeadContactDraft,
  LeadStatus,
  LeadStatusPatch,
  LeadSource,
  LeadSourcePatch,
  Opportunity,
  OpportunityPatch,
  MailTemplate,
  MailTemplatePatch,
  MediaAsset,
  MediaFolder,
  MailCampaign,
  MailCampaignPatch,
  MailCampaignRecipient,
  FollowUpRule,
  FollowUpRulePatch,
  FollowUpLogEntry,
  WebForm,
  WebFormPatch,
  WebFormSubmission,
  PublicWebForm,
  UiTableLayout,
  CustomsEvent,
  CustomsFile,
} from "./types";
import type { BrokerFile, CustomsAgentStat, CustomsExtraction } from "./customs";

function unwrap<T>({ data, error }: { data: T | null; error: unknown }): T {
  if (error) {
    const message =
      typeof error === "object" && error && "message" in error
        ? String((error as { message: unknown }).message)
        : "Request failed";
    throw new Error(message);
  }
  return data as T;
}

/* ---------- Clients ---------- */
// profiles relates to clients two ways (clients.sales_person_id -> profiles,
// and profiles.client_id -> clients for portal logins), so disambiguate the
// embed with the FK column hint.
const CLIENT_SELECT = "*, sales_person:profiles!sales_person_id(id,full_name)";
export async function listClients(): Promise<Client[]> {
  return unwrap(
    await supabase
      .from("clients")
      .select(CLIENT_SELECT)
      .order("company", { ascending: true }),
  );
}
/** Drop joined-only keys before a write hits the clients table. */
function clientColumns<T extends Record<string, unknown>>(input: T) {
  const { sales_person: _sp, ...cols } = input as T & { sales_person?: unknown };
  return cols;
}
export async function createClient(
  input: Omit<Client, "id" | "created_at">,
): Promise<Client> {
  return unwrap(
    await supabase
      .from("clients")
      .insert(clientColumns(input))
      .select(CLIENT_SELECT)
      .single(),
  );
}
export async function updateClient(
  id: string,
  input: Partial<Omit<Client, "id" | "created_at">>,
): Promise<Client> {
  return unwrap(
    await supabase
      .from("clients")
      .update(clientColumns(input))
      .eq("id", id)
      .select(CLIENT_SELECT)
      .single(),
  );
}
export async function deleteClient(id: string): Promise<void> {
  unwrap(await supabase.from("clients").delete().eq("id", id));
}

export async function listClientContacts(
  clientId: string,
): Promise<ClientContact[]> {
  return unwrap<ClientContact[]>(
    await supabase
      .from("client_contacts")
      .select("*")
      .eq("client_id", clientId)
      .order("created_at"),
  );
}

/* ---------- Partner contacts (0247) ---------- */
export async function listPartnerContacts(kind: PartnerKind, partnerId: string): Promise<PartnerContact[]> {
  return unwrap<PartnerContact[]>(
    await supabase
      .from("partner_contacts")
      .select("*")
      .eq("partner_kind", kind)
      .eq("partner_id", partnerId)
      .order("created_at"),
  );
}
export async function savePartnerContact(
  id: string | undefined,
  values: Omit<PartnerContact, "id" | "created_at">,
): Promise<void> {
  if (id) unwrap(await supabase.from("partner_contacts").update(values).eq("id", id));
  else unwrap(await supabase.from("partner_contacts").insert(values));
}
export async function deletePartnerContact(id: string): Promise<void> {
  unwrap(await supabase.from("partner_contacts").delete().eq("id", id));
}

/** Replace-all: the customer edit modal owns the full set of extra contacts. */
export async function replaceClientContacts(
  clientId: string,
  contacts: LeadContactDraft[],
): Promise<void> {
  unwrap(
    await supabase.from("client_contacts").delete().eq("client_id", clientId),
  );
  const rows = contacts
    .filter((c) => c.name.trim() || c.email.trim() || c.phone.trim())
    .map((c) => ({
      client_id: clientId,
      name: c.name.trim(),
      role: c.role.trim() || null,
      email: c.email.trim() || null,
      phone: c.phone.trim() || null,
    }));
  if (rows.length) unwrap(await supabase.from("client_contacts").insert(rows));
}

export type ContactTable =
  | "clients"
  | "suppliers"
  | "agents"
  | "transporters"
  | "clearing_agents"
  | "destination_agents";

/** Apply one patch to every listed contact (Bulk Edit on a contact book). */
export async function updateContactsBulk(
  table: ContactTable,
  ids: string[],
  patch: Partial<Omit<Contact, "id" | "created_at">>,
): Promise<void> {
  if (ids.length === 0) return;
  unwrap(await supabase.from(table).update(patch).in("id", ids).select("id"));
}

/* ---------- Suppliers ---------- */
export async function listSuppliers(): Promise<Supplier[]> {
  return unwrap(
    await supabase.from("suppliers").select("*").order("company", { ascending: true }),
  );
}
export async function createSupplier(
  input: Omit<Supplier, "id" | "created_at">,
): Promise<Supplier> {
  return unwrap(
    await supabase.from("suppliers").insert(input).select("*").single(),
  );
}
export async function updateSupplier(
  id: string,
  input: Partial<Omit<Supplier, "id" | "created_at">>,
): Promise<Supplier> {
  return unwrap(
    await supabase.from("suppliers").update(input).eq("id", id).select("*").single(),
  );
}
export async function deleteSupplier(id: string): Promise<void> {
  unwrap(await supabase.from("suppliers").delete().eq("id", id));
}

/* ---------- Agents ---------- */
export async function listAgents(): Promise<Contact[]> {
  return unwrap(
    await supabase.from("agents").select("*").order("company", { ascending: true }),
  );
}
export async function createAgent(
  input: Omit<Contact, "id" | "created_at">,
): Promise<Contact> {
  return unwrap(
    await supabase.from("agents").insert(input).select("*").single(),
  );
}
export async function updateAgent(
  id: string,
  input: Partial<Omit<Contact, "id" | "created_at">>,
): Promise<Contact> {
  return unwrap(
    await supabase.from("agents").update(input).eq("id", id).select("*").single(),
  );
}
export async function deleteAgent(id: string): Promise<void> {
  unwrap(await supabase.from("agents").delete().eq("id", id));
}

/* ---------- Transporters ---------- */
export async function listTransporters(): Promise<Contact[]> {
  return unwrap(
    await supabase
      .from("transporters")
      .select("*")
      .order("company", { ascending: true }),
  );
}
export async function createTransporter(
  input: Omit<Contact, "id" | "created_at">,
): Promise<Contact> {
  return unwrap(
    await supabase.from("transporters").insert(input).select("*").single(),
  );
}
export async function updateTransporter(
  id: string,
  input: Partial<Omit<Contact, "id" | "created_at">>,
): Promise<Contact> {
  return unwrap(
    await supabase
      .from("transporters")
      .update(input)
      .eq("id", id)
      .select("*")
      .single(),
  );
}
export async function deleteTransporter(id: string): Promise<void> {
  unwrap(await supabase.from("transporters").delete().eq("id", id));
}

/* ---------- Destination handling agents (0124) ---------- */
export async function listDestinationAgents(): Promise<Contact[]> {
  return unwrap(
    await supabase.from("destination_agents").select("*").order("company", { ascending: true }),
  );
}
export async function createDestinationAgent(
  input: Omit<Contact, "id" | "created_at">,
): Promise<Contact> {
  return unwrap(await supabase.from("destination_agents").insert(input).select("*").single());
}
export async function updateDestinationAgent(
  id: string,
  input: Partial<Omit<Contact, "id" | "created_at">>,
): Promise<Contact> {
  return unwrap(
    await supabase.from("destination_agents").update(input).eq("id", id).select("*").single(),
  );
}
export async function deleteDestinationAgent(id: string): Promise<void> {
  unwrap(await supabase.from("destination_agents").delete().eq("id", id));
}

/* ---------- Clearing agents ---------- */
export async function listClearingAgents(): Promise<Contact[]> {
  return unwrap(
    await supabase
      .from("clearing_agents")
      .select("*")
      .order("company", { ascending: true }),
  );
}
export async function createClearingAgent(
  input: Omit<Contact, "id" | "created_at">,
): Promise<Contact> {
  return unwrap(
    await supabase.from("clearing_agents").insert(input).select("*").single(),
  );
}
export async function updateClearingAgent(
  id: string,
  input: Partial<Omit<Contact, "id" | "created_at">>,
): Promise<Contact> {
  return unwrap(
    await supabase
      .from("clearing_agents")
      .update(input)
      .eq("id", id)
      .select("*")
      .single(),
  );
}
export async function deleteClearingAgent(id: string): Promise<void> {
  unwrap(await supabase.from("clearing_agents").delete().eq("id", id));
}

/* ---------- Quotes ---------- */
const QUOTE_SELECT =
  "*, quote_lines(*), packing_list_items(*), client:clients!quotes_client_id_fkey(id,company,email), lead:leads!quotes_lead_id_fkey(id,company,contact,email,phone,address,vat_no), supplier:suppliers(id,company,email), consignee:clients!quotes_consignee_id_fkey(id,company), consignee_lead:leads!quotes_consignee_lead_id_fkey(id,company), agent:agents(id,company), transporter:transporters(id,company), clearing_agent:clearing_agents(id,company)";

function sortLines(q: Quote): Quote {
  q.quote_lines = [...(q.quote_lines || [])].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0),
  );
  q.packing_list_items = [...(q.packing_list_items || [])].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0),
  );
  return q;
}

export async function listQuotes(): Promise<Quote[]> {
  const rows = unwrap<Quote[]>(
    await supabase
      .from("quotes")
      .select(QUOTE_SELECT)
      .order("created_at", { ascending: false }),
  );
  return rows.map(sortLines);
}

export async function getQuote(id: string): Promise<Quote> {
  const row = unwrap<Quote>(
    await supabase.from("quotes").select(QUOTE_SELECT).eq("id", id).single(),
  );
  return sortLines(row);
}

/**
 * Persists a quote and all of its charge lines atomically via the save_quote RPC.
 * Returns the quote id (new or existing).
 */
export async function saveQuote(draft: QuoteDraft): Promise<string> {
  const pack = packingTotals(draft.packing, volumetricFactor(draft.mode));
  const ctx = {
    mode: draft.mode,
    fx: {
      usd: Number(draft.fx_usd_zar) || 0,
      cny: Number(draft.fx_cny_zar) || 0,
      eur: Number(draft.fx_eur_zar) || 0,
      gbp: Number(draft.fx_gbp_zar) || 0,
    },
    pack,
    commercialValue: draft.commercial_value,
  };
  const resolved = resolveLines(draft.lines, ctx);
  const lines = draft.lines.map((l, i) => {
    const r = resolved[i];
    return {
      position: i,
      category: l.category,
      code: (l.code ?? "").toString(),
      description: (l.description ?? "").toString(),
      cur: l.cur,
      unit: (l.unit ?? "").toString(),
      qty: Number(r.qty) || 0,
      qty_override: !!l.qty_override,
      fee_rate:
        l.fee_rate === "" || l.fee_rate == null ? null : Number(l.fee_rate),
      buy: Number(r.buy) || 0,
      margin: Number(r.margin) || 0,
      vat_pct: Number(r.vat_pct) || 0,
      sell: Number(r.sell) || 0,
    };
  });
  const packing = draft.packing.map((p, i) => ({
    position: i,
    length_cm: Number(p.length_cm) || 0,
    width_cm: Number(p.width_cm) || 0,
    height_cm: Number(p.height_cm) || 0,
    actual_kg: Number(p.actual_kg) || 0,
    qty_ctns: Number(p.qty_ctns) || 0,
    qty_pcs: Number(p.qty_pcs) || 0,
    cbm:
      p.cbm === "" || p.cbm == null || Number.isNaN(Number(p.cbm))
        ? null
        : Number(p.cbm),
  }));
  const id = unwrap<string>(
    await supabase.rpc("save_quote", {
      p_id: draft.id,
      p_reference: draft.reference.trim(),
      p_customer_reference: draft.customer_reference.trim() || null,
      p_client_id: draft.client_id || null,
      p_lead_id: draft.lead_id || null,
      p_sales_person_id: draft.sales_person_id || null,
      p_supplier_id: draft.supplier_id || null,
      p_agent_id: draft.agent_id || null,
      p_transporter_id: draft.transporter_id || null,
      p_clearing_agent_id: draft.clearing_agent_id || null,
      p_mode: draft.mode,
      p_commodity: draft.commodity.trim() || null,
      p_origin: draft.origin.trim() || null,
      p_destination: draft.destination.trim() || null,
      p_delivery_terms: draft.delivery_terms.trim() || null,
      p_valid_until: draft.valid_until || null,
      p_status: draft.status,
      p_commercial_value:
        draft.commercial_value === "" ? null : Number(draft.commercial_value),
      p_insurance_amount:
        draft.commercial_value === ""
          ? null
          : insuranceAmount(draft.commercial_value),
      p_vessel_name: draft.vessel_name.trim() || null,
      p_mbl_no: draft.mbl_no.trim() || null,
      p_hbl_no: draft.hbl_no.trim() || null,
      p_container_no: draft.container_no.trim() || null,
      p_container_type: draft.container_type.trim() || null,
      p_etd: draft.etd || null,
      p_eta: draft.eta || null,
      p_provisional_delivery_date: draft.provisional_delivery_date || null,
      p_incoterms: draft.incoterms.trim() || null,
      p_mawb_no: draft.mawb_no.trim() || null,
      p_hawb_no: draft.hawb_no.trim() || null,
      p_flight_no: draft.flight_no.trim() || null,
      p_flight_date: draft.flight_date || null,
      p_carrier_name: draft.carrier_name.trim() || null,
      p_shipping_line: draft.shipping_line.trim() || null,
      p_fx_usd_zar: Number(draft.fx_usd_zar) || 0,
      p_fx_cny_zar: Number(draft.fx_cny_zar) || 0,
      p_lines: lines,
      p_packing: packing,
      p_consignee_id: draft.consignee_id || null,
      p_fx_eur_zar: Number(draft.fx_eur_zar) || 0,
      p_sell_currency: draft.sell_currency || null,
      p_value_currency: draft.value_currency || "ZAR",
      p_consignee_lead_id: draft.consignee_lead_id || null,
    }),
  );
  // Voyage No (0107) is saved outside save_quote so the RPC signature stays
  // unchanged. Tolerate the column not existing yet (migration not applied)
  // so quote saving never breaks over it.
  const { error: voyageErr } = await supabase
    .from("quotes")
    .update({ voyage_no: draft.voyage_no.trim() || null })
    .eq("id", id);
  if (voyageErr && voyageErr.code !== "PGRST204" && voyageErr.code !== "42703") {
    throw voyageErr;
  }
  // Package type (0320): separate, tolerant update like Voyage No.
  const { error: pkgErr } = await supabase
    .from("quotes")
    .update({ package_type: draft.package_type || "CTNS" })
    .eq("id", id);
  if (pkgErr && pkgErr.code !== "PGRST204" && pkgErr.code !== "42703") {
    throw pkgErr;
  }
  // Seal No (0238): separate, tolerant update like Voyage No.
  const { error: sealErr } = await supabase
    .from("quotes")
    .update({ seal_no: draft.seal_no.trim() || null })
    .eq("id", id);
  if (sealErr && sealErr.code !== "PGRST204" && sealErr.code !== "42703") {
    throw sealErr;
  }
  // GBP rate (0113): saved outside save_quote like the fields below, and
  // tolerated while the column doesn't exist yet.
  const { error: gbpErr } = await supabase
    .from("quotes")
    .update({ fx_gbp_zar: Number(draft.fx_gbp_zar) || 0 })
    .eq("id", id);
  if (gbpErr && gbpErr.code !== "PGRST204" && gbpErr.code !== "42703") {
    throw gbpErr;
  }
  // Routing / Transit Time (0108): separate update, same missing-column
  // tolerance, so a not-yet-applied 0108 can't block the voyage_no save.
  const { error: routingErr } = await supabase
    .from("quotes")
    .update({
      routing: draft.routing.trim() || null,
      transit_time: draft.transit_time.trim() || null,
    })
    .eq("id", id);
  if (routingErr && routingErr.code !== "PGRST204" && routingErr.code !== "42703") {
    throw routingErr;
  }
  // Customer's own consignee (0179): same separate, tolerant update.
  const { error: consigneeErr } = await supabase
    .from("quotes")
    .update({ client_consignee_id: draft.client_consignee_id || null })
    .eq("id", id);
  if (consigneeErr && consigneeErr.code !== "PGRST204" && consigneeErr.code !== "42703") {
    throw consigneeErr;
  }
  // Rate tier + tier sheet (0119): same separate, tolerant update.
  const { error: tierErr } = await supabase
    .from("quotes")
    .update({
      rate_tier: draft.rate_tier || null,
      tariff_sheet_id: draft.tariff_sheet_id || null,
    })
    .eq("id", id);
  if (tierErr && tierErr.code !== "PGRST204" && tierErr.code !== "42703") {
    throw tierErr;
  }
  // Destination handling agent (0124): same separate, tolerant update.
  const { error: destErr } = await supabase
    .from("quotes")
    .update({ destination_agent_id: draft.destination_agent_id || null })
    .eq("id", id);
  if (destErr && destErr.code !== "PGRST204" && destErr.code !== "42703") {
    throw destErr;
  }
  return id;
}

export async function deleteQuote(id: string): Promise<void> {
  unwrap(await supabase.from("quotes").delete().eq("id", id));
}

/**
 * TEMP (0052): set the manual Opportunities-board value straight on a quote.
 * `null` clears it (the board reverts to the computed quotation total).
 */
export async function setQuoteOpportunityValue(
  id: string,
  value: number | null,
): Promise<void> {
  unwrap(
    await supabase
      .from("quotes")
      .update({ opportunity_value: value })
      .eq("id", id)
      .select("id"),
  );
}

/** Internal follow-up notes on a quote (Quote view popup, blur-commit). */
export async function setQuoteNotes(
  id: string,
  notes: string | null,
): Promise<void> {
  unwrap(
    await supabase
      .from("quotes")
      .update({ notes })
      .eq("id", id)
      .select("id"),
  );
}

/** Website "Not sure" mode (0178): the team keeps the quote's current mode. */
export async function confirmQuoteMode(id: string): Promise<void> {
  unwrap(
    await supabase
      .from("quotes")
      .update({ mode_to_advise: false })
      .eq("id", id)
      .select("id"),
  );
}

/** Apply one patch to every listed quote (Bulk Edit on the Quotations table). */
export async function updateQuotesBulk(
  ids: string[],
  patch: { status?: string; sales_person_id?: string | null },
): Promise<void> {
  if (ids.length === 0) return;
  unwrap(await supabase.from("quotes").update(patch).in("id", ids).select("id"));
}

/* ---------- Import VAT / Duty Output ---------- */

/** The worksheet for a quote, or null if none has been saved yet. */
export async function getImportVatDuty(
  quoteId: string,
): Promise<ImportVatDuty | null> {
  const { data, error } = await supabase
    .from("import_vat_duty")
    .select("*, import_vat_duty_lines(*)")
    .eq("quote_id", quoteId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const row = data as ImportVatDuty;
  row.import_vat_duty_lines = [...(row.import_vat_duty_lines || [])].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0),
  );
  return row;
}

export async function saveImportVatDuty(
  draft: ImportDutyDraft,
): Promise<string> {
  const lines = draft.lines.map((l, i) => ({
    position: i,
    description: (l.description ?? "").toString(),
    hs_code: (l.hs_code ?? "").toString(),
    qty_pcs: Number(l.qty_pcs) || 0,
    unit_price: Number(l.unit_price) || 0,
    cur: l.cur || "USD",
    roe: Number(l.roe) || 0,
    duty_rate_pct: Number(l.duty_rate_pct) || 0,
  }));
  return unwrap<string>(
    await supabase.rpc("save_import_vat_duty", {
      p_quote_id: draft.quote_id,
      p_po_no: draft.po_no.trim() || null,
      p_vat_uplift_pct: Number(draft.vat_uplift_pct) || 0,
      p_vat_rate_pct: Number(draft.vat_rate_pct) || 0,
      p_lines: lines,
    }),
  );
}

/** Push a computed customs total onto the quote as its CU-02 / CU-03 / DIS-01
 *  line. `feeRate` (a percentage) is stored on the line for DIS-01 so the
 *  Quote Builder keeps re-rating it against the VAT + Duty on the quote. */
export async function addCustomsLineToQuote(
  quoteId: string,
  code: "CU-02" | "CU-03" | "DIS-01",
  amount: number,
  feeRate?: number | null,
): Promise<void> {
  unwrap(
    await supabase.rpc("add_customs_line_to_quote", {
      p_quote_id: quoteId,
      p_code: code,
      p_amount: amount,
      p_fee_rate: feeRate ?? null,
    }),
  );
}

/** Marks the quote accepted and creates the linked job (idempotent). Returns the job id. */
export async function acceptQuote(quoteId: string): Promise<string> {
  return unwrap<string>(
    await supabase.rpc("accept_quote", { p_quote_id: quoteId }),
  );
}

/* ---------- Jobs ---------- */
const JOB_SELECT =
  "*, client:clients(id,company,email,contact,address,phone,company_phone), supplier:suppliers(id,company,email,contact,address,phone), job_events(*)";

export async function listJobs(): Promise<Job[]> {
  const rows = unwrap<Job[]>(
    await supabase
      .from("jobs")
      .select(JOB_SELECT)
      .order("created_at", { ascending: false }),
  );
  return rows.map((j) => {
    j.job_events = [...(j.job_events || [])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    return j;
  });
}

/** One shipment as the board has it (customer and shipper included). */
export async function getJob(id: string): Promise<Job | null> {
  return unwrap<Job | null>(await supabase.from("jobs").select(JOB_SELECT).eq("id", id).maybeSingle());
}

/** Inline field edits on the Active Jobs board (empty string -> null). */
export async function updateJob(id: string, patch: JobPatch): Promise<void> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    clean[k] = v === "" ? null : v;
  }
  unwrap(await supabase.from("jobs").update(clean).eq("id", id).select("id"));
}

export async function deleteJob(id: string): Promise<void> {
  unwrap(await supabase.from("jobs").delete().eq("id", id));
}

/** Undo an accepted quote: deletes the shipment (its comms, documents and
 *  tracking cascade with it) and its still-open auto-created tasks, then
 *  puts the originating quote back to Quote Sent. */
export async function revertJobToQuote(job: Pick<Job, "id" | "quote_id">): Promise<void> {
  if (!job.quote_id) throw new Error("This shipment has no originating quote");
  unwrap(
    await supabase
      .from("ops_tasks")
      .delete()
      .eq("job_id", job.id)
      .eq("kind", "task")
      .neq("status", "done")
      .in("title", [
        "Request commercial invoice",
        "Book carrier",
        "Send booking confirmation to customer",
      ]),
  );
  // RLS turns a refused delete into "0 rows", not an error: check it went,
  // or the quote would go back to Quote Sent with the shipment still there.
  const gone = unwrap<{ id: string }[]>(await supabase.from("jobs").delete().eq("id", job.id).select("id"));
  if (!gone || gone.length === 0) throw new Error("Could not remove the shipment (no delete permission?)");
  unwrap(
    await supabase
      .from("quotes")
      .update({
        status: "sent",
        accepted_at: null,
        // A portal "accepted" would otherwise still show on the customer's side.
        portal_decision: null,
        portal_decided_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", job.quote_id),
  );
}

/** Apply one patch to every listed job (Bulk Edit on the Shipments board). */
export async function updateJobsBulk(
  ids: string[],
  patch: JobPatch,
): Promise<void> {
  if (ids.length === 0) return;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) clean[k] = v === "" ? null : v;
  unwrap(await supabase.from("jobs").update(clean).in("id", ids).select("id"));
}

/**
 * Duplicate on the Shipments board. A job with a quote gets that quote copied
 * (same as Duplicate on Quotations) and the copy accepted, so accept_quote
 * creates the new shipment already linked to its own editable quote. Returns
 * the new quote id, or null when the job had no quote (caller then falls back
 * to a bare createJob copy).
 */
export async function duplicateJobQuote(job: Job): Promise<string | null> {
  if (!job.quote_id) return null;
  const src = await getQuote(job.quote_id);
  const newQuoteId = await saveQuote(duplicateQuoteDraft(src));
  await markQuoteCopied(newQuoteId);
  await acceptQuote(newQuoteId);
  return newQuoteId;
}

/** Flag a just-duplicated quote (0115) so its first Quote Builder save
 *  re-dates it -- see finalizeCopiedQuote. Never blocks the duplicate. */
export async function markQuoteCopied(quoteId: string): Promise<void> {
  const { error } = await supabase
    .from("quotes")
    .update({ copied: true })
    .eq("id", quoteId);
  if (error) console.warn("Could not flag the quote as a copy:", error.message);
}

/** First Quote Builder save of a duplicated quote: its created date -- and
 *  its shipment's, when the copy came from the Shipments board -- becomes
 *  today, and the copy flag clears so later saves leave the date alone. */
export async function finalizeCopiedQuote(quoteId: string): Promise<void> {
  const { data, error } = await supabase
    .from("quotes")
    .update({ created_at: new Date().toISOString(), copied: false })
    .eq("id", quoteId)
    .eq("copied", true)
    .select("id");
  if (error) {
    console.warn("Could not re-date the copied quote:", error.message);
    return;
  }
  if (!data?.length) return; // not a copy (or already finalised)
  const { error: jobErr } = await supabase
    .from("jobs")
    .update({ created_at: new Date().toISOString() })
    .eq("quote_id", quoteId);
  if (jobErr) console.warn("Could not re-date the copied shipment:", jobErr.message);
}

/**
 * Give a quote-less shipment its own quote, built from the shipment's fields
 * and keeping its reference. Saved as open, linked to the job, THEN marked
 * accepted, in that order so trg_quote_won (0056) sees the linked job and
 * doesn't create a second shipment. Returns the new quote id.
 */
export async function createQuoteForJob(job: Job): Promise<string> {
  const quoteId = await saveQuote(quoteDraftFromJob(job));
  unwrap(
    await supabase
      .from("jobs")
      .update({ quote_id: quoteId })
      .eq("id", job.id)
      .select("id"),
  );
  unwrap(
    await supabase
      .from("quotes")
      .update({ status: "accepted" })
      .eq("id", quoteId)
      .select("id"),
  );
  return quoteId;
}

/** Inserts a standalone job row (Duplicate fallback for a quote-less job). */
export async function createJob(values: JobInsert): Promise<Job> {
  return unwrap<Job>(
    await supabase.from("jobs").insert(values).select(JOB_SELECT).single(),
  );
}

export async function setJobMilestone(
  jobId: string,
  milestone: Milestone,
  note?: string,
): Promise<void> {
  unwrap(
    await supabase.rpc("set_job_milestone", {
      p_job_id: jobId,
      p_milestone: milestone,
      p_note: note ?? null,
    }),
  );
}

/* ---------- Operations Control Tower: Tasks & Notes ---------- */
const OPS_TASK_SELECT_BASE =
  "*, job:jobs(id,reference), quote:quotes(id,reference), client:clients(id,company), lead:leads(id,company), supplier:suppliers(id,company), assignee:profiles(id,full_name)";
/** + partner links (migration 0117). Falls back to the base select until
 *  that migration is applied, so Tasks & Notes never breaks meanwhile. */
let OPS_TASK_SELECT =
  OPS_TASK_SELECT_BASE +
  ", agent:agents(id,company), transporter:transporters(id,company), clearing_agent:clearing_agents(id,company)";

export async function listOpsTasks(): Promise<OpsTask[]> {
  const res = await supabase
    .from("ops_tasks")
    .select(OPS_TASK_SELECT)
    .order("created_at", { ascending: false });
  if (res.error && OPS_TASK_SELECT !== OPS_TASK_SELECT_BASE) {
    OPS_TASK_SELECT = OPS_TASK_SELECT_BASE;
    return listOpsTasks();
  }
  return unwrap<OpsTask[]>(res as unknown as { data: OpsTask[] | null; error: unknown });
}

export async function createOpsTask(
  input: OpsTaskPatch & { title: string },
): Promise<OpsTask> {
  return unwrap<OpsTask>(
    await supabase.from("ops_tasks").insert(input).select(OPS_TASK_SELECT).single(),
  );
}

export async function updateOpsTask(
  id: string,
  patch: OpsTaskPatch,
): Promise<OpsTask> {
  return unwrap<OpsTask>(
    await supabase
      .from("ops_tasks")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select(OPS_TASK_SELECT)
      .single(),
  );
}

export async function deleteOpsTask(id: string): Promise<void> {
  unwrap(await supabase.from("ops_tasks").delete().eq("id", id));
}

/** Apply one patch to every listed task/note (Bulk Edit on Tasks & Notes). */
export async function updateOpsTasksBulk(
  ids: string[],
  patch: OpsTaskPatch,
): Promise<void> {
  if (ids.length === 0) return;
  const row = { ...patch, updated_at: new Date().toISOString() };
  unwrap(await supabase.from("ops_tasks").update(row).in("id", ids).select("id"));
}

export async function deleteOpsTasksBulk(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  unwrap(await supabase.from("ops_tasks").delete().in("id", ids));
}

/* ---------- Operations Control Tower: Notifications ---------- */
/** Shared/team-wide read+archive state for the computed notification feed. */
export async function listNotificationState(): Promise<NotificationState[]> {
  return unwrap<NotificationState[]>(
    await supabase.from("notification_state").select("*"),
  );
}

export async function setNotificationState(
  notificationKey: string,
  patch: Partial<Pick<NotificationState, "read_at" | "archived_at">>,
): Promise<NotificationState> {
  return unwrap<NotificationState>(
    await supabase
      .from("notification_state")
      .upsert(
        { notification_key: notificationKey, ...patch, updated_at: new Date().toISOString() },
        { onConflict: "notification_key" },
      )
      .select("*")
      .single(),
  );
}

/** Same patch on many feed items in one request (bulk select). */
export async function setNotificationStates(
  keys: string[],
  patch: Partial<Pick<NotificationState, "read_at" | "archived_at">>,
): Promise<void> {
  if (keys.length === 0) return;
  const now = new Date().toISOString();
  unwrap(
    await supabase
      .from("notification_state")
      .upsert(
        keys.map((k) => ({ notification_key: k, ...patch, updated_at: now })),
        { onConflict: "notification_key" },
      ),
  );
}

/* ---------- Operations Control Tower: Live Tracking ---------- */
export async function listJobTracking(): Promise<JobTracking[]> {
  return unwrap<JobTracking[]>(
    await supabase.from("job_tracking").select("*"),
  );
}

export async function upsertJobTracking(
  row: Partial<JobTracking> & { job_id: string },
): Promise<JobTracking> {
  return unwrap<JobTracking>(
    await supabase
      .from("job_tracking")
      .upsert(row, { onConflict: "job_id" })
      .select("*")
      .single(),
  );
}

/** Refresh: write the movements as tracking_events, merged on the same key
 *  the ShipsGo webhook uses (job_id, provider, provider_event_id). */
export async function upsertTrackingEvents(
  rows: Omit<TrackingEvent, "id" | "created_at">[],
): Promise<void> {
  if (rows.length === 0) return;
  unwrap(
    await supabase
      .from("tracking_events")
      .upsert(rows, { onConflict: "job_id,provider,provider_event_id" }),
  );
}

export async function listTrackingEvents(jobId: string): Promise<TrackingEvent[]> {
  return unwrap<TrackingEvent[]>(
    await supabase
      .from("tracking_events")
      .select("*")
      .eq("job_id", jobId)
      .order("occurred_at", { ascending: true }),
  );
}

/* ---------- Shipment Comms (messages) ---------- */
export async function listMessages(jobId: string): Promise<Message[]> {
  return unwrap<Message[]>(
    await supabase
      .from("messages")
      .select("*")
      .eq("job_id", jobId)
      .order("created_at", { ascending: false }),
  );
}

export async function createMessage(
  row: Partial<Message> & { job_id: string; kind: Message["kind"] },
): Promise<Message> {
  return unwrap<Message>(
    await supabase.from("messages").insert(row).select("*").single(),
  );
}

export async function updateMessage(
  id: string,
  patch: MessagePatch,
): Promise<Message> {
  return unwrap<Message>(
    await supabase.from("messages").update(patch).eq("id", id).select("*").single(),
  );
}

/** Bulk fetch for the CRM activity timeline (a client's messages across all their jobs). */
export async function listMessagesForJobs(jobIds: string[]): Promise<Message[]> {
  if (jobIds.length === 0) return [];
  return unwrap<Message[]>(
    await supabase
      .from("messages")
      .select("*")
      .in("job_id", jobIds)
      .order("created_at", { ascending: false }),
  );
}

/** Shipment emails sent out today (since local midnight): which shipments
 *  have had their daily Shipment Comms, for the board's envelope. */
export async function listEmailsSentToday(): Promise<{ job_id: string; to_emails: string[]; cc_emails: string[] }[]> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return unwrap<{ job_id: string; to_emails: string[]; cc_emails: string[] }[]>(
    await supabase
      .from("messages")
      .select("job_id, to_emails, cc_emails")
      .eq("kind", "email")
      .eq("direction", "out")
      .neq("status", "failed")
      .gte("created_at", start.toISOString()),
  );
}

/** Unread customer replies (direction='in', read_at null), lights up the
 *  mail icon on Active Shipments and feeds the notif bell. */
export async function listUnreadMessages(): Promise<
  Pick<Message, "id" | "job_id" | "body" | "created_at">[]
> {
  return unwrap<Pick<Message, "id" | "job_id" | "body" | "created_at">[]>(
    await supabase
      .from("messages")
      .select("id, job_id, body, created_at")
      .eq("direction", "in")
      .is("read_at", null)
      .order("created_at", { ascending: false }),
  );
}

/** Marks every unread customer reply on a shipment as read, called when
 *  staff opens its Comms panel. */
export async function markJobMessagesRead(jobId: string): Promise<void> {
  unwrap(
    await supabase
      .from("messages")
      .update({ read_at: new Date().toISOString() })
      .eq("job_id", jobId)
      .eq("direction", "in")
      .is("read_at", null),
  );
}

/* ---------- Quotation Comms (quote_messages) ---------- */
export async function listQuoteMessages(
  quoteId: string,
): Promise<QuoteMessage[]> {
  return unwrap<QuoteMessage[]>(
    await supabase
      .from("quote_messages")
      .select("*")
      .eq("quote_id", quoteId)
      .order("created_at", { ascending: false }),
  );
}

export async function createQuoteMessage(
  row: Partial<QuoteMessage> & { quote_id: string; kind: QuoteMessage["kind"] },
): Promise<QuoteMessage> {
  return unwrap<QuoteMessage>(
    await supabase.from("quote_messages").insert(row).select("*").single(),
  );
}

export async function updateQuoteMessage(
  id: string,
  patch: QuoteMessagePatch,
): Promise<QuoteMessage> {
  return unwrap<QuoteMessage>(
    await supabase
      .from("quote_messages")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single(),
  );
}

/** Unread customer replies (direction='in', read_at null), lights up the
 *  mail icon on Quotations and feeds the notif bell. */
export async function listUnreadQuoteMessages(): Promise<
  Pick<QuoteMessage, "id" | "quote_id" | "body" | "created_at">[]
> {
  return unwrap<Pick<QuoteMessage, "id" | "quote_id" | "body" | "created_at">[]>(
    await supabase
      .from("quote_messages")
      .select("id, quote_id, body, created_at")
      .eq("direction", "in")
      .is("read_at", null)
      .order("created_at", { ascending: false }),
  );
}

/** Quote emails sent out today (since local midnight): which quotes have
 *  had their daily follow-up, for the Quotations envelope. */
export async function listQuoteEmailsSentToday(): Promise<{ quote_id: string; to_emails: string[]; cc_emails: string[] }[]> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return unwrap<{ quote_id: string; to_emails: string[]; cc_emails: string[] }[]>(
    await supabase
      .from("quote_messages")
      .select("quote_id, to_emails, cc_emails")
      .eq("kind", "email")
      .eq("direction", "out")
      .neq("status", "failed")
      .gte("created_at", start.toISOString()),
  );
}

/** Marks every unread customer reply on a quote as read, called when
 *  staff opens its Comms panel. */
export async function markQuoteMessagesRead(quoteId: string): Promise<void> {
  unwrap(
    await supabase
      .from("quote_messages")
      .update({ read_at: new Date().toISOString() })
      .eq("quote_id", quoteId)
      .eq("direction", "in")
      .is("read_at", null),
  );
}

/** Bulk fetch for the CRM activity timeline (a client's documents across all their jobs). */
export async function listShipmentDocumentsForJobs(
  jobIds: string[],
): Promise<ShipmentDocument[]> {
  if (jobIds.length === 0) return [];
  return unwrap<ShipmentDocument[]>(
    await supabase
      .from("shipment_documents")
      .select("*")
      .in("job_id", jobIds)
      .order("created_at", { ascending: false }),
  );
}

/* ---------- Customer Portal ---------- */
/** Admin: start (clientId) or stop (null) previewing the portal as a customer (0167). */
export async function setPortalPreview(clientId: string | null): Promise<string | null> {
  return unwrap<string | null>(await supabase.rpc("set_portal_preview", { p_client: clientId }));
}
/** Start (kind + id) or stop (nulls) an Admin's partner portal preview (0257). */
export async function setPartnerPreview(kind: string | null, partnerId: string | null): Promise<string | null> {
  return unwrap<string | null>(await supabase.rpc("set_partner_preview", { p_kind: kind, p_partner: partnerId }));
}
/** An Admin's partner portal preview that is still running (0257). */
export function partnerPreviewActive(
  p: Pick<Profile, "role" | "preview_partner_id" | "preview_until"> | null | undefined,
): boolean {
  return !!p && p.role === "admin" && !!p.preview_partner_id && !!p.preview_until && Date.parse(p.preview_until) > Date.now();
}
/** An Admin's portal preview that is still running. */
export function previewActive(p: Pick<Profile, "role" | "preview_client_id" | "preview_until"> | null | undefined): boolean {
  return !!p && p.role === "admin" && !!p.preview_client_id && !!p.preview_until && Date.parse(p.preview_until) > Date.now();
}

export async function getMyProfile(): Promise<Profile | null> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return null;
  const row = unwrap<Profile | null>(
    await supabase.from("profiles").select("*").eq("id", auth.user.id).maybeSingle(),
  );
  return row ? { ...row, email: auth.user.email } : null;
}

/** Lead -> customer (promote_lead_to_customer, 0054): copies the profile and
 *  contacts, moves the lead's quotes to the customer; returns the client id
 *  (the existing one if the lead was promoted already). */
export async function promoteLeadToCustomer(leadId: string): Promise<string> {
  return unwrap<string>(await supabase.rpc("promote_lead_to_customer", { p_lead_id: leadId }));
}

/** email is optional so existing callers keep working; pass the intended
 *  contact's address (primary or a secondary client_contacts row) so the
 *  invite, and later, Portal Access, can show who it's actually for. */
export async function createClientInvite(
  clientId: string,
  email?: string | null,
): Promise<ClientInvite> {
  return unwrap<ClientInvite>(
    await supabase
      .from("client_invites")
      .insert({ client_id: clientId, email: email?.trim() || null })
      .select("*")
      .single(),
  );
}

/** One invite by its token (0185: the table itself isn't readable before
 *  sign-in, so this goes through check_client_invite). */
export async function getInvite(token: string): Promise<Pick<ClientInvite, "email" | "claimed_at">> {
  const rows = unwrap<Pick<ClientInvite, "email" | "claimed_at">[]>(
    await supabase.rpc("check_client_invite", { p_token: token }),
  );
  if (!rows || rows.length === 0) throw new Error("Invalid invite link");
  return rows[0];
}

export async function claimClientInvite(token: string): Promise<void> {
  unwrap(await supabase.rpc("claim_client_invite", { p_token: token }));
  forgetPendingInvite();
}

/* An invited customer who confirms their email from the confirmation link
 * lands on "Waiting on approval" before their invite is claimed. The invite
 * page remembers the token in this browser so that screen can offer
 * "Finish setting up" (claim_client_invite only accepts the invited email,
 * 0185, so a remembered token is no use to anyone else). */
const PENDING_INVITE_KEY = "expac:portal-invite";
export interface PendingInvite {
  token: string;
  email: string;
}
export function rememberPendingInvite(invite: PendingInvite): void {
  try {
    localStorage.setItem(PENDING_INVITE_KEY, JSON.stringify(invite));
  } catch {
    // Storage blocked: the invite link still works by opening it again.
  }
}
export function pendingInvite(): PendingInvite | null {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_INVITE_KEY) || "null");
    return v && typeof v.token === "string" ? { token: v.token, email: String(v.email || "") } : null;
  } catch {
    return null;
  }
}
export function forgetPendingInvite(): void {
  try {
    localStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // nothing to clear
  }
}

/** Self-serve portal signups awaiting staff approval (portal_status='pending'). */
/** Customer sign-ups waiting for an Admin (every self sign-up is one, 0189). */
export async function listPendingPortalSignups(): Promise<Profile[]> {
  return unwrap<Profile[]>(
    await supabase
      .from("profiles")
      .select("*")
      .eq("portal_status", "pending")
      .eq("role", "client")
      .order("created_at", { ascending: true }),
  );
}

export async function approvePortalSignup(
  profileId: string,
  clientId: string,
): Promise<void> {
  unwrap(
    await supabase.rpc("approve_portal_signup", {
      p_profile_id: profileId,
      p_client_id: clientId,
    }),
  );
}

export async function rejectPortalSignup(profileId: string): Promise<void> {
  unwrap(
    await supabase.rpc("reject_portal_signup", { p_profile_id: profileId }),
  );
}

/** Admin-only, every profile linked to a customer: approved, revoked
 *  ('restricted' with a client_id), or a pending self-serve request. */
export async function listPortalUsers(): Promise<PortalUser[]> {
  return unwrap<PortalUser[]>(await supabase.rpc("list_portal_users"));
}

export async function revokePortalAccess(profileId: string): Promise<void> {
  unwrap(await supabase.rpc("revoke_portal_access", { p_profile_id: profileId }));
}

export async function restorePortalAccess(profileId: string): Promise<void> {
  unwrap(await supabase.rpc("restore_portal_access", { p_profile_id: profileId }));
}

export async function setPortalPermissions(
  profileId: string,
  permissions: Profile["portal_permissions"],
): Promise<void> {
  unwrap(
    await supabase.rpc("set_portal_permissions", {
      p_profile_id: profileId,
      p_permissions: permissions,
    }),
  );
}

/** Triggers Supabase's own password-recovery email, staff never sees or
 *  sets the customer's password directly, only asks them to reset it. */
export async function sendPortalPasswordReset(email: string): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/portal`,
  });
  if (error) throw error;
}

/* ---------- Portal announcements ("What's New") ---------- */

export async function listAnnouncements(): Promise<PortalAnnouncement[]> {
  return unwrap<PortalAnnouncement[]>(
    await supabase
      .from("portal_announcements")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

export async function listPublishedAnnouncements(): Promise<PortalAnnouncement[]> {
  return unwrap<PortalAnnouncement[]>(
    await supabase
      .from("portal_announcements")
      .select("*")
      .eq("published", true)
      .order("created_at", { ascending: false }),
  );
}

export async function createAnnouncement(input: {
  title: string;
  body?: string | null;
  image_url?: string | null;
}): Promise<PortalAnnouncement> {
  return unwrap<PortalAnnouncement>(
    await supabase
      .from("portal_announcements")
      .insert({
        title: input.title.trim(),
        body: input.body?.trim() || null,
        image_url: input.image_url || null,
      })
      .select("*")
      .single(),
  );
}

export async function updateAnnouncement(
  id: string,
  patch: Partial<Pick<PortalAnnouncement, "title" | "body" | "image_url" | "published">>,
): Promise<PortalAnnouncement> {
  return unwrap<PortalAnnouncement>(
    await supabase
      .from("portal_announcements")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single(),
  );
}

export async function deleteAnnouncement(id: string): Promise<void> {
  unwrap(await supabase.from("portal_announcements").delete().eq("id", id));
}

export async function listMyQuotes(): Promise<ClientQuote[]> {
  return unwrap<ClientQuote[]>(
    await supabase
      .from("client_quotes")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

export async function listMyQuoteLines(quoteId: string): Promise<ClientQuoteLine[]> {
  return unwrap<ClientQuoteLine[]>(
    await supabase
      .from("client_quote_lines")
      .select("*")
      .eq("quote_id", quoteId)
      .order("position"),
  );
}

export async function listMyJobs(): Promise<ClientJob[]> {
  return unwrap<ClientJob[]>(
    await supabase
      .from("client_jobs")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

export async function listMyJobTracking(): Promise<ClientJobTracking[]> {
  return unwrap<ClientJobTracking[]>(
    await supabase.from("client_job_tracking").select("*"),
  );
}

/** When a shipment reached each milestone (0159). */
export async function listMyJobEvents(jobId: string): Promise<ClientJobEvent[]> {
  return unwrap<ClientJobEvent[]>(
    await supabase.from("client_job_events").select("*").eq("job_id", jobId).order("created_at", { ascending: true }),
  );
}

export async function listMyTrackingEvents(
  jobId: string,
): Promise<ClientTrackingEvent[]> {
  return unwrap<ClientTrackingEvent[]>(
    await supabase
      .from("client_tracking_events")
      .select("*")
      .eq("job_id", jobId)
      .order("occurred_at", { ascending: true }),
  );
}

export async function listMyMessages(jobId: string): Promise<ClientMessage[]> {
  return unwrap<ClientMessage[]>(
    await supabase
      .from("client_messages")
      .select("*")
      .eq("job_id", jobId)
      .order("created_at", { ascending: false }),
  );
}

export async function sendMyMessage(jobId: string, body: string): Promise<void> {
  unwrap(
    await supabase.rpc("client_send_message", { p_job_id: jobId, p_body: body }),
  );
}

export async function listMyDocuments(jobId: string): Promise<ClientDocument[]> {
  return unwrap<ClientDocument[]>(
    await supabase
      .from("client_documents")
      .select("*")
      .eq("job_id", jobId)
      .order("created_at", { ascending: false }),
  );
}

export async function getMyDocumentUrl(storagePath: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from(DOCS_BUCKET)
    .createSignedUrl(storagePath, 300);
  if (error || !data) throw error ?? new Error("Could not create download link");
  return brandStorageUrl(data.signedUrl);
}

/** Portal › shipment › Shipment Documents: the customer uploads a
 *  Commercial Invoice / Packing List / HAWB / HBL (0161). */
export async function uploadMyShipmentDocument(
  jobId: string,
  file: File,
  docType: string,
  houseId?: string | null,
): Promise<string> {
  const safe = file.name.replace(/[^\w.() -]+/g, "_");
  const path = `portal/${jobId}/${Date.now()}-${safe}`;
  const up = await supabase.storage.from(DOCS_BUCKET).upload(path, file);
  if (up.error) throw up.error;
  try {
    return unwrap<string>(
      await supabase.rpc("portal_add_shipment_document", {
        p_job: jobId,
        p_name: file.name,
        p_path: path,
        p_doc_type: docType,
        p_size: file.size,
        ...(houseId ? { p_house: houseId } : {}),
      }),
    );
  } catch (e) {
    await supabase.storage.from(DOCS_BUCKET).remove([path]);
    throw e;
  }
}
/** Removes one of the customer's own uploads (0161). */
export async function deleteMyShipmentDocument(id: string): Promise<void> {
  const path = unwrap<string>(await supabase.rpc("portal_delete_shipment_document", { p_id: id }));
  if (path) await supabase.storage.from(DOCS_BUCKET).remove([path]);
}

/** Every document across all of this client's shipments, the portal's
 *  Invoices page filters this to doc_type = 'Invoice' client-side. */
export async function listMyDocumentsAll(): Promise<ClientDocument[]> {
  return unwrap<ClientDocument[]>(
    await supabase
      .from("client_documents")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

/** Shippers used across this client's own shipments ("Customer Party"). */
export async function listMySuppliers(): Promise<ClientSupplier[]> {
  return unwrap<ClientSupplier[]>(
    await supabase.from("client_suppliers").select("*").order("company"),
  );
}

/** Portal › Customer Party: add (id null) or edit one of the customer's own shippers (0157). */
export async function saveMyShipper(id: string | null, input: ClientSupplierInput): Promise<string> {
  return unwrap<string>(await supabase.rpc("portal_save_shipper", { p_id: id, p: input }));
}
/** Removes one of the customer's own shippers that nothing uses yet (0157). */
export async function deleteMyShipper(id: string): Promise<void> {
  unwrap(await supabase.rpc("portal_delete_shipper", { p_id: id }));
}

/** The internal rate sheet, sell-only (see client_rate_sheet in 0071). */
export async function listMyRateSheet(): Promise<ClientRateSheetItem[]> {
  return unwrap<ClientRateSheetItem[]>(
    await supabase
      .from("client_rate_sheet")
      .select("*")
      .order("mode")
      .order("description"),
  );
}

/* ---------- Settings ---------- */
export async function getCompanySettings(): Promise<CompanySettings> {
  return unwrap<CompanySettings>(
    await supabase.from("company_settings").select("*").eq("id", 1).single(),
  );
}

/** Sets a tier's margin and puts every sheet of that tier on it (0130).
 *  Returns how many sheets changed. */
export async function setTierMargin(tier: RateTierId, margin: number): Promise<number> {
  return unwrap<number>(await supabase.rpc("set_tier_margin", { p_tier: tier, p_margin: margin }));
}

export async function updateCompanySettings(
  patch: CompanySettingsPatch,
): Promise<CompanySettings> {
  return unwrap<CompanySettings>(
    await supabase
      .from("company_settings")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", 1)
      .select("*")
      .single(),
  );
}

export async function listProfiles(): Promise<Profile[]> {
  return unwrap<Profile[]>(
    await supabase.from("profiles").select("*").order("created_at"),
  );
}

export async function updateProfile(
  id: string,
  patch: ProfilePatch,
): Promise<Profile> {
  return unwrap<Profile>(
    await supabase.from("profiles").update(patch).eq("id", id).select("*").single(),
  );
}

/** Apply one patch to every listed team member (Bulk Edit on Sales Person). */
/** An Admin deletes a login and its profile (0189). */
export async function deleteLogin(id: string): Promise<void> {
  unwrap(await supabase.rpc("admin_delete_login", { p_user: id }));
}

export async function updateProfilesBulk(
  ids: string[],
  patch: ProfilePatch,
): Promise<void> {
  if (ids.length === 0) return;
  unwrap(
    await supabase.from("profiles").update(patch).in("id", ids).select("id"),
  );
}

/* ---------- Rates & Tariff Sheet ---------- */
export async function listRateSheet(): Promise<RateSheetItem[]> {
  return unwrap<RateSheetItem[]>(
    await supabase.from("rate_sheet").select("*").order("mode").order("description"),
  );
}

export async function saveRateSheetItem(
  id: string | undefined,
  patch: RateSheetPatch,
): Promise<RateSheetItem> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<RateSheetItem>(
    id
      ? await supabase.from("rate_sheet").update(row).eq("id", id).select("*").single()
      : await supabase.from("rate_sheet").insert(row).select("*").single(),
  );
}

export async function deleteRateSheetItem(id: string): Promise<void> {
  unwrap(await supabase.from("rate_sheet").delete().eq("id", id));
}

/** Apply one patch to every listed rate (Bulk Edit on the Rates & Tariff sheet). */
export async function updateRateSheetItemsBulk(
  ids: string[],
  patch: RateSheetPatch,
): Promise<void> {
  if (ids.length === 0) return;
  const row = { ...patch, updated_at: new Date().toISOString() };
  unwrap(
    await supabase.from("rate_sheet").update(row).in("id", ids).select("id"),
  );
}

/* ---------- Sales CRM: Leads ---------- */
const LEAD_SELECT =
  "*, lead_status:lead_statuses(id,name,promotes_to_customer), sales_person:profiles(id,full_name)";

export async function listLeadStatuses(): Promise<LeadStatus[]> {
  return unwrap<LeadStatus[]>(
    await supabase.from("lead_statuses").select("*").order("sort_order"),
  );
}

export async function saveLeadStatus(
  id: string | undefined,
  patch: LeadStatusPatch,
): Promise<LeadStatus> {
  return unwrap<LeadStatus>(
    id
      ? await supabase.from("lead_statuses").update(patch).eq("id", id).select("*").single()
      : await supabase.from("lead_statuses").insert(patch).select("*").single(),
  );
}

export async function deleteLeadStatus(id: string): Promise<void> {
  unwrap(await supabase.from("lead_statuses").delete().eq("id", id));
}

export async function listLeadSources(): Promise<LeadSource[]> {
  return unwrap<LeadSource[]>(
    await supabase.from("lead_sources").select("*").order("sort_order"),
  );
}

export async function saveLeadSource(
  id: string | undefined,
  patch: LeadSourcePatch,
): Promise<LeadSource> {
  return unwrap<LeadSource>(
    id
      ? await supabase.from("lead_sources").update(patch).eq("id", id).select("*").single()
      : await supabase.from("lead_sources").insert(patch).select("*").single(),
  );
}

export async function deleteLeadSource(id: string): Promise<void> {
  unwrap(await supabase.from("lead_sources").delete().eq("id", id));
}

export async function listLeads(): Promise<Lead[]> {
  return unwrap<Lead[]>(
    await supabase
      .from("leads")
      .select(LEAD_SELECT)
      .order("created_at", { ascending: false }),
  );
}

export async function saveLead(
  id: string | undefined,
  patch: LeadPatch,
): Promise<Lead> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<Lead>(
    id
      ? await supabase.from("leads").update(row).eq("id", id).select(LEAD_SELECT).single()
      : await supabase.from("leads").insert(row).select(LEAD_SELECT).single(),
  );
}

export async function deleteLead(id: string): Promise<void> {
  unwrap(await supabase.from("leads").delete().eq("id", id));
}

/** Apply one patch to every listed lead (Bulk Edit on the Leads table). */
export async function updateLeadsBulk(
  ids: string[],
  patch: LeadPatch,
): Promise<void> {
  if (ids.length === 0) return;
  const row = { ...patch, updated_at: new Date().toISOString() };
  unwrap(await supabase.from("leads").update(row).in("id", ids).select("id"));
}

/** Bulk create from a CSV/Excel import, bad rows are skipped, not fatal. */
export async function createLeadsBulk(
  rows: Array<
    Pick<LeadPatch, "company" | "contact" | "email" | "phone" | "website" | "source">
  >,
): Promise<Lead[]> {
  if (rows.length === 0) return [];
  return unwrap<Lead[]>(
    await supabase.from("leads").insert(rows).select(LEAD_SELECT),
  );
}

export async function listLeadContacts(leadId: string): Promise<LeadContact[]> {
  return unwrap<LeadContact[]>(
    await supabase
      .from("lead_contacts")
      .select("*")
      .eq("lead_id", leadId)
      .order("created_at"),
  );
}

/** Bulk insert (CSV import) -- extra contacts spread across many leads. */
export async function createLeadContacts(
  rows: Array<{
    lead_id: string;
    name: string;
    role: string | null;
    email: string | null;
    phone: string | null;
  }>,
): Promise<void> {
  if (rows.length === 0) return;
  unwrap(await supabase.from("lead_contacts").insert(rows));
}

/** Replace-all: the lead edit modal owns the full set of extra contacts. */
export async function replaceLeadContacts(
  leadId: string,
  contacts: LeadContactDraft[],
): Promise<void> {
  unwrap(await supabase.from("lead_contacts").delete().eq("lead_id", leadId));
  const rows = contacts
    .filter((c) => c.name.trim() || c.email.trim() || c.phone.trim())
    .map((c) => ({
      lead_id: leadId,
      name: c.name.trim(),
      role: c.role.trim() || null,
      email: c.email.trim() || null,
      phone: c.phone.trim() || null,
    }));
  if (rows.length) unwrap(await supabase.from("lead_contacts").insert(rows));
}

/* ---------- Sales CRM: Opportunities ---------- */
const OPPORTUNITY_SELECT =
  "*, lead:leads(id,company,contact,email,phone,lead_status_id), client:clients(id,company,contact,email,phone), quote:quotes(id,reference,status), job:jobs(id,reference,shipment_status,milestone), sales_person:profiles(id,full_name)";

export async function listOpportunities(): Promise<Opportunity[]> {
  return unwrap<Opportunity[]>(
    await supabase
      .from("opportunities")
      .select(OPPORTUNITY_SELECT)
      .order("created_at", { ascending: false }),
  );
}

export async function createOpportunity(
  patch: OpportunityPatch,
): Promise<Opportunity> {
  return unwrap<Opportunity>(
    await supabase
      .from("opportunities")
      .insert(patch)
      .select(OPPORTUNITY_SELECT)
      .single(),
  );
}

export async function updateOpportunity(
  id: string,
  patch: OpportunityPatch,
): Promise<Opportunity> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<Opportunity>(
    await supabase
      .from("opportunities")
      .update(row)
      .eq("id", id)
      .select(OPPORTUNITY_SELECT)
      .single(),
  );
}

export async function deleteOpportunity(id: string): Promise<void> {
  unwrap(await supabase.from("opportunities").delete().eq("id", id));
}

/* ---------- Sales CRM: Mail Templates ---------- */
export async function listMailTemplates(): Promise<MailTemplate[]> {
  return unwrap<MailTemplate[]>(
    await supabase.from("mail_templates").select("*").order("name"),
  );
}

export async function saveMailTemplate(
  id: string | undefined,
  patch: MailTemplatePatch,
): Promise<MailTemplate> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<MailTemplate>(
    id
      ? await supabase.from("mail_templates").update(row).eq("id", id).select("*").single()
      : await supabase.from("mail_templates").insert(row).select("*").single(),
  );
}

export async function deleteMailTemplate(id: string): Promise<void> {
  unwrap(await supabase.from("mail_templates").delete().eq("id", id));
}

/** Public bucket -- inline images/attachments must be reachable by URL
 *  from an external recipient's inbox, with no Supabase auth of its own. */
const MAIL_ASSETS_BUCKET = "mail-assets";

/** Optional CDN host fronting the public `mail-assets` bucket on an
 *  expac.co.za subdomain (e.g. https://cdn.expac.co.za/mail-assets), so
 *  `<img>` src values in emails align with the sending domain and don't
 *  trip Outlook/SmartScreen's domain-misalignment phishing signal. Set
 *  `VITE_MAIL_CDN_BASE` in the Cloudflare Pages env once the custom domain
 *  is live; until then this is empty and the raw supabase.co URL is used. */
const MAIL_CDN_BASE = (
  (import.meta.env.VITE_MAIL_CDN_BASE as string | undefined) ?? ""
).replace(/\/+$/, "");

/** Public URL for a `mail-assets` object, routed through the CDN domain
 *  when one is configured. Guarded so it degrades to the Supabase public
 *  URL if `VITE_MAIL_CDN_BASE` is unset. */
export function publicMailAssetUrl(storagePath: string): string {
  const { data } = supabase.storage
    .from(MAIL_ASSETS_BUCKET)
    .getPublicUrl(storagePath);
  if (!MAIL_CDN_BASE) return brandPublicUrl(data.publicUrl);
  const marker = `/object/public/${MAIL_ASSETS_BUCKET}/`;
  const i = data.publicUrl.indexOf(marker);
  return i === -1
    ? data.publicUrl
    : `${MAIL_CDN_BASE}/${data.publicUrl.slice(i + marker.length)}`;
}

export async function uploadMailAsset(
  file: File,
): Promise<{ name: string; url: string; size: number }> {
  const ext = file.name.includes(".") ? file.name.split(".").pop() : "";
  const path = `${crypto.randomUUID()}${ext ? `.${ext}` : ""}`;
  const up = await supabase.storage.from(MAIL_ASSETS_BUCKET).upload(path, file);
  if (up.error) throw up.error;
  return { name: file.name, url: publicMailAssetUrl(path), size: file.size };
}

/* ---------- Sales CRM: Media library ---------- */

export async function listMediaAssets(): Promise<MediaAsset[]> {
  return unwrap<MediaAsset[]>(
    await supabase
      .from("media_assets")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

/** Uploads into the shared public `mail-assets` bucket (under a `media/`
 *  prefix) and records a reusable `media_assets` row in the given folder. */
export async function uploadMediaAsset(
  file: File,
  folder: string,
): Promise<MediaAsset> {
  const ext = file.name.includes(".") ? file.name.split(".").pop() : "";
  const storagePath = `media/${crypto.randomUUID()}${ext ? `.${ext}` : ""}`;
  const up = await supabase.storage
    .from(MAIL_ASSETS_BUCKET)
    .upload(storagePath, file, { contentType: file.type || undefined });
  if (up.error) throw up.error;
  return unwrap<MediaAsset>(
    await supabase
      .from("media_assets")
      .insert({
        folder: folder.trim() || "General",
        name: file.name,
        url: publicMailAssetUrl(storagePath),
        storage_path: storagePath,
        size_bytes: file.size,
        mime: file.type || null,
      })
      .select("*")
      .single(),
  );
}

/** Records a `media_assets` row for a file that has already been uploaded
 *  to the `mail-assets` bucket (e.g. by the rich-text editor's own image
 *  upload path), so it becomes reusable from the Media gallery. */
export async function recordMediaAsset(input: {
  folder: string;
  name: string;
  url: string;
  storage_path: string;
  size_bytes?: number | null;
  mime?: string | null;
}): Promise<MediaAsset> {
  return unwrap<MediaAsset>(
    await supabase
      .from("media_assets")
      .insert({
        folder: input.folder.trim() || "General",
        name: input.name,
        url: input.url,
        storage_path: input.storage_path,
        size_bytes: input.size_bytes ?? null,
        mime: input.mime ?? null,
      })
      .select("*")
      .single(),
  );
}

export async function deleteMediaAsset(id: string): Promise<void> {
  // The row is the source of truth (it's what the portal lists). A delete RLS
  // refuses removes nothing without an error, so check before the file goes.
  const gone = unwrap<{ storage_path: string }[]>(
    await supabase.from("media_assets").delete().eq("id", id).select("storage_path"),
  );
  if (gone.length === 0) throw new Error("The image wasn't deleted: your login may not have delete permission.");
  // Best-effort object cleanup, unless a copy in another folder ("Copy to")
  // still uses the same file.
  const paths = gone.map((r) => r.storage_path);
  const still = unwrap<{ storage_path: string }[]>(
    await supabase.from("media_assets").select("storage_path").in("storage_path", paths),
  ).map((r) => r.storage_path);
  const orphaned = paths.filter((p) => !still.includes(p));
  if (orphaned.length) await supabase.storage.from(MAIL_ASSETS_BUCKET).remove(orphaned);
}

export async function renameMediaAsset(
  id: string,
  name: string,
): Promise<MediaAsset> {
  return unwrap<MediaAsset>(
    await supabase
      .from("media_assets")
      .update({ name: name.trim() || "Untitled" })
      .eq("id", id)
      .select("*")
      .single(),
  );
}

/** Move an asset into a different folder (metadata only, the stored file
 *  keeps its path; folders here are just a `folder` label). */
export async function moveMediaAsset(
  id: string,
  folder: string,
): Promise<MediaAsset> {
  return unwrap<MediaAsset>(
    await supabase
      .from("media_assets")
      .update({ folder: folder.trim() || "General" })
      .eq("id", id)
      .select("*")
      .single(),
  );
}

/** "Copy to": the same image in another folder too (a second row on the
 *  same stored file; deleting one copy keeps the file for the other). */
export async function copyMediaAsset(a: MediaAsset, folder: string): Promise<MediaAsset> {
  return recordMediaAsset({
    folder,
    name: a.name,
    url: a.url,
    storage_path: a.storage_path,
    size_bytes: a.size_bytes,
    mime: a.mime,
  });
}

export async function listMediaFolders(): Promise<MediaFolder[]> {
  return unwrap<MediaFolder[]>(
    await supabase.from("media_folders").select("*").order("name"),
  );
}

/** Records a folder so it persists (and is visible to the whole team) even
 *  while it's still empty. A no-op if the name is already taken. */
export async function createMediaFolder(name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  const { error } = await supabase
    .from("media_folders")
    .upsert({ name: trimmed }, { onConflict: "name", ignoreDuplicates: true });
  if (error) throw error;
}

/** Renames a folder: moves every asset filed under the old name and the
 *  folder row itself (if one exists, a folder that only ever held assets,
 *  never explicitly created, has none). Merges into an existing folder of
 *  the new name rather than erroring. */
export async function renameMediaFolder(
  oldName: string,
  newName: string,
): Promise<void> {
  const trimmed = newName.trim();
  if (!trimmed || trimmed === oldName) return;
  unwrap(
    await supabase
      .from("media_assets")
      .update({ folder: trimmed })
      .eq("folder", oldName)
      .select("id"),
  );
  unwrap(
    await supabase
      .from("media_folders")
      .delete()
      .eq("name", oldName)
      .select("id"),
  );
  await createMediaFolder(trimmed);
}

export async function deleteMediaFolder(name: string): Promise<void> {
  unwrap(await supabase.from("media_folders").delete().eq("name", name));
}

/* ---------- Sales CRM: Mail Campaigns ---------- */
export async function listMailCampaigns(): Promise<MailCampaign[]> {
  return unwrap<MailCampaign[]>(
    await supabase
      .from("mail_campaigns")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

export async function createMailCampaign(
  patch: MailCampaignPatch,
): Promise<MailCampaign> {
  return unwrap<MailCampaign>(
    await supabase.from("mail_campaigns").insert(patch).select("*").single(),
  );
}

export async function updateMailCampaign(
  id: string,
  patch: MailCampaignPatch,
): Promise<MailCampaign> {
  return unwrap<MailCampaign>(
    await supabase
      .from("mail_campaigns")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single(),
  );
}

export async function deleteMailCampaign(id: string): Promise<void> {
  unwrap(await supabase.from("mail_campaigns").delete().eq("id", id));
}

const CAMPAIGN_RECIPIENT_SELECT = "*, lead:leads(id,company,contact)";

export async function listMailCampaignRecipients(
  campaignId: string,
): Promise<MailCampaignRecipient[]> {
  return unwrap<MailCampaignRecipient[]>(
    await supabase
      .from("mail_campaign_recipients")
      .select(CAMPAIGN_RECIPIENT_SELECT)
      .eq("campaign_id", campaignId)
      .order("created_at"),
  );
}

/** Lightweight cross-campaign recipient rows, for dashboard aggregates. */
export async function listAllCampaignRecipients(): Promise<
  Pick<MailCampaignRecipient, "campaign_id" | "status" | "sent_at">[]
> {
  return unwrap(
    await supabase
      .from("mail_campaign_recipients")
      .select("campaign_id,status,sent_at"),
  );
}

export async function createMailCampaignRecipients(
  rows: Array<{ campaign_id: string; lead_id: string; email: string }>,
): Promise<MailCampaignRecipient[]> {
  return unwrap<MailCampaignRecipient[]>(
    await supabase
      .from("mail_campaign_recipients")
      .insert(rows)
      .select(CAMPAIGN_RECIPIENT_SELECT),
  );
}

export async function updateMailCampaignRecipient(
  id: string,
  patch: Partial<
    Pick<MailCampaignRecipient, "status" | "provider_id" | "error" | "sent_at">
  >,
): Promise<void> {
  unwrap(
    await supabase.from("mail_campaign_recipients").update(patch).eq("id", id),
  );
}

/** Store each recipient's fully rendered message for a scheduled campaign
 *  (the server-side sender only delivers what's stored -- 0116). */
export async function saveRenderedCampaignRecipients(
  rows: Array<{
    id: string;
    campaign_id: string;
    email: string;
    subject: string;
    html: string;
    body_text: string;
  }>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += 200) {
    unwrap(
      await supabase
        .from("mail_campaign_recipients")
        .upsert(rows.slice(i, i + 200), { onConflict: "id" }),
    );
  }
}

/** Public unsubscribe page -- callable with no session (anon role). */
export async function unsubscribeLead(recipientId: string): Promise<boolean> {
  return unwrap<boolean>(
    await supabase.rpc("unsubscribe_lead", { p_recipient_id: recipientId }),
  );
}

/** Public "track by shipment number" page -- callable with no session
 *  (anon role). Exact match on the reference; null when not found. `key`
 *  is the private link key from a Comms email (0186), which adds the
 *  customer, shipper and PO number. */
export async function trackShipment(
  reference: string,
  key?: string | null,
): Promise<TrackedShipment | null> {
  return unwrap<TrackedShipment | null>(
    await supabase.rpc("track_shipment", { p_reference: reference, p_key: key || null }),
  );
}

/* ---------- Sales CRM: Web contact forms ---------- */
export async function listWebForms(): Promise<WebForm[]> {
  return unwrap<WebForm[]>(
    await supabase
      .from("web_forms")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}

export async function saveWebForm(
  id: string | undefined,
  patch: WebFormPatch,
): Promise<WebForm> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<WebForm>(
    id
      ? await supabase.from("web_forms").update(row).eq("id", id).select("*").single()
      : await supabase.from("web_forms").insert(row).select("*").single(),
  );
}

export async function deleteWebForm(id: string): Promise<void> {
  unwrap(await supabase.from("web_forms").delete().eq("id", id));
}

export async function listWebFormSubmissions(
  formId: string,
): Promise<WebFormSubmission[]> {
  return unwrap<WebFormSubmission[]>(
    await supabase
      .from("web_form_submissions")
      .select("*")
      .eq("form_id", formId)
      .order("created_at", { ascending: false }),
  );
}

/** Public hosted form page -- callable with no session (anon role). */
export async function getPublicWebForm(id: string): Promise<PublicWebForm | null> {
  const data = unwrap<PublicWebForm | null>(
    await supabase.rpc("get_web_form", { p_id: id }),
  );
  return data ?? null;
}

export async function submitWebForm(
  id: string,
  data: Record<string, string>,
  utm: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  return unwrap<{ ok: boolean; error?: string }>(
    await supabase.rpc("submit_web_form", { p_id: id, p_data: data, p_utm: utm }),
  );
}

/** Website quote request (0174): lead + New Lead quote with packing list. */
export async function submitQuoteRequest(
  id: string,
  data: Record<string, unknown>,
  utm: Record<string, string>,
): Promise<{ ok: boolean; error?: string }> {
  return unwrap<{ ok: boolean; error?: string }>(
    await supabase.rpc("submit_quote_request", { p_id: id, p_data: data, p_utm: utm }),
  );
}

/** Public bucket for images attached to a hosted form's "Image upload"
 *  field -- anon visitors upload here (see 0096_web_form_image_uploads.sql),
 *  and staff view the result from the resulting URL in the Lead's notes. */
const WEB_FORM_UPLOADS_BUCKET = "web-form-uploads";

export async function uploadWebFormImage(file: File): Promise<string> {
  const ext = file.name.includes(".") ? file.name.split(".").pop() : "";
  const path = `${crypto.randomUUID()}${ext ? `.${ext}` : ""}`;
  const up = await supabase.storage.from(WEB_FORM_UPLOADS_BUCKET).upload(path, file);
  if (up.error) throw up.error;
  const { data } = supabase.storage.from(WEB_FORM_UPLOADS_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/* ---------- Sales CRM: Follow-up workflows ---------- */
export async function listFollowUpRules(): Promise<FollowUpRule[]> {
  return unwrap<FollowUpRule[]>(
    await supabase.from("follow_up_rules").select("*").order("created_at"),
  );
}

export async function saveFollowUpRule(
  id: string | undefined,
  patch: FollowUpRulePatch,
): Promise<FollowUpRule> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<FollowUpRule>(
    id
      ? await supabase.from("follow_up_rules").update(row).eq("id", id).select("*").single()
      : await supabase.from("follow_up_rules").insert(row).select("*").single(),
  );
}

export async function deleteFollowUpRule(id: string): Promise<void> {
  unwrap(await supabase.from("follow_up_rules").delete().eq("id", id));
}

/** Apply one patch to every listed rule (Bulk Edit on the Follow-up rules table). */
export async function updateFollowUpRulesBulk(
  ids: string[],
  patch: FollowUpRulePatch,
): Promise<void> {
  if (ids.length === 0) return;
  const row = { ...patch, updated_at: new Date().toISOString() };
  unwrap(
    await supabase
      .from("follow_up_rules")
      .update(row)
      .in("id", ids)
      .select("id"),
  );
}

export async function listFollowUpLog(): Promise<FollowUpLogEntry[]> {
  return unwrap<FollowUpLogEntry[]>(
    await supabase
      .from("follow_up_log")
      .select("*, rule:follow_up_rules(id,name)")
      .order("created_at", { ascending: false })
      .limit(100),
  );
}

/** Runs the due-follow-up worker on demand; returns how many it dispatched. */
export async function runDueFollowUps(): Promise<number> {
  return unwrap<number>(await supabase.rpc("process_due_follow_ups"));
}

/* ---------- Document Vault ---------- */
const DOCS_BUCKET = "shipment-documents";

export async function listShipmentDocuments(
  jobId: string,
): Promise<ShipmentDocument[]> {
  return unwrap<ShipmentDocument[]>(
    await supabase
      .from("shipment_documents")
      .select("*")
      .eq("job_id", jobId)
      .order("created_at", { ascending: false }),
  );
}

export async function uploadShipmentDocument(
  jobId: string,
  file: File,
  docType?: string | null,
  visibleToClient?: boolean,
): Promise<ShipmentDocument> {
  // Storage keys take plain ASCII only: a name like "DEBIT_CREDIT(沃德运通).pdf"
  // was refused ("Invalid key"). The document keeps its real name below.
  const safe = file.name.replace(/[^\w.() -]+/g, "_");
  const path = `${jobId}/${Date.now()}-${safe}`;
  const up = await supabase.storage.from(DOCS_BUCKET).upload(path, file);
  if (up.error) throw up.error;
  return unwrap<ShipmentDocument>(
    await supabase
      .from("shipment_documents")
      .insert({
        job_id: jobId,
        name: file.name,
        storage_path: path,
        kind: "upload",
        size_bytes: file.size,
        doc_type: docType || null,
        visible_to_client: !!visibleToClient,
      })
      .select("*")
      .single(),
  );
}

export async function updateShipmentDocument(
  id: string,
  patch: Partial<Pick<ShipmentDocument, "doc_type" | "visible_to_client" | "visible_to_partner">>,
): Promise<ShipmentDocument> {
  return unwrap<ShipmentDocument>(
    await supabase
      .from("shipment_documents")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single(),
  );
}

export async function deleteShipmentDocument(
  doc: ShipmentDocument,
): Promise<void> {
  await supabase.storage.from(DOCS_BUCKET).remove([doc.storage_path]);
  unwrap(await supabase.from("shipment_documents").delete().eq("id", doc.id));
}

/** Private bucket, a short-lived signed URL is needed to view/download. */
export async function getShipmentDocumentUrl(
  storagePath: string,
): Promise<string> {
  const { data, error } = await supabase.storage
    .from(DOCS_BUCKET)
    .createSignedUrl(storagePath, 300);
  if (error || !data) throw error ?? new Error("Could not create download link");
  return brandStorageUrl(data.signedUrl);
}

/* ---------- Customs: clearance files (0230) ---------- */

const CUSTOMS_SELECT =
  "*, job:jobs(id,reference,mode,shipment_status,shipment_kind,master_job_id,awb_mbl,container_no,vessel_name,carrier_name,eta,etd,origin,destination,po_no,no_customs,no_customs_reason, client:clients(id,company)), agent:clearing_agents(id,company,email,contact,phone)";

/** Open customs files, plus the ones closed in the last 60 days. */
export async function listCustomsFiles(): Promise<CustomsFile[]> {
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
  return unwrap<CustomsFile[]>(
    await supabase
      .from("customs_files")
      .select(CUSTOMS_SELECT)
      .or(`closed_at.is.null,closed_at.gte.${since}`)
      .order("created_at", { ascending: false }),
  );
}

export async function updateCustomsFile(
  id: string,
  patch: Partial<Pick<CustomsFile, "clearing_agent_id" | "stage" | "required_docs" | "entry_no" | "query_note" | "notes" | "handover_to" | "anf_at" | "anf_source" | "extraction" | "release_sent_at" | "release_sent_to" | "delivery_note_at">>,
): Promise<void> {
  unwrap(await supabase.from("customs_files").update(patch).eq("id", id));
}

export async function listCustomsEvents(fileId: string): Promise<CustomsEvent[]> {
  return unwrap<CustomsEvent[]>(
    await supabase.from("customs_events").select("*").eq("file_id", fileId).order("at", { ascending: false }),
  );
}

/** Files handed over in the last `days` days, for the agent performance page. */
export async function listCustomsAgentStats(days = 180): Promise<CustomsAgentStat[]> {
  return unwrap<CustomsAgentStat[]>(await supabase.rpc("customs_agent_stats", { p_days: days }));
}

/** The transporter on the shipment's quote (where Motion keeps it). */
export async function getJobTransporter(jobId: string): Promise<{ id: string; company: string; email: string | null; contact: string | null } | null> {
  const job = unwrap<{ quote_id: string | null } | null>(await supabase.from("jobs").select("quote_id").eq("id", jobId).maybeSingle());
  if (!job?.quote_id) return null;
  const quote = unwrap<{ transporter_id: string | null } | null>(
    await supabase.from("quotes").select("transporter_id").eq("id", job.quote_id).maybeSingle(),
  );
  if (!quote?.transporter_id) return null;
  return unwrap(await supabase.from("transporters").select("id,company,email,contact").eq("id", quote.transporter_id).maybeSingle());
}

/** Motion AI reads the customs file's documents (/api/ai-customs). */
export async function extractCustomsDocuments(fileId: string): Promise<CustomsExtraction> {
  const res = await authed("/api/ai-customs", { file_id: fileId });
  const raw = (await res.json().catch(() => ({}))) as CustomsExtraction & { error?: string };
  if (!res.ok) {
    if (res.status === 404 && !raw.error) throw new Error("Motion AI runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Motion AI returned ${res.status}`);
  }
  return raw;
}

/* ---------- Broker Desk: the clearing agent's side (0232) ---------- */

export async function listBrokerFiles(): Promise<BrokerFile[]> {
  return unwrap<BrokerFile[]>(await supabase.rpc("broker_files"));
}
export async function brokerUpdate(input: { fileId: string; stage?: "lodged" | "query" | "cleared" | null; entryNo?: string | null; note?: string | null }): Promise<void> {
  unwrap(
    await supabase.rpc("broker_update", {
      p_file: input.fileId,
      p_stage: input.stage ?? null,
      p_entry_no: input.entryNo ?? null,
      p_note: input.note ?? null,
    }),
  );
}
export async function brokerUploadDocument(fileId: string, file: File, docType: string): Promise<void> {
  const safe = file.name.replace(/[^\w.() -]+/g, "_");
  const path = `broker/${fileId}/${Date.now()}-${safe}`;
  const up = await supabase.storage.from(DOCS_BUCKET).upload(path, file);
  if (up.error) throw up.error;
  try {
    unwrap(
      await supabase.rpc("broker_add_document", { p_file: fileId, p_name: file.name, p_path: path, p_doc_type: docType, p_size: file.size }),
    );
  } catch (e) {
    await supabase.storage.from(DOCS_BUCKET).remove([path]);
    throw e;
  }
}
/** Downloads a stored document's bytes (for the ZIP of a file's documents). */
export async function downloadShipmentDocument(storagePath: string): Promise<Uint8Array> {
  const { data, error } = await supabase.storage.from(DOCS_BUCKET).download(storagePath);
  if (error || !data) throw error ?? new Error("Could not download the document");
  return new Uint8Array(await data.arrayBuffer());
}

export async function addCustomsEvent(fileId: string, kind: "note" | "handover", note: string): Promise<void> {
  unwrap(await supabase.from("customs_events").insert({ file_id: fileId, kind, note }));
}

/* ---------- Per-user table column layout ---------- */

/** Your layout, else your customer / supplier account's (set by an Admin
 *  from "View portal as …", 0272), else none. Falls back to the plain
 *  per-login row before 0272 has run. */
export async function getTablePrefs(tableKey: string): Promise<UiTableLayout> {
  const r = await supabase.rpc("get_table_layout", { p_table: tableKey });
  if (!r.error) return ((r.data as UiTableLayout | null) ?? {}) as UiTableLayout;
  const { data, error } = await supabase
    .from("ui_table_prefs")
    .select("layout")
    .eq("table_key", tableKey)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.layout as UiTableLayout) ?? {};
}

/** Saves your layout; in an Admin's portal preview it becomes the
 *  previewed account's layout (0272). */
export async function saveTablePrefs(
  tableKey: string,
  layout: UiTableLayout,
): Promise<void> {
  const r = await supabase.rpc("save_table_layout", { p_table: tableKey, p_layout: layout });
  if (!r.error) return;
  unwrap(
    await supabase
      .from("ui_table_prefs")
      .upsert(
        { table_key: tableKey, layout, updated_at: new Date().toISOString() },
        { onConflict: "user_id,table_key" },
      )
      .select("table_key"),
  );
}

/* ---------- Partner rate structures (agents / transporters / clearing agents) ---------- */

export async function listPartnerRateStructures(
  kind: PartnerKind,
  partnerId: string,
): Promise<PartnerRateStructure[]> {
  return unwrap(
    await supabase
      .from("partner_rate_structures")
      .select("*")
      .eq("partner_kind", kind)
      .eq("partner_id", partnerId)
      .order("created_at", { ascending: true }),
  );
}
export async function savePartnerRateStructure(input: {
  id?: string;
  values: PartnerRateStructureDraft;
}): Promise<PartnerRateStructure> {
  const row = { ...input.values, updated_at: new Date().toISOString() };
  return unwrap(
    input.id
      ? await supabase
          .from("partner_rate_structures")
          .update(row)
          .eq("id", input.id)
          .select("*")
          .single()
      : await supabase
          .from("partner_rate_structures")
          .insert(row)
          .select("*")
          .single(),
  );
}
export async function deletePartnerRateStructure(id: string): Promise<void> {
  unwrap(await supabase.from("partner_rate_structures").delete().eq("id", id));
}

/* ---------- Partner rate sheets + tier rate sheets (migration 0119) ---------- */

/** Every partner rate sheet (Rate list: partners on a trade route). */
export async function listAllPartnerRateSheets(): Promise<PartnerRateSheet[]> {
  return unwrap(
    await supabase.from("partner_rate_sheets").select("*").order("partner_kind").order("mode"),
  );
}
export async function listPartnerRateSheets(
  kind: PartnerKind,
  partnerId: string,
): Promise<PartnerRateSheet[]> {
  return unwrap(
    await supabase
      .from("partner_rate_sheets")
      .select("*")
      .eq("partner_kind", kind)
      .eq("partner_id", partnerId)
      .order("mode")
      .order("route"),
  );
}
export async function getPartnerRateSheets(ids: string[]): Promise<PartnerRateSheet[]> {
  if (ids.length === 0) return [];
  return unwrap(await supabase.from("partner_rate_sheets").select("*").in("id", ids));
}
export async function savePartnerRateSheet(input: {
  id?: string;
  values: PartnerRateSheetDraft;
}): Promise<PartnerRateSheet> {
  const row = { ...input.values, updated_at: new Date().toISOString() };
  return unwrap(
    input.id
      ? await supabase
          .from("partner_rate_sheets")
          .update(row)
          .eq("id", input.id)
          .select("*")
          .single()
      : await supabase.from("partner_rate_sheets").insert(row).select("*").single(),
  );
}
export async function deletePartnerRateSheet(id: string): Promise<void> {
  unwrap(await supabase.from("partner_rate_sheets").delete().eq("id", id));
}

export async function listTariffSheets(): Promise<TariffSheet[]> {
  return unwrap(
    await supabase.from("tariff_sheets").select("*").order("mode").order("route"),
  );
}
export async function saveTariffSheet(input: {
  id?: string;
  values: TariffSheetDraft;
}): Promise<TariffSheet> {
  const row = { ...input.values, updated_at: new Date().toISOString() };
  return unwrap(
    input.id
      ? await supabase.from("tariff_sheets").update(row).eq("id", input.id).select("*").single()
      : await supabase.from("tariff_sheets").insert(row).select("*").single(),
  );
}
export async function deleteTariffSheet(id: string): Promise<void> {
  unwrap(await supabase.from("tariff_sheets").delete().eq("id", id));
}
export async function updateTariffSheetsBulk(
  ids: string[],
  patch: Partial<TariffSheetDraft>,
): Promise<void> {
  unwrap(
    await supabase
      .from("tariff_sheets")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .in("id", ids)
      .select("id"),
  );
}
export async function deleteTariffSheetsBulk(ids: string[]): Promise<void> {
  unwrap(await supabase.from("tariff_sheets").delete().in("id", ids));
}

/* ---------- Partner portal (migration 0121) ---------- */

/** The signed-in partner login's own agent / transporter / clearing agent. */
export async function getMyPartner(): Promise<MyPartner | null> {
  const rows = unwrap<MyPartner[]>(await supabase.rpc("my_partner"));
  if (rows[0]) return rows[0];
  // Not linked yet (confirmed from the email link instead of clicking
  // Continue on the signup page): link to the open invite for this email.
  const linked = unwrap<boolean>(await supabase.rpc("claim_my_partner_invite"));
  if (!linked) return null;
  const again = unwrap<MyPartner[]>(await supabase.rpc("my_partner"));
  return again[0] ?? null;
}
export async function listPartnerInvites(
  kind: PartnerKind,
  partnerId: string,
): Promise<PartnerInvite[]> {
  return unwrap(
    await supabase
      .from("partner_invites")
      .select("*")
      .eq("partner_kind", kind)
      .eq("partner_id", partnerId)
      .order("created_at", { ascending: false }),
  );
}
export async function createPartnerInvite(input: {
  kind: PartnerKind;
  partnerId: string;
  email: string;
}): Promise<PartnerInvite> {
  return unwrap(
    await supabase
      .from("partner_invites")
      .insert({
        partner_kind: input.kind,
        partner_id: input.partnerId,
        email: input.email.trim().toLowerCase(),
      })
      .select("*")
      .single(),
  );
}
export async function deletePartnerInvite(token: string): Promise<void> {
  unwrap(await supabase.from("partner_invites").delete().eq("token", token));
}
export async function getPartnerInvite(
  token: string,
): Promise<{ email: string; company: string | null; partner_kind: PartnerKind } | null> {
  const rows = unwrap<{ email: string; company: string | null; partner_kind: PartnerKind }[]>(
    await supabase.rpc("get_partner_invite", { p_token: token }),
  );
  return rows[0] ?? null;
}
export async function claimPartnerInvite(token: string): Promise<void> {
  unwrap(await supabase.rpc("claim_partner_invite", { p_token: token }));
}
export async function listPartnerUsers(
  kind: PartnerKind,
  partnerId: string,
): Promise<PartnerUser[]> {
  return unwrap(
    await supabase.rpc("list_partner_users", { p_kind: kind, p_partner_id: partnerId }),
  );
}
export async function listPartnerLoginActivity(
  kind: PartnerKind,
  partnerId: string,
): Promise<PartnerLoginActivity[]> {
  return unwrap(
    await supabase.rpc("partner_login_activity", { p_kind: kind, p_partner_id: partnerId }),
  );
}
export async function listSupplierLogins(): Promise<SupplierLogin[]> {
  return unwrap(await supabase.rpc("list_supplier_logins"));
}
/** Portal visit ping (0316): a sign-in, or the tab still open. Never throws. */
export async function logPortalVisit(): Promise<void> {
  try {
    await supabase.rpc("log_portal_visit", { p_user_agent: navigator.userAgent });
  } catch {
    /* before 0316, or offline: nothing to record */
  }
}
/* ---------- Admin Inbox (0134) ---------- */
const INBOX_LIST_COLS =
  "id,mailbox,uid,direction,message_id,in_reply_to,refs,thread_key,from_email,from_name,to_emails,cc_emails," +
  "subject,snippet,raw_path,size_bytes,has_attachments,is_bulk,spam,marked_unread,sent_at,seen,answered,read_at,replied_at," +
  "done_at,job_id,job_linked_by,created_at,category,record_kind,record_id,record_name,job_reference," +
  "archived_at,deleted_at,flagged,snoozed_until";
const ORGANISE_COLS = ",archived_at,deleted_at,flagged,snoozed_until";
/** Own mailbox and its folders (0227). */
const MAILBOX_COLS = ",mailbox_id,folder,folder_role,gone_at,pending_at,pending_append";
/** Quotation, customer and supplier links (0296). */
const LINK_COLS =
  ",quote_id,quote_linked_by,client_id,client_linked_by,supplier_kind,supplier_id,supplier_linked_by,quote_reference,client_name,supplier_name";
/** Labels (0299). */
const LABEL_COLS = ",labels";
/** Motion AI on arrival (0300). */
const AI_COLS = ",ai_status,ai_category,ai_priority,ai_summary,ai_ask,ai_needs_reply";
const before0300 = (e: { message?: string; code?: string } | null) => !!e && /ai_status|ai_category|ai_priority|ai_summary|ai_ask|ai_needs_reply|inbox_outstanding/.test(e.message ?? "");
const before0299 = (e: { message?: string; code?: string } | null) =>
  !!e && (/labels|inbox_search|inbox_rules|inbox_acks/.test(e.message ?? "") || e.code === "PGRST202" || e.code === "PGRST205" || e.code === "42P01");
const before0296 = (e: { message?: string } | null) =>
  !!e && /quote_id|quote_linked_by|client_id|client_linked_by|supplier_kind|supplier_id|supplier_linked_by|quote_reference|client_name|supplier_name/.test(e.message ?? "");
/** Before migration 0227 there's no inbox_mine_v (your own mailbox): the old shared view is used. */
const before0227 = (e: { message?: string; code?: string } | null) =>
  !!e && (/inbox_mine|folder_role|mailbox_id|gone_at|pending_a/.test(e.message ?? "") || e.code === "42P01" || e.code === "PGRST205");
export async function listInbox(): Promise<InboxMessage[]> {
  const runMine = (cols: string) =>
    supabase
      .from("inbox_mine_v")
      .select(cols as "*")
      .order("sent_at", { ascending: false })
      .limit(2000);
  let mine = await runMine(INBOX_LIST_COLS + MAILBOX_COLS + LINK_COLS + LABEL_COLS + AI_COLS);
  if (before0300(mine.error)) mine = await runMine(INBOX_LIST_COLS + MAILBOX_COLS + LINK_COLS + LABEL_COLS);
  if (mine.error && /labels/.test(mine.error.message)) mine = await runMine(INBOX_LIST_COLS + MAILBOX_COLS + LINK_COLS);
  if (before0296(mine.error)) mine = await runMine(INBOX_LIST_COLS + MAILBOX_COLS);
  if (!before0227(mine.error)) return unwrap<InboxMessage[]>(mine);
  const run = (cols: string) =>
    supabase
      .from("inbox_messages_v")
      // The list skips the bodies (loaded on open); typed as the full row.
      .select(cols as "*")
      .order("sent_at", { ascending: false })
      .limit(1500);
  let cols = INBOX_LIST_COLS;
  let res = await run(cols);
  // Before migration 0182 (archive / trash / flag / snooze) the view lacks those columns.
  if (res.error && /archived_at|deleted_at|flagged|snoozed_until/.test(res.error.message)) {
    cols = cols.replace(ORGANISE_COLS, "");
    res = await run(cols);
  }
  // Before migration 0136 (spam / marked_unread) the view lacks those columns.
  if (res.error && /spam|marked_unread/.test(res.error.message)) {
    return unwrap<InboxMessage[]>(await run(cols.replace("spam,marked_unread,", "")));
  }
  return unwrap<InboxMessage[]>(res);
}
/** Work waiting per menu area (0184): active shipments per mode, quotes per
 *  stage, open tasks, unread customer messages. */
export interface NavCounts {
  jobs_active: number;
  jobs_air: number;
  jobs_courier: number;
  jobs_sea: number;
  jobs_road: number;
  quotes_open: number;
  quotes_sent: number;
  quotes_accepted: number;
  tasks_open: number;
  chat_unread: number;
  /** Self-serve portal signups awaiting approval (0185; 0 before it's run). */
  portal_pending?: number;
  /** How many are on each list (0190; absent before it is run). */
  leads_total?: number;
  clients_total?: number;
  suppliers_total?: number;
  /** Top bar (0305): every quotation not accepted / completed, and every
   *  shipment not delivered (absent before it is run). */
  quotes_not_won?: number;
  jobs_not_delivered?: number;
}
export async function getNavCounts(): Promise<NavCounts> {
  return unwrap<NavCounts>(await supabase.rpc("nav_counts"));
}
/** Unread mail waiting in the Inbox's folders (for the nav badge and desktop
 *  alerts): straight from the table, so it stays light on every page. */
export interface InboxUnread {
  id: string;
  from_name: string | null;
  from_email: string | null;
  subject: string | null;
  sent_at: string;
}
export async function listInboxUnread(): Promise<InboxUnread[]> {
  // Your own mailbox (0227), else the old shared inbox.
  const mine = await supabase
    .from("inbox_mine")
    .select("id,from_name,from_email,subject,sent_at,snoozed_until,folder" as "*")
    .eq("direction", "in")
    .eq("spam", false)
    .is("archived_at", null)
    .is("deleted_at", null)
    .or("marked_unread.is.true,and(seen.is.false,read_at.is.null)")
    .order("sent_at", { ascending: false })
    .limit(300);
  if (!before0227(mine.error)) {
    const now = Date.now();
    return unwrap<(InboxUnread & { snoozed_until: string | null; folder: string | null })[]>(mine).filter(
      (r) =>
        (!r.snoozed_until || new Date(r.snoozed_until).getTime() <= now) &&
        // Only the Inbox itself, not mail filed in your own folders.
        (!r.folder || r.folder.toUpperCase() === "INBOX"),
    );
  }
  const run = (organised: boolean) => {
    let q = supabase
      .from("inbox_messages")
      .select(`id,from_name,from_email,subject,sent_at${organised ? ",snoozed_until" : ""}` as "*")
      .eq("direction", "in")
      .eq("spam", false)
      .or("marked_unread.is.true,and(seen.is.false,read_at.is.null)")
      .order("sent_at", { ascending: false })
      .limit(300);
    if (organised) q = q.is("archived_at", null).is("deleted_at", null);
    return q;
  };
  let res = await run(true);
  // Before migration 0182 there's no archive / trash / snooze to leave out.
  if (res.error && /archived_at|deleted_at|snoozed_until/.test(res.error.message)) res = await run(false);
  const rows = unwrap<(InboxUnread & { snoozed_until?: string | null })[]>(res);
  const now = Date.now();
  return rows.filter((r) => !r.snoozed_until || new Date(r.snoozed_until).getTime() <= now);
}
/** The same change on several messages (bulk Archive, Delete, Read, Flag…). */
export async function updateInboxMessages(ids: string[], patch: InboxMessagePatch): Promise<void> {
  if (ids.length) unwrap(await supabase.from("inbox_messages").update(patch).in("id", ids));
}
export async function getInboxMessage(id: string): Promise<InboxMessage> {
  return unwrap<InboxMessage>(
    await supabase.from("inbox_messages_v").select("*").eq("id", id).single(),
  );
}
export async function updateInboxMessage(id: string, patch: InboxMessagePatch): Promise<void> {
  unwrap(await supabase.from("inbox_messages").update(patch).eq("id", id));
}
/** Search the whole mail history (the list only holds the newest): sender,
 *  subject, and the text of emails that have been opened. */
/** Search with filters (0299): the server finds the ids, then the rows are read. */
export async function searchInboxFiltered(term: string, f: InboxSearchFilters, mailboxId: string | null): Promise<InboxMessage[]> {
  const ids = await supabase.rpc("inbox_search", {
    p_term: term.trim() || null,
    p_from: f.from.trim() || null,
    p_to: f.to.trim() || null,
    p_after: f.after || null,
    p_before: f.before || null,
    p_attach: f.attach === "" ? null : f.attach === "yes",
    p_linked: f.linked || null,
    p_label: f.label.trim() || null,
    p_mailbox: mailboxId,
    p_limit: 200,
  });
  if (before0299(ids.error)) return term.trim().length >= 3 ? searchInbox(term) : [];
  const list = unwrap<string[]>(ids);
  if (!list.length) return [];
  const read = (cols: string) =>
    supabase
      .from("inbox_mine_v")
      .select(cols as "*")
      .in("id", list)
      .order("sent_at", { ascending: false });
  let rows = await read(INBOX_LIST_COLS + MAILBOX_COLS + LINK_COLS + LABEL_COLS + AI_COLS);
  if (before0300(rows.error)) rows = await read(INBOX_LIST_COLS + MAILBOX_COLS + LINK_COLS + LABEL_COLS);
  return unwrap<InboxMessage[]>(rows);
}
export async function searchInbox(term: string): Promise<InboxMessage[]> {
  // Characters that would break PostgREST's or=() syntax become spaces.
  const t = term.replace(/[,()*%"\\]/g, " ").trim();
  if (t.length < 3) return [];
  const like = `"*${t}*"`;
  const run = (cols: string, from = "inbox_messages_v") =>
    supabase
      .from(from)
      .select(cols as "*")
      .or(["subject", "from_email", "from_name", "snippet", "body_text"].map((c) => `${c}.ilike.${like}`).join(","))
      .order("sent_at", { ascending: false })
      .limit(200);
  let mine = await run(INBOX_LIST_COLS + MAILBOX_COLS + LINK_COLS, "inbox_mine_v");
  if (before0296(mine.error)) mine = await run(INBOX_LIST_COLS + MAILBOX_COLS, "inbox_mine_v");
  if (!before0227(mine.error)) return unwrap<InboxMessage[]>(mine);
  const res = await run(INBOX_LIST_COLS);
  if (res.error && /archived_at|deleted_at|flagged|snoozed_until/.test(res.error.message)) {
    return unwrap<InboxMessage[]>(await run(INBOX_LIST_COLS.replace(ORGANISE_COLS, "")));
  }
  return unwrap<InboxMessage[]>(res);
}
/** Link (or, with a null id, unlink) a whole conversation by hand (0296). */
export async function linkInbox(messageId: string, kind: InboxLinkKind, id: string | null): Promise<void> {
  const res = await supabase.rpc("inbox_link", { p_message: messageId, p_kind: kind, p_id: id });
  if (res.error && (res.error.code === "PGRST202" || res.error.code === "42883")) {
    // Before 0296: only the shipment, on this email.
    if (kind === "job") return updateInboxMessage(messageId, { job_id: id, job_linked_by: "manual" });
    throw new Error("Linking quotations, customers and suppliers needs migration 0296 to be run.");
  }
  unwrap(res);
}
export async function insertInboxMessage(row: Partial<InboxMessage>): Promise<void> {
  unwrap(await supabase.from("inbox_messages").insert(row));
}
/** Sent items (0136): Inbox, Shipment Comms and quotation emails. */
export async function listSentMail(): Promise<SentMail[]> {
  return unwrap<SentMail[]>(
    await supabase.from("inbox_sent_v").select("*").order("sent_at", { ascending: false }).limit(500),
  );
}
export async function getInboxState(): Promise<InboxState | null> {
  // Your own mailbox (0227).
  const mb = await getMyMailbox().catch(() => undefined);
  if (mb !== undefined) {
    return mb
      ? {
          mailbox: mb.email,
          last_sync_at: mb.last_sync_at,
          last_error: mb.last_error,
          pending: mb.pending,
          last_push_at: mb.last_push_at,
          push_error: mb.push_error,
        }
      : null;
  }
  const rows = unwrap<InboxState[]>(
    await supabase
      .from("inbox_state")
      .select("mailbox,last_sync_at,last_error,pending")
      .eq("mailbox", "support")
      .limit(1),
  );
  return rows[0] ?? null;
}
/** The raw .eml of a synced message (private bucket). */
/* ---------- Inbox drafts (0180) ---------- */
export async function listInboxDrafts(): Promise<InboxDraft[]> {
  return unwrap<InboxDraft[]>(
    await supabase.from("inbox_drafts").select("*").order("updated_at", { ascending: false }),
  );
}
/** Insert (no id) or update a draft; returns the saved row. */
export async function saveInboxDraft(id: string | null, patch: InboxDraftPatch): Promise<InboxDraft> {
  const row = { ...patch, updated_at: new Date().toISOString() };
  return unwrap<InboxDraft>(
    id
      ? await supabase.from("inbox_drafts").update(row).eq("id", id).select("*").single()
      : await supabase.from("inbox_drafts").insert(row).select("*").single(),
  );
}
/** Deletes a draft and the files kept with it. */
export async function deleteInboxDraft(draft: Pick<InboxDraft, "id" | "attachments">): Promise<void> {
  const paths = (draft.attachments ?? []).map((a) => a.path);
  if (paths.length) await supabase.storage.from("inbox").remove(paths);
  unwrap(await supabase.from("inbox_drafts").delete().eq("id", draft.id));
}
/** A draft's row only (its files stay: a scheduled email now uses them). */
export async function deleteInboxDraftRow(id: string): Promise<void> {
  unwrap(await supabase.from("inbox_drafts").delete().eq("id", id));
}

/* ---------- Rules and acknowledgements (0299) ---------- */
export async function listInboxRules(mailboxId: string): Promise<InboxRule[]> {
  const res = await supabase.from("inbox_rules").select("*").eq("mailbox_id", mailboxId).order("sort").order("created_at");
  if (before0299(res.error)) return [];
  return unwrap<InboxRule[]>(res);
}
export async function saveInboxRule(row: Partial<InboxRule> & { mailbox_id: string }): Promise<InboxRule> {
  const { id, match_count: _m, last_matched_at: _l, ...patch } = row;
  void _m;
  void _l;
  const res = id
    ? await supabase.from("inbox_rules").update(patch).eq("id", id).select("*").single()
    : await supabase.from("inbox_rules").insert(patch).select("*").single();
  if (before0299(res.error)) throw new Error("Rules need migration 0299 to be run.");
  return unwrap<InboxRule>(res);
}
export async function deleteInboxRule(id: string): Promise<void> {
  unwrap(await supabase.from("inbox_rules").delete().eq("id", id));
}
/** Acknowledgements sent in the last 60 days, by email. */
export async function listInboxAcks(): Promise<InboxAck[]> {
  const since = new Date(Date.now() - 60 * 86400000).toISOString();
  const res = await supabase.from("inbox_acks").select("id,message_id,status,sent_at,error,created_at").gte("created_at", since).limit(2000);
  if (before0299(res.error)) return [];
  return unwrap<InboxAck[]>(res);
}

/** Unanswered asks, as Motion AI read them (0300); [] before the migration. */
export async function listInboxOutstanding(): Promise<InboxOutstanding[]> {
  const res = await supabase
    .from("inbox_outstanding_v")
    .select("id,mailbox_id,thread_key,from_name,from_email,subject,sent_at,ai_category,ai_priority,ai_summary,ai_ask,assigned_name")
    .order("sent_at", { ascending: false })
    .limit(500);
  if (res.error && (before0300(res.error) || res.error.code === "42P01" || res.error.code === "PGRST205")) return [];
  return unwrap<InboxOutstanding[]>(res);
}

/** Motion AI's attachment readings for one conversation (0301); [] before it. */
export async function listInboxExtractions(mailboxId: string, threadKey: string): Promise<InboxExtraction[]> {
  const res = await supabase
    .from("inbox_extractions")
    .select(
      "id,message_id,kind,status,files,result,error,created_at,used_at,used_note," +
        "message:inbox_messages!inner(id,raw_path,subject,job_id,quote_id,supplier_kind,supplier_id,thread_key,mailbox_id)",
    )
    .eq("message.mailbox_id", mailboxId)
    .eq("message.thread_key", threadKey)
    .order("created_at");
  if (res.error && (res.error.code === "42P01" || res.error.code === "PGRST205" || res.error.code === "PGRST200" || /inbox_extractions/.test(res.error.message))) return [];
  return unwrap<InboxExtraction[]>(res as never);
}
export async function getInboxExtraction(id: string): Promise<InboxExtraction | null> {
  const res = await supabase.from("inbox_extractions").select("id,message_id,kind,status,files,result,error,created_at,used_at,used_note").eq("id", id).maybeSingle();
  return unwrap<InboxExtraction | null>(res as never);
}
/** Records what was done with a card: used (with a note) or dismissed; "done" undoes it. */
export async function markInboxExtraction(id: string, status: "used" | "dismissed" | "done", note?: string): Promise<void> {
  unwrap(await supabase.rpc("inbox_extraction_mark", { p_id: id, p_status: status, p_note: note ?? null }));
}

/* ---------- Follow-ups and scheduled send (0297) ---------- */
const before0297 = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST202" || /inbox_followup|inbox_scheduled/.test(e.message ?? ""));
const NEEDS_0297 = "Follow-ups and scheduled send need migration 0297 to be run.";

/** Your open and due follow-ups. */
export async function listInboxFollowups(): Promise<InboxFollowup[]> {
  const res = await supabase.from("inbox_followups").select("*").in("status", ["open", "due"]).order("due_at").limit(1000);
  if (before0297(res.error)) return [];
  return unwrap<InboxFollowup[]>(res);
}
/** Set (or, with a null date, clear) your follow-up on a conversation. */
export async function setInboxFollowup(messageId: string, due: string | null, ifNoReply = true): Promise<void> {
  const res = await supabase.rpc("inbox_followup_set", { p_message: messageId, p_due: due, p_if_no_reply: ifNoReply });
  if (before0297(res.error)) throw new Error(NEEDS_0297);
  unwrap(res);
}
export async function doneInboxFollowup(id: string): Promise<void> {
  const res = await supabase.rpc("inbox_followup_done", { p_id: id });
  if (before0297(res.error)) throw new Error(NEEDS_0297);
  unwrap(res);
}
/** Your scheduled emails still to go, and ones that failed. */
export async function listInboxScheduled(): Promise<InboxScheduled[]> {
  const res = await supabase.from("inbox_scheduled").select("*").in("status", ["scheduled", "sending", "failed"]).order("send_at").limit(500);
  if (before0297(res.error)) return [];
  return unwrap<InboxScheduled[]>(res);
}
export async function createInboxScheduled(row: Partial<InboxScheduled>): Promise<InboxScheduled> {
  const res = await supabase.from("inbox_scheduled").insert(row).select("*").single();
  if (before0297(res.error)) throw new Error(NEEDS_0297);
  return unwrap<InboxScheduled>(res);
}
/** Don't send it: it goes back to Drafts (with its files). */
export async function cancelInboxScheduled(s: InboxScheduled): Promise<void> {
  if (s.status === "scheduled") {
    const res = await supabase.from("inbox_scheduled").update({ status: "cancelled" }).eq("id", s.id).eq("status", "scheduled").select("id");
    const rows = unwrap<{ id: string }[]>(res);
    if (!rows.length) throw new Error("It's already being sent, look in Sent in a minute");
  }
  unwrap(
    await supabase.from("inbox_drafts").insert({
      to_emails: s.to_emails.join(", "),
      cc_emails: s.cc_emails.join(", "),
      bcc_emails: s.bcc_emails.join(", "),
      subject: s.subject ?? "",
      body_html: s.draft_html ?? s.body_html,
      reply_to_id: s.reply_to_id,
      forward_id: s.forward_id,
      include_original: true,
      attachments: s.attachments,
    }),
  );
  unwrap(await supabase.from("inbox_scheduled").delete().eq("id", s.id));
}
/** A failed one, thrown away with its files. */
export async function deleteInboxScheduled(s: InboxScheduled): Promise<void> {
  const paths = (s.attachments ?? []).map((a) => a.path);
  if (paths.length) await supabase.storage.from("inbox").remove(paths);
  unwrap(await supabase.from("inbox_scheduled").delete().eq("id", s.id));
}
export async function uploadInboxDraftFile(draftId: string, file: File): Promise<InboxDraftFile> {
  const path = `drafts/${draftId}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\- ]+/g, "_")}`;
  const up = await supabase.storage.from("inbox").upload(path, file, { contentType: file.type || undefined });
  if (up.error) throw up.error;
  return { name: file.name, path, size: file.size };
}
export async function removeInboxDraftFiles(paths: string[]): Promise<void> {
  if (paths.length) await supabase.storage.from("inbox").remove(paths);
}

export async function downloadInboxRaw(path: string): Promise<ArrayBuffer> {
  const { data, error } = await supabase.storage.from("inbox").download(path);
  if (error) throw error;
  return data.arrayBuffer();
}
/** Runs /api/inbox-sync now (the cron runs it every 5 minutes). */
export async function syncInbox(): Promise<{ added: number; pending: number }> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const res = await fetch("/api/inbox-sync", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(session?.access_token ? { authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: "{}",
  });
  const raw = (await res.json().catch(() => ({}))) as { added?: number; pending?: number; error?: string };
  if (!res.ok) {
    if (res.status === 404) throw new Error("Inbox sync runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Inbox sync returned ${res.status}`);
  }
  return { added: raw.added ?? 0, pending: raw.pending ?? 0 };
}

/* ---------- Your own mailbox (0227) ---------- */
/** The mailbox of the signed-in login (an admin without one sees a mailbox
 *  nobody owns yet, e.g. support@); null when none is connected. Throws
 *  before migration 0227. */
export async function getMyMailbox(): Promise<Mailbox | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const uid = session?.user?.id ?? null;
  const rows = unwrap<Mailbox[]>(await supabase.from("mailboxes").select("*").limit(50));
  return rows.find((r) => r.owner_id === uid) ?? rows.find((r) => r.owner_id === null) ?? null;
}
export async function listMailboxFolders(mailboxId: string): Promise<MailboxFolder[]> {
  return unwrap<MailboxFolder[]>(
    await supabase.from("mailbox_folders").select("*").eq("mailbox_id", mailboxId).order("path"),
  );
}
/** Hide or show one of your folders in Motion (0228); it keeps syncing. */
export async function setFolderHidden(mailboxId: string, path: string, hidden: boolean): Promise<void> {
  unwrap(await supabase.from("mailbox_folders").update({ hidden_by_user: hidden }).eq("mailbox_id", mailboxId).eq("path", path));
}
export async function updateMailbox(id: string, patch: MailboxPatch): Promise<void> {
  unwrap(await supabase.from("mailboxes").update(patch).eq("id", id));
}
async function authed(path: string, body: unknown): Promise<Response> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return fetch(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(session?.access_token ? { authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}
/** Connects (or reconnects) your own mailbox: the login is tested first. */
export async function connectMailbox(input: {
  email: string;
  password: string;
  host?: string;
  port?: number;
}): Promise<{ folders: number }> {
  const res = await authed("/api/mailbox-connect", input);
  const raw = (await res.json().catch(() => ({}))) as { folders?: number; error?: string };
  if (!res.ok) {
    if (res.status === 404) throw new Error("Connecting a mailbox runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Connecting returned ${res.status}`);
  }
  return { folders: raw.folders ?? 0 };
}
/* ---------- Motion AI on an Inbox email (Phase 3, /api/ai-mail) ---------- */
export interface AiMailEmail {
  from: string;
  to: string;
  date: string;
  direction: "in" | "out";
  text: string;
  /** The email being read / replied to. */
  current?: boolean;
}
export interface AiMailInput {
  subject: string;
  mailbox?: string;
  sender?: { name: string | null; email: string | null; relation: string | null };
  emails: AiMailEmail[];
  /** Draft only: what the reply should say, in the user's words. */
  instruction?: string;
}
export interface AiMailSummary {
  summary: string;
  points: string[];
  asks: string[];
  next_step: string;
  needs_reply: boolean;
  warning: string | null;
}
async function aiMail<T>(action: "summary" | "draft", input: AiMailInput): Promise<T> {
  const res = await authed("/api/ai-mail", { action, ...input });
  const raw = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    if (res.status === 404 && !raw.error) throw new Error("Motion AI runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Motion AI returned ${res.status}`);
  }
  return raw;
}
/* ---------- Motion AI in Shipment Comms (/api/ai-comms) ---------- */
export interface AiCommsInput {
  template: "update" | "reply";
  shipment: Record<string, string | null | undefined>;
  messages: { direction: "in" | "out"; date: string; subject: string; text: string }[];
  instruction?: string;
}
export async function draftShipmentComms(input: AiCommsInput): Promise<string> {
  const res = await authed("/api/ai-comms", input);
  const raw = (await res.json().catch(() => ({}))) as { remarks?: string; error?: string };
  if (!res.ok) {
    if (res.status === 404 && !raw.error) throw new Error("Motion AI runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Motion AI returned ${res.status}`);
  }
  return raw.remarks ?? "";
}
export const summariseMail = (input: AiMailInput) => aiMail<AiMailSummary>("summary", input);
export const draftMailReply = (input: AiMailInput) => aiMail<{ reply: string }>("draft", input);

/** Creates a folder in your mailbox on the mail server (optionally inside another). */
export async function createMailFolder(input: { name: string; parent?: string | null }): Promise<{ path: string }> {
  const res = await authed("/api/inbox-sync", { mode: "create_folder", name: input.name, parent: input.parent || undefined });
  const raw = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
  if (!res.ok) {
    if (res.status === 404 && !raw.error) throw new Error("Creating folders runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Creating the folder returned ${res.status}`);
  }
  return { path: raw.path ?? input.name };
}
/** Makes the changes just made in Motion on the mail server now (the
 *  every-minute sync does it otherwise). Never throws. */
export async function pushInbox(): Promise<void> {
  try {
    await authed("/api/inbox-sync", { mode: "push" });
  } catch {
    /* the next sync pushes it */
  }
}

/** Runs /api/vessel-sync now for one shipment (the cron checks every
 *  vessel every 10 minutes, 0204). Listens to AIS for up to ~40 s. */
export async function checkVessel(jobId: string): Promise<{ heard: number; warning?: string }> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const res = await fetch("/api/vessel-sync", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(session?.access_token ? { authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: JSON.stringify({ jobId }),
  });
  const raw = (await res.json().catch(() => ({}))) as { heard?: number; warning?: string; error?: string };
  if (!res.ok) {
    if (res.status === 404) throw new Error("Vessel tracking runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Vessel check returned ${res.status}`);
  }
  return { heard: raw.heard ?? 0, warning: raw.warning };
}

/** The signed-in login's effective permissions (0131). */
export async function getMyPermissions(): Promise<Partial<Record<PermKey, boolean>>> {
  return unwrap<Partial<Record<PermKey, boolean>>>(await supabase.rpc("my_permissions"));
}
/** A partner login updates its own coverage (needs edit_coverage, 0131). */
export async function updateMyCoverage(input: {
  modes: string[];
  countries: string[];
  ports: string[];
  coverage_notes: string;
}): Promise<void> {
  unwrap(
    await supabase.rpc("update_my_coverage", {
      p_modes: input.modes,
      p_countries: input.countries,
      p_ports: input.ports,
      p_notes: input.coverage_notes,
    }),
  );
}
export async function setPartnerAccess(profileId: string, enabled: boolean): Promise<void> {
  unwrap(
    await supabase.rpc("set_partner_access", { p_profile_id: profileId, p_enabled: enabled }),
  );
}
export async function listPartnerSheetHistory(sheetId: string): Promise<PartnerRateSheetChange[]> {
  return unwrap(
    await supabase
      .from("partner_rate_sheet_history")
      .select("id, sheet_id, action, changed_by_email, changed_at, old_row, new_row")
      .eq("sheet_id", sheetId)
      .order("changed_at", { ascending: false })
      .limit(50),
  );
}

/** Customer rate tier, saved on its own so a not-yet-applied 0119 never
 *  blocks saving the rest of the customer. */
export async function setClientRateTier(id: string, tier: RateTierId): Promise<void> {
  const { error } = await supabase.from("clients").update({ rate_tier: tier }).eq("id", id);
  if (error && error.code !== "PGRST204" && error.code !== "42703") throw error;
}

/* ---------- Mail history on a customer / lead / shipper (0191) ---------- */
export interface MailHistoryRow {
  id: string;
  direction: "in" | "out";
  from_email: string | null;
  from_name: string | null;
  to_emails: string[];
  cc_emails: string[];
  subject: string | null;
  snippet: string | null;
  sent_at: string;
  has_attachments: boolean;
  job_id: string | null;
  /** 0296: the quotation, whether it came from a link (not only the address), its conversation. */
  quote_id?: string | null;
  linked?: boolean;
  thread_key?: string | null;
}
export async function listMailHistory(emails: string[]): Promise<MailHistoryRow[]> {
  return unwrap<MailHistoryRow[]>(await supabase.rpc("mail_history", { p_emails: emails, p_limit: 200 }));
}
/** Mail on a record (0296): by address and by link. A shipment also shows
 *  its quotation's mail. Before 0296, by address only. */
export async function listMailForRecord(emails: string[], kind: InboxLinkKind | null, id: string | null): Promise<MailHistoryRow[]> {
  const res = await supabase.rpc("mail_for_record", { p_emails: emails, p_kind: kind, p_id: id, p_limit: 200 });
  if (res.error && (res.error.code === "PGRST202" || res.error.code === "42883")) return emails.length ? listMailHistory(emails) : [];
  return unwrap<MailHistoryRow[]>(res);
}
/** One email's text for reading in the history (plain text, never its html). */
export async function getMailHistoryBody(id: string): Promise<string> {
  const row = unwrap<{ body_text: string | null; body_html: string | null }>(
    await supabase.from("inbox_messages").select("body_text,body_html").eq("id", id).single(),
  );
  if (row.body_text?.trim()) return row.body_text.trim();
  // Text only: tags dropped (a line break kept per block), never rendered as html.
  const doc = new DOMParser().parseFromString(row.body_html ?? "", "text/html");
  doc.querySelectorAll("script,style,head").forEach((n) => n.remove());
  doc.querySelectorAll("br,p,div,tr,li,h1,h2,h3,h4,blockquote").forEach((n) => n.after("\n"));
  return (doc.body?.textContent || "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/* ---------- Business Budget (Accounting, 0262) ---------- */

export async function listVaultBudget(): Promise<VaultBudgetEntry[]> {
  return unwrap(
    await supabase
      .from("acc_budget_entries")
      .select("*")
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false }),
  );
}
export async function saveVaultBudgetEntry(input: {
  id?: string;
  values: VaultBudgetDraft & { scope?: VaultBudgetEntry["scope"] };
}): Promise<VaultBudgetEntry> {
  const row: Record<string, unknown> = {
    kind: input.values.kind,
    category: input.values.category.trim() || null,
    amount: Number(input.values.amount) || 0,
    amount_paid: Number(input.values.amount_paid) || 0,
    occurred_on: input.values.occurred_on || new Date().toISOString().slice(0, 10),
    note: input.values.note.trim() || null,
  };
  if (input.values.scope) row.scope = input.values.scope;
  return unwrap(
    input.id
      ? await supabase
          .from("acc_budget_entries")
          .update(row)
          .eq("id", input.id)
          .select("*")
          .single()
      : await supabase
          .from("acc_budget_entries")
          .insert(row)
          .select("*")
          .single(),
  );
}
export async function deleteVaultBudgetEntry(id: string): Promise<void> {
  unwrap(await supabase.from("acc_budget_entries").delete().eq("id", id));
}

export async function listVaultTodos(): Promise<VaultTodo[]> {
  return unwrap(
    await supabase
      .from("acc_expense_items")
      .select("*")
      .order("done", { ascending: true })
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true }),
  );
}
/** Creates the acc_budget_entries row for an Expense Control item's
 *  transfer, kind 'expense', the item's own scope, category = the
 *  expense's name (the "reference" the Budget board shows it by). */
async function postExpenseControlTransfer(input: {
  title: string;
  forecasted: number;
  transferredTo: string;
  scope: VaultBudgetEntry["scope"];
}): Promise<string> {
  const entry = await saveVaultBudgetEntry({
    values: {
      kind: "expense",
      category: input.title,
      // The forecasted amount is money already moved aside/paid out via the
      // transfer, so it lands on Amount Paid -- Amount (Due) stays 0 since
      // nothing is still owed against this line.
      amount: "0",
      amount_paid: String(input.forecasted),
      occurred_on: new Date().toISOString().slice(0, 10),
      note: `Transferred to ${input.transferredTo}`,
      scope: input.scope,
    },
  });
  return entry.id;
}

export async function addVaultTodo(input: {
  title: string;
  forecasted: number;
  transferred_to: string;
  scope: VaultBudgetEntry["scope"];
}): Promise<VaultTodo> {
  const title = input.title.trim();
  const transferredTo = input.transferred_to.trim() || null;
  const linkedId = transferredTo
    ? await postExpenseControlTransfer({
        title,
        forecasted: input.forecasted,
        transferredTo,
        scope: input.scope,
      })
    : null;
  return unwrap(
    await supabase
      .from("acc_expense_items")
      .insert({
        title,
        forecasted: input.forecasted,
        transferred_to: transferredTo,
        scope: input.scope,
        linked_budget_entry_id: linkedId,
        sort_order: Date.now() % 1_000_000,
      })
      .select("*")
      .single(),
  );
}
/** Plain field edits pass straight through. A `transferred_to` edit also
 *  keeps the linked Budget entry in sync: created the first time it's
 *  transferred, updated in place (category/amount_paid/note only, the
 *  entry's own date and scope are left alone once posted, and Amount stays
 *  0 since a transfer is money already paid out, not still due) while it
 *  stays transferred, deleted if the transfer is cleared. */
export async function updateVaultTodo(
  id: string,
  patch: Partial<
    Pick<
      VaultTodo,
      "title" | "forecasted" | "transferred_to" | "done" | "sort_order"
    >
  >,
): Promise<void> {
  if (!("transferred_to" in patch)) {
    unwrap(await supabase.from("acc_expense_items").update(patch).eq("id", id));
    return;
  }

  const current = unwrap<VaultTodo>(
    await supabase.from("acc_expense_items").select("*").eq("id", id).single(),
  );
  const nextTransferredTo = (patch.transferred_to ?? "")?.trim() || null;
  const title = patch.title ?? current.title;
  const forecasted = patch.forecasted ?? current.forecasted;
  let linkedId = current.linked_budget_entry_id;

  if (nextTransferredTo && linkedId) {
    unwrap(
      await supabase
        .from("acc_budget_entries")
        .update({
          category: title,
          amount: 0,
          amount_paid: forecasted,
          note: `Transferred to ${nextTransferredTo}`,
        })
        .eq("id", linkedId),
    );
  } else if (nextTransferredTo && !linkedId) {
    linkedId = await postExpenseControlTransfer({
      title,
      forecasted,
      transferredTo: nextTransferredTo,
      scope: current.scope,
    });
  } else if (!nextTransferredTo && linkedId) {
    await deleteVaultBudgetEntry(linkedId);
    linkedId = null;
  }

  unwrap(
    await supabase
      .from("acc_expense_items")
      .update({
        ...patch,
        transferred_to: nextTransferredTo,
        linked_budget_entry_id: linkedId,
      })
      .eq("id", id),
  );
}
export async function deleteVaultTodo(id: string): Promise<void> {
  const row = unwrap<{ linked_budget_entry_id: string | null }>(
    await supabase
      .from("acc_expense_items")
      .select("linked_budget_entry_id")
      .eq("id", id)
      .single(),
  );
  if (row.linked_budget_entry_id) {
    await deleteVaultBudgetEntry(row.linked_budget_entry_id);
  }
  unwrap(await supabase.from("acc_expense_items").delete().eq("id", id));
}

/* ---------- Personal Vault: private Notes & Calendar ---------- */

export async function listVaultNotes(): Promise<VaultNote[]> {
  return unwrap(
    await supabase
      .from("acc_notes")
      .select("*")
      .order("created_at", { ascending: false }),
  );
}
export async function saveVaultNote(input: {
  id?: string;
  values: Partial<VaultNoteDraft> & { title?: string; scope?: VaultNote["scope"] };
}): Promise<VaultNote> {
  const v = input.values;
  const row: Record<string, unknown> = {};
  if (v.kind !== undefined) row.kind = v.kind;
  if (v.title !== undefined) row.title = v.title.trim();
  if (v.body !== undefined) row.body = v.body.trim() || null;
  if (v.status !== undefined) row.status = v.status;
  if (v.priority !== undefined) row.priority = v.priority;
  if (v.due_date !== undefined) row.due_date = v.due_date || null;
  if (v.scope !== undefined) row.scope = v.scope;
  return unwrap(
    input.id
      ? await supabase
          .from("acc_notes")
          .update({ ...row, updated_at: new Date().toISOString() })
          .eq("id", input.id)
          .select("*")
          .single()
      : await supabase.from("acc_notes").insert(row).select("*").single(),
  );
}
export async function deleteVaultNote(id: string): Promise<void> {
  unwrap(await supabase.from("acc_notes").delete().eq("id", id));
}
export async function updateVaultNotesBulk(
  ids: string[],
  patch: Partial<Pick<VaultNote, "status" | "priority" | "due_date">>,
): Promise<void> {
  if (ids.length === 0) return;
  const row = { ...patch, updated_at: new Date().toISOString() };
  unwrap(await supabase.from("acc_notes").update(row).in("id", ids).select("id"));
}
export async function deleteVaultNotesBulk(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  unwrap(await supabase.from("acc_notes").delete().in("id", ids));
}


/* ---------- Motion Inbox team work (0295) ---------- */
const before0295 = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === "42P01" || e.code === "PGRST205" || e.code === "PGRST202" || /inbox_threads|inbox_notes|mailbox_members|my_mailbox_ids/.test(e.message ?? ""));

/** Every mailbox you work in: your own and the shared ones you're a member of. */
export async function listMyMailboxes(): Promise<Mailbox[]> {
  const rows = unwrap<Mailbox[]>(await supabase.from("mailboxes").select("*").order("email").limit(50));
  const ids = await supabase.rpc("my_mailbox_ids");
  if (ids.error) return rows;
  const mine = new Set((ids.data as string[] | null) ?? []);
  return rows.filter((r) => mine.has(r.id));
}
export async function listInboxThreads(): Promise<InboxThread[]> {
  const res = await supabase.from("inbox_threads").select("mailbox_id,thread_key,assigned_to,assigned_at,status,status_at,subject").limit(5000);
  if (before0295(res.error)) return [];
  return unwrap<InboxThread[]>(res);
}
export async function saveInboxThread(input: {
  mailbox_id: string;
  thread_key: string;
  subject: string | null;
  patch: Partial<Pick<InboxThread, "assigned_to" | "status">>;
}): Promise<void> {
  unwrap(
    await supabase
      .from("inbox_threads")
      .upsert({ mailbox_id: input.mailbox_id, thread_key: input.thread_key, subject: input.subject, ...input.patch }, { onConflict: "mailbox_id,thread_key" }),
  );
}
export async function listInboxNotes(mailboxId: string, threadKey: string): Promise<InboxNote[]> {
  const res = await supabase
    .from("inbox_notes")
    .select("id,mailbox_id,thread_key,author_id,body,mentions,created_at")
    .eq("mailbox_id", mailboxId)
    .eq("thread_key", threadKey)
    .order("created_at");
  if (before0295(res.error)) return [];
  return unwrap<InboxNote[]>(res);
}
export async function addInboxNote(input: { mailbox_id: string; thread_key: string; body: string; mentions: string[]; subject: string | null }): Promise<void> {
  unwrap(await supabase.from("inbox_notes").insert(input));
}
export async function deleteInboxNote(id: string): Promise<void> {
  unwrap(await supabase.from("inbox_notes").delete().eq("id", id));
}
export async function listMailboxMembers(mailboxId: string): Promise<string[]> {
  const res = await supabase.from("mailbox_members").select("user_id").eq("mailbox_id", mailboxId);
  if (before0295(res.error)) return [];
  return unwrap<{ user_id: string }[]>(res).map((r) => r.user_id);
}
export async function setMailboxMembers(mailboxId: string, users: string[]): Promise<void> {
  unwrap(await supabase.rpc("mailbox_set_members", { p_mailbox: mailboxId, p_users: users }));
}
