/**
 * Supplier Documents (0313): a two-way document shelf per supplier. ExPac
 * puts files there for the supplier (e.g. their agency agreement, signed);
 * the supplier adds anything for ExPac. RLS returns only what a login may see.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { brandStorageUrl, supabase } from "./supabase";
import type { PartnerKind } from "./types";

const BUCKET = "supplier-documents";

export type SupplierDocDirection = "from_expac" | "from_supplier";

export interface SupplierDocument {
  id: string;
  partner_kind: PartnerKind;
  partner_id: string;
  direction: SupplierDocDirection;
  title: string;
  notes: string | null;
  storage_path: string;
  file_name: string;
  size_bytes: number | null;
  mime: string | null;
  created_at: string;
}

function fail(error: unknown): never {
  const e = error as { message?: string };
  throw new Error(e?.message || "Something went wrong");
}

export function useSupplierDocuments(kind: PartnerKind | null | undefined, partnerId: string | null | undefined) {
  return useQuery({
    queryKey: ["supplier_documents", kind, partnerId],
    enabled: Boolean(kind && partnerId),
    retry: false,
    queryFn: async (): Promise<SupplierDocument[]> => {
      const { data, error } = await supabase
        .from("supplier_documents")
        .select("*")
        .eq("partner_kind", kind as string)
        .eq("partner_id", partnerId as string)
        .order("created_at", { ascending: false });
      if (error) {
        // Before 0313 is applied the table isn't there: show an empty shelf.
        if (/supplier_documents/.test(error.message ?? "") && /exist|schema cache/i.test(error.message ?? "")) return [];
        fail(error);
      }
      return (data ?? []) as SupplierDocument[];
    },
  });
}

export function useAddSupplierDocument(kind: PartnerKind, partnerId: string, direction: SupplierDocDirection) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ file, title, notes }: { file: File; title: string; notes: string }) => {
      const safe = file.name.replace(/[^\w.() -]+/g, "_");
      const path = `${kind}/${partnerId}/${Date.now()}-${safe}`;
      const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type || undefined });
      if (up.error) fail(up.error);
      const { error } = await supabase.from("supplier_documents").insert({
        partner_kind: kind,
        partner_id: partnerId,
        direction,
        title: title.trim() || file.name,
        notes: notes.trim() || null,
        storage_path: path,
        file_name: file.name,
        size_bytes: file.size,
        mime: file.type || null,
      });
      if (error) {
        await supabase.storage.from(BUCKET).remove([path]);
        fail(error);
      }
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["supplier_documents", kind, partnerId] }),
  });
}

export function useDeleteSupplierDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (d: SupplierDocument) => {
      const gone = await supabase.from("supplier_documents").delete().eq("id", d.id).select("id");
      if (gone.error) fail(gone.error);
      if (!gone.data?.length) throw new Error("The document wasn't removed: your login may not be allowed to.");
      await supabase.storage.from(BUCKET).remove([d.storage_path]);
    },
    onSuccess: (_v, d) => qc.invalidateQueries({ queryKey: ["supplier_documents", d.partner_kind, d.partner_id] }),
  });
}

/** Opens the file in a new tab through the branded /doc link. */
export async function openSupplierDocument(d: SupplierDocument): Promise<void> {
  const win = window.open("", "_blank");
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(d.storage_path, 300);
  if (error || !data?.signedUrl) {
    win?.close();
    fail(error ?? new Error("Could not open the document"));
  }
  const url = brandStorageUrl(data.signedUrl);
  if (win) win.location.href = url;
  else window.location.href = url;
}

export function fileSize(n: number | null): string {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
