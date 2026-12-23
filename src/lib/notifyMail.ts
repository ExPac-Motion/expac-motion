// The Motion emails to the team (0331): the daily "Your Motion day" mail at
// 07:00 on weekdays, in a staff and a BDR version, and the instant mail for
// High / Urgent notifications. Used by functions/api/notify-mail.ts, so this
// file stays server-safe: no Supabase client, no browser APIs.
//
// Outlook-safe: tables, bgcolor and fixed cell heights only; no images, web
// fonts or scripts.
import { EMAIL_FONT_STACK } from "./mailStyle";

/** Reads rows from the REST API: "leads?select=...". */
export type RestGet = <T>(path: string) => Promise<T[]>;

export interface MailPerson {
  user_id: string;
  email: string;
  first_name: string;
  role: string;
}
export interface MailItem {
  title: string;
  sub?: string;
  /** Path in the app, e.g. "/jobs/123". */
  link?: string | null;
  pill?: { text: string; tone: Tone };
}
export interface MailSection {
  title: string;
  items: MailItem[];
  /** How many there are when only the first few are listed. */
  total?: number;
  tone?: Tone;
  /** Where "See all" goes. */
  all?: string;
}
export interface MailTile {
  value: number;
  label: string;
  tone: Tone;
}
export interface DailyMail {
  first_name: string;
  today: string;
  tiles: MailTile[];
  sections: MailSection[];
  button: { label: string; link: string };
  footer: string;
}
interface Built {
  subject: string;
  html: string;
  text: string;
}
type Tone = "green" | "teal" | "amber" | "orange" | "grey";

const TONES: Record<Tone, { ink: string; tint: string }> = {
  green: { ink: "#557a1f", tint: "#eef6e2" },
  teal: { ink: "#017478", tint: "#e0f4f5" },
  amber: { ink: "#8f6406", tint: "#fcf1d6" },
  orange: { ink: "#c2380a", tint: "#fde8e0" },
  grey: { ink: "#5c5c5c", tint: "#efefef" },
};
const FONT = `font-family:${EMAIL_FONT_STACK}`;
const SHOWN = 5;

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const dayMs = 86_400_000;
const daysTo = (iso: string, today: string) => Math.round((Date.parse(iso.slice(0, 10)) - Date.parse(today)) / dayMs);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * dayMs).toISOString().slice(0, 10);

/* ---------------- Layout ---------------- */

function pillHtml(p: MailItem["pill"]): string {
  if (!p) return "";
  const t = TONES[p.tone];
  return `<span style="${FONT};font-size:9pt;font-weight:bold;color:${t.ink};background:${t.tint};white-space:nowrap">&nbsp;${esc(p.text)}&nbsp;</span>`;
}

function itemHtml(i: MailItem, site: string): string {
  const title = i.link
    ? `<a href="${esc(site + i.link)}" style="color:#202426;text-decoration:none;font-weight:bold">${esc(i.title)}</a>`
    : `<b>${esc(i.title)}</b>`;
  return (
    `<tr><td valign="top" style="padding:9px 8px 9px 0;border-bottom:1px solid #ececec;${FONT};font-size:11pt;line-height:1.35;color:#202426">${title}` +
    (i.sub ? `<br><span style="font-size:10pt;color:#6b6b6b">${esc(i.sub)}</span>` : "") +
    `</td><td valign="top" align="right" style="padding:9px 0;border-bottom:1px solid #ececec">${pillHtml(i.pill)}</td></tr>`
  );
}

function sectionHtml(s: MailSection, site: string): string {
  const total = s.total ?? s.items.length;
  const left = total - s.items.length;
  const more =
    left > 0
      ? `<tr><td colspan="2" style="padding:9px 0;${FONT};font-size:10pt"><a href="${esc(site + (s.all ?? "/"))}" style="color:#017478;font-weight:bold;text-decoration:none">See ${left} more</a></td></tr>`
      : "";
  return (
    `<tr><td style="padding:22px 28px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
    `<tr><td colspan="2" style="padding:0 0 6px;border-bottom:2px solid ${TONES[s.tone ?? "teal"].ink};${FONT};font-size:12pt;font-weight:bold;color:${TONES[s.tone ?? "teal"].ink}">${esc(s.title)} (${total})</td></tr>` +
    s.items.map((i) => itemHtml(i, site)).join("") +
    more +
    `</table></td></tr>`
  );
}

function tilesHtml(tiles: MailTile[]): string {
  if (!tiles.length) return "";
  const w = Math.floor(100 / tiles.length);
  return (
    `<tr><td style="padding:18px 22px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="6" border="0"><tr>` +
    tiles
      .map((t) => {
        const c = TONES[t.value ? t.tone : "grey"];
        return (
          `<td width="${w}%" align="center" valign="top" bgcolor="${c.tint}" style="background:${c.tint};padding:12px 4px;${FONT};color:${c.ink}">` +
          `<span style="font-size:20pt;font-weight:bold;line-height:1.1">${t.value}</span><br><span style="font-size:9pt;line-height:1.3">${esc(t.label)}</span></td>`
        );
      })
      .join("") +
    `</tr></table></td></tr>`
  );
}

function shell(p: { preview: string; right: string; body: string; button: { label: string; link: string }; footer: string; site: string }): string {
  return (
    `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all">${esc(p.preview)}${"&#847;&zwnj;&nbsp;".repeat(60)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f1ea" style="background:#f4f1ea"><tr><td align="center" style="padding:20px 8px">` +
    `<table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:100%;max-width:640px;background:#ffffff">` +
    `<tr><td bgcolor="#202426" style="background:#202426;padding:16px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td style="${FONT};font-size:15pt;font-weight:bold;color:#ffffff"><span style="color:#8cbc43">ExPac</span> Motion</td>` +
    `<td align="right" style="${FONT};font-size:10pt;color:#d9d9d9">${esc(p.right)}</td></tr></table></td></tr>` +
    `<tr><td height="4" bgcolor="#8cbc43" style="height:4px;padding:0;background:#8cbc43;font-size:0;line-height:0">&nbsp;</td></tr>` +
    p.body +
    // The colour is on the cell, with a fixed height: Outlook keeps it slim.
    `<tr><td style="padding:26px 28px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>` +
    `<td height="40" align="center" valign="middle" bgcolor="#719d2f" style="height:40px;background:#719d2f;border-radius:6px;padding:0 22px">` +
    `<a href="${esc(p.site + p.button.link)}" style="${FONT};font-size:11pt;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none">${esc(p.button.label)}</a></td></tr></table></td></tr>` +
    `<tr><td style="padding:22px 28px 24px;${FONT};font-size:9pt;line-height:1.4;color:#7a7a7a">${esc(p.footer)}</td></tr>` +
    `</table></td></tr></table>`
  );
}

const greetingHtml = (hello: string, line: string) =>
  `<tr><td style="padding:24px 28px 0;${FONT};font-size:11pt;line-height:1.45;color:#2e2e2e"><span style="font-size:15pt;font-weight:bold;color:#202426">${esc(hello)}</span><br>${esc(line)}</td></tr>`;

const sectionText = (s: MailSection, site: string) =>
  `${s.title} (${s.total ?? s.items.length})\n` +
  s.items.map((i) => `- ${[i.title, i.sub, i.pill?.text].filter(Boolean).join(", ")}${i.link ? `\n  ${site}${i.link}` : ""}`).join("\n");

export function buildDailyMail(d: DailyMail, site: string): Built {
  const top = d.tiles.filter((t) => t.value > 0).map((t) => `${t.value} ${t.label.toLowerCase()}`);
  const line = top.length ? "Here is what needs you today." : "Nothing is due today. Here is what you may have missed.";
  const day = new Date(`${d.today}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
  return {
    subject: `Your Motion day, ${dmy(d.today)}${top.length ? `: ${top.slice(0, 3).join(", ")}` : ""}`,
    html: shell({
      preview: top.join(", ") || line,
      right: `${day} ${dmy(d.today)}`,
      body: greetingHtml(`Good morning ${d.first_name}`, line) + tilesHtml(d.tiles) + d.sections.map((s) => sectionHtml(s, site)).join(""),
      button: d.button,
      footer: d.footer,
      site,
    }),
    text: [`Good morning ${d.first_name},`, line, ...d.sections.map((s) => sectionText(s, site)), `${d.button.label}: ${site}${d.button.link}`].join("\n\n"),
  };
}

export interface InstantRow {
  title: string;
  priority: string;
  link: string | null;
}

/** One mail for the High / Urgent notifications that just came in. */
export function buildInstantMail(firstName: string, rows: InstantRow[], site: string): Built {
  const urgent = rows.some((r) => r.priority === "urgent");
  const one = rows.length === 1;
  const line = one ? "This needs you in Motion." : `These ${rows.length} items need you in Motion.`;
  const section: MailSection = {
    title: "Needs your attention",
    tone: urgent ? "orange" : "amber",
    items: rows.map((r) => ({
      title: r.title,
      link: r.link || "/ops?tab=notifications",
      pill: r.priority === "urgent" ? { text: "Urgent", tone: "orange" } : r.priority === "high" ? { text: "High", tone: "amber" } : undefined,
    })),
  };
  const button = one ? { label: "Open in Motion", link: rows[0].link || "/ops?tab=notifications" } : { label: "Open notifications", link: "/ops?tab=notifications" };
  return {
    subject: (urgent ? "Urgent: " : "") + (one ? rows[0].title.slice(0, 140) : `${rows.length} notifications in Motion need you`),
    html: shell({
      preview: rows[0].title,
      right: "Notification",
      body: greetingHtml(`Hi ${firstName}`, line) + sectionHtml(section, site),
      button,
      footer: "You get these emails for High and Urgent notifications by default. Change it in Motion: Control Tower, Notifications, My settings.",
      site,
    }),
    text: [`Hi ${firstName},`, line, sectionText(section, site), `${button.label}: ${site}${button.link}`].join("\n\n"),
  };
}

/* ---------------- What goes in ---------------- */

const enc = encodeURIComponent;
type Named = { company: string } | null;
interface TaskRow { id: string; title: string; due_date: string; due_time: string | null; job: { reference: string } | null; client: Named; lead: Named }
interface QuoteRow { id: string; reference: string; origin: string | null; destination: string | null; valid_until: string | null; sent_at: string | null; accepted_at: string | null; client: Named; lead: Named }
interface JobRow { id: string; reference: string; origin: string | null; destination: string | null; eta: string; shipment_status: string | null; client: Named }
interface LeadRow { id: string; company: string; contact: string | null; phone: string | null; source: string | null; created_at: string; updated_at: string; status: { name: string; promotes_to_customer: boolean } | null }
interface NoteRow { title: string; priority: string; link: string | null }

const TASK = "id,title,due_date,due_time,job:jobs(reference),client:clients(company),lead:leads(company)";
const QUOTE = "id,reference,origin,destination,valid_until,sent_at,accepted_at,client:clients!quotes_client_id_fkey(company),lead:leads!quotes_lead_id_fkey(company)";
const JOB = "id,reference,origin,destination,eta,shipment_status,client:clients(company)";
/** Statuses from arrival on: no longer "arriving". */
const ARRIVED = '("Arrived","Vessel Berthed","Vessel Working","Vessel Complete","Unloaded","Customs","Detained","Released","On-Delivery","Delivered")';

const who = (r: { client: Named; lead?: Named }) => r.client?.company || r.lead?.company || "";
/** "CNCAN, Guangzhou, China" -> "Guangzhou"; older ones use a dash. */
const place = (p: string | null) => {
  const parts = (p ?? "").split(/,|\s[\u2013\u2014]\s/).map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 && /^[A-Z]{2}[A-Z0-9]{3}$/.test(parts[0]) ? parts[1] : (parts[0] ?? "");
};
const route = (r: { origin: string | null; destination: string | null }) =>
  r.origin || r.destination ? `${place(r.origin) || "?"} to ${place(r.destination) || "?"}` : "";
const join = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).join(", ");

function etaPill(eta: string, today: string): MailItem["pill"] {
  const n = daysTo(eta, today);
  if (n < 0) return { text: `ETA passed ${dmy(eta)}`, tone: "orange" };
  return { text: n === 0 ? "ETA today" : `ETA ${dmy(eta)}`, tone: n <= 5 ? "amber" : "teal" };
}
function validPill(until: string | null, today: string): MailItem["pill"] {
  if (!until) return undefined;
  const n = daysTo(until, today);
  if (n < 0) return { text: `Expired ${dmy(until)}`, tone: "orange" };
  return { text: n === 0 ? "Expires today" : `Valid until ${dmy(until)}`, tone: n <= 7 ? "amber" : "teal" };
}

/** Everything one person's daily mail says; null when there is nothing. */
export async function loadDailyMail(get: RestGet, p: MailPerson, today: string): Promise<DailyMail | null> {
  const me = p.user_id;
  const bdr = p.role === "bdr";
  // "New" = since the last working morning (Friday, on a Monday), 07:00 SA.
  const back = new Date(`${today}T12:00:00Z`).getUTCDay() === 1 ? 3 : 1;
  const since = enc(`${addDays(today, -back)}T05:00:00Z`);
  const month = enc(`${today.slice(0, 8)}01T00:00:00+02:00`);
  const own = `sales_person_id=eq.${me}`;

  const [tasks, notes, sent, jobs, leads, won] = await Promise.all([
    // A BDR has no Tasks page.
    bdr ? [] : get<TaskRow>(`ops_tasks?select=${TASK}&kind=eq.task&status=neq.done&assigned_to=eq.${me}&due_date=lte.${today}&order=due_date,due_time.asc.nullslast`),
    get<NoteRow>(
      `notifications?select=title,priority,link&user_id=eq.${me}&read_at=is.null&archived_at=is.null&created_at=gt.${since}` +
        `&event_type=not.in.(task.reminder,task.overdue)&order=created_at.desc`,
    ),
    get<QuoteRow>(`quotes?select=${QUOTE}&status=eq.sent&${own}`),
    get<JobRow>(
      `jobs?select=${JOB}&${bdr ? own : `or=(ops_owner_id.eq.${me},and(ops_owner_id.is.null,${own.replace("=eq.", ".eq.")}))`}&shipment_kind=neq.house&eta=lte.${addDays(today, 7)}` +
        `&or=(shipment_status.is.null,shipment_status.not.in.${enc(ARRIVED)})&order=eta`,
    ),
    bdr ? get<LeadRow>(`leads?select=id,company,contact,phone,source,created_at,updated_at,status:lead_statuses(name,promotes_to_customer)&${own}&promoted_client_id=is.null&order=updated_at`) : [],
    bdr ? get<QuoteRow>(`quotes?select=${QUOTE}&status=in.(accepted,completed)&${own}&accepted_at=gte.${month}&order=accepted_at.desc`) : [],
  ]);

  const list = <T,>(title: string, rows: T[], item: (r: T) => MailItem, tone: Tone, all: string): MailSection => ({
    title,
    tone,
    all,
    total: rows.length,
    items: rows.slice(0, SHOWN).map(item),
  });
  const sinceAt = Date.parse(decodeURIComponent(since));
  const quotesPage = bdr ? "/my/quotes" : "/quotes";
  const quoteLink = (q: QuoteRow) => (bdr ? quotesPage : `/quotes/${q.id}/view`);
  const quoteItem = (q: QuoteRow): MailItem => ({ title: join(q.reference, who(q)), sub: route(q), link: quoteLink(q), pill: validPill(q.valid_until, today) });

  // Still valid first (soonest to expire), then the most recently expired.
  const rank = (q: QuoteRow) => {
    const n = q.valid_until ? daysTo(q.valid_until, today) : 5000;
    return n >= 0 ? n : 10000 - n;
  };
  const isNew = (q: QuoteRow) => !!q.sent_at && Date.parse(q.sent_at) >= sinceAt;
  // A quote that went out since yesterday is news for its BDR, not a chase.
  const fresh = bdr ? sent.filter(isNew) : [];
  const chase = sent.filter((q) => !isNew(q)).sort((a, b) => rank(a) - rank(b));

  const taskItem = (t: TaskRow): MailItem => ({
    title: t.title,
    sub: join(t.job?.reference, who(t)),
    link: "/ops?tab=tasks",
    pill:
      t.due_date < today
        ? { text: `Due ${dmy(t.due_date)}`, tone: "orange" }
        : t.due_time
          ? { text: t.due_time.slice(0, 5), tone: "teal" }
          : { text: "Today", tone: "teal" },
  });
  const jobItem = (j: JobRow): MailItem => ({
    title: join(j.reference, who(j)),
    sub: join(route(j), j.shipment_status),
    link: bdr ? "/my/shipments" : `/jobs/${j.id}`,
    pill: etaPill(j.eta, today),
  });
  const noteItem = (n: NoteRow): MailItem => ({
    title: n.title,
    link: n.link || (bdr ? "/" : "/ops?tab=notifications"),
    pill: n.priority === "urgent" ? { text: "Urgent", tone: "orange" } : n.priority === "high" ? { text: "High", tone: "amber" } : undefined,
  });

  const quotesSection = list("Quotes to follow up", chase, quoteItem, "amber", quotesPage);
  const jobsSection = list(bdr ? "Your customers' shipments arriving" : "Shipments arriving", jobs, jobItem, "teal", bdr ? "/my/shipments" : "/jobs");
  const notesSection = list("Not read yet", notes, noteItem, "grey", bdr ? "/" : "/ops?tab=notifications");

  let tiles: MailTile[];
  let sections: MailSection[];
  if (bdr) {
    const open = leads.filter((l) => !l.status?.promotes_to_customer && l.status?.name !== "Bad Fit");
    const newLeads = open.filter((l) => Date.parse(l.created_at) >= sinceAt);
    const quietBefore = Date.parse(today) - 14 * dayMs;
    const quiet = open.filter((l) => Date.parse(l.updated_at) < quietBefore);
    const leadItem = (l: LeadRow, isQuiet: boolean): MailItem => ({
      title: l.company,
      sub: join(l.contact, l.phone, isQuiet ? null : l.source),
      link: `/crm/leads/${l.id}`,
      pill: isQuiet ? { text: `Last update ${dmy(l.updated_at)}`, tone: "amber" } : { text: l.status?.name || "New", tone: "green" },
    });
    tiles = [
      { value: newLeads.length, label: newLeads.length === 1 ? "New lead" : "New leads", tone: "green" },
      { value: quiet.length, label: "Leads to contact", tone: "amber" },
      { value: chase.length, label: "Quotes to follow up", tone: "amber" },
      { value: won.length, label: "Won this month", tone: "teal" },
    ];
    sections = [
      list("New leads", newLeads, (l) => leadItem(l, false), "green", "/crm?tab=leads"),
      list("Quotes just sent to your customers", fresh, quoteItem, "green", quotesPage),
      quotesSection,
      list("Leads to contact, no update in 14 days", quiet, (l) => leadItem(l, true), "amber", "/crm?tab=leads"),
      list(
        "Won since your last email",
        won.filter((q) => !!q.accepted_at && Date.parse(q.accepted_at) >= sinceAt),
        (q) => ({ ...quoteItem(q), pill: { text: "Won", tone: "green" } }),
        "green",
        quotesPage,
      ),
      jobsSection,
      notesSection,
    ];
  } else {
    const overdue = tasks.filter((t) => t.due_date < today);
    const due = tasks.filter((t) => t.due_date === today);
    tiles = [
      { value: overdue.length, label: overdue.length === 1 ? "Overdue task" : "Overdue tasks", tone: "orange" },
      { value: due.length, label: "Due today", tone: "teal" },
      { value: jobs.length, label: "Arriving", tone: "teal" },
      { value: chase.length, label: "Quotes to follow up", tone: "amber" },
    ];
    sections = [
      list("Overdue tasks", overdue, taskItem, "orange", "/ops?tab=tasks"),
      list("Due today", due, taskItem, "teal", "/ops?tab=tasks"),
      jobsSection,
      quotesSection,
      notesSection,
    ];
  }
  sections = sections.filter((s) => s.items.length > 0);
  if (!sections.length) return null;
  return {
    first_name: p.first_name,
    today,
    tiles,
    sections,
    button: bdr ? { label: "Open my dashboard", link: "/" } : { label: "Open my tasks", link: "/ops?tab=tasks" },
    footer: bdr
      ? "You get this email on weekdays at 07:00. Ask Admin if you want it switched off."
      : "You get this email on weekdays at 07:00. Switch it off in Motion: Control Tower, Notifications, My settings.",
  };
}
