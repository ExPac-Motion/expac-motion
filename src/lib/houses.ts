// Master shipments with houses (migration 0164): one shipment / quote
// number (SEA160984) carrying several houses, SEA160984-1, -2 ..., one per
// supplier, each with its own specs and house bill.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";
import { originHubs, type OriginalCargo } from "./masterCargo";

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

export interface JobHouse {
  id: string;
  job_id: string;
  position: number;
  house_no: string;
  supplier_id: string | null;
  pieces: number;
  gross_kg: number;
  volume_cbm: number;
  commodity: string | null;
  commercial_value: number | null;
  value_currency: string | null;
  carrier_house_no: string | null;
  notes: string | null;
}
export type JobHouseInput = Omit<JobHouse, "id" | "job_id" | "position" | "house_no">;

/** Portal shape (client_job_houses): the supplier's name instead of its id. */
export interface ClientJobHouse {
  id: string;
  job_id: string;
  position: number;
  house_no: string;
  supplier_company: string | null;
  pieces: number;
  gross_kg: number;
  volume_cbm: number;
  commodity: string | null;
  commercial_value: number | null;
  value_currency: string | null;
  carrier_house_no: string | null;
  /** 0168: the house status the team set, and where the cargo was received. */
  status?: string | null;
  status_at?: string | null;
  received_note?: string | null;
}

export function houseTotals(houses: { pieces: number; gross_kg: number; volume_cbm: number }[]) {
  return houses.reduce(
    (t, h) => ({
      pieces: t.pieces + (Number(h.pieces) || 0),
      kg: t.kg + (Number(h.gross_kg) || 0),
      cbm: t.cbm + (Number(h.volume_cbm) || 0),
    }),
    { pieces: 0, kg: 0, cbm: 0 },
  );
}

/* ---------- Motion ---------- */

export function useJobHouses(jobId: string | undefined) {
  return useQuery({
    queryKey: ["job_houses", jobId],
    enabled: !!jobId,
    queryFn: async () =>
      unwrap<JobHouse[]>(
        await supabase.from("job_houses").select("*").eq("job_id", jobId as string).order("position"),
      ),
  });
}

export function useSaveJobHouse() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { jobId: string; id?: string; position?: number; input: JobHouseInput }) => {
      if (v.id) {
        unwrap(await supabase.from("job_houses").update(v.input).eq("id", v.id));
      } else {
        unwrap(
          await supabase.from("job_houses").insert({ ...v.input, job_id: v.jobId, position: v.position ?? 0 }),
        );
      }
    },
    // Every house list: this shipment, Masters & Houses, Motion WMS expected cargo.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["job_houses"] }),
  });
}

/** Makes the master's original cargo its next house and puts its receipts on it. */
export function useHouseFromOriginal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { jobId: string; position: number; o: OriginalCargo; currency: string }) => {
      const house = unwrap(
        await supabase
          .from("job_houses")
          .insert({
            job_id: v.jobId,
            position: v.position,
            supplier_id: v.o.supplier_id,
            pieces: Math.round(v.o.cargo.pieces),
            gross_kg: v.o.cargo.kg,
            volume_cbm: v.o.cargo.cbm,
            commodity: v.o.commodity,
            value_currency: v.currency,
          })
          .select("id, house_no")
          .single(),
      ) as { id: string; house_no: string };
      if (v.o.receipts.length)
        unwrap(await supabase.from("wms_receipts").update({ house_id: house.id }).in("id", v.o.receipts.map((r) => r.id)));
      return house.house_no;
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["job_houses"] });
      qc.invalidateQueries({ queryKey: ["wms"] });
    },
  });
}

export interface HouseReceipt {
  id: string;
  receipt_no: string;
  house_id: string | null;
  images: number;
}
/** The shipment's warehouse receipts with their house and number of photos. */
export function useHouseReceipts(jobId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["wms", "house-receipts", jobId],
    enabled,
    queryFn: async (): Promise<HouseReceipt[]> => {
      const rows = unwrap(
        await supabase
          .from("wms_receipts")
          .select("id, receipt_no, house_id, images:wms_receipt_images(count)")
          .eq("job_id", jobId)
          .order("received_at"),
      ) as unknown as { id: string; receipt_no: string; house_id: string | null; images: { count: number }[] }[];
      return rows.map((r) => ({ ...r, images: r.images[0]?.count ?? 0 }));
    },
  });
}

export function useDeleteJobHouse() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string; jobId: string }) =>
      unwrap(await supabase.from("job_houses").delete().eq("id", v.id)),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["job_houses"] });
      qc.invalidateQueries({ queryKey: ["shipment_documents", v.jobId] });
    },
  });
}

/** Puts a shipment document on a house (null = the master). */
export function useSetDocumentHouse() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { docId: string; jobId: string; houseId: string | null }) =>
      unwrap(await supabase.from("shipment_documents").update({ house_id: v.houseId }).eq("id", v.docId)),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ["shipment_documents", v.jobId] }),
  });
}

/* ---------- Portal ---------- */

export function useMyJobHouses(jobId: string | undefined) {
  return useQuery({
    queryKey: ["my_job_houses", jobId],
    enabled: !!jobId,
    queryFn: async () => {
      const r = await supabase.from("client_job_houses").select("*").eq("job_id", jobId as string).order("position");
      if (r.error) return [] as ClientJobHouse[]; // before 0164 is applied
      return (r.data ?? []) as ClientJobHouse[];
    },
  });
}

/* ---------- Masters & Houses board (0165) ---------- */

export interface BoardHouse extends JobHouse {
  cargo_ready_date: string | null;
  hbl_issued_at: string | null;
  loaded_at: string | null;
  /** Set by the team (0168), null = worked out automatically. */
  status?: HouseStatus | null;
  status_at?: string | null;
  /** Where the cargo was received when not at ExPac's warehouse (0168). */
  received_note?: string | null;
  supplier: { id: string; company: string; email: string | null; contact: string | null } | null;
  job: {
    id: string;
    reference: string;
    mode: string;
    milestone: string;
    shipment_status: string | null;
    etd: string | null;
    eta: string | null;
    awb_mbl: string | null;
    container_no: string | null;
    quote_id: string | null;
    client_id: string | null;
    client: { id: string; company: string; email: string | null } | null;
  } | null;
}
/** A master or house shipment (0223) on the board. */
export interface BoardShipJob {
  id: string;
  reference: string;
  mode: string;
  milestone: string;
  shipment_status: string | null;
  etd: string | null;
  eta: string | null;
  awb_mbl: string | null;
  container_no: string | null;
  quote_id: string | null;
  client_id: string | null;
  po_no: string | null;
  shipment_kind: "direct" | "master" | "house";
  master_job_id: string | null;
  house_no: string | null;
  house_position: number | null;
  ops_completed_at: string | null;
  /** 0224; undefined before it. */
  clearance_basis?: "master" | "house" | null;
  client: { id: string; company: string; email: string | null } | null;
  supplier: { id: string; company: string; email: string | null; contact: string | null } | null;
}
export interface BoardShipDoc {
  id: string;
  job_id: string;
  doc_type: string | null;
}

export interface BoardReceipt {
  id: string;
  receipt_no: string;
  /** null = on the shipment but not on a house yet. */
  house_id: string | null;
  job_id?: string | null;
  pieces: number;
  gross_kg: number;
  volume_cbm: number;
  warehouse_id: string;
  received_at: string;
}
export interface BoardDoc {
  id: string;
  house_id: string;
  doc_type: string | null;
}
export interface QuotedCargo {
  quote_id: string;
  length_cm: number | string;
  width_cm: number | string;
  height_cm: number | string;
  actual_kg: number | string;
  qty_ctns: number | string;
  cbm: number | string | null;
  position: number;
}

export function useMastersBoard() {
  return useQuery({
    queryKey: ["job_houses", "board"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const houses = unwrap<BoardHouse[]>(
        (await supabase
          .from("job_houses")
          .select(
            "*, supplier:suppliers(id, company, email, contact), job:jobs(id, reference, mode, milestone, shipment_status, etd, eta, awb_mbl, container_no, quote_id, client_id, client:clients(id, company, email))",
          )
          .order("position")) as never,
      );
      // Master and house shipments (0223); before 0223 the columns are missing.
      const shipCols =
        "id, reference, mode, milestone, shipment_status, etd, eta, awb_mbl, container_no, quote_id, client_id, po_no, shipment_kind, master_job_id, house_no, house_position, ops_completed_at, client:clients(id, company, email), supplier:suppliers(id, company, email, contact)";
      let shipRes = await supabase.from("jobs").select(`${shipCols}, clearance_basis`).in("shipment_kind", ["master", "house"]);
      // Before 0224 there is no clearance_basis column.
      if (shipRes.error) shipRes = (await supabase.from("jobs").select(shipCols).in("shipment_kind", ["master", "house"])) as typeof shipRes;
      const ships = (shipRes.error ? [] : (shipRes.data ?? [])) as unknown as BoardShipJob[];
      const houseShipIds = ships.filter((j) => j.master_job_id).map((j) => j.id);
      const ids = houses.map((h) => h.id);
      const jobIds = [...new Set([...houses.map((h) => h.job_id), ...ships.map((j) => j.id)])];
      const quoteIds = [
        ...new Set([...houses.map((h) => h.job?.quote_id), ...ships.map((j) => j.quote_id)].filter(Boolean)),
      ] as string[];
      const [receipts, docs, quoted, shipDocs, origins] = await Promise.all([
        // Every receipt on these shipments: on a house, or not on one yet.
        jobIds.length
          ? unwrap<BoardReceipt[]>(
              await supabase
                .from("wms_receipts")
                .select("id, receipt_no, house_id, job_id, warehouse_id, pieces, gross_kg, volume_cbm, received_at")
                .in("job_id", jobIds),
            )
          : [],
        ids.length
          ? unwrap<BoardDoc[]>(await supabase.from("shipment_documents").select("id, house_id, doc_type").in("house_id", ids))
          : [],
        quoteIds.length
          ? unwrap<QuotedCargo[]>(
              await supabase
                .from("packing_list_items")
                .select("quote_id, position, length_cm, width_cm, height_cm, actual_kg, qty_ctns, cbm")
                .in("quote_id", quoteIds),
            )
          : [],
        houseShipIds.length
          ? unwrap<BoardShipDoc[]>(await supabase.from("shipment_documents").select("id, job_id, doc_type").in("job_id", houseShipIds))
          : [],
        originHubs(jobIds),
      ]);
      return { houses, receipts, docs, quoted, ships, shipDocs, origins };
    },
  });
}

/** Puts a warehouse receipt on a house of its shipment (null = off). */
export function useAssignReceiptHouse() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { receiptId: string; houseId: string | null; supplierId?: string | null }) =>
      unwrap(
        await supabase
          .from("wms_receipts")
          .update({ house_id: v.houseId, ...(v.supplierId ? { supplier_id: v.supplierId } : {}) })
          .eq("id", v.receiptId),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job_houses"] });
      qc.invalidateQueries({ queryKey: ["wms"] });
    },
  });
}

export function useUpdateHouseSteps() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      id: string;
      patch: Partial<Pick<BoardHouse, "cargo_ready_date" | "hbl_issued_at" | "loaded_at" | "status" | "status_at" | "received_note">>;
    }) => unwrap(await supabase.from("job_houses").update(v.patch).eq("id", v.id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["job_houses"] }),
  });
}

export type HouseStatus = "Awaiting cargo" | "Received" | "Documents complete" | "HBL issued" | "Loaded";
export const HOUSE_STATUSES: HouseStatus[] = ["Awaiting cargo", "Received", "Documents complete", "HBL issued", "Loaded"];
/** At or past "Received". */
export const isReceivedStatus = (s: HouseStatus | null | undefined) => !!s && HOUSE_STATUSES.indexOf(s) >= 1;
export const HOUSE_STATUS_CLASS: Record<HouseStatus, string> = {
  "Awaiting cargo": "hs-wait",
  Received: "hs-recv",
  "Documents complete": "hs-docs",
  "HBL issued": "hs-bill",
  Loaded: "hs-loaded",
};
/** Worked out from the dates, receipts and documents (ignores a status set by hand). */
export function autoHouseStatus(h: BoardHouse, received: boolean, docsComplete: boolean): HouseStatus {
  if (h.loaded_at) return "Loaded";
  if (h.hbl_issued_at) return "HBL issued";
  if (received && docsComplete) return "Documents complete";
  if (received) return "Received";
  return "Awaiting cargo";
}
/** The status shown: the team's choice, else the automatic one. */
export function houseStatus(h: BoardHouse, received: boolean, docsComplete: boolean): HouseStatus {
  return h.status ?? autoHouseStatus(h, received, docsComplete);
}
