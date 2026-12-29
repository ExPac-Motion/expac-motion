// WMS, Warehouse Management System (migration 0137). Types, data access,
// hooks and the stock / storage-billing maths for the WMS module. Stock is a
// ledger (wms_stock_moves, pieces +in / −out); kg and CBM follow pro rata.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase, brandStorageUrl } from "./supabase";
import { VAT_RATE } from "./calc";

/* ---------- Types ---------- */

export type StorageBasis = "cbm" | "pallet" | "kg";
export type StoragePeriod = "day" | "week" | "month";
export type LocationKind =
  | "bay"
  | "area"
  | "bonded"
  | "yard"
  | "cold"
  | "dg"
  | "quarantine"
  | "dock";
export type ReceiptCondition = "good" | "damaged" | "wet" | "short" | "over" | "repacked";
export type ReceiptStatus = "in_store" | "part_released" | "released";

export interface WmsWarehouse {
  id: string;
  code: string;
  name: string;
  address: string | null;
  active: boolean;
  storage_basis: StorageBasis;
  storage_period: StoragePeriod;
  storage_rate: number;
  free_days: number;
  min_charge: number;
  handling_in_rate: number;
  handling_out_rate: number;
  notes: string | null;
  /** Hub matching (0213): ISO countries ("CN") and / or UN/LOCODEs ("ZADUR")
   *  matched against a shipment's origin or destination. */
  match_codes?: string[];
  match_side?: "origin" | "destination";
  /** Inbound / Outbound (0280): goods not in a warehouse; no charges, never a hub. */
  in_transit?: boolean;
  created_at: string;
}
export type WmsWarehouseInput = Omit<WmsWarehouse, "id" | "created_at">;

export interface WmsLocation {
  id: string;
  warehouse_id: string;
  /** Commodity hub within the warehouse (e.g. "General Cargo Hub"), 0220.
   *  Undefined until migration 0220 is applied. */
  hub?: string | null;
  /** Zone within the hub (e.g. "DDP Zone"). */
  zone: string | null;
  code: string;
  name: string | null;
  kind: LocationKind;
  capacity_cbm: number | null;
  active: boolean;
  notes: string | null;
  created_at: string;
  /** Default receiving bay for this cargo, e.g. "lcl_general" (0330). */
  default_for?: string | null;
}
export type WmsLocationInput = Omit<WmsLocation, "id" | "created_at">;

/** "Hazardous Cargo", "dangerous goods", but not "Non-hazardous" (as wms_is_hazardous, 0330). */
export function isHazardousCommodity(commodity: string | null | undefined): boolean {
  const c = commodity ?? "";
  return /hazard|dangerous/i.test(c) && !/non[ -]?(hazard|dangerous)/i.test(c);
}

/** The warehouse's default receiving bay for a mode and commodity (as wms_default_bay, 0330). */
export function defaultBayId(
  locations: WmsLocation[],
  warehouseId: string | null | undefined,
  mode: string | null | undefined,
  hazardous: boolean,
): string | null {
  const m = mode ?? "";
  const kind = /^(Air|Courier)/.test(m) ? "air" : m.includes("(LCL)") ? "lcl" : m.includes("(FCL)") ? "fcl" : null;
  if (!kind) return null;
  const want = `${kind}_${hazardous ? "hazardous" : "general"}`;
  return locations.find((l) => l.warehouse_id === warehouseId && l.active && l.default_for === want)?.id ?? null;
}

/** One package item on a receipt, SKU, description, type, qty and per-unit
 *  dims / kg (same measures as a quote's packing list). */
export interface WmsPackage {
  sku?: string;
  description?: string;
  qty: number | string;
  type?: string;
  length_cm: number | string;
  width_cm: number | string;
  height_cm: number | string;
  actual_kg: number | string;
  /** CBM per unit, used when L × W × H are blank (a packing list with only a CBM). */
  cbm_unit?: number | string;
}

export interface WmsReceipt {
  id: string;
  receipt_no: string;
  warehouse_id: string;
  location_id: string | null;
  client_id: string | null;
  job_id: string | null;
  supplier_id: string | null;
  received_at: string;
  received_by: string | null;
  delivered_by: string | null;
  vehicle_reg: string | null;
  driver_name: string | null;
  inbound_ref: string | null;
  customer_reference: string | null;
  description: string | null;
  marks: string | null;
  package_type: string | null;
  pieces: number;
  pallets: number;
  gross_kg: number;
  volume_cbm: number;
  packages: WmsPackage[];
  condition: ReceiptCondition;
  condition_notes: string | null;
  hazardous: boolean;
  notes: string | null;
  /** The house on a master shipment (0164), not in wms_receipts_v. */
  house_id?: string | null;
  /** "Checked" step (0147): goods inspected / measured after receiving. */
  checked_at?: string | null;
  checked_by?: string | null;
  /** Customer acknowledged the exception (damaged / short …), 0150. */
  exception_ack_at?: string | null;
  exception_ack_by?: string | null;
  exception_customer_note?: string | null;
  created_at: string;
  /* computed by wms_receipts_v */
  on_hand: number;
  on_hand_kg: number;
  on_hand_cbm: number;
  last_out_at: string | null;
  status: ReceiptStatus;
}
export type WmsReceiptInput = Omit<
  WmsReceipt,
  | "id"
  | "receipt_no"
  | "created_at"
  | "received_by"
  | "checked_at"
  | "checked_by"
  | "exception_ack_at"
  | "exception_ack_by"
  | "exception_customer_note"
  | "on_hand"
  | "on_hand_kg"
  | "on_hand_cbm"
  | "last_out_at"
  | "status"
>;

export interface WmsMove {
  id: string;
  receipt_id: string;
  location_id: string | null;
  qty: number;
  kind: "receipt" | "move" | "release" | "adjust";
  ref_id: string | null;
  at: string;
}

export interface WmsMovement {
  id: string;
  movement_no: string;
  receipt_id: string;
  from_location_id: string | null;
  to_location_id: string | null;
  pieces: number;
  reason: string | null;
  moved_at: string;
  moved_by: string | null;
  created_at: string;
}

export interface WmsReleaseLine {
  id: string;
  release_id: string;
  receipt_id: string;
  location_id: string | null;
  pieces: number;
  gross_kg: number;
  volume_cbm: number;
}
export interface WmsRelease {
  id: string;
  release_no: string;
  warehouse_id: string | null;
  client_id: string | null;
  job_id: string | null;
  consol_id: string | null;
  released_at: string;
  released_by: string | null;
  collected_by: string | null;
  vehicle_reg: string | null;
  driver_id_no: string | null;
  deliver_to: string | null;
  outbound_ref: string | null;
  notes: string | null;
  created_at: string;
  /** Proof of delivery / collection (0151). */
  pod_path?: string | null;
  pod_name?: string | null;
  pod_signed_by?: string | null;
  pod_delivered_at?: string | null;
  lines: WmsReleaseLine[];
}
export interface WmsReleaseHeader {
  warehouse_id?: string | null;
  client_id?: string | null;
  job_id?: string | null;
  released_at?: string | null;
  collected_by?: string | null;
  vehicle_reg?: string | null;
  driver_id_no?: string | null;
  deliver_to?: string | null;
  outbound_ref?: string | null;
  notes?: string | null;
}
export interface WmsReleaseLineInput {
  receipt_id: string;
  location_id: string | null;
  pieces: number;
}

export interface WmsRoutingLeg {
  to: string;
  by: string;
}
export interface WmsConsolHouse {
  id?: string;
  consol_id?: string;
  position: number;
  house_no: string | null;
  client_id: string | null;
  shipper: string | null;
  consignee: string | null;
  accounting_info: string | null;
  nature_of_goods: string | null;
  handling_info: string | null;
  /** Sea (0138): marks & numbers, package kind, the container it's stuffed in. */
  marks?: string | null;
  package_type?: string | null;
  container_no?: string | null;
  /** Shipment this house is (0139); its HAWB/HBL + the master number are written back to it. */
  job_id?: string | null;
  /** Who issued the house document: ExPac, or the origin agent (then ExPac doesn't print it). */
  issued_by?: "expac" | "agent";
  pieces: number;
  gross_kg: number;
  chargeable_kg: number;
  volume_cbm: number;
  receipt_ids: string[];
}
export interface WmsConsol {
  id: string;
  consol_no: string;
  /** air = MAWB/HAWB; lcl = LCL groupage; fcl = FCL consolidation (0138). */
  mode: ConsolMode;
  warehouse_id: string | null;
  job_id: string | null;
  status: "open" | "closed" | "departed";
  master_no: string | null;
  carrier: string | null;
  flight_no: string | null;
  flight_date: string | null;
  origin: string | null;
  origin_name: string | null;
  destination: string | null;
  routing: WmsRoutingLeg[];
  shipper: string | null;
  consignee: string | null;
  accounting_info: string | null;
  agent_name: string | null;
  agent_iata: string | null;
  agent_account: string | null;
  currency: string;
  charges_code: "PP" | "CC";
  declared_carriage: string;
  declared_customs: string;
  insurance: string;
  handling_info: string | null;
  rate_class: string | null;
  rate_charge: string | null;
  total_charge: string;
  signed_by: string | null;
  executed_on: string | null;
  executed_place: string | null;
  notes: string | null;
  /* Sea (0138) */
  vessel?: string | null;
  voyage_no?: string | null;
  place_of_receipt?: string | null;
  port_of_loading?: string | null;
  port_of_discharge?: string | null;
  place_of_delivery?: string | null;
  etd?: string | null;
  eta?: string | null;
  co_loader?: string | null;
  containers?: WmsContainer[];
  created_at: string;
  houses: WmsConsolHouse[];
}
export type ConsolMode = "air" | "lcl" | "fcl";
export interface WmsContainer {
  container_no: string;
  type: string;
  seal_no: string;
}
export const CONSOL_MODE_LABEL: Record<ConsolMode, string> = {
  air: "Air consolidation",
  lcl: "LCL groupage",
  fcl: "FCL consolidation",
};
export type WmsConsolInput = Omit<WmsConsol, "id" | "consol_no" | "created_at" | "houses">;

export interface WmsCountLine {
  id: string;
  count_id: string;
  receipt_id: string;
  location_id: string | null;
  expected: number;
  counted: number | null;
  note: string | null;
}
export interface WmsCount {
  id: string;
  count_no: string;
  warehouse_id: string;
  location_id: string | null;
  status: "open" | "completed" | "cancelled";
  counted_by: string | null;
  completed_at: string | null;
  notes: string | null;
  created_at: string;
  lines: WmsCountLine[];
}

export interface WmsBillingLine {
  receipt_id: string;
  receipt_no: string;
  description: string;
  kind: "storage" | "handling_in" | "handling_out" | "minimum" | "service";
  code: string;
  qty: number;
  unit: string;
  rate: number;
  amount: number;
}
export interface WmsBillingRun {
  id: string;
  run_no: string;
  client_id: string | null;
  warehouse_id: string | null;
  period_from: string;
  period_to: string;
  lines: WmsBillingLine[];
  subtotal: number;
  vat: number;
  total: number;
  status: "draft" | "invoiced";
  invoice_no: string | null;
  invoiced_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}
export type WmsBillingRunInput = Omit<WmsBillingRun, "id" | "run_no" | "created_at" | "created_by">;

/* ---------- Labels ---------- */

export const LOCATION_KIND_LABEL: Record<LocationKind, string> = {
  bay: "Bay",
  area: "Floor area",
  bonded: "Bonded",
  yard: "Yard",
  cold: "Cold room",
  dg: "Dangerous goods",
  quarantine: "Quarantine / hold",
  dock: "Loading dock",
};
export const CONDITION_LABEL: Record<ReceiptCondition, string> = {
  good: "Good order",
  damaged: "Damaged",
  wet: "Wet",
  short: "Short delivered",
  over: "Over delivered",
  repacked: "Repacked",
};
export const RECEIPT_STATUS_LABEL: Record<ReceiptStatus, string> = {
  in_store: "In warehouse",
  part_released: "Part released",
  released: "Released",
};
export const BASIS_LABEL: Record<StorageBasis, string> = {
  cbm: "CBM (W/M)",
  pallet: "Pallet",
  kg: "Kg",
};
export const PERIOD_LABEL: Record<StoragePeriod, string> = {
  day: "day",
  week: "week",
  month: "month",
};
export const PACKAGE_TYPES = [
  "Cartons",
  "Pallets",
  "Crates",
  "Cases",
  "Bags",
  "Drums",
  "Rolls",
  "Bundles",
  "Pieces",
  "Loose",
];

/* ---------- Data access ---------- */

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

const n = (v: unknown) => Number(v) || 0;

function normReceipt(r: WmsReceipt): WmsReceipt {
  return {
    ...r,
    pieces: n(r.pieces),
    pallets: n(r.pallets),
    gross_kg: n(r.gross_kg),
    volume_cbm: n(r.volume_cbm),
    on_hand: n(r.on_hand),
    on_hand_kg: n(r.on_hand_kg),
    on_hand_cbm: n(r.on_hand_cbm),
    packages: Array.isArray(r.packages) ? r.packages : [],
  };
}

export const wmsDb = {
  async warehouses(): Promise<WmsWarehouse[]> {
    const rows = unwrap(
      await supabase.from("wms_warehouses").select("*").order("code"),
    ) as WmsWarehouse[];
    return rows.map((w) => ({
      ...w,
      storage_rate: n(w.storage_rate),
      min_charge: n(w.min_charge),
      handling_in_rate: n(w.handling_in_rate),
      handling_out_rate: n(w.handling_out_rate),
    }));
  },
  async saveWarehouse(id: string | undefined, values: WmsWarehouseInput) {
    return id
      ? unwrap(await supabase.from("wms_warehouses").update(values).eq("id", id))
      : unwrap(await supabase.from("wms_warehouses").insert(values));
  },
  async deleteWarehouse(id: string) {
    unwrap(await supabase.from("wms_warehouses").delete().eq("id", id));
  },
  async locations(): Promise<WmsLocation[]> {
    return unwrap(await supabase.from("wms_locations").select("*").order("code"));
  },
  async saveLocation(id: string | undefined, values: WmsLocationInput) {
    return id
      ? unwrap(await supabase.from("wms_locations").update(values).eq("id", id))
      : unwrap(await supabase.from("wms_locations").insert(values));
  },
  async deleteLocation(id: string) {
    unwrap(await supabase.from("wms_locations").delete().eq("id", id));
  },
  /** Rename a zone (zones live on the bays): every bay in it moves to `to`.
   *  `hub` (when set) limits it to the zone inside that hub. */
  async renameZone(v: { warehouse_id: string; hub?: string | null; from: string | null; to: string | null }) {
    let q = supabase.from("wms_locations").update({ zone: v.to }).eq("warehouse_id", v.warehouse_id);
    if (v.hub !== undefined) q = v.hub ? q.eq("hub", v.hub) : q.is("hub", null);
    unwrap(await (v.from ? q.eq("zone", v.from) : q.is("zone", null)));
  },
  /** Rename a hub (0220): every bay in it moves to `to`. */
  async renameHub(v: { warehouse_id: string; from: string | null; to: string | null }) {
    const q = supabase.from("wms_locations").update({ hub: v.to }).eq("warehouse_id", v.warehouse_id);
    unwrap(await (v.from ? q.eq("hub", v.from) : q.is("hub", null)));
  },
  async receipts(): Promise<WmsReceipt[]> {
    const rows = unwrap(
      await supabase
        .from("wms_receipts_v")
        .select("*")
        .order("received_at", { ascending: false }),
    ) as WmsReceipt[];
    return rows.map(normReceipt);
  },
  async saveReceipt(id: string | undefined, values: WmsReceiptInput): Promise<string> {
    if (id) {
      unwrap(await supabase.from("wms_receipts").update(values).eq("id", id));
      return id;
    }
    const row = unwrap(
      await supabase.from("wms_receipts").insert(values).select("id").single(),
    ) as { id: string };
    return row.id;
  },
  async deleteReceipt(id: string) {
    unwrap(await supabase.from("wms_receipts").delete().eq("id", id));
  },
  async moves(): Promise<WmsMove[]> {
    const rows = unwrap(
      await supabase
        .from("wms_stock_moves")
        .select("id, receipt_id, location_id, qty, kind, ref_id, at")
        .order("at"),
    ) as WmsMove[];
    return rows.map((m) => ({ ...m, qty: n(m.qty) }));
  },
  async movements(): Promise<WmsMovement[]> {
    return unwrap(
      await supabase.from("wms_movements").select("*").order("moved_at", { ascending: false }),
    );
  },
  async createMovement(values: {
    receipt_id: string;
    from_location_id: string | null;
    to_location_id: string | null;
    pieces: number;
    reason: string | null;
    moved_at?: string;
  }) {
    unwrap(await supabase.from("wms_movements").insert(values));
  },
  async deleteMovement(id: string) {
    unwrap(await supabase.from("wms_movements").delete().eq("id", id));
  },
  async releases(): Promise<WmsRelease[]> {
    const rows = unwrap(
      await supabase
        .from("wms_releases")
        .select("*, lines:wms_release_lines(*)")
        .order("released_at", { ascending: false }),
    ) as WmsRelease[];
    return rows.map((r) => ({
      ...r,
      lines: (r.lines ?? []).map((l) => ({
        ...l,
        pieces: n(l.pieces),
        gross_kg: n(l.gross_kg),
        volume_cbm: n(l.volume_cbm),
      })),
    }));
  },
  async createRelease(header: WmsReleaseHeader, lines: WmsReleaseLineInput[]): Promise<string> {
    return unwrap(
      await supabase.rpc("wms_create_release", { p_header: header, p_lines: lines }),
    ) as string;
  },
  async updateRelease(id: string, patch: Partial<WmsReleaseHeader>) {
    unwrap(await supabase.from("wms_releases").update(patch).eq("id", id));
  },
  async deleteRelease(id: string) {
    unwrap(await supabase.from("wms_releases").delete().eq("id", id));
  },
  async consols(): Promise<WmsConsol[]> {
    const rows = unwrap(
      await supabase
        .from("wms_consols")
        .select("*, houses:wms_consol_houses(*)")
        .order("created_at", { ascending: false }),
    ) as WmsConsol[];
    return rows.map((c) => ({
      ...c,
      routing: Array.isArray(c.routing) ? c.routing : [],
      containers: Array.isArray(c.containers) ? c.containers : [],
      houses: [...(c.houses ?? [])]
        .sort((a, b) => a.position - b.position)
        .map((h) => ({
          ...h,
          pieces: n(h.pieces),
          gross_kg: n(h.gross_kg),
          chargeable_kg: n(h.chargeable_kg),
          volume_cbm: n(h.volume_cbm),
          receipt_ids: h.receipt_ids ?? [],
        })),
    }));
  },
  async saveConsol(
    id: string | undefined,
    values: WmsConsolInput,
    houses: WmsConsolHouse[],
  ): Promise<string> {
    let cid = id;
    if (cid) {
      unwrap(await supabase.from("wms_consols").update(values).eq("id", cid));
    } else {
      const row = unwrap(
        await supabase.from("wms_consols").insert(values).select("id").single(),
      ) as { id: string };
      cid = row.id;
    }
    // Houses are replaced wholesale on save (child rows, like quote lines).
    unwrap(await supabase.from("wms_consol_houses").delete().eq("consol_id", cid));
    if (houses.length) {
      unwrap(
        await supabase.from("wms_consol_houses").insert(
          houses.map((h, i) => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { id: _id, consol_id: _c, ...rest } = h;
            return { ...rest, consol_id: cid, position: i };
          }),
        ),
      );
    }
    // A master's consol (0225): put back any of its house shipments the form dropped.
    if (values.job_id) {
      const { error } = await supabase.rpc("wms_consol_resync", { p_consol: cid });
      if (error && !/wms_consol_resync/.test(error.message)) throw new Error(error.message);
    }
    return cid;
  },
  /** Appends houses to an existing consolidation (Active Shipments › Consolidate). */
  async addHouses(consolId: string, houses: WmsConsolHouse[], startAt: number) {
    unwrap(
      await supabase.from("wms_consol_houses").insert(
        houses.map((h, i) => {
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { id: _id, consol_id: _c, ...rest } = h;
          return { ...rest, consol_id: consolId, position: startAt + i };
        }),
      ),
    );
  },
  async setConsolStatus(id: string, status: WmsConsol["status"]) {
    unwrap(await supabase.from("wms_consols").update({ status }).eq("id", id));
  },
  async releaseConsol(id: string): Promise<string> {
    return unwrap(await supabase.rpc("wms_release_consol", { p_consol: id })) as string;
  },
  async deleteConsol(id: string) {
    unwrap(await supabase.from("wms_consols").delete().eq("id", id));
  },
  async counts(): Promise<WmsCount[]> {
    const rows = unwrap(
      await supabase
        .from("wms_counts")
        .select("*, lines:wms_count_lines(*)")
        .order("created_at", { ascending: false }),
    ) as WmsCount[];
    return rows.map((c) => ({ ...c, lines: c.lines ?? [] }));
  },
  async startCount(warehouseId: string, locationId: string | null, notes: string): Promise<string> {
    return unwrap(
      await supabase.rpc("wms_start_count", {
        p_warehouse: warehouseId,
        p_location: locationId,
        p_notes: notes,
      }),
    ) as string;
  },
  async saveCountLines(lines: { id: string; counted: number | null; note: string | null }[]) {
    for (const l of lines) {
      unwrap(
        await supabase
          .from("wms_count_lines")
          .update({ counted: l.counted, note: l.note })
          .eq("id", l.id),
      );
    }
  },
  async completeCount(id: string): Promise<number> {
    return unwrap(await supabase.rpc("wms_complete_count", { p_count: id })) as number;
  },
  async cancelCount(id: string) {
    unwrap(await supabase.from("wms_counts").update({ status: "cancelled" }).eq("id", id));
  },
  async deleteCount(id: string) {
    unwrap(await supabase.from("wms_counts").delete().eq("id", id));
  },
  async billingRuns(): Promise<WmsBillingRun[]> {
    const rows = unwrap(
      await supabase.from("wms_billing_runs").select("*").order("created_at", { ascending: false }),
    ) as WmsBillingRun[];
    return rows.map((r) => ({
      ...r,
      subtotal: n(r.subtotal),
      vat: n(r.vat),
      total: n(r.total),
      lines: Array.isArray(r.lines) ? r.lines : [],
    }));
  },
  async saveBillingRun(id: string | undefined, values: Partial<WmsBillingRunInput>): Promise<string> {
    if (id) {
      unwrap(await supabase.from("wms_billing_runs").update(values).eq("id", id));
      return id;
    }
    const row = unwrap(
      await supabase.from("wms_billing_runs").insert(values).select("id").single(),
    ) as { id: string };
    return row.id;
  },
  async deleteBillingRun(id: string) {
    unwrap(await supabase.from("wms_billing_runs").delete().eq("id", id));
  },
};

/* ---------- Hooks ---------- */
// Every WMS query lives under ["wms", …]; any WMS change refreshes them all
// (stock, receipts' on-hand and the dashboard all derive from the ledger).

export const useWmsWarehouses = () =>
  useQuery({ queryKey: ["wms", "warehouses"], queryFn: wmsDb.warehouses });
export const useWmsLocations = () =>
  useQuery({ queryKey: ["wms", "locations"], queryFn: wmsDb.locations });
export const useWmsReceipts = () =>
  useQuery({ queryKey: ["wms", "receipts"], queryFn: wmsDb.receipts });
export interface ReceiptExtra {
  house_no: string | null;
  images: number;
}
/** What the receipts view doesn't carry: each receipt's house and number of images. */
export const useReceiptExtras = () =>
  useQuery({
    queryKey: ["wms", "receipt-extras"],
    queryFn: async (): Promise<Map<string, ReceiptExtra>> => {
      const rows = unwrap(
        await supabase.from("wms_receipts").select("id, house:job_houses(house_no), images:wms_receipt_images(count)"),
      ) as unknown as { id: string; house: { house_no: string } | null; images: { count: number }[] }[];
      return new Map(rows.map((r) => [r.id, { house_no: r.house?.house_no ?? null, images: r.images[0]?.count ?? 0 }]));
    },
  });
export const useWmsMoves = () => useQuery({ queryKey: ["wms", "moves"], queryFn: wmsDb.moves });
export const useWmsMovements = () =>
  useQuery({ queryKey: ["wms", "movements"], queryFn: wmsDb.movements });
export const useWmsReleases = () =>
  useQuery({ queryKey: ["wms", "releases"], queryFn: wmsDb.releases });
export const useWmsConsols = () =>
  useQuery({ queryKey: ["wms", "consols"], queryFn: wmsDb.consols });
export const useWmsCounts = () => useQuery({ queryKey: ["wms", "counts"], queryFn: wmsDb.counts });
export const useWmsBillingRuns = () =>
  useQuery({ queryKey: ["wms", "billing"], queryFn: wmsDb.billingRuns });

/** Wraps any WMS write so it refreshes every WMS query afterwards. */
export function useWmsMutation<V, R = unknown>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => qc.invalidateQueries({ queryKey: ["wms"] }),
  });
}

/* ---------- Stock maths ---------- */

/** W/M chargeable CBM: 1 CBM = 1000 kg (as Sea LCL). */
export function wmCbm(cbm: number, kg: number): number {
  return Math.max(n(cbm), n(kg) / 1000);
}

/** On hand per (receipt, location) from the ledger, positives only. */
export function stockByLocation(
  moves: WmsMove[],
): { receipt_id: string; location_id: string | null; on_hand: number }[] {
  const map = new Map<string, { receipt_id: string; location_id: string | null; on_hand: number }>();
  for (const m of moves) {
    const k = `${m.receipt_id}|${m.location_id ?? ""}`;
    const cur = map.get(k) ?? { receipt_id: m.receipt_id, location_id: m.location_id, on_hand: 0 };
    cur.on_hand += m.qty;
    map.set(k, cur);
  }
  return [...map.values()].filter((s) => s.on_hand > 0);
}

/** Pro-rata share of a receipt's kg / CBM / pallets for `pieces` of it. */
export function share(r: Pick<WmsReceipt, "pieces" | "gross_kg" | "volume_cbm" | "pallets">, pieces: number) {
  const f = r.pieces > 0 ? pieces / r.pieces : 0;
  return {
    kg: r.gross_kg * f,
    cbm: r.volume_cbm * f,
    pallets: r.pallets * f,
  };
}

/** Whole days between two dates (local midnight), b − a. */
export function daysBetween(a: string | Date, b: string | Date): number {
  const d0 = new Date(a);
  const d1 = new Date(b);
  d0.setHours(0, 0, 0, 0);
  d1.setHours(0, 0, 0, 0);
  return Math.round((d1.getTime() - d0.getTime()) / 86_400_000);
}

/** CBM of one unit: from L × W × H, or the item's own CBM when sizes are blank. */
export function unitCbm(p: WmsPackage): number {
  const dims = (n(p.length_cm) * n(p.width_cm) * n(p.height_cm)) / 1_000_000;
  return dims > 0 ? dims : n(p.cbm_unit);
}

export function packageTotals(pk: WmsPackage[]): { pieces: number; kg: number; cbm: number } {
  let pieces = 0;
  let kg = 0;
  let cbm = 0;
  for (const p of pk) {
    const q = n(p.qty);
    pieces += q;
    kg += n(p.actual_kg) * q;
    cbm += unitCbm(p) * q;
  }
  return { pieces, kg, cbm };
}

/** A shipment's packing list lines as receipt package items (one per line, cartons). */
export function packagesFromPacking(
  packing: { qty_ctns: number | string; length_cm: number | string; width_cm: number | string; height_cm: number | string; actual_kg: number | string; cbm?: number | string | null }[],
  description: string | null | undefined,
): WmsPackage[] {
  return packing
    .filter((p) => n(p.qty_ctns) > 0)
    .map((p) => {
      const dims = (n(p.length_cm) * n(p.width_cm) * n(p.height_cm)) / 1_000_000;
      const own = p.cbm === "" || p.cbm == null ? NaN : Number(p.cbm);
      return {
        sku: "",
        description: description ?? "",
        type: "Cartons",
        qty: n(p.qty_ctns),
        length_cm: n(p.length_cm),
        width_cm: n(p.width_cm),
        height_cm: n(p.height_cm),
        actual_kg: n(p.actual_kg),
        cbm_unit: Number.isFinite(own) ? own : dims,
      };
    });
}

/** Load a shipment's current packing list (from its quotation) as package items. */
export async function shipmentPackages(jobId: string): Promise<WmsPackage[]> {
  const job = unwrap(await supabase.from("jobs").select("quote_id").eq("id", jobId).maybeSingle()) as { quote_id: string | null } | null;
  if (!job?.quote_id) return [];
  const quote = unwrap(await supabase.from("quotes").select("commodity").eq("id", job.quote_id).maybeSingle()) as { commodity: string | null } | null;
  const rows = unwrap(
    await supabase
      .from("packing_list_items")
      .select("qty_ctns, length_cm, width_cm, height_cm, actual_kg, cbm, position")
      .eq("quote_id", job.quote_id)
      .order("position"),
  ) as { qty_ctns: number; length_cm: number; width_cm: number; height_cm: number; actual_kg: number; cbm: number | null }[];
  return packagesFromPacking(rows, quote?.commodity);
}

const PERIOD_DAYS: Record<StoragePeriod, number> = { day: 1, week: 7, month: 30 };

function isoDay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/**
 * Storage billing for one customer over [from, to] (yyyy-mm-dd, inclusive):
 *  - Storage (WH-01): every day a piece is on hand after the warehouse's free
 *    days (counted from the receipt date), × units per piece (W/M CBM, pallets
 *    or kg) × rate ÷ period length (pro rata per day). A receipt with storage
 *    under the minimum charge is lifted to the minimum.
 *  - Handling in (WH-02): receipts received in the period, W/M CBM × rate.
 *  - Handling out (WH-02): pieces released in the period, W/M CBM × rate.
 */
export function computeStorageBilling(
  wh: WmsWarehouse,
  receipts: WmsReceipt[],
  moves: WmsMove[],
  from: string,
  to: string,
): WmsBillingLine[] {
  const lines: WmsBillingLine[] = [];
  const dailyRate = wh.storage_rate / PERIOD_DAYS[wh.storage_period];
  const basisUnit = wh.storage_basis === "cbm" ? "CBM-days" : wh.storage_basis === "pallet" ? "Pallet-days" : "Kg-days";
  const fromD = new Date(from + "T00:00:00");
  const toD = new Date(to + "T00:00:00");
  for (const r of receipts) {
    if (r.warehouse_id !== wh.id || r.pieces <= 0) continue;
    const recDay = isoDay(new Date(r.received_at));
    if (recDay > to) continue;
    const rm = moves.filter((m) => m.receipt_id === r.id);
    const perPiece =
      wh.storage_basis === "cbm"
        ? wmCbm(r.volume_cbm, r.gross_kg) / r.pieces
        : wh.storage_basis === "pallet"
          ? r.pallets / r.pieces
          : r.gross_kg / r.pieces;
    const wmPerPiece = wmCbm(r.volume_cbm, r.gross_kg) / r.pieces;
    const label = `${r.receipt_no}${r.description ? `, ${r.description}` : ""}`;

    // Storage: walk each day of the period.
    let unitDays = 0;
    for (let d = new Date(fromD); d <= toD; d.setDate(d.getDate() + 1)) {
      const day = isoDay(d);
      if (day < recDay) continue;
      if (daysBetween(recDay, day) < wh.free_days) continue;
      const onHand = rm.filter((m) => isoDay(new Date(m.at)) <= day).reduce((s, m) => s + m.qty, 0);
      if (onHand > 0) unitDays += onHand * perPiece;
    }
    if (unitDays > 0 && dailyRate > 0) {
      const amount = unitDays * dailyRate;
      const min = wh.min_charge > amount;
      lines.push({
        receipt_id: r.id,
        receipt_no: r.receipt_no,
        description: `Storage ${label}`,
        kind: min ? "minimum" : "storage",
        code: "WH-01",
        qty: round(unitDays, 3),
        unit: basisUnit,
        rate: round(dailyRate, 4),
        amount: round(min ? wh.min_charge : amount, 2),
      });
    }

    // Handling in.
    if (wh.handling_in_rate > 0 && recDay >= from && recDay <= to) {
      const q = wmCbm(r.volume_cbm, r.gross_kg);
      lines.push({
        receipt_id: r.id,
        receipt_no: r.receipt_no,
        description: `Handling in ${label}`,
        kind: "handling_in",
        code: "WH-02",
        qty: round(q, 3),
        unit: "CBM",
        rate: wh.handling_in_rate,
        amount: round(q * wh.handling_in_rate, 2),
      });
    }

    // Handling out.
    if (wh.handling_out_rate > 0) {
      const outPieces = -rm
        .filter((m) => m.kind === "release")
        .filter((m) => {
          const day = isoDay(new Date(m.at));
          return day >= from && day <= to;
        })
        .reduce((s, m) => s + m.qty, 0);
      if (outPieces > 0) {
        const q = outPieces * wmPerPiece;
        lines.push({
          receipt_id: r.id,
          receipt_no: r.receipt_no,
          description: `Handling out ${label}`,
          kind: "handling_out",
          code: "WH-02",
          qty: round(q, 3),
          unit: "CBM",
          rate: wh.handling_out_rate,
          amount: round(q * wh.handling_out_rate, 2),
        });
      }
    }
  }
  return lines;
}

export function billingTotals(lines: WmsBillingLine[]) {
  const subtotal = round(lines.reduce((s, l) => s + l.amount, 0), 2);
  const vat = round((subtotal * VAT_RATE) / 100, 2);
  return { subtotal, vat, total: round(subtotal + vat, 2) };
}

export function round(v: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

/** "1 234.5" style quantities for WMS tables. */
export function qty(v: number | null | undefined, dp = 2): string {
  return (Number(v) || 0).toLocaleString("en-ZA", {
    minimumFractionDigits: 0,
    maximumFractionDigits: dp,
  });
}

/** Today as yyyy-mm-dd (local). */
export function todayIso(): string {
  return isoDay(new Date());
}
export function firstOfMonthIso(): string {
  const d = new Date();
  return isoDay(new Date(d.getFullYear(), d.getMonth(), 1));
}

/** Simple CSV download for WMS reports. */
export function downloadCsv(filename: string, header: string[], rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [header, ...rows].map((r) => r.map(esc).join(",")).join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "General Cargo Hub / DDP Zone / B03": hub, zone, bay code; "Unassigned" when there's no location. */
export function locationLabel(loc: (Pick<WmsLocation, "zone" | "code"> & { hub?: string | null }) | null | undefined): string {
  if (!loc) return "Unassigned";
  return [loc.hub, loc.zone, loc.code].filter(Boolean).join(" / ");
}

export async function bulkUpdateReceipts(ids: string[], patch: Record<string, unknown>) {
  unwrap(await supabase.from("wms_receipts").update(patch).in("id", ids));
}

export async function setReceiptChecked(id: string, checked: boolean) {
  const { data } = await supabase.auth.getUser();
  unwrap(
    await supabase
      .from("wms_receipts")
      .update(checked ? { checked_at: new Date().toISOString(), checked_by: data.user?.id ?? null } : { checked_at: null, checked_by: null })
      .eq("id", id),
  );
}

/* ---------- Receipt images (0147) ---------- */
export interface WmsReceiptImage {
  id: string;
  receipt_id: string;
  storage_path: string;
  name: string | null;
  size_bytes: number | null;
  created_at: string;
}
const IMG_BUCKET = "shipment-documents";

export async function listReceiptImages(receiptId: string): Promise<(WmsReceiptImage & { url: string })[]> {
  const rows = unwrap(
    await supabase.from("wms_receipt_images").select("*").eq("receipt_id", receiptId).order("created_at"),
  ) as WmsReceiptImage[];
  if (rows.length === 0) return [];
  const { data } = await supabase.storage.from(IMG_BUCKET).createSignedUrls(rows.map((r) => r.storage_path), 3600);
  const byPath = new Map((data ?? []).map((d) => [d.path, d.signedUrl ? brandStorageUrl(d.signedUrl) : ""]));
  return rows.map((r) => ({ ...r, url: byPath.get(r.storage_path) ?? "" }));
}
export async function uploadReceiptImages(receiptId: string, files: File[]) {
  for (const f of files) {
    const path = `wms/${receiptId}/${Date.now()}-${f.name.replace(/[^\w.\-]+/g, "_")}`;
    unwrap(await supabase.storage.from(IMG_BUCKET).upload(path, f, { upsert: false, contentType: f.type || undefined }));
    unwrap(await supabase.from("wms_receipt_images").insert({ receipt_id: receiptId, storage_path: path, name: f.name, size_bytes: f.size }));
  }
}
export async function deleteReceiptImage(img: WmsReceiptImage) {
  await supabase.storage.from(IMG_BUCKET).remove([img.storage_path]);
  unwrap(await supabase.from("wms_receipt_images").delete().eq("id", img.id));
}
export const useReceiptImages = (receiptId: string | undefined) =>
  useQuery({
    queryKey: ["wms", "images", receiptId],
    queryFn: () => listReceiptImages(receiptId as string),
    enabled: !!receiptId,
  });

/* ---------- Release requests from the customer portal (0148) ---------- */
export interface WmsReleaseRequest {
  id: string;
  request_no: string;
  client_id: string;
  status: "requested" | "released" | "declined" | "cancelled";
  method: "collect" | "deliver";
  required_date: string | null;
  deliver_to: string | null;
  collector_name: string | null;
  collector_vehicle: string | null;
  collector_id_no: string | null;
  contact: string | null;
  notes: string | null;
  lines: { receipt_id: string; pieces: number }[];
  release_id: string | null;
  decline_reason: string | null;
  task_id: string | null;
  processed_at: string | null;
  created_at: string;
}
export const RELEASE_REQUEST_STATUS: Record<WmsReleaseRequest["status"], { label: string; cls: string }> = {
  requested: { label: "Requested", cls: "sent" },
  released: { label: "Released", cls: "completed" },
  declined: { label: "Declined", cls: "lost" },
  cancelled: { label: "Cancelled", cls: "open" },
};
export const useWmsReleaseRequests = () =>
  useQuery({
    queryKey: ["wms", "release-requests"],
    queryFn: async (): Promise<WmsReleaseRequest[]> => {
      const { data, error } = await supabase.from("wms_release_requests").select("*").order("created_at", { ascending: false });
      if (error) return []; // before 0148 is applied
      return (data ?? []) as WmsReleaseRequest[];
    },
  });
export async function closeReleaseRequest(
  req: WmsReleaseRequest,
  patch: { status: "released" | "declined"; release_id?: string | null; decline_reason?: string | null },
) {
  unwrap(await supabase.from("wms_release_requests").update({ ...patch, processed_at: new Date().toISOString() }).eq("id", req.id));
  if (req.task_id) await supabase.from("ops_tasks").update({ status: "done", done_at: new Date().toISOString() }).eq("id", req.task_id);
}
export async function requestRelease(p: Record<string, unknown>): Promise<string> {
  return unwrap(await supabase.rpc("portal_request_release", { p })) as string;
}
export async function cancelReleaseRequest(id: string) {
  unwrap(await supabase.rpc("portal_cancel_release_request", { p_id: id }));
}

/* ---------- Pre-advised incoming goods (0149) ---------- */
export interface WmsPreadvice {
  id: string;
  preadvice_no: string;
  client_id: string;
  status: "expected" | "received" | "cancelled";
  supplier: string | null;
  eta: string | null;
  inbound_ref: string | null;
  carrier: string | null;
  description: string | null;
  packages: WmsPackage[];
  notes: string | null;
  receipt_id: string | null;
  task_id: string | null;
  created_at: string;
  /** Its freight mode, which gives shipment_no its prefix (0339). */
  planned_mode?: string | null;
  /** Pre-allocated shipment number, e.g. SEA552417. */
  shipment_no?: string | null;
  /** The quotation (and shipment) that uses it. */
  quote_id?: string | null;
}
export const PREADVICE_STATUS: Record<WmsPreadvice["status"], { label: string; cls: string }> = {
  expected: { label: "Expected", cls: "sent" },
  received: { label: "Received", cls: "completed" },
  cancelled: { label: "Cancelled", cls: "open" },
};
export const useWmsPreadvices = () =>
  useQuery({
    queryKey: ["wms", "preadvices"],
    queryFn: async (): Promise<WmsPreadvice[]> => {
      const { data, error } = await supabase.from("wms_preadvices").select("*").order("created_at", { ascending: false });
      if (error) return []; // before 0149 is applied
      return ((data ?? []) as WmsPreadvice[]).map((p) => ({ ...p, packages: Array.isArray(p.packages) ? p.packages : [] }));
    },
  });
export async function createPreadvice(p: Record<string, unknown>): Promise<string> {
  return unwrap(await supabase.rpc("portal_create_preadvice", { p })) as string;
}
export async function cancelPreadvice(id: string) {
  unwrap(await supabase.rpc("portal_cancel_preadvice", { p_id: id }));
}
export async function markPreadviceReceived(pa: WmsPreadvice, receiptId: string) {
  unwrap(await supabase.from("wms_preadvices").update({ status: "received", receipt_id: receiptId }).eq("id", pa.id));
  if (pa.task_id) await supabase.from("ops_tasks").update({ status: "done", done_at: new Date().toISOString() }).eq("id", pa.task_id);
}

/* ---------- Value-added service requests (0150) ---------- */
export interface WmsServiceRequest {
  id: string;
  service_no: string;
  client_id: string;
  receipt_ids: string[];
  service: string;
  qty: number | null;
  notes: string | null;
  required_date: string | null;
  status: "requested" | "in_progress" | "done" | "declined" | "cancelled";
  charge_code: string | null;
  charge_amount: number | null;
  staff_note: string | null;
  completed_at: string | null;
  billed_run_id: string | null;
  task_id: string | null;
  created_at: string;
}
export const SERVICE_TYPES = ["Labelling", "Repacking", "Palletising / wrapping", "Extra photos", "Inspection / count", "Sorting", "Other"];
export const SERVICE_STATUS: Record<WmsServiceRequest["status"], { label: string; cls: string }> = {
  requested: { label: "Requested", cls: "sent" },
  in_progress: { label: "In progress", cls: "accepted" },
  done: { label: "Done", cls: "completed" },
  declined: { label: "Declined", cls: "lost" },
  cancelled: { label: "Cancelled", cls: "open" },
};
export const useWmsServices = () =>
  useQuery({
    queryKey: ["wms", "services"],
    queryFn: async (): Promise<WmsServiceRequest[]> => {
      const { data, error } = await supabase.from("wms_service_requests").select("*").order("created_at", { ascending: false });
      if (error) return []; // before 0150 is applied
      return ((data ?? []) as WmsServiceRequest[]).map((x) => ({
        ...x,
        receipt_ids: x.receipt_ids ?? [],
        charge_amount: x.charge_amount == null ? null : Number(x.charge_amount),
      }));
    },
  });
export async function requestService(p: Record<string, unknown>): Promise<string> {
  return unwrap(await supabase.rpc("portal_request_service", { p })) as string;
}
export async function cancelService(id: string) {
  unwrap(await supabase.rpc("portal_cancel_service", { p_id: id }));
}
export async function updateService(req: WmsServiceRequest, patch: Partial<WmsServiceRequest>) {
  unwrap(await supabase.from("wms_service_requests").update(patch).eq("id", req.id));
  if (req.task_id && patch.status && ["done", "declined"].includes(patch.status))
    await supabase.from("ops_tasks").update({ status: "done", done_at: new Date().toISOString() }).eq("id", req.task_id);
}
export async function ackException(receiptId: string, note: string) {
  unwrap(await supabase.rpc("portal_ack_exception", { p_receipt: receiptId, p_note: note }));
}

/** Storage + handling so far this month for these receipts (portal estimate, 0150). */
export function accruedThisMonth(warehouses: WmsWarehouse[], receipts: WmsReceipt[], moves: WmsMove[]): Map<string, number> {
  const out = new Map<string, number>();
  const from = firstOfMonthIso();
  const to = todayIso();
  for (const wh of warehouses) {
    for (const l of computeStorageBilling(wh, receipts, moves, from, to)) {
      out.set(l.receipt_id, (out.get(l.receipt_id) ?? 0) + l.amount);
    }
  }
  return out;
}
