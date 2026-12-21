// Expac Remarks per document (0327): a shipment's Delivery Note, Booking
// Confirmation ... each print their own. None of its own (no row) = the
// shipment's Remarks (jobs.ops_remarks), the default for every document.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export interface DocRemarks {
  job_id: string;
  doc_slug: string;
  remarks: string | null;
  updated_at: string;
}

/** The document's own remarks row, or null when it has none (also before 0327). */
export function useDocRemarks(jobId: string | undefined, slug: string | undefined) {
  return useQuery({
    queryKey: ["doc_remarks", jobId, slug],
    enabled: !!jobId && !!slug,
    retry: false,
    queryFn: async () => {
      const r = await supabase
        .from("shipment_document_remarks")
        .select("job_id, doc_slug, remarks, updated_at")
        .eq("job_id", jobId as string)
        .eq("doc_slug", slug as string)
        .maybeSingle();
      if (r.error) return null; // not migrated yet: the shipment's Remarks print
      return (r.data ?? null) as DocRemarks | null;
    },
  });
}

/** Save the document's own remarks; `null` goes back to the shipment's Remarks. */
export function useSaveDocRemarks() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ jobId, slug, remarks }: { jobId: string; slug: string; remarks: string | null }) => {
      const r =
        remarks === null
          ? await supabase.from("shipment_document_remarks").delete().eq("job_id", jobId).eq("doc_slug", slug)
          : await supabase
              .from("shipment_document_remarks")
              .upsert({ job_id: jobId, doc_slug: slug, remarks, updated_at: new Date().toISOString() });
      if (r.error) {
        throw new Error(
          /shipment_document_remarks/.test(r.error.message)
            ? "Per-document remarks need migration 0327 (run it in the Supabase SQL editor)"
            : r.error.message,
        );
      }
    },
    onSuccess: (_x, v) => qc.invalidateQueries({ queryKey: ["doc_remarks", v.jobId, v.slug] }),
  });
}
