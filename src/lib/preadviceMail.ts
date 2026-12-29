// Emails to the customer about a pre-advice (goods they said are coming, not
// in the warehouse yet): the Shipment Comms format with the pre-advice's
// details, a portal button and the saved signature. Kept in
// wms_preadvice_messages (0338); until that is run emails still go out, they
// just aren't listed.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getCompanySettings } from "./db";
import { formatDate } from "./format";
import { sendMail, SUPPORT_BCC } from "./mail";
import { resolveMergeFields } from "./mailMerge";
import { PUBLIC_APP_URL, emailButtonHtml } from "./mailStyle";
import { shipmentEmailHtml, withSignature, type BuiltEmail } from "./mailTemplates";
import { resolveShipmentAttachments, type ShipmentAttachmentPick } from "./shipmentAttachments";
import { supabase } from "./supabase";
import type { Client, MessageStatus } from "./types";
import { PREADVICE_STATUS, packageTotals, qty, type WmsPreadvice } from "./wms";
import { sizes } from "./wmsNotify";

export type PreadviceTemplate = "update" | "reply";
type Customer = Pick<Client, "company" | "contact" | "email">;

export interface PreadviceMessage {
  id: string;
  preadvice_id: string;
  kind: "email" | "note";
  to_emails: string[];
  cc_emails: string[];
  subject: string | null;
  body: string;
  remarks: string | null;
  status: MessageStatus;
  provider_id: string | null;
  error: string | null;
  created_at: string;
}

const PORTAL_SLOT = "@@PORTAL@@";

export const preadviceStatusText = (p: WmsPreadvice) =>
  p.status === "expected" ? "Awaiting goods at our warehouse" : PREADVICE_STATUS[p.status].label;

/** "update" = the pre-advice's details above the message, "reply" = the message alone. */
export function buildPreadviceEmail(
  p: WmsPreadvice,
  customer: Customer | undefined,
  remarks: string,
  template: PreadviceTemplate,
  signatureHtml?: string | null,
  /** Its shipment's number once there is one, else the pre-allocated one shows. */
  shipmentRef?: string | null,
): BuiltEmail {
  const company = customer?.company || "Customer";
  const message = resolveMergeFields(remarks.trim(), {
    name: customer?.contact || company,
    company,
    customerName: company,
    supplierName: p.supplier ?? "",
  });
  const t = packageTotals(p.packages);
  const line = (label: string, v: string | null | undefined) => (v ? `${label}: ${v}` : null);
  const details = [
    line("Pre-advice Status", preadviceStatusText(p)),
    line("Pre-advice Number", p.preadvice_no),
    shipmentRef ? line("Shipment Number", shipmentRef) : line("Pre-allocated Shipment Number", p.shipment_no),
    line("Supplier Name", p.supplier),
    line("Expected Arrival", p.eta ? formatDate(p.eta) : "To be confirmed"),
    line("Delivered By", p.carrier),
    line("Waybill / Tracking", p.inbound_ref),
    line("Description", p.description),
    line("Packages", t.pieces ? `${t.pieces}` : null),
    line("Gross Weight", t.kg ? `${qty(t.kg)} kg` : null),
    line("Volume", t.cbm ? `${qty(t.cbm)} CBM` : null),
    line("Package Sizes", sizes(p.packages)),
  ]
    .filter(Boolean)
    .join("\n");
  const full = template === "update";
  const text = [full ? `${company}\n\n${details}` : null, message || null, PORTAL_SLOT].filter(Boolean).join("\n\n");
  const mail = withSignature(
    {
      subject: `${full ? "Update for" : "Re:"} Pre-advice${full ? ":" : ""} ${p.preadvice_no}`,
      text,
      html: shipmentEmailHtml(text, full),
    },
    signatureHtml,
  );
  const url = `${PUBLIC_APP_URL}/portal/warehouse?view=preadvice`;
  return {
    subject: mail.subject,
    text: mail.text.replace(PORTAL_SLOT, () => `View in your portal: ${url}`),
    html: mail.html.replace(PORTAL_SLOT, () => emailButtonHtml(url, "View in your portal", undefined, 172)),
  };
}

const KEY = (id: string) => ["wms", "preadvice-messages", id];

export const usePreadviceMessages = (id: string) =>
  useQuery({
    queryKey: KEY(id),
    queryFn: async (): Promise<PreadviceMessage[]> => {
      const { data, error } = await supabase
        .from("wms_preadvice_messages")
        .select("*")
        .eq("preadvice_id", id)
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return (data ?? []) as PreadviceMessage[];
    },
    retry: false,
  });

async function log(row: Partial<PreadviceMessage>) {
  const { error } = await supabase.from("wms_preadvice_messages").insert(row);
  if (error) throw new Error(error.message);
}

export function useAddPreadviceNote(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: string) => log({ preadvice_id: id, kind: "note", body, status: "sent" }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY(id) }),
  });
}

/** Resolves to whether the sent email was also kept in the history. */
export function useSendPreadviceMail(p: WmsPreadvice, customer: Customer | undefined, shipmentRef?: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      remarks: string;
      to: string[];
      cc: string[];
      template: PreadviceTemplate;
      picks: ShipmentAttachmentPick[];
    }): Promise<boolean> => {
      const settings = await getCompanySettings().catch(() => null);
      const mail = buildPreadviceEmail(p, customer, v.remarks, v.template, settings?.mail_signature_html, shipmentRef);
      const row: Partial<PreadviceMessage> = {
        preadvice_id: p.id,
        kind: "email",
        to_emails: v.to,
        cc_emails: v.cc,
        subject: mail.subject,
        body: v.picks.length ? `${mail.text}\n\n[Attached: ${v.picks.map((x) => x.label).join(", ")}]` : mail.text,
        remarks: v.remarks,
      };
      let id: string;
      try {
        ({ id } = await sendMail({
          to: v.to,
          cc: v.cc,
          bcc: SUPPORT_BCC,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          attachments: v.picks.length ? await resolveShipmentAttachments(v.picks) : undefined,
          fromName: settings?.mail_sender_name || undefined,
          replyTo: settings?.mail_reply_to || undefined,
        }));
      } catch (e) {
        await log({ ...row, status: "failed", error: e instanceof Error ? e.message : String(e) }).catch(() => undefined);
        throw e;
      }
      return log({ ...row, status: "sent", provider_id: id }).then(
        () => true,
        () => false,
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY(p.id) }),
  });
}
