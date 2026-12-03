// Motion AI reads an air rate sheet from a screenshot, photo or PDF
// (/api/ai-rate-sheet) and returns it as the same text "Paste from Excel"
// takes, so the person checks the preview and saves as usual.
import { supabase } from "./supabase";
import { DOC_ACCEPT, mediaType, toBase64 } from "./docQuote";

export const RATE_FILE_ACCEPT = DOC_ACCEPT;
const MAX_FILES = 4;
const MAX_BYTES = 15 * 1024 * 1024;

export interface AiRateSheet {
  sheets: {
    carrier: string;
    routing: string;
    frequency: string;
    breaks: string[];
    bands: { label: string; rates: (number | null)[] }[];
  }[];
  currency: string;
  warnings: string[];
}

const cell = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();

/** The AI's answer as tab-separated paste text (one block, header first). */
export function toPasteText(r: AiRateSheet): string {
  // Different airlines can use different breaks: one header with every break.
  const breaks = [...new Set(r.sheets.flatMap((s) => s.breaks.map((b) => cell(b).toUpperCase())))];
  const rows = ["CARRIER\tROUTE\tGW/VOL\t" + breaks.join("\t") + "\tFRQ"];
  for (const s of r.sheets)
    for (const b of s.bands) {
      const rates = breaks.map((h) => {
        const i = s.breaks.findIndex((x) => cell(x).toUpperCase() === h);
        const v = i >= 0 ? b.rates[i] : null;
        return v == null ? "" : String(v);
      });
      rows.push([cell(s.carrier), cell(s.routing), cell(b.label) || "1:1", ...rates, cell(s.frequency)].join("\t"));
    }
  return rows.join("\n");
}

export async function readRateSheetFiles(files: File[]): Promise<{ text: string; currency: string | null; warnings: string[] }> {
  if (!files.length) throw new Error("Choose the rate sheet image or PDF.");
  if (files.length > MAX_FILES) throw new Error(`Up to ${MAX_FILES} files at a time.`);
  let total = 0;
  const payload: { name: string; media_type: string; data: string }[] = [];
  for (const f of files) {
    const media = mediaType(f);
    if (!media) throw new Error(`${f.name}: only PDFs and images (JPG, PNG, WEBP) can be read.`);
    total += f.size;
    if (total > MAX_BYTES) throw new Error("The files are too large together (15 MB max).");
    payload.push({ name: f.name, media_type: media, data: await toBase64(f) });
  }
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("You're signed out. Sign in again.");
  const res = await fetch("/api/ai-rate-sheet", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ files: payload }),
  });
  const raw = (await res.json().catch(() => ({}))) as AiRateSheet & { error?: string };
  if (!res.ok) {
    if (res.status === 404 && !raw.error) throw new Error("Reading files runs on the deployed site (no API here in dev).");
    throw new Error(raw.error || `Motion AI returned ${res.status}`);
  }
  if (!raw.sheets?.length) throw new Error("Motion AI found no air rates in these files.");
  return { text: toPasteText(raw), currency: raw.currency?.trim().toUpperCase() || null, warnings: raw.warnings ?? [] };
}
