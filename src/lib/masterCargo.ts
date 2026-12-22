// A master's cargo, house by house: what each house declared and what the
// origin warehouse measured. Only the origin warehouse counts as received
// cargo: the same goods are booked in again at the destination hub, so adding
// every receipt would count them twice. Used by Masters & Houses, the
// shipment's Motion WMS tab and "Update quote from houses".
import { useQuery } from "@tanstack/react-query";
import { packingTotals, volumetricFactor } from "./calc";
import { supabase } from "./supabase";
import type { PackingItem } from "./types";

export interface CargoTot {
  pieces: number;
  kg: number;
  cbm: number;
}
export const NO_CARGO: CargoTot = { pieces: 0, kg: 0, cbm: 0 };
export const addCargo = (a: CargoTot, b: CargoTot): CargoTot => ({
  pieces: a.pieces + b.pieces,
  kg: a.kg + b.kg,
  cbm: a.cbm + b.cbm,
});

export interface CargoReceipt {
  pieces: number | string;
  gross_kg: number | string;
  volume_cbm: number | string;
  warehouse_id: string;
  received_at: string;
}
export const sumReceipts = (rs: CargoReceipt[]): CargoTot =>
  rs.reduce<CargoTot>(
    (t, r) => addCargo(t, { pieces: Number(r.pieces || 0), kg: Number(r.gross_kg || 0), cbm: Number(r.volume_cbm || 0) }),
    NO_CARGO,
  );

/** The receipts that count as received cargo: those at the shipment's origin
 *  warehouse. A shipment with no origin hub uses the warehouse that received first. */
export function originReceipts<T extends CargoReceipt>(receipts: T[], originIds: string[]): T[] {
  if (originIds.length) return receipts.filter((r) => originIds.includes(r.warehouse_id));
  const first = receipts.reduce<T | null>((a, r) => (!a || r.received_at < a.received_at ? r : a), null);
  return first ? receipts.filter((r) => r.warehouse_id === first.warehouse_id) : [];
}

/** Received figures where the origin warehouse has them; a figure it left
 *  empty stays as declared. */
export const countedCargo = (declared: CargoTot, received: CargoTot): CargoTot => ({
  pieces: received.pieces || declared.pieces,
  kg: received.kg || declared.kg,
  cbm: received.cbm || declared.cbm,
});

export interface HubRef {
  job_id: string;
  warehouse_id: string;
}
/** Origin hubs of these shipments. */
export async function originHubs(jobIds: string[]): Promise<HubRef[]> {
  if (!jobIds.length) return [];
  const { data, error } = await supabase.from("job_hubs").select("job_id, warehouse_id").eq("role", "origin").in("job_id", jobIds);
  if (error) throw new Error(error.message);
  return (data ?? []) as HubRef[];
}

export interface MasterCargoHouse {
  id: string;
  house_no: string;
  supplier: string | null;
  declared: CargoTot;
  /** A house shipment (0223) is a shipment of its own; the rest are supplier houses (0164). */
  kind: "supplier" | "shipment";
  /** Receipts at the origin warehouse, [] = not received there yet. */
  receipts: { id: string; receipt_no: string }[];
  received: CargoTot;
  counted: CargoTot;
}
/** Cargo the shipment had before it became a master: it is a house too. */
export interface OriginalCargo {
  supplier_id: string | null;
  supplier: string | null;
  commodity: string | null;
  cargo: CargoTot;
  /** Its warehouse receipts, which go onto the house with it. */
  receipts: { id: string; receipt_no: string }[];
}
export interface MasterCargo {
  reference: string;
  invoiced: boolean;
  quoted: CargoTot;
  houses: MasterCargoHouse[];
  /** Receipts on the master that aren't on a house, so not counted. */
  loose: string[];
  /** Not a house yet, one per shipper; from the receipts not on a house, or
   *  the quoted cargo while the master has no houses at all. */
  original: OriginalCargo[];
}

type Receipt = CargoReceipt & { id: string; receipt_no: string; job_id: string; house_id: string | null; supplier_id: string | null; description: string | null; supplier: { company: string } | null };

function ok<T>(r: { data: unknown; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data as T;
}

/** Everything "Update quote from houses" needs, read fresh. */
export async function loadMasterCargo(jobId: string): Promise<MasterCargo> {
  const [jobR, supR, shipR] = await Promise.all([
    supabase.from("jobs").select("id, reference, mode, quote_id, invoiced_at, supplier_id, supplier:suppliers(company), quote:quotes!jobs_quote_id_fkey(commodity)").eq("id", jobId).single(),
    supabase.from("job_houses").select("id, house_no, pieces, gross_kg, volume_cbm, supplier:suppliers(company)").eq("job_id", jobId).order("position"),
    supabase.from("jobs").select("id, reference, house_no, mode, quote_id, supplier:suppliers(company)").eq("master_job_id", jobId).order("house_position"),
  ]);
  const job = ok<{ id: string; reference: string; mode: string; quote_id: string | null; invoiced_at: string | null; supplier_id: string | null; supplier: { company: string } | null; quote: { commodity: string | null } | null }>(jobR);
  const own = ok<{ id: string; house_no: string; pieces: number; gross_kg: number; volume_cbm: number; supplier: { company: string } | null }[]>(supR);
  const ships = ok<{ id: string; reference: string; house_no: string | null; mode: string; quote_id: string | null; supplier: { company: string } | null }[]>(shipR);

  const jobIds = [job.id, ...ships.map((s) => s.id)];
  const quoteIds = [job.quote_id, ...ships.map((s) => s.quote_id)].filter((x): x is string => !!x);
  const [recR, packR, hubs] = await Promise.all([
    supabase.from("wms_receipts").select("id, receipt_no, job_id, house_id, supplier_id, description, warehouse_id, received_at, pieces, gross_kg, volume_cbm, supplier:suppliers(company)").in("job_id", jobIds),
    supabase.from("packing_list_items").select("*").in("quote_id", quoteIds),
    originHubs(jobIds),
  ]);
  const receipts = ok<Receipt[]>(recR);
  const packing = ok<PackingItem[]>(packR);
  const originOf = (id: string) => hubs.filter((h) => h.job_id === id).map((h) => h.warehouse_id);
  const quotedOf = (quoteId: string | null, mode: string): CargoTot => {
    const t = packingTotals(quoteId ? packing.filter((p) => p.quote_id === quoteId) : [], volumetricFactor(mode));
    return { pieces: t.qty, kg: t.totalActual, cbm: t.totalCbm };
  };
  const house = (kind: MasterCargoHouse["kind"], id: string, house_no: string, supplier: string | null, declared: CargoTot, rs: Receipt[], origin: string[]): MasterCargoHouse => {
    const at = originReceipts(rs, origin);
    const received = sumReceipts(at);
    return {
      kind,
      id,
      house_no,
      supplier,
      declared,
      receipts: at.map((r) => ({ id: r.id, receipt_no: r.receipt_no })),
      received,
      counted: countedCargo(declared, received),
    };
  };
  const masterOrigin = originOf(job.id);
  const loose = receipts.filter((r) => r.job_id === job.id && !r.house_id);
  const quoted = quotedOf(job.quote_id, job.mode);
  const shippers = [...new Set(loose.map((r) => r.supplier_id ?? job.supplier_id))];
  const original: OriginalCargo[] = shippers.map((supplier_id) => {
    const rs = loose.filter((r) => (r.supplier_id ?? job.supplier_id) === supplier_id);
    const at = originReceipts(rs, masterOrigin);
    return {
      supplier_id,
      supplier: rs.find((r) => r.supplier)?.supplier?.company ?? job.supplier?.company ?? null,
      commodity: rs[0].description || job.quote?.commodity || null,
      cargo: sumReceipts(at.length ? at : originReceipts(rs, [])),
      receipts: rs.map((r) => ({ id: r.id, receipt_no: r.receipt_no })),
    };
  });
  if (!original.length && !own.length && !ships.length && (quoted.pieces || quoted.kg))
    original.push({ supplier_id: job.supplier_id, supplier: job.supplier?.company ?? null, commodity: job.quote?.commodity ?? null, cargo: quoted, receipts: [] });
  return {
    reference: job.reference,
    invoiced: !!job.invoiced_at,
    quoted,
    houses: [
      ...own.map((h) =>
        house(
          "supplier",
          h.id,
          h.house_no,
          h.supplier?.company ?? null,
          { pieces: Number(h.pieces || 0), kg: Number(h.gross_kg || 0), cbm: Number(h.volume_cbm || 0) },
          receipts.filter((r) => r.house_id === h.id),
          masterOrigin,
        ),
      ),
      ...ships.map((s) => {
        const origin = originOf(s.id);
        return house(
          "shipment",
          s.id,
          s.house_no ?? s.reference,
          s.supplier?.company ?? null,
          quotedOf(s.quote_id, s.mode),
          receipts.filter((r) => r.job_id === s.id),
          origin.length ? origin : masterOrigin,
        );
      }),
    ],
    loose: loose.map((r) => r.receipt_no),
    original,
  };
}

/** Under ["job_houses"], so saving a house refreshes it. */
export const useMasterCargo = (jobId: string) =>
  useQuery({ queryKey: ["job_houses", "master-cargo", jobId], queryFn: () => loadMasterCargo(jobId), staleTime: 0 });

const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp;

/** One packing list line per house. The packing list holds kg and CBM per
 *  carton, so the house totals are divided by its pieces. Houses with no
 *  cargo at all are left out. */
export function packingFromHouses(houses: MasterCargoHouse[]): PackingItem[] {
  return houses
    .filter((h) => h.counted.pieces || h.counted.kg || h.counted.cbm)
    .map((h, i) => {
      const qty = h.counted.pieces || 1;
      return {
        position: i,
        length_cm: 0,
        width_cm: 0,
        height_cm: 0,
        actual_kg: round(h.counted.kg / qty, 4),
        qty_pcs: 0,
        qty_ctns: qty,
        cbm: round(h.counted.cbm / qty, 6),
      };
    });
}
