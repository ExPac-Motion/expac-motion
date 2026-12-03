// Motion Inbox: types and helpers shared by the Inbox screens.
import { useMemo } from "react";
import { useProfiles } from "../../lib/hooks";
import type { InboxAiCategory, InboxSearchFilters, InboxThreadStatus, Profile } from "../../lib/types";
import {
  downloadInboxRaw,
} from "../../lib/db";
import type {
  InboxCategory,
  InboxMessage,
  Job,
} from "../../lib/types";
import { checkSafety, isAutoReply } from "../../lib/mailSafety";

/** "f:<path>" is one of your own folders on the mail server (0227). */
export type Folder = "all" | InboxCategory | "spam" | "sent" | "drafts" | "scheduled" | "snoozed" | "archive" | "trash" | `f:${string}`;
export type View = "all" | "mine" | "unassigned" | "today" | "unread" | "needs" | "outstanding" | "waiting" | "followup" | "flagged" | "job";
/** Views that need a shared mailbox or conversation owners (0295). */
export const TEAM_VIEWS: View[] = ["mine", "unassigned", "waiting"];

export const FOLDERS: { key: Folder; label: string }[] = [
  { key: "customer", label: "Customers" },
  { key: "partner", label: "Suppliers & Agents" },
  { key: "lead", label: "Leads" },
  { key: "internal", label: "Internal" },
  { key: "unknown", label: "Other / Unknown" },
  { key: "all", label: "Inbox" },
  { key: "drafts", label: "Drafts" },
  { key: "scheduled", label: "Scheduled" },
  { key: "sent", label: "Sent" },
  { key: "snoozed", label: "Snoozed" },
  { key: "archive", label: "Archive" },
  { key: "spam", label: "Spam" },
  { key: "trash", label: "Trash" },
];
/** The rail's "By who" group: the sender's relationship in the CRM. */
export const BY_WHO: Folder[] = ["customer", "partner", "lead", "internal", "unknown"];
/** Folders that need migration 0182 (archive / trash / flag / snooze). */
export const ORGANISE_FOLDERS: Folder[] = ["snoozed", "archive", "trash"];
/** The rail's "To do" group (always over the whole Inbox). */
export const VIEWS: { key: View; label: string }[] = [
  { key: "mine", label: "Assigned to me" },
  { key: "unassigned", label: "Unassigned" },
  { key: "today", label: "Today" },
  { key: "unread", label: "Unread" },
  { key: "needs", label: "Needs reply" },
  { key: "outstanding", label: "Outstanding requests" },
  { key: "waiting", label: "Waiting" },
  { key: "followup", label: "Follow-up due" },
  { key: "flagged", label: "Flagged" },
  { key: "job", label: "Linked to a shipment" },
];
/** Motion AI's types (0300). */
export const AI_CATEGORY_LABEL: Record<InboxAiCategory, string> = {
  quote_request: "Quote request",
  booking: "Booking",
  shipment_update: "Shipment update",
  invoice: "Invoice / statement",
  rate_sheet: "Rate sheet",
  query: "Query",
  complaint: "Complaint",
  marketing: "Marketing",
  other: "Other",
};
export const AI_PRIORITY_RANK: Record<string, number> = { high: 0, normal: 1, low: 2 };
export const CATEGORY_LABEL: Record<InboxCategory, string> = {
  customer: "Customer",
  lead: "Lead",
  partner: "Supplier / Agent",
  unknown: "Unknown",
  internal: "Internal (ExPac)",
};
export const RECORD_ROUTE: Record<string, string> = {
  client: "/clients",
  supplier: "/suppliers",
  agent: "/agents",
  transporter: "/transporters",
  clearing_agent: "/clearing-agents",
  destination_agent: "/destination-agents",
  lead: "/crm/leads",
};
/** Our own mail (any expac.co.za address, incl. a sending subdomain like
 *  send.expac.co.za) never needs a reply. */
const isOurs = (email: string | null) => /(@|\.)expac\.co\.za$/i.test((email ?? "").trim());

/** Snoozed and not due back yet (0182). */
export const isSnoozed = (m: InboxMessage) => !!m.snoozed_until && new Date(m.snoozed_until).getTime() > Date.now();
/** Back from a snooze: it counts from its snooze date, and is unread again. */
export const backFromSnooze = (m: InboxMessage) =>
  !!m.snoozed_until && !isSnoozed(m) && (!m.read_at || m.read_at < m.snoozed_until);
// Mark unread in the app wins over "read in Outlook" (0136).
export const isUnread = (m: InboxMessage) =>
  m.direction === "in" && (!!m.marked_unread || (!m.seen && !m.read_at) || backFromSnooze(m));
/** Where a message sorts in the list: its arrival, or when it came back from a snooze. */
export const listDate = (m: InboxMessage) => (m.snoozed_until && !isSnoozed(m) ? m.snoozed_until : m.sent_at);

/** Snooze choices: later today, tomorrow and next Monday morning. */
/** N days from now at 08:00 (a working-day morning). */
export function daysFromNow(n: number): Date {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(8, 0, 0, 0);
  return d;
}

export function snoozeChoices(): { label: string; at: Date }[] {
  const now = new Date();
  const at = (days: number, h: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(h, 0, 0, 0);
    return d;
  };
  const out: { label: string; at: Date }[] = [];
  if (now.getHours() < 16) out.push({ label: "Later today (17:00)", at: at(0, 17) });
  out.push({ label: "Tomorrow morning (08:00)", at: at(1, 8) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  out.push({ label: "Next week (Monday 08:00)", at: at(toMonday, 8) });
  return out;
}
/** Newest mail we sent per conversation (Motion or Outlook's Sent folder). */
export type LastOut = Map<string, string>;
export function lastOutByThread(all: InboxMessage[]): LastOut {
  const map: LastOut = new Map();
  for (const m of all)
    if (m.direction === "out" && m.thread_key && (map.get(m.thread_key) ?? "") < m.sent_at) map.set(m.thread_key, m.sent_at);
  return map;
}
/** An incoming email still waiting on us: not answered here or in Outlook,
 *  and nothing sent in its conversation since it arrived. */
export const needsReply = (m: InboxMessage, lastOut?: LastOut) =>
  m.direction === "in" &&
  !m.spam &&
  // Archived or deleted: dealt with.
  !m.archived_at &&
  !m.deleted_at &&
  !m.answered &&
  !m.replied_at &&
  !m.done_at &&
  !(m.thread_key && (lastOut?.get(m.thread_key) ?? "") > m.sent_at) &&
  !m.is_bulk &&
  !isOurs(m.from_email) &&
  // Out-of-office, bounces, read receipts, meeting replies.
  !isAutoReply(m.subject) &&
  // Only copied in (not in To): for information.
  !ccOnly(m) &&
  // Looks like a scam: never something to answer.
  !checkSafety(m).suspicious;
/** ExPac only in Cc, someone else in To: sent for information. */
const ccOnly = (m: InboxMessage) =>
  m.to_emails.length > 0 && !m.to_emails.some((e) => isOurs(e)) && m.cc_emails.some((e) => isOurs(e));
/** Today: what needs you now. Waiting on a reply, flagged, back from a
 *  snooze, or new today (not bulk mail). */
export const forToday = (m: InboxMessage, lastOut?: LastOut) =>
  m.direction === "in" &&
  (needsReply(m, lastOut) ||
    !!m.flagged ||
    backFromSnooze(m) ||
    (isUnread(m) &&
      !m.is_bulk &&
      !checkSafety(m).suspicious &&
      new Date(m.sent_at).toDateString() === new Date().toDateString()));
export const cat = (m: InboxMessage): InboxCategory => m.category ?? "unknown";

export function shortDate(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString())
    return d.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false });
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return d.getFullYear() === now.getFullYear() ? `${dd}/${mm}` : `${dd}/${mm}/${d.getFullYear()}`;
}
/** Remote <img> src / srcset -> data-held-* (repeat: an img can carry both). */
export function holdRemoteImages(html: string): string {
  let out = html;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(/(<img\b[^>]*?\s)(src|srcset)=("|')(https?:[^"']*)\3/gi, "$1data-held-$2=$3$4$3");
    if (next === out) break;
    out = next;
  }
  return out;
}
export const jobLabel = (j: Job) => `${j.reference}${j.client?.company ? ` · ${j.client.company}` : ""}`;

/** A parsed .eml (postal-mime), loaded when a message is opened. */
export interface Parsed {
  html: string | null;
  /** The html as sent (cid: images untouched), what a forward carries. */
  rawHtml: string | null;
  text: string | null;
  attachments: { name: string; type: string; url: string; size: number; inline: boolean }[];
  /** Reply-To addresses (a scam signal when another domain). */
  replyTo: string[];
}
export async function parseRaw(path: string): Promise<Parsed> {
  const [{ default: PostalMime }, buf] = await Promise.all([import("postal-mime"), downloadInboxRaw(path)]);
  const email = await PostalMime.parse(buf);
  const cids = new Map<string, string>();
  const attachments = (email.attachments ?? []).map((a) => {
    const content = typeof a.content === "string" ? new TextEncoder().encode(a.content) : a.content;
    const url = URL.createObjectURL(
      new Blob([content as BlobPart], { type: a.mimeType || "application/octet-stream" }),
    );
    const cid = (a.contentId ?? "").replace(/^<|>$/g, "");
    if (cid) cids.set(cid, url);
    return {
      name: a.filename || "attachment",
      type: a.mimeType || "",
      url,
      size: (content as ArrayBuffer | Uint8Array).byteLength ?? 0,
      inline: a.disposition === "inline" && !!cid,
    };
  });
  const rawHtml = email.html ?? null;
  let html = rawHtml;
  if (html && cids.size) html = html.replace(/cid:([^"'\s)>]+)/gi, (m, id) => cids.get(id) ?? m);
  const replyTo = (email.replyTo ?? []).map((a) => (a.address ?? "").toLowerCase()).filter(Boolean);
  return { html, rawHtml, text: email.text ?? null, attachments, replyTo };
}


/** Blob URL -> base64 (no data: prefix), for re-attaching on a forward. */
export async function blobUrlBase64(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/* ---------- Team work (0295) ---------- */
/** A conversation's key: its thread, or the email itself when it has none. */
export const threadKeyOf = (m: Pick<InboxMessage, "thread_key" | "id">) => m.thread_key || m.id;

export const STATUS_LABEL: Record<InboxThreadStatus, string> = { open: "Open", waiting: "Waiting", done: "Done" };

/** ExPac staff logins (admin / user), by name. */
export function useStaff(): Profile[] {
  const q = useProfiles();
  return useMemo(
    () =>
      (q.data ?? [])
        .filter((p) => p.role === "admin" || p.role === "user")
        .sort((a, b) => personName(a).localeCompare(personName(b))),
    [q.data],
  );
}
export function personName(p: Pick<Profile, "full_name" | "email"> | undefined | null): string {
  return (p?.full_name || p?.email || "Someone").trim();
}

/* ---------- Search filters (0299) ---------- */
export const EMPTY_FILTERS: InboxSearchFilters = { from: "", to: "", after: "", before: "", attach: "", linked: "", status: "", label: "", kind: "" };
/** Filters the server searches on (status is worked out in Motion). */
export const hasServerFilters = (f: InboxSearchFilters) => !!(f.from.trim() || f.to.trim() || f.after || f.before || f.attach || f.linked || f.label.trim());
export const filterCount = (f: InboxSearchFilters) => Object.values(f).filter((v) => String(v).trim() !== "").length;
