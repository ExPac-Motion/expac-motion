// The shipment a pre-advice becomes (0339): booked before the goods arrive,
// or made on receiving them. It gets the pre-advice's pre-allocated
// number (the prefix follows the freight mode), on a quotation without charges.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { acceptQuote, getCompanySettings, saveQuote } from "./db";
import { newReference, referencePrefix } from "./format";
import { refreshShipmentData } from "./hooks";
import { supabase } from "./supabase";
import { blankDraft } from "./tierQuote";
import type { QuoteMode } from "./types";
import { unitCbm, type WmsPackage, type WmsPreadvice } from "./wms";

export interface NewShipment {
  mode: QuoteMode;
  origin: string;
  destination: string;
  supplierId: string | null;
  /** What was received, when that differs from the pre-advice. */
  packages?: WmsPackage[];
}

/** The number it gets with this mode. */
export const shipmentNoFor = (p: WmsPreadvice, mode: string | null | undefined) =>
  mode ? referencePrefix(mode) + (p.shipment_no ?? "").slice(-6) : (p.shipment_no ?? "");

export async function createPreadviceShipment(p: WmsPreadvice, v: NewShipment): Promise<{ jobId: string; quoteId: string; reference: string }> {
  const now = await supabase.from("wms_preadvices").select("quote_id, shipment_no").eq("id", p.id).single();
  if (now.error) throw new Error(now.error.message);
  if (now.data.quote_id) throw new Error(`${p.preadvice_no} already has a shipment or quotation, refresh the page`);

  const settings = await getCompanySettings();
  let reference = shipmentNoFor(p, v.mode);
  // The number is reserved, but a hand-made quote could have landed on it.
  const taken = await supabase.from("quotes").select("id").eq("reference", reference).limit(1);
  if (taken.error) throw new Error(taken.error.message);
  if (taken.data.length) reference = newReference(v.mode);

  const packages = (v.packages?.length ? v.packages : p.packages).filter((x) => Number(x.qty) > 0);
  const quoteId = await saveQuote({
    ...blankDraft(),
    reference,
    client_id: p.client_id,
    supplier_id: v.supplierId ?? "",
    mode: v.mode,
    origin: v.origin,
    destination: v.destination,
    commodity: p.description || "General Cargo",
    incoterms: settings.default_incoterm || "",
    eta: "",
    fx_usd_zar: String(settings.default_fx_usd_zar),
    fx_cny_zar: String(settings.default_fx_cny_zar),
    fx_eur_zar: String(settings.default_fx_eur_zar),
    fx_gbp_zar: String(settings.default_fx_gbp_zar ?? 0),
    packing: packages.map((x, i) => ({
      position: i,
      length_cm: Number(x.length_cm) || 0,
      width_cm: Number(x.width_cm) || 0,
      height_cm: Number(x.height_cm) || 0,
      actual_kg: Number(x.actual_kg) || 0,
      qty_ctns: Number(x.qty) || 1,
      cbm: Number(x.length_cm) && Number(x.width_cm) && Number(x.height_cm) ? "" : unitCbm(x) || "",
    })),
    lines: [],
  });
  // Linked before it is accepted, so a retry can't make a second one.
  const link = await supabase.from("wms_preadvices").update({ quote_id: quoteId, planned_mode: v.mode }).eq("id", p.id);
  if (link.error) throw new Error(link.error.message);
  const jobId = await acceptQuote(quoteId);
  return { jobId, quoteId, reference };
}

/** Changing the planned mode changes the pre-allocated number's prefix. */
export function useSetPlannedMode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string; mode: string }) => {
      const { error } = await supabase.from("wms_preadvices").update({ planned_mode: v.mode }).eq("id", v.id);
      if (error) throw new Error(error.message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["wms", "preadvices"] }),
  });
}

/** Book: the shipment, with the receipt on it when the goods are already in. */
export function useBookPreadvice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { preadvice: WmsPreadvice; shipment: NewShipment }) => {
      const made = await createPreadviceShipment(v.preadvice, v.shipment);
      if (v.preadvice.receipt_id) {
        const r = await supabase.from("wms_receipts").update({ job_id: made.jobId }).eq("id", v.preadvice.receipt_id).is("job_id", null);
        if (r.error) throw new Error(`${made.reference} was created, but its warehouse receipt could not be linked: ${r.error.message}`);
      }
      return made;
    },
    onSettled: () => {
      refreshShipmentData(qc);
      qc.invalidateQueries({ queryKey: ["wms"] });
    },
  });
}
