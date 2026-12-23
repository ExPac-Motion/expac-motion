import { transshipPorts, type SailingLeg } from "./legs";
import { formatDate } from "./format";
import { LOCODES } from "./locodes";
import { resolveMergeFields, type MergeContext } from "./mailMerge";
import {
  EMAIL_FONT_SIZE,
  EMAIL_FONT_STACK,
  emailButtonHtml,
  emailProgressHtml,
  emailProgressText,
  PROGRESS_STEPS,
  PUBLIC_APP_URL,
  signatureBannerWidth,
} from "./mailStyle";
import type {
  Job,
  JobTracking,
  Quote,
  QuoteMode,
  ShipmentCommsConfig,
  ShipmentCommsTemplate,
  ShipmentModeKey,
} from "./types";
import { STATUS_LABEL } from "./types";
import { statusLabel } from "./steps";

const RULE = "________________________________________";

/** Country for the leading UN/LOCODE in an Origin/Destination string. */
export function locodeCountry(place: string | null | undefined): string {
  const s = (place ?? "").trim().toUpperCase();
  const m = s.match(/^([A-Z]{2}[A-Z0-9]{3})\b/);
  const code = m ? m[1] : s.slice(0, 5);
  return LOCODES.find((l) => l.code === code)?.country ?? "";
}

/** "Sea Freight (FCL)" -> "Sea Freight". */
function modeLabel(mode: string): string {
  return mode.replace(/\s*\(.*\)\s*$/, "").trim();
}

/** formatDate, but blank (not "—") when there's no date, matches the template. */
function d(iso: string | null | undefined): string {
  return iso ? formatDate(iso) : "";
}

export interface BuiltEmail {
  subject: string;
  text: string;
  html: string;
}

/* ------------------------------------------------------------------ */
/*  Per-mode shipment-notification templates                          */
/* ------------------------------------------------------------------ */

/** Which of the four configurable groups a job's mode belongs to. */
export function shipmentModeKey(mode: QuoteMode): ShipmentModeKey {
  if (mode.startsWith("Sea")) return "sea";
  if (mode.startsWith("Air")) return "air";
  if (mode.startsWith("Courier")) return "courier";
  return "road";
}

export const SHIPMENT_MODE_LABEL: Record<ShipmentModeKey, string> = {
  air: "Air Freight",
  sea: "Sea Freight",
  courier: "Courier Express",
  road: "Road Freight",
};

/** Order the Shipment Comms tab lists the modes in. */
export const SHIPMENT_MODE_KEYS: ShipmentModeKey[] = [
  "air",
  "sea",
  "courier",
  "road",
];

const SEA_BODY = `{{ customer.name }}

Update for Shipment: {{ shipment.number }}
Supplier Name: {{ supplier.name }}
Purchase Order Number: {{ shipment.po }}
Shipped From: {{ shipment.shipped_from }}
${RULE}

Shipping Mode: {{ shipment.mode }}
Shipment Number: {{ shipment.number }}
Shipping Line: {{ shipment.shipping_line }}
Vessel Name: {{ shipment.vessel }}
Container Number: {{ shipment.container }}
Port of Load: {{ shipment.origin }}
Port of Discharge: {{ shipment.destination }}
Departure from Port of Load: {{ shipment.etd }}
Arrival at Port of Discharge: {{ shipment.eta }}
Provisional Delivery Date: {{ shipment.delivery_date }}
Shipment Status: {{ shipment.status }}
${RULE}

Remarks: {{ remarks }}

Thank you,
Support at EXPAC (ZAJNB)
${RULE}`;

const SHORT_BODY = `{{ customer.name }}

Notification for Shipment: {{ shipment.number }}
Supplier Name: {{ supplier.name }}
Purchase Order Number: {{ shipment.po }}
Shipped From: {{ shipment.shipped_from }}
${RULE}

Shipping Mode: {{ shipment.mode }}
Shipment Number: {{ shipment.number }}
Port of Load: {{ shipment.origin }}
Port of Discharge: {{ shipment.destination }}
Departure from Port of Load: {{ shipment.etd }}
Arrival at Port of Discharge: {{ shipment.eta }}
Provisional Delivery Date: {{ shipment.delivery_date }}
Shipment Status: {{ shipment.status }}
${RULE}

Remarks: {{ remarks }}

Thank you,
Support at EXPAC (ZAJNB)
${RULE}`;

/** Built-in templates, reproduce the previous hard-coded email exactly.
 *  Sea gets the fuller block; Air / Courier / Road use the shorter one. */
export const DEFAULT_SHIPMENT_COMMS: Record<
  ShipmentModeKey,
  ShipmentCommsTemplate
> = {
  sea: { subject: "Update for Shipment: {{ shipment.number }}", body: SEA_BODY },
  air: {
    subject: "Notification for Shipment: {{ shipment.number }}",
    body: SHORT_BODY,
  },
  courier: {
    subject: "Notification for Shipment: {{ shipment.number }}",
    body: SHORT_BODY,
  },
  road: {
    subject: "Notification for Shipment: {{ shipment.number }}",
    body: SHORT_BODY,
  },
};

/** The effective template for a mode: stored overrides on top of a set of
 *  built-in defaults (DEFAULT_SHIPMENT_COMMS or DEFAULT_SHIPMENT_REPLIES). */
function resolveTemplate(
  key: ShipmentModeKey,
  config: ShipmentCommsConfig | null | undefined,
  defaults: Record<ShipmentModeKey, ShipmentCommsTemplate>,
): ShipmentCommsTemplate {
  const base = defaults[key];
  const over = config?.[key];
  return {
    subject: over?.subject?.trim() ? over.subject : base.subject,
    body: over?.body?.trim() ? over.body : base.body,
  };
}

export function shipmentCommsTemplate(
  key: ShipmentModeKey,
  config?: ShipmentCommsConfig | null,
): ShipmentCommsTemplate {
  return resolveTemplate(key, config, DEFAULT_SHIPMENT_COMMS);
}

export function shipmentReplyTemplate(
  key: ShipmentModeKey,
  config?: ShipmentCommsConfig | null,
): ShipmentCommsTemplate {
  return resolveTemplate(key, config, DEFAULT_SHIPMENT_REPLIES);
}

/** A quick chat-style reply within an existing thread, no shipment-data
 *  block, just the operator's message and the signature. Same per-mode
 *  override shape as Shipment Comms (Settings → Shipment Replies), but the
 *  built-in defaults are identical across modes since there's no
 *  mode-specific data to show. */
const REPLY_BODY = `{{ remarks }}

Kind Regards

Oliver | Support | ExPac Forwarding
Air and Ocean Freight Clearing & Forwarding, Great Voyages Starts Here”

T: +27 (0) 11 568 8281 | WA: +27 (0) 82 682 3332 | F: +27 (0) 86 482 2371 | E: support@expac.co.za | Office: admin@expac.co.za | Portal: www.expac.co.za | Postal Address: PostNet Suite 84, Private Bag X1015, Lyttelton, 0140

Our team operates flexibly across multiple time zones, allowing us to provide responsive support and seamless collaboration
no matter where you are located. This means faster turnarounds, greater availability, and a workflow that adapts to your schedule.`;

const REPLY_TEMPLATE: ShipmentCommsTemplate = {
  subject: "Re: Shipment {{ shipment.number }}",
  body: REPLY_BODY,
};

export const DEFAULT_SHIPMENT_REPLIES: Record<
  ShipmentModeKey,
  ShipmentCommsTemplate
> = {
  sea: REPLY_TEMPLATE,
  air: REPLY_TEMPLATE,
  courier: REPLY_TEMPLATE,
  road: REPLY_TEMPLATE,
};

const BERTH_TOKEN = "{{ shipment.etb }}";
const BERTH_LABEL = "Estimated Transnet Berth Date:";

/** The Transnet berth date (0332), "" when there is none or it isn't sea. */
function berthDate(job: { mode?: string | null; etb?: string | null }): string {
  return job.etb && job.mode?.startsWith("Sea") ? d(job.etb) : "";
}

/** Put the berth line right under the arrival (ETA) line, also in templates
 *  saved in Settings before it existed. Without a berth date the line is
 *  left out, so customers never see an empty one. */
function withBerthLine(body: string, has: boolean): string {
  const lines = body.split("\n");
  if (!has) return lines.filter((l) => !l.includes(BERTH_TOKEN)).join("\n");
  if (body.includes(BERTH_TOKEN)) return body;
  const at = lines.findIndex((l) => l.includes("{{ shipment.eta }}"));
  if (at === -1) return body;
  lines.splice(at + 1, 0, `${BERTH_LABEL} ${BERTH_TOKEN}`);
  return lines.join("\n");
}

/** Merge-code values for a shipment-notification email. */
export function shipmentMergeContext(job: Job, legs?: SailingLeg[] | null): MergeContext {
  // Transshipment (0239): name the change of vessel on the Vessel line.
  const ts = legs && legs.length > 1 ? ` (transshipment via ${transshipPorts(legs).join(", ")})` : "";
  return {
    // {{ contact.name }}, the customer's contact person, else the company.
    name: job.client?.contact || job.client?.company || "Customer",
    customerName: job.client?.company || "Customer",
    company: job.client?.company ?? "",
    supplierName: job.supplier?.company ?? "",
    poNumber: job.po_no ?? "",
    customerReference: job.po_no ?? "",
    shipmentNumber: job.reference,
    quoteReference: job.reference,
    shippedFrom: locodeCountry(job.origin),
    mode: modeLabel(job.mode),
    origin: job.origin ?? "",
    destination: job.destination ?? "",
    shippingLine: job.shipping_line ?? "",
    vesselName: job.vessel_name ? job.vessel_name + ts : "",
    containerNo: job.container_no ?? "",
    carrierName: job.carrier_name ?? "",
    awb: job.awb_mbl ?? "",
    etd: d(job.etd),
    eta: d(job.eta),
    etb: berthDate(job),
    deliveryDate: d(job.provisional_delivery_date),
    shipmentStatus: statusLabel(job.shipment_status, job.mode),
  };
}

/** Resolve a template against a job + the operator's remarks. */
export function renderShipmentEmail(
  job: Job,
  tpl: ShipmentCommsTemplate,
  remarks: string,
  legs?: SailingLeg[] | null,
): { subject: string; text: string } {
  const ctx = shipmentMergeContext(job, legs);
  // Resolve codes the operator typed into their message first, then feed the
  // result in as {{ remarks }} so it isn't double-processed.
  const resolvedRemarks = resolveMergeFields((remarks ?? "").trim(), ctx);
  return {
    subject: resolveMergeFields(tpl.subject, ctx).trim(),
    text: resolveMergeFields(withBerthLine(tpl.body, !!ctx.etb), { ...ctx, remarks: resolvedRemarks }),
  };
}

const RULE_LINE = /^_+$/;
/** A "Label: value" line, the label (with its colon) is what gets bolded.
 *  Only a label-like prefix counts: starts with a letter, ≤41 chars, no
 *  commas / sentence punctuation, and the colon ends the line or is followed
 *  by a space. Otherwise free-text remarks got bolded up to any colon in
 *  them, e.g. a ":)" smiley, a time like 10:30, or a URL. */
const LABEL_LINE = /^(\s*[A-Za-z][A-Za-z0-9 /&()'#.-]{0,40}:)(\s.*|)$/;
/** Sign-off lines that mark the end of the shipment-data block, the
 *  signature after this (incl. its own "T: / E: / Postal Address:" lines)
 *  is never bolded by the general Label: rule, even though those also
 *  look like "Label: value" (they get their own styling below instead). */
const SIGNOFF_LINE = /^(thank you|kind regards)\b/i;
/** The signature's own contact labels, bold + brand green, wherever the
 *  signature is used (Shipment Comms and Quotation Comms, and both their
 *  Replies variants, all share this one line). Captures the value after
 *  the label too (kept as plain text, never a link -- see
 *  linkifySignature below). Matched only at the start of a line or right
 *  after the "| " separator the signature uses, e.g.
 *  "T: ... | WA: ... | F: ... | E: ... | Office: ... | Portal: ... |
 *  Postal Address: ...". The value is captured non-greedily with its
 *  trailing whitespace split off, so a trailing space before the next
 *  "| " stays outside the value. */
const SIG_LINE =
  /(^|\| )(T|WA|F|E|Office|Portal|Postal Address):(\s*)([^|\n]+?)(\s*)(?=\||\n|$)/gm;
const SIG_LABEL_COLOR = "rgb(140, 188, 67)";
const SIG_VALUE_STYLE = "color:#2e2e2e;text-decoration:none;cursor:text";
const SIG_LINK_STYLE = "color:#2e2e2e;text-decoration:none";
/** A signature line starting with one of the contact labels. */
const SIG_START = /^\s*(\| )?(T|WA|F|E|Office|Portal|Postal Address):/;

/** The signature's closing paragraph, laid out as two lines (break after
 *  "collaboration") however the template in Settings happens to wrap it. */
const CLOSING_PARAGRAPH = /Our team operates flexibly[\s\S]*?adapts to your schedule\./;
const CLOSING_TEXT =
  "Our team operates flexibly across multiple time zones, allowing us to provide responsive support and seamless collaboration\n" +
  "no matter where you are located. This means faster turnarounds, greater availability, and a workflow that adapts to your schedule.";

/** Lay the signature's contact lines out as exactly two lines, however
 *  the template in Settings happens to break them:
 *    T: | WA: | F: | E:
 *    Office: | Portal: | Postal Address:
 *  (joined with " | ", then split once before Office:). Also normalises
 *  the closing paragraph (CLOSING_TEXT). */
function joinSignatureLines(text: string): string {
  text = text.replace(CLOSING_PARAGRAPH, CLOSING_TEXT);
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const prev = out[out.length - 1];
    if (prev !== undefined && SIG_START.test(line) && SIG_START.test(prev)) {
      const next = line.trim().replace(/^\| /, "");
      out[out.length - 1] = `${prev.replace(/\s*\|?\s*$/, "")} | ${next}`;
    } else {
      out.push(line);
    }
  }
  return out
    .map((l) => (SIG_START.test(l) ? l.replace(/\s*\|\s*(?=Office:)/, "\n") : l))
    .join("\n");
}

/** Bolds the T:/WA:/F:/E:/Office:/Portal:/Postal Address: labels (brand
 *  green); every value renders as plain dark text. */
function linkifySignature(html: string): string {
  return html.replace(
    SIG_LINE,
    (
      _m,
      prefix: string,
      label: string,
      ws: string,
      value: string,
      trailingWs: string,
    ) => {
      // Mail apps auto-link phones/emails/addresses and paint them blue.
      // Phones + postal address: an href-less <a> (not a link) is enough
      // to stop the detection. Emails + web address: Outlook desktop
      // auto-links those even inside one, so they get a real link styled
      // dark with no underline -- explicit hex on the <a> and an inner
      // <span> (Outlook ignores "inherit" and can override the <a> colour).
      const href =
        label === "E" || label === "Office"
          ? `mailto:${value}`
          : label === "Portal"
            ? `https://${value.replace(/^https?:\/\//, "")}`
            : null;
      const valueHtml = href
        ? `<a href="${href}" style="${SIG_LINK_STYLE}"><span style="${SIG_LINK_STYLE}">${value}</span></a>`
        : `<a style="${SIG_VALUE_STYLE}">${value}</a>`;
      return `${prefix}<b style="color:${SIG_LABEL_COLOR}">${label}:</b>${ws}${valueHtml}${trailingWs}`;
    },
  );
}

/** The line the Live Tracking button is anchored under, matches whether
 *  the label has since been HTML-bolded or not. */
const TRACKING_ANCHOR_LABEL = "Provisional Delivery Date:";

/** Job and Quote share the same reference/shipment number, a quote not
 *  yet accepted just won't have tracking data yet on the other end. */
function trackingUrl(entity: { reference: string; track_key?: string }): string {
  // The private key (0186) is what lets the customer see their company,
  // shipper and PO there; a typed / guessed number shows the status only.
  const key = entity.track_key ? `&k=${encodeURIComponent(entity.track_key)}` : "";
  return `${PUBLIC_APP_URL}/track?ref=${encodeURIComponent(entity.reference)}${key}`;
}

/** Insert `line` right after the line containing `label`, with exactly one
 *  blank line on each side so it doesn't sit flush against the surrounding
 *  text, any blank line the template already had right after that label is
 *  absorbed first, so the gap below doesn't end up doubled against the one
 *  above. Appends at the end (same spacing) if the label isn't present,
 *  e.g. a Settings-customized template that dropped the Provisional
 *  Delivery Date field. */
function insertAfterLabelLine(text: string, label: string, line: string): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.includes(label));
  if (i === -1) return `${text}\n\n${line}`;
  const before = lines.slice(0, i + 1);
  const after = lines.slice(i + 1);
  while (after.length && after[0].trim() === "") after.shift();
  return [...before, "", line, "", ...after].join("\n");
}

/** The saved email signature (Settings → Email, the one Inbox uses)
 *  replaces a template's own typed sign-off: everything from its last
 *  "Kind Regards" / "Thank you" line down is dropped. Done on the template
 *  before merging, so the operator's remarks are never cut. */
function withoutTypedSignature(
  tpl: ShipmentCommsTemplate,
  signatureHtml?: string | null,
): ShipmentCommsTemplate {
  if (!signatureHtml?.trim()) return tpl;
  const lines = tpl.body.split("\n");
  let cut = -1;
  lines.forEach((l, i) => {
    if (SIGNOFF_LINE.test(l.trim())) cut = i;
  });
  if (cut === -1) return tpl;
  return { ...tpl, body: lines.slice(0, cut).join("\n").trimEnd() };
}

/** Plain-text counterpart of the HTML signature, for the text part of the
 *  email and the Comms preview. */
export function signatureText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(tr|p|div|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map((l) => l.trim())
    .filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""))
    .join("\n")
    .trim();
}

/** Append the saved signature to a built email (both parts). */
export function withSignature(mail: BuiltEmail, signatureHtml?: string | null): BuiltEmail {
  const sig = signatureHtml?.trim();
  if (!sig) return mail;
  return {
    subject: mail.subject,
    text: `${mail.text.trimEnd()}\n\n${signatureText(sig)}`,
    html: mail.html.replace(/<\/div>\s*$/, `<br>${sig}\n</div>`),
  };
}

/** Wrap the plain-text body in the branded HTML shell. `boldHeadings` (the
 *  shipment status-update body, not the free-text reply) also bolds the
 *  first line, the customer's name, upper-cased, and the label on every
 *  "Label: value" line up to the sign-off (Shipment Status, Supplier Name,
 *  etc). The signature's own T:/WA:/F:/E:/Postal Address: labels get bold
 *  + brand-green styling either way. Pass `entity` (a Job or a Quote, both
 *  have `reference`) to insert the ExPac Motion Live Tracking button under
 *  Provisional Delivery Date (or, if that line isn't present, e.g. the
 *  Reply template, at the end). */
export function shipmentEmailHtml(
  text: string,
  boldHeadings = false,
  entity?: { reference: string; track_key?: string },
  progress?: number,
  progressWidth?: number,
): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const joined = joinSignatureLines(text);
  const formatted = boldHeadings ? formatShipmentBody(joined, esc) : esc(joined);
  let body = linkifySignature(formatted);
  if (entity) {
    body = insertAfterLabelLine(
      body,
      TRACKING_ANCHOR_LABEL,
      // As wide as the "Provisional Delivery Date:" label above it.
      emailButtonHtml(trackingUrl(entity), "ExPac Live Tracking", undefined, 172),
    );
  }
  // Plain text in the house font, no logo image (it rendered as a broken
  // attachment in Outlook); branding lives in the signature.
  const pre = (t: string) =>
    `<pre style="font-family:${EMAIL_FONT_STACK};font-size:${EMAIL_FONT_SIZE};white-space:pre-wrap;margin:0">${t}</pre>`;
  // The progress bar goes just above the "Shipment Status:" line (in the
  // team's template that's right under the customer's name), else under
  // the first line; between two <pre> blocks, a table can't sit in one.
  const split = entity && progress != null ? splitForProgress(body) : null;
  const inner =
    split && entity && progress != null
      ? `${previewText(split[0])}${pre(split[0])}\n  ${emailProgressHtml(progress, trackingUrl(entity), progressWidth)}\n  ${pre(split[1])}`
      : pre(body);
  return `<div style="font-family:${EMAIL_FONT_STACK};font-size:${EMAIL_FONT_SIZE};color:#2e2e2e;line-height:1.55;max-width:640px">
  ${inner}
</div>`;
}

/**
 * The inbox preview line (preheader): hidden in the opened mail, shown in
 * the message list. Without it Outlook previews the first text it finds,
 * which runs on into the progress bar's ✓. It's the text above the bar
 * (the customer's name, already escaped html), then invisible spacing so
 * nothing after it is pulled into the preview.
 */
function previewText(aboveHtml: string): string {
  const text = aboveHtml.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return (
    `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">` +
    `${text}${"&#847;&zwnj;&nbsp;".repeat(90)}</div>`
  );
}

/** Where the progress bar goes: [the text above it, the text below it],
 *  split just above the "Shipment Status:" line (tags ignored, so it works
 *  on the formatted html too), else under the first non-blank line; blank
 *  lines at the cut are dropped so the bar sits snug. null: nowhere. */
function splitForProgress(text: string): [string, string] | null {
  const lines = text.split("\n");
  let at = lines.findIndex((l) => /^\s*Shipment Status\s*:/i.test(l.replace(/<[^>]+>/g, "")));
  if (at <= 0) {
    const first = lines.findIndex((l) => l.trim() !== "");
    if (first === -1 || first === lines.length - 1) return null;
    at = first + 1;
  }
  const above = lines.slice(0, at).join("\n").replace(/\n+$/, "");
  const below = lines.slice(at).join("\n").replace(/^\n+/, "");
  return [above, below];
}

/**
 * Where a shipment is on the six customer milestones (PROGRESS_STEPS),
 * from its Shipment Status. Arrived / customs / on-delivery are still In
 * Transit to the customer; Delivered ticks all six.
 */
export function progressStep(status: string | null | undefined): number {
  const s = (status ?? "").trim().toLowerCase();
  if (s === "delivered") return PROGRESS_STEPS.length;
  if (["in transit", "clearance started", "arrived", "vessel berthed", "vessel working", "vessel complete", "unloaded", "customs", "detained", "released", "on-delivery", "on delivery"].includes(s))
    return 4;
  if (s === "loaded" || s === "departed") return 3;
  if (s === "collected" || s === "received") return 2;
  if (s === "booked" || s === "vessel booked" || s === "flight booked") return 1;
  return 0;
}

function formatShipmentBody(text: string, esc: (s: string) => string): string {
  let sawFirstLine = false;
  let pastSignoff = false;
  return text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!sawFirstLine) {
        if (trimmed === "") return line;
        sawFirstLine = true;
        return `<b>${esc(line.toUpperCase())}</b>`;
      }
      if (SIGNOFF_LINE.test(trimmed)) pastSignoff = true;
      if (pastSignoff) return esc(line);
      if (trimmed === "" || RULE_LINE.test(trimmed)) return esc(line);
      const m = line.match(LABEL_LINE);
      return m ? `<b>${esc(m[1])}</b>${esc(m[2])}` : esc(line);
    })
    .join("\n");
}

/**
 * Assemble the customer update email for a shipment, using the team's
 * per-mode template (Settings → Shipment Comms) or the built-in default.
 * `remarks` is the operator's free-text message.
 */
export function buildShipmentEmail(
  job: Job,
  tracking: JobTracking | undefined,
  remarks: string,
  config?: ShipmentCommsConfig | null,
  signatureHtml?: string | null,
): BuiltEmail {
  const tpl = withoutTypedSignature(
    shipmentCommsTemplate(shipmentModeKey(job.mode), config),
    signatureHtml,
  );
  const legs = tracking?.legs?.length ? tracking.legs : job.manual_legs;
  const { subject, text } = renderShipmentEmail(job, tpl, remarks, legs);
  // Plain-text counterpart of the button shipmentEmailHtml inlines into the
  // html version, same spot, under Provisional Delivery Date.
  const textWithLink = insertAfterLabelLine(
    text,
    TRACKING_ANCHOR_LABEL,
    `Live Tracking: ${trackingUrl(job)}`,
  );
  // The milestone progress bar above "Shipment Status:" (html), and a
  // one-line twin in the same place in the text part.
  const step = progressStep(job.shipment_status);
  const cut = splitForProgress(textWithLink);
  const textWithProgress = cut ? `${cut[0]}\n\n${emailProgressText(step)}\n\n${cut[1]}` : textWithLink;
  return withSignature(
    {
      subject,
      text: textWithProgress,
      html: shipmentEmailHtml(text, true, job, step, signatureBannerWidth(signatureHtml)),
    },
    signatureHtml,
  );
}

/**
 * A supplier mail (0290) in the exact Shipment Comms format: the same
 * layout, bolded labels, milestone bar, Live Tracking button and the saved
 * email signature. Suppliers never see the customer's name or PO, and the
 * tracking links leave out the private key (status only). Transporters
 * don't get the shipping line / vessel / container lines.
 */
/** The service a supplier is on the shipment for ("Assigned As: Transporter"). */
const ASSIGNED_AS: Record<string, string> = {
  agent: "Forwarding Agent",
  transporter: "Transporter",
  clearing_agent: "Clearing Agent",
  destination_agent: "Destination Agent",
};

export function buildSupplierCommsEmail(
  job: Pick<
    Job,
    | "reference"
    | "mode"
    | "origin"
    | "destination"
    | "etd"
    | "eta"
    | "etb"
    | "provisional_delivery_date"
    | "shipment_status"
    | "shipping_line"
    | "vessel_name"
    | "container_no"
    | "supplier"
  >,
  opts: {
    company: string;
    partnerKind: string;
    message: string;
    subject: string;
    /** Every service this supplier has on the shipment (one email covers
     *  them all); defaults to partnerKind. */
    roles?: string[];
  },
  signatureHtml?: string | null,
): BuiltEmail {
  const roles = opts.roles?.length ? opts.roles : [opts.partnerKind];
  const assigned = roles.map((r) => ASSIGNED_AS[r]).filter(Boolean);
  // Transporter-only suppliers don't get the shipping line / vessel / container.
  const transporter = roles.every((r) => r === "transporter");
  const lines = [
    ...(opts.company ? [`${opts.company},`, ""] : []),
    "Good day,",
    "",
    opts.message.trim(),
    "",
    `Update for Shipment: ${job.reference}`,
    ...(assigned.length ? [`Assigned As: ${assigned.join(", ")}`] : []),
    `Supplier Name: ${job.supplier?.company ?? ""}`,
    `Shipped From: ${locodeCountry(job.origin)}`,
    RULE,
    "",
    `Shipping Mode: ${modeLabel(job.mode ?? "")}`,
    `Shipment Number: ${job.reference}`,
    ...(transporter
      ? []
      : [
          `Shipping Line: ${job.shipping_line ?? ""}`,
          `Vessel Name: ${job.vessel_name ?? ""}`,
          `Container Number: ${job.container_no ?? ""}`,
        ]),
    `Port of Load: ${job.origin ?? ""}`,
    `Port of Discharge: ${job.destination ?? ""}`,
    `Departure from Port of Load: ${d(job.etd)}`,
    `Arrival at Port of Discharge: ${d(job.eta)}`,
    ...(berthDate(job) ? [`${BERTH_LABEL} ${berthDate(job)}`] : []),
    `Provisional Delivery Date: ${d(job.provisional_delivery_date)}`,
    `Shipment Status: ${statusLabel(job.shipment_status, job.mode) || "Created"}`,
    RULE,
    "",
    "Thank you,",
    "Support at EXPAC (ZAJNB)",
    RULE,
  ];
  const tpl = withoutTypedSignature({ subject: "", body: lines.filter((l) => l !== RULE).join("\n") }, signatureHtml);
  // No private key: the tracking page shows the status only.
  const entity = { reference: job.reference };
  const step = progressStep(job.shipment_status);
  return withSignature(
    {
      subject: opts.subject,
      text: tpl.body,
      html: shipmentEmailHtml(tpl.body, true, entity, step, signatureBannerWidth(signatureHtml)),
    },
    signatureHtml,
  );
}

/**
 * A quick chat-style reply within an existing thread (Settings → Shipment
 * Replies, or the built-in default), just the operator's message and
 * signature, no shipment-data block. Use for ongoing back-and-forth;
 * buildShipmentEmail is still there for a full status-update notification.
 */
export function buildShipmentReply(
  job: Job,
  remarks: string,
  config?: ShipmentCommsConfig | null,
  signatureHtml?: string | null,
): BuiltEmail {
  const tpl = withoutTypedSignature(
    shipmentReplyTemplate(shipmentModeKey(job.mode), config),
    signatureHtml,
  );
  const { subject, text } = renderShipmentEmail(job, tpl, remarks);
  // No Provisional Delivery Date line in the Reply body, so this falls back
  // to appending at the end, same fallback shipmentEmailHtml uses below.
  const textWithLink = insertAfterLabelLine(
    text,
    TRACKING_ANCHOR_LABEL,
    `Live Tracking: ${trackingUrl(job)}`,
  );
  return withSignature(
    { subject, text: textWithLink, html: shipmentEmailHtml(text, false, job) },
    signatureHtml,
  );
}

/* ------------------------------------------------------------------ */
/*  Per-mode quotation-notification templates (Quotation Comms)       */
/* ------------------------------------------------------------------ */

const QUOTE_SEA_BODY = `{{ customer.name }}

Update for Quotation: {{ shipment.number }}
Supplier Name: {{ supplier.name }}
Customer Reference: {{ shipment.po }}
Shipped From: {{ shipment.shipped_from }}
${RULE}

Shipping Mode: {{ shipment.mode }}
Quotation Number: {{ shipment.number }}
Shipping Line: {{ shipment.shipping_line }}
Vessel Name: {{ shipment.vessel }}
Container Number: {{ shipment.container }}
Port of Load: {{ shipment.origin }}
Port of Discharge: {{ shipment.destination }}
Departure from Port of Load: {{ shipment.etd }}
Arrival at Port of Discharge: {{ shipment.eta }}
Provisional Delivery Date: {{ shipment.delivery_date }}
Quotation Status: {{ shipment.status }}
${RULE}

Remarks: {{ remarks }}

Thank you,
Support at EXPAC (ZAJNB)
${RULE}`;

const QUOTE_SHORT_BODY = `{{ customer.name }}

Notification for Quotation: {{ shipment.number }}
Supplier Name: {{ supplier.name }}
Customer Reference: {{ shipment.po }}
Shipped From: {{ shipment.shipped_from }}
${RULE}

Shipping Mode: {{ shipment.mode }}
Quotation Number: {{ shipment.number }}
Port of Load: {{ shipment.origin }}
Port of Discharge: {{ shipment.destination }}
Departure from Port of Load: {{ shipment.etd }}
Arrival at Port of Discharge: {{ shipment.eta }}
Provisional Delivery Date: {{ shipment.delivery_date }}
Quotation Status: {{ shipment.status }}
${RULE}

Remarks: {{ remarks }}

Thank you,
Support at EXPAC (ZAJNB)
${RULE}`;

/** Same shape as Shipment Comms, one status field swapped for the quote's
 *  own pipeline status (New Lead/Quote Sent/Quote Accepted/Completed/Not
 *  Proceeding) instead of a shipment milestone. */
export const DEFAULT_QUOTATION_COMMS: Record<
  ShipmentModeKey,
  ShipmentCommsTemplate
> = {
  sea: {
    subject: "Update for Quotation: {{ shipment.number }}",
    body: QUOTE_SEA_BODY,
  },
  air: {
    subject: "Notification for Quotation: {{ shipment.number }}",
    body: QUOTE_SHORT_BODY,
  },
  courier: {
    subject: "Notification for Quotation: {{ shipment.number }}",
    body: QUOTE_SHORT_BODY,
  },
  road: {
    subject: "Notification for Quotation: {{ shipment.number }}",
    body: QUOTE_SHORT_BODY,
  },
};

export function quotationCommsTemplate(
  key: ShipmentModeKey,
  config?: ShipmentCommsConfig | null,
): ShipmentCommsTemplate {
  return resolveTemplate(key, config, DEFAULT_QUOTATION_COMMS);
}

export function quotationReplyTemplate(
  key: ShipmentModeKey,
  config?: ShipmentCommsConfig | null,
): ShipmentCommsTemplate {
  return resolveTemplate(key, config, DEFAULT_QUOTATION_REPLIES);
}

const QUOTE_REPLY_TEMPLATE: ShipmentCommsTemplate = {
  subject: "Re: Quotation {{ shipment.number }}",
  body: REPLY_BODY,
};

export const DEFAULT_QUOTATION_REPLIES: Record<
  ShipmentModeKey,
  ShipmentCommsTemplate
> = {
  sea: QUOTE_REPLY_TEMPLATE,
  air: QUOTE_REPLY_TEMPLATE,
  courier: QUOTE_REPLY_TEMPLATE,
  road: QUOTE_REPLY_TEMPLATE,
};

/** Merge-code values for a quotation-notification email. Mirrors
 *  shipmentMergeContext, adapted for the fields that differ on a Quote:
 *  no po_no (uses customer_reference), MBL/AWB split across
 *  mawb_no/hawb_no/mbl_no/hbl_no instead of one awb_mbl column (same
 *  mode-aware fallback accept_quote() uses), a customer that may be a
 *  not-yet-promoted lead, and the quote's own pipeline status in place of
 *  a shipment milestone. */
export function quoteMergeContext(quote: Quote): MergeContext {
  const isAirOrCourier =
    quote.mode.startsWith("Air") || quote.mode.startsWith("Courier");
  const awb = isAirOrCourier
    ? quote.mawb_no || quote.hawb_no || ""
    : quote.mbl_no || quote.hbl_no || "";
  return {
    name:
      quote.lead?.contact ||
      quote.client?.company ||
      quote.lead?.company ||
      "Customer",
    customerName: quote.client?.company || quote.lead?.company || "Customer",
    company: quote.client?.company || quote.lead?.company || "",
    supplierName: quote.supplier?.company ?? "",
    poNumber: quote.customer_reference ?? "",
    customerReference: quote.customer_reference ?? "",
    shipmentNumber: quote.reference,
    quoteReference: quote.reference,
    shippedFrom: locodeCountry(quote.origin),
    mode: modeLabel(quote.mode),
    origin: quote.origin ?? "",
    destination: quote.destination ?? "",
    shippingLine: quote.shipping_line ?? "",
    vesselName: quote.vessel_name ?? "",
    containerNo: quote.container_no ?? "",
    carrierName: quote.carrier_name ?? "",
    awb,
    etd: d(quote.etd),
    eta: d(quote.eta),
    deliveryDate: d(quote.provisional_delivery_date),
    shipmentStatus: STATUS_LABEL[quote.status],
  };
}

/** Resolve a template against a quote + the operator's remarks. */
export function renderQuoteEmail(
  quote: Quote,
  tpl: ShipmentCommsTemplate,
  remarks: string,
): { subject: string; text: string } {
  const ctx = quoteMergeContext(quote);
  const resolvedRemarks = resolveMergeFields((remarks ?? "").trim(), ctx);
  return {
    subject: resolveMergeFields(tpl.subject, ctx).trim(),
    text: resolveMergeFields(tpl.body, { ...ctx, remarks: resolvedRemarks }),
  };
}

/**
 * Assemble the customer update email for a quotation, using the team's
 * per-mode template (Settings → Quotation Comms) or the built-in default.
 * Includes the ExPac Motion Live Tracking button under Provisional
 * Delivery Date, same as Shipment Comms, it deep-links by reference, so
 * it works once the quote is accepted and tracking data exists.
 */
export function buildQuoteCommsEmail(
  quote: Quote,
  remarks: string,
  config?: ShipmentCommsConfig | null,
  signatureHtml?: string | null,
): BuiltEmail {
  const tpl = withoutTypedSignature(
    quotationCommsTemplate(shipmentModeKey(quote.mode), config),
    signatureHtml,
  );
  const { subject, text } = renderQuoteEmail(quote, tpl, remarks);
  const textWithLink = insertAfterLabelLine(
    text,
    TRACKING_ANCHOR_LABEL,
    `Live Tracking: ${trackingUrl(quote)}`,
  );
  return withSignature(
    { subject, text: textWithLink, html: shipmentEmailHtml(text, true, quote) },
    signatureHtml,
  );
}

/**
 * The automatic (Outbox, no browser) quotation mail: the same Quotation
 * Comms email, without the PDF (it is drawn in the browser), with a
 * "View your quotation" button to the quote in the customer portal above
 * the signature. "is attached" in the message becomes "is in your portal".
 */
export function buildQuoteAutoEmail(
  quote: Quote,
  remarks: string,
  config?: ShipmentCommsConfig | null,
  signatureHtml?: string | null,
): BuiltEmail {
  const url = `${PUBLIC_APP_URL}/portal/quotes/${quote.id}`;
  const msg = (remarks ?? "").replace(/\bis attached\b/gi, "is in your portal");
  const tpl = withoutTypedSignature(quotationCommsTemplate(shipmentModeKey(quote.mode), config), signatureHtml);
  const { subject, text } = renderQuoteEmail(quote, tpl, msg);
  const mail = {
    subject,
    text: insertAfterLabelLine(text, TRACKING_ANCHOR_LABEL, `Live Tracking: ${trackingUrl(quote)}`),
    html: shipmentEmailHtml(text, true, quote),
  };
  const button = `<p style="margin:16px 0">${emailButtonHtml(url, "View your quotation", "#02a5aa", 172)}</p>`;
  return withSignature(
    {
      subject: mail.subject,
      text: `${mail.text.trimEnd()}\n\nView your quotation: ${url}`,
      html: mail.html.replace(/<\/div>\s*$/, `${button}\n</div>`),
    },
    signatureHtml,
  );
}

/**
 * A quick chat-style reply within an existing thread (Settings →
 * Quotation Replies, or the built-in default), just the operator's
 * message and signature, no quotation-data block.
 */
export function buildQuoteCommsReply(
  quote: Quote,
  remarks: string,
  config?: ShipmentCommsConfig | null,
  signatureHtml?: string | null,
): BuiltEmail {
  const tpl = withoutTypedSignature(
    quotationReplyTemplate(shipmentModeKey(quote.mode), config),
    signatureHtml,
  );
  const { subject, text } = renderQuoteEmail(quote, tpl, remarks);
  // No Provisional Delivery Date line in the Reply body, so this falls back
  // to appending at the end, same fallback shipmentEmailHtml uses below.
  const textWithLink = insertAfterLabelLine(
    text,
    TRACKING_ANCHOR_LABEL,
    `Live Tracking: ${trackingUrl(quote)}`,
  );
  return withSignature(
    { subject, text: textWithLink, html: shipmentEmailHtml(text, false, quote) },
    signatureHtml,
  );
}
