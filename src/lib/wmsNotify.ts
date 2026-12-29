// Warehouse emails to the customer (migration 0149): one email per stage per
// receipt (received, checked, being prepared for shipping, shipped), in the
// Shipment Comms format: the shipment's template, progress bar, Live Tracking
// button and saved signature, with the warehouse details as the remarks.
// wms_receipts.notified remembers what went out, so a stage is never emailed
// twice; clients.wms_notify = false switches a customer off. Sending never
// blocks the warehouse action.
import { supabase } from "./supabase";
import { SUPPORT_BCC, sendMail } from "./mail";
import { PUBLIC_APP_URL, emailButtonHtml } from "./mailStyle";
import { buildShipmentEmail, shipmentEmailHtml, withSignature, type BuiltEmail } from "./mailTemplates";
import { createMessage, getCompanySettings, getJob } from "./db";
import { formatDate } from "./format";
import type { CompanySettings, Job, JobTracking } from "./types";

export type WmsNoticeStage = "received" | "checked" | "preparing" | "shipped";

interface NoticePackage {
  qty?: number | string | null;
  length_cm?: number | string | null;
  width_cm?: number | string | null;
  height_cm?: number | string | null;
}
export interface NoticeReceipt {
  id: string;
  receipt_no: string;
  client_id: string | null;
  job_id: string | null;
  supplier_id: string | null;
  warehouse_id: string;
  description: string | null;
  package_type: string | null;
  packages: NoticePackage[] | null;
  pieces: number;
  on_hand: number;
  gross_kg: number;
  volume_cbm: number;
  received_at: string;
  notified: Record<string, string> | null;
  condition: string;
  condition_notes: string | null;
  /* added here, not in the view */
  house_no: string | null;
  images: number;
  shipper: string | null;
  warehouse: string | null;
}
interface ClientRow {
  id: string;
  company: string;
  email: string | null;
  wms_notify: boolean | null;
}
export interface WmsNotice {
  to: string;
  job: Job | null;
  receipts: NoticeReceipt[];
  mail: BuiltEmail;
  remarks: string;
}

const HEADLINE: Record<WmsNoticeStage, string> = {
  received: "Goods received",
  checked: "Goods checked",
  preparing: "Goods being prepared for shipping",
  shipped: "Goods left our warehouse",
};
const intro = (stage: WmsNoticeStage, at: string) =>
  ({
    received: `Your goods have been received at our ${at}.`,
    checked: `Your goods have been checked and measured at our ${at}. The figures below are what we measured.`,
    preparing: `Your goods are being prepared for shipping at our ${at}.`,
    shipped: `Your goods have left our ${at}.`,
  })[stage];
const NEXT: Record<WmsNoticeStage, string> = {
  received: "Next: we check and measure the goods. You'll find photos on your portal once they are added.",
  checked: "Next: we let you know when the goods move on from this warehouse. Please tell us if anything looks different from your order.",
  preparing: "Next: we load the goods and let you know once they have left the warehouse.",
  shipped: "Next: follow the shipment with the ExPac Live Tracking button above.",
};
const CONDITION_TEXT: Record<string, string> = {
  good: "Good order",
  damaged: "Damaged",
  wet: "Wet",
  short: "Short delivered",
  over: "Over delivered",
  repacked: "Repacked",
};

const fmt = (v: unknown, dp: number) => (Number(v) || 0).toLocaleString("en-ZA", { maximumFractionDigits: dp });
const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];

/** "2 x 32 × 27 × 19,2 cm; 1 x 33,5 × 33 × 20,5 cm", same sizes together. */
export function sizes(packages: NoticePackage[] | null): string {
  const m = new Map<string, number>();
  for (const p of packages ?? []) {
    if (!Number(p.length_cm) || !Number(p.width_cm) || !Number(p.height_cm)) continue;
    const k = `${fmt(p.length_cm, 1)} × ${fmt(p.width_cm, 1)} × ${fmt(p.height_cm, 1)} cm`;
    m.set(k, (m.get(k) ?? 0) + (Number(p.qty) || 1));
  }
  return [...m].map(([k, n]) => `${n} x ${k}`).join("; ");
}

function receiptBlock(r: NoticeReceipt, detail: string, withShipper: boolean): string {
  const line = (label: string, v: string | null | undefined) => (v ? `${label}: ${v}` : null);
  return [
    line("Warehouse Receipt", r.receipt_no),
    line("House Number", r.house_no),
    withShipper ? line("Shipper", r.shipper) : null,
    line("Description", r.description),
    line("Date Received", formatDate(r.received_at)),
    line("Pieces", `${fmt(r.pieces, 0)}${r.package_type ? ` (${r.package_type})` : ""}`),
    line("Gross Weight", Number(r.gross_kg) ? `${fmt(r.gross_kg, 2)} kg` : null),
    line("Volume", Number(r.volume_cbm) ? `${fmt(r.volume_cbm, 3)} CBM` : null),
    line("Package Sizes", sizes(r.packages)),
    line("Condition", `${CONDITION_TEXT[r.condition] ?? r.condition}${r.condition !== "good" && r.condition_notes ? `, ${r.condition_notes}` : ""}`),
    line("Photos", r.images ? `${r.images} on your portal` : null),
    line("Shipping Details", detail),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Where the portal button goes in the built mail. */
const PORTAL_SLOT = "@@PORTAL@@";

/** One customer's warehouse email for one shipment (or none). */
export function buildWmsEmail(
  stage: WmsNoticeStage,
  receipts: NoticeReceipt[],
  job: Job | null,
  company: string,
  opts: { detail?: Record<string, string>; tracking?: JobTracking; settings?: CompanySettings | null } = {},
): { mail: BuiltEmail; remarks: string } {
  const { detail = {}, tracking, settings } = opts;
  const at = uniq(receipts.map((r) => r.warehouse)).join(" and ") || "warehouse";
  const shippers = uniq(receipts.map((r) => r.shipper));
  const exception = stage === "received" && receipts.some((r) => r.condition !== "good");
  // "Shipment SEA701244" only repeats the shipment number above it.
  const extra = (r: NoticeReceipt) => (job && detail[r.id] === `Shipment ${job.reference}` ? "" : (detail[r.id] ?? ""));
  const remarks = [
    intro(stage, at),
    ...receipts.map((r) => receiptBlock(r, extra(r), !job || shippers.length > 1)),
    exception ? "Some goods arrived with an exception. Please review them and acknowledge it on your portal, under Warehouse, Exceptions." : null,
    job || stage !== "shipped" ? NEXT[stage] : null,
  ]
    .filter(Boolean)
    .join("\n\n");
  const body = `${remarks}\n\n${PORTAL_SLOT}`;
  const headline = `${HEADLINE[stage]}: ${receipts.map((r) => r.receipt_no).join(", ")}`;
  const signature = settings?.mail_signature_html;

  let mail: BuiltEmail;
  if (job) {
    // The shipper of these goods, not the master's ("Multiple Shippers").
    const forGoods = shippers.length ? { ...job, supplier: { ...job.supplier, company: shippers.join(", ") } as Job["supplier"] } : job;
    mail = buildShipmentEmail(forGoods, tracking, body, settings?.shipment_comms, signature);
    mail.subject = `${mail.subject} | ${headline}`;
  } else {
    const text = `${company}\n\n${body}`;
    mail = withSignature({ subject: headline, text, html: shipmentEmailHtml(text, true) }, signature);
  }
  const url = `${PUBLIC_APP_URL}/portal/warehouse?view=overview`;
  return {
    remarks,
    mail: {
      subject: mail.subject,
      text: mail.text.replace(PORTAL_SLOT, () => `View in your portal: ${url}`),
      html: mail.html.replace(PORTAL_SLOT, () => emailButtonHtml(url, "View in your portal", undefined, 172)),
    },
  };
}

/** The emails a stage would send, without sending: one per customer and
 *  shipment. `again` includes receipts already emailed for the stage. */
export async function wmsNotices(stage: WmsNoticeStage, receiptIds: string[], detail: Record<string, string> = {}, again = false): Promise<WmsNotice[]> {
  const ids = [...new Set(receiptIds)].filter(Boolean);
  if (ids.length === 0) return [];
  const { data: recs } = await supabase
    .from("wms_receipts_v")
    .select(
      "id, receipt_no, client_id, job_id, supplier_id, warehouse_id, description, package_type, packages, pieces, on_hand, gross_kg, volume_cbm, received_at, notified, condition, condition_notes",
    )
    .in("id", ids);
  let rows = ((recs ?? []) as NoticeReceipt[]).filter((r) => r.client_id && (again || !(r.notified ?? {})[stage]));
  // "Shipped" = nothing of the receipt left in store.
  if (stage === "shipped") rows = rows.filter((r) => Number(r.on_hand) <= 0);
  if (rows.length === 0) return [];

  const jobIds = uniq(rows.map((r) => r.job_id));
  const [extraR, whR, supR, clientR, trackR, settings, jobs] = await Promise.all([
    supabase.from("wms_receipts").select("id, house:job_houses(house_no), images:wms_receipt_images(count)").in("id", rows.map((r) => r.id)),
    supabase.from("wms_warehouses").select("id, name").in("id", uniq(rows.map((r) => r.warehouse_id))),
    supabase.from("suppliers").select("id, company").in("id", uniq(rows.map((r) => r.supplier_id))),
    supabase.from("clients").select("id, company, email, wms_notify").in("id", uniq(rows.map((r) => r.client_id))),
    supabase.from("job_tracking").select("*").in("job_id", jobIds),
    getCompanySettings().catch(() => null),
    Promise.all(jobIds.map((id) => getJob(id))),
  ]);
  const extras = new Map(
    ((extraR.data ?? []) as unknown as { id: string; house: { house_no: string } | null; images: { count: number }[] }[]).map((x) => [x.id, x]),
  );
  const names = (r: { data: unknown }, key: "name" | "company") =>
    new Map(((r.data ?? []) as Record<string, string>[]).map((x) => [x.id, x[key]]));
  const warehouses = names(whR, "name");
  const suppliers = names(supR, "company");
  rows = rows.map((r) => ({
    ...r,
    house_no: extras.get(r.id)?.house?.house_no ?? null,
    images: extras.get(r.id)?.images[0]?.count ?? 0,
    shipper: (r.supplier_id && suppliers.get(r.supplier_id)) || null,
    warehouse: warehouses.get(r.warehouse_id) ?? null,
  }));

  const out: WmsNotice[] = [];
  for (const c of (clientR.data ?? []) as ClientRow[]) {
    if (c.wms_notify === false || !c.email) continue;
    const mine = rows.filter((r) => r.client_id === c.id);
    for (const jobId of new Set(mine.map((r) => r.job_id))) {
      const receipts = mine.filter((r) => r.job_id === jobId);
      const job = jobs.find((j) => j?.id === jobId) ?? null;
      const tracking = ((trackR.data ?? []) as JobTracking[]).find((t) => t.job_id === jobId);
      out.push({ to: c.email, job, receipts, ...buildWmsEmail(stage, receipts, job, c.company, { detail, tracking, settings }) });
    }
  }
  return out;
}

/**
 * Email the customer(s) of these receipts about a stage, once per receipt.
 * `detail` adds a line per receipt (consolidation / shipment number). A mail
 * about a shipment is kept in its message thread, like Shipment Comms.
 * Returns how many emails went out; never throws.
 */
export async function notifyWms(stage: WmsNoticeStage, receiptIds: string[], detail: Record<string, string> = {}): Promise<number> {
  try {
    const notices = await wmsNotices(stage, receiptIds, detail);
    if (notices.length === 0) return 0;
    const settings = await getCompanySettings().catch(() => null);
    let sent = 0;
    for (const { to, job, receipts, mail, remarks } of notices) {
      let id: string;
      try {
        ({ id } = await sendMail({
          jobId: job?.id,
          to: [to],
          bcc: SUPPORT_BCC,
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
          fromName: settings?.mail_sender_name || undefined,
          replyTo: settings?.mail_reply_to || undefined,
        }));
      } catch {
        continue; // not marked, so the stage can still be emailed
      }
      sent++;
      const at = new Date().toISOString();
      for (const r of receipts) {
        await supabase.from("wms_receipts").update({ notified: { ...(r.notified ?? {}), [stage]: at } }).eq("id", r.id);
      }
      if (job)
        await createMessage({
          job_id: job.id,
          kind: "email",
          direction: "out",
          to_emails: [to],
          cc_emails: [],
          subject: mail.subject,
          body: mail.text,
          remarks,
          status: "sent",
          provider_id: id,
          sent_at: at,
        }).catch(() => undefined);
    }
    return sent;
  } catch {
    return 0;
  }
}
