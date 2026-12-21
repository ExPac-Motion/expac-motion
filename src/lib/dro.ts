// Delivery Release Orders (0326): one or more per shipment (a transport leg
// each), issued to a nominated transporter. Drafts are edited freely;
// issuing numbers it (DRO937405, DRO937405-2 ...), locks it and logs it on
// the shipment's history.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export const RELEASE_STATUSES = ["Released", "Partially Released", "On Hold"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];
export type DroStatus = "DRAFT" | "ISSUED" | "CANCELLED";

export interface DroParty {
  company: string | null;
  address: string | null;
  contact: string | null;
  phone: string | null;
  reference: string | null;
}

export interface DeliveryReleaseOrder {
  id: string;
  job_id: string;
  dro_no: string | null;
  status: DroStatus;
  leg: string | null;
  transporter_id: string | null;
  transporter_company: string | null;
  transporter_address: string | null;
  transporter_contact: string | null;
  transporter_phone: string | null;
  transporter_email: string | null;
  transporter_reference: string | null;
  collection_warehouse_id: string | null;
  collection_company: string | null;
  collection_address: string | null;
  collection_contact: string | null;
  collection_phone: string | null;
  collection_reference: string | null;
  collection_date: string | null;
  delivery_company: string | null;
  delivery_address: string | null;
  delivery_contact: string | null;
  delivery_phone: string | null;
  delivery_reference: string | null;
  delivery_date: string | null;
  release_status: ReleaseStatus | null;
  /** Expac Remarks for this DRO (0327): collection / delivery / handling instructions. */
  remarks: string | null;
  issued_at: string | null;
  issued_by: string | null;
  document_id: string | null;
  emailed_at: string | null;
  emailed_to: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** The fields a person edits on a draft. */
export type DroDraft = Omit<
  DeliveryReleaseOrder,
  | "id"
  | "dro_no"
  | "status"
  | "issued_at"
  | "issued_by"
  | "document_id"
  | "emailed_at"
  | "emailed_to"
  | "created_by"
  | "created_at"
  | "updated_at"
>;

export const EMPTY_DRO = (jobId: string): DroDraft => ({
  job_id: jobId,
  leg: null,
  transporter_id: null,
  transporter_company: null,
  transporter_address: null,
  transporter_contact: null,
  transporter_phone: null,
  transporter_email: null,
  transporter_reference: null,
  collection_warehouse_id: null,
  collection_company: null,
  collection_address: null,
  collection_contact: null,
  collection_phone: null,
  collection_reference: null,
  collection_date: null,
  delivery_company: null,
  delivery_address: null,
  delivery_contact: null,
  delivery_phone: null,
  delivery_reference: null,
  delivery_date: null,
  release_status: null,
  remarks: null,
});

function fail(e: { message: string } | null | undefined): void {
  if (e) throw new Error(/delivery_release_orders|issue_delivery_release_order/.test(e.message) && /does not exist|schema cache/i.test(e.message)
    ? "Delivery Release Orders need migration 0326 (run it in the Supabase SQL editor)"
    : e.message);
}

export function useJobDros(jobId: string | undefined) {
  return useQuery({
    queryKey: ["dros", jobId],
    enabled: !!jobId,
    retry: 1,
    queryFn: async () => {
      const r = await supabase
        .from("delivery_release_orders")
        .select("*")
        .eq("job_id", jobId as string)
        .order("created_at");
      fail(r.error);
      return (r.data ?? []) as DeliveryReleaseOrder[];
    },
  });
}

export function useDro(id: string | null | undefined) {
  return useQuery({
    queryKey: ["dro", id],
    enabled: !!id,
    queryFn: async () => {
      const r = await supabase.from("delivery_release_orders").select("*").eq("id", id as string).maybeSingle();
      fail(r.error);
      return (r.data ?? null) as DeliveryReleaseOrder | null;
    },
  });
}

function useInvalidate() {
  const qc = useQueryClient();
  return (jobId: string) => {
    void qc.invalidateQueries({ queryKey: ["dros", jobId] });
    void qc.invalidateQueries({ queryKey: ["dro"] });
    void qc.invalidateQueries({ queryKey: ["jobs"] });
    void qc.invalidateQueries({ queryKey: ["shipment_documents"] });
  };
}

/** Create (no id) or update a draft; returns its id. */
export function useSaveDro() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async ({ id, values }: { id?: string; values: DroDraft }) => {
      const r = id
        ? await supabase.from("delivery_release_orders").update(values).eq("id", id).select("id").single()
        : await supabase.from("delivery_release_orders").insert(values).select("id").single();
      fail(r.error);
      return (r.data as { id: string }).id;
    },
    onSuccess: (_id, v) => inv(v.values.job_id),
  });
}

export function useDeleteDro() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (d: Pick<DeliveryReleaseOrder, "id" | "job_id">) => {
      const r = await supabase.from("delivery_release_orders").delete().eq("id", d.id);
      fail(r.error);
    },
    onSuccess: (_x, d) => inv(d.job_id),
  });
}

export function useCancelDro() {
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (d: Pick<DeliveryReleaseOrder, "id" | "job_id">) => {
      const r = await supabase.from("delivery_release_orders").update({ status: "CANCELLED" }).eq("id", d.id);
      fail(r.error);
    },
    onSuccess: (_x, d) => inv(d.job_id),
  });
}

export async function issueDro(id: string): Promise<string> {
  const r = await supabase.rpc("issue_delivery_release_order", { p_id: id });
  fail(r.error);
  return r.data as string;
}

export async function setDroDocument(id: string, documentId: string): Promise<void> {
  const r = await supabase.rpc("set_delivery_release_order_document", { p_id: id, p_document: documentId });
  fail(r.error);
}

export async function markDroEmailed(id: string, to: string): Promise<void> {
  const r = await supabase.rpc("mark_delivery_release_order_emailed", { p_id: id, p_to: to });
  fail(r.error);
}

/** The DRO print page: the shipment document page with this DRO's details. */
export function droPrintPath(jobId: string, droId?: string | null): string {
  const base = `/jobs/${encodeURIComponent(jobId)}/documents/delivery-release-order/print`;
  return droId ? `${base}?dro=${encodeURIComponent(droId)}` : base;
}
