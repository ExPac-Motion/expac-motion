// Notes on a record (0285): one timeline per shipment, quotation, lead,
// customer and supplier, with @mentions, pins and "Turn into task".
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";
import type { OpsTaskPatch } from "./types";

export type NoteRecordKind =
  | "job"
  | "quote"
  | "lead"
  | "client"
  | "supplier"
  | "agent"
  | "transporter"
  | "clearing_agent"
  | "destination_agent";

export interface RecordNote {
  id: string;
  record_kind: NoteRecordKind;
  record_id: string;
  body: string;
  mentions: string[];
  pinned: boolean;
  task_id: string | null;
  author_id: string | null;
  created_at: string;
  edited_at: string | null;
}

/** The Tasks & Notes link field for a record, so tasks made from notes and
 *  older Tasks & Notes notes line up with it. Destination agents have none. */
export function taskLinkFor(kind: NoteRecordKind, id: string): Partial<OpsTaskPatch> {
  switch (kind) {
    case "job":
      return { job_id: id };
    case "quote":
      return { quote_id: id };
    case "lead":
      return { lead_id: id };
    case "client":
      return { client_id: id };
    case "supplier":
      return { supplier_id: id };
    case "agent":
      return { agent_id: id };
    case "transporter":
      return { transporter_id: id };
    case "clearing_agent":
      return { clearing_agent_id: id };
    default:
      return {};
  }
}

const key = (kind: NoteRecordKind, id: string) => ["record_notes", kind, id];

/** null when 0285 hasn't run. */
export function useRecordNotes(kind: NoteRecordKind, id: string) {
  return useQuery({
    queryKey: key(kind, id),
    retry: false,
    queryFn: async (): Promise<RecordNote[] | null> => {
      const { data, error } = await supabase
        .from("record_notes")
        .select("*")
        .eq("record_kind", kind)
        .eq("record_id", id)
        .order("created_at", { ascending: false });
      if (error) {
        if (/record_notes|does not exist|schema cache|PGRST205/i.test(error.message)) return null;
        throw new Error(error.message);
      }
      return (data ?? []) as RecordNote[];
    },
  });
}

export function useRecordNoteMutations(kind: NoteRecordKind, id: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["record_notes"] });
  const run = async (p: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await p;
    if (error) throw new Error(error.message);
  };
  return {
    add: useMutation({
      mutationFn: async (v: { body: string; mentions: string[]; pinned: boolean; author_id: string }) =>
        run(supabase.from("record_notes").insert({ record_kind: kind, record_id: id, ...v })),
      onSettled: done,
    }),
    update: useMutation({
      mutationFn: async (v: { id: string; patch: Partial<Pick<RecordNote, "body" | "mentions" | "pinned" | "task_id" | "edited_at">> }) =>
        run(supabase.from("record_notes").update(v.patch).eq("id", v.id)),
      onSettled: done,
    }),
    remove: useMutation({
      mutationFn: async (noteId: string) => run(supabase.from("record_notes").delete().eq("id", noteId)),
      onSettled: done,
    }),
  };
}

/** Staff whose first name is written as "@Name" in the text. */
export function mentionedIn(text: string, staff: { id: string; full_name: string | null }[]): string[] {
  const tags = new Set((text.match(/@([A-Za-zÀ-ÿ'-]+)/g) ?? []).map((t) => t.slice(1).toLowerCase()));
  if (tags.size === 0) return [];
  return staff
    .filter((p) => {
      const first = (p.full_name ?? "").trim().split(/\s+/)[0]?.toLowerCase();
      return !!first && tags.has(first);
    })
    .map((p) => p.id);
}
