// Roles & permissions (migration 0131; "warehouse" 0137). Admin User has everything; Standard
// User and Partner Portal User get each switch from Settings > Roles &
// Permissions (company_settings.role_permissions), overridable per login on
// Settings > Team (profiles.permissions). Customer Portal logins keep their
// own portal_permissions, the role settings are the defaults for new ones.

/** Motion areas (0133) + switches (0131). */
export type StaffPerm =
  | "ops"
  | "shipments"
  | "quotes"
  | "warehouse"
  | "customs"
  | "customers"
  | "suppliers"
  | "leads"
  | "inbox"
  | "rates"
  | "settings"
  | "crm"
  | "delete"
  | "motion_ai"
  | "accounting";
export type PartnerPerm = "delete_sheets" | "edit_coverage" | "see_history";
export type PermKey = StaffPerm | PartnerPerm;
export type ClientPerm = "shipments" | "quotes" | "invoices" | "suppliers" | "rates" | "warehouse" | "messaging";

export interface PermDef<K extends string> {
  key: K;
  label: string;
  hint: string;
}

export const STAFF_PERMS: PermDef<StaffPerm>[] = [
  { key: "ops", label: "Control Tower", hint: "Tasks & notes, notifications, calendar, live tracking, document vault" },
  { key: "shipments", label: "Shipments", hint: "Active and completed shipments, every mode" },
  { key: "quotes", label: "Quotations", hint: "Quote list and Quote Builder" },
  { key: "warehouse", label: "Motion WMS (warehouse)", hint: "Receipts, movements, releases, inventory, storage billing, cycle counts" },
  { key: "customs", label: "Customs", hint: "Clearance Board (customs files, handover to the clearing agent) and the Customs Charges calculator" },
  { key: "customers", label: "Customers", hint: "Customer records (Portal Access stays Admin only)" },
  { key: "suppliers", label: "Suppliers (creditors)", hint: "Shippers, agents, transporters, clearing and destination agents" },
  { key: "leads", label: "Sales CRM leads and outreach", hint: "Leads, opportunities, templates, campaigns, workflows, forms, media" },
  { key: "inbox", label: "Motion Inbox", hint: "Read, sort and reply to email in Motion Inbox (support@ and your own mailbox)" },
  {
    key: "rates",
    label: "Rates and buy prices",
    hint: "Rates & Tariff, supplier rate sheets, Load rates / From Rates on quotes",
  },
  { key: "settings", label: "Settings", hint: "Company details, quote defaults, email and comms templates" },
  { key: "crm", label: "Sales CRM / financials", hint: "Sales dashboard, Trends, targets, Financial Snapshot" },
  {
    key: "delete",
    label: "Delete records",
    hint: "Quotes, shipments, customers, suppliers, leads, tasks and lists, locked in the database",
  },
  {
    key: "motion_ai",
    label: "Motion AI",
    hint: "The Motion AI assistant (chat panel); it sees everything this login can see",
  },
  {
    key: "accounting",
    label: "Accounting",
    hint: "Invoices, credit notes, deposits, Sage export and Settings › Accounting (off for everyone until granted)",
  },
];

export const PARTNER_PERMS: PermDef<PartnerPerm>[] = [
  { key: "delete_sheets", label: "Delete own rate sheets", hint: "Otherwise they add and edit only" },
  { key: "edit_coverage", label: "Edit own coverage", hint: "Modes, countries, ports / airports, notes" },
  { key: "see_history", label: "See own history", hint: "Each rate sheet's change history" },
];

export const CLIENT_PERMS: PermDef<ClientPerm>[] = [
  { key: "shipments", label: "Shipments", hint: "" },
  { key: "quotes", label: "Quotes", hint: "" },
  { key: "invoices", label: "Invoices", hint: "" },
  { key: "suppliers", label: "Suppliers", hint: "" },
  { key: "rates", label: "Tariff sheet", hint: "" },
  { key: "warehouse", label: "Warehouse", hint: "Their stock in the warehouse, releases and storage statements" },
  { key: "messaging", label: "Messaging", hint: "" },
];

export interface RolePermissions {
  user: Record<StaffPerm, boolean>;
  partner: Record<PartnerPerm, boolean>;
  client: Record<ClientPerm, boolean>;
}

/** Built-in defaults, same as the database's (0131). */
export const DEFAULT_ROLE_PERMISSIONS: RolePermissions = {
  // Delete is admin-only unless switched on (0132 locks it in the database).
  user: {
    ops: true,
    shipments: true,
    quotes: true,
    warehouse: true,
    customs: true,
    customers: true,
    suppliers: true,
    leads: true,
    inbox: false,
    rates: false,
    settings: true,
    crm: true,
    delete: false,
    // Admin-only to start (2026-11-04); switch on per role or per login.
    motion_ai: false,
    // The accounting module: only Admin and the logins granted it (0258).
    accounting: false,
  },
  partner: { delete_sheets: false, edit_coverage: false, see_history: false },
  client: { shipments: true, quotes: true, invoices: true, suppliers: true, rates: true, warehouse: true, messaging: true },
};

/** What only an Admin User can ever do. */
export const ADMIN_ONLY_LABEL = "Team roles, permissions, portal access and supplier logins";

/** One line of a login's access summary (Settings > Team). */
export interface AccessItem {
  label: string;
  on: boolean;
}

/** Everything a login can (and can't) do, for Settings > Team. */
export function accessSummary(
  p: {
    role: string;
    partner_id?: string | null;
    client_id?: string | null;
    permissions?: Partial<Record<PermKey, boolean>> | null;
    portal_permissions?: Partial<Record<ClientPerm, boolean>> | null;
  },
  stored: Partial<RolePermissions> | null | undefined,
): AccessItem[] {
  const roles = rolePermissions(stored);
  const eff = <K extends PermKey>(role: "user" | "partner", key: K) =>
    p.permissions?.[key] ?? (roles[role] as Record<string, boolean>)[key] ?? false;
  if (p.role === "admin")
    return [
      ...STAFF_PERMS.map((d) => ({ label: d.label, on: true })),
      { label: ADMIN_ONLY_LABEL, on: true },
    ];
  if (p.role === "user")
    return [
      ...STAFF_PERMS.map((d) => ({ label: d.label, on: eff("user", d.key) })),
      { label: ADMIN_ONLY_LABEL, on: false },
    ];
  if (p.role === "partner" && p.partner_id)
    return [
      { label: "Own rate sheets (add / edit)", on: true },
      ...PARTNER_PERMS.map((d) => ({ label: d.label, on: eff("partner", d.key) })),
    ];
  if (p.role === "client")
    return CLIENT_PERMS.map((d) => ({ label: d.label, on: p.portal_permissions?.[d.key] !== false }));
  return [{ label: "No access (switched off)", on: false }];
}

export function rolePermissions(stored: Partial<RolePermissions> | null | undefined): RolePermissions {
  return {
    user: { ...DEFAULT_ROLE_PERMISSIONS.user, ...(stored?.user ?? {}) },
    partner: { ...DEFAULT_ROLE_PERMISSIONS.partner, ...(stored?.partner ?? {}) },
    client: { ...DEFAULT_ROLE_PERMISSIONS.client, ...(stored?.client ?? {}) },
  };
}
