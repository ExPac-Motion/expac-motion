// Motion Inbox (was Sales CRM › Inbox) (migration 0134): the support@expac.co.za mailbox,
// sorted by RELATIONSHIP from the CRM (not guessed), Customers, Leads,
// Suppliers & Agents, Other / Unknown, with Unread, Needs reply and Linked
// to a shipment views across them. /api/inbox-sync copies new mail in every
// 5 minutes (and on Sync now); a message's raw .eml is parsed here when it's
// opened. Replies go out through /api/send-mail, threaded under the original.
// 0227: each login's own mailbox with all its folders; with two-way on,
// read / flag / archive / delete / spam / move are made on the mail server too.
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type React from "react";
import { useNavigate } from "react-router-dom";
import Modal from "../../components/Modal";
import { EmptyState, ErrorNote, Loading, PageTools, SearchInput } from "../../components/common";
import { useToast } from "../../components/Toast";
import {
  useAgents,
  useClearingAgents,
  useClients,
  useDestinationAgents,
  useInbox,
  useLeads,
  useSentMail,
  useSuppliers,
  useTransporters,
  useInboxState,
  useJobs,
  useSyncInbox,
  useUpdateInboxMessage,
  useUpdateInboxMessages,
  useInboxDrafts,
  useInboxSearchFiltered,
  useMyMailbox,
  useMyMailboxes,
  useInboxThreads,
  useInboxFollowups,
  useInboxOutstanding,
  useInboxScheduled,
  useMyProfile,
  useMailboxFolders,
  useUpdateMailbox,
  useConnectMailbox,
  useCreateMailFolder,
  useSetFolderHidden,
  useCan,
  useUploadShipmentDocument,
} from "../../lib/hooks";
import {
  pushInbox,
  summariseMail,
  draftMailReply,
  type AiMailInput,
  type AiMailSummary,
} from "../../lib/db";
import TaskEditModal from "../ops/TaskEditModal";
import { type BookEntry } from "../crm/RecipientInput";
import { htmlToText } from "../../lib/mailMerge";
import { alertsOn, alertsSupported, setAlerts } from "../../lib/inboxAlerts";
import { formatDateTime } from "../../lib/format";
import type {
  InboxDraft,
  InboxMessage,
  InboxMessagePatch,
  Job,
  Mailbox,
  MailboxFolder,
  SentMail,
} from "../../lib/types";
import { checkSafety } from "../../lib/mailSafety";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { STATUS_LABEL, personName, threadKeyOf, useStaff, BY_WHO, CATEGORY_LABEL, FOLDERS, TEAM_VIEWS, type Folder, type LastOut, ORGANISE_FOLDERS, type Parsed, VIEWS, type View, backFromSnooze, cat, forToday, holdRemoteImages, isSnoozed, isUnread, jobLabel, lastOutByThread, listDate, needsReply, parseRaw, shortDate, snoozeChoices } from "./shared";
import { ComposeModal, type ComposeState } from "./ComposeModal";
import { AddPartnerModal, SenderPanel } from "./SenderPanel";
import { MailboxMembers, ThreadTeam } from "./TeamWork";
import { FollowUpBar, FollowUpMenu, ScheduledList } from "./FollowUps";
import { RulesModal } from "./Rules";
import { SearchFilters } from "./SearchFilters";
import { AI_CATEGORY_LABEL, AI_PRIORITY_RANK, EMPTY_FILTERS, filterCount, hasServerFilters } from "./shared";
import type { InboxSearchFilters } from "../../lib/types";
import type { InboxFollowup } from "../../lib/types";
import { useAuth } from "../../auth/AuthProvider";
import { useSearchParams } from "react-router-dom";

export default function InboxTab() {
  const qc = useQueryClient();
  const q = useInbox();
  const stateQ = useInboxState();
  const sync = useSyncInbox();
  const update = useUpdateInboxMessage();
  const jobsQ = useJobs();
  const { toast, error } = useToast();
  // Your own mailbox and its folders (0227; before it, the shared support@ inbox).
  const mailboxQ = useMyMailbox();
  // Every mailbox you work in (0295: your own + shared ones); pick one in the rail.
  const mailboxesQ = useMyMailboxes();
  const myMailboxes = useMemo(() => mailboxesQ.data ?? [], [mailboxesQ.data]);
  const [pickedMailbox, setPickedMailbox] = useState<string | null>(() => {
    try {
      return localStorage.getItem("inbox.mailbox");
    } catch {
      return null;
    }
  });
  const mailbox = myMailboxes.find((b) => b.id === pickedMailbox) ?? mailboxQ.data ?? myMailboxes[0] ?? null;
  const multiMailbox = myMailboxes.length > 1;
  const { user } = useAuth();
  const me = user?.id ?? null;
  const staff = useStaff();
  // Conversation owners and statuses (0295).
  const threadsQ = useInboxThreads();
  const threadMap = useMemo(
    () => new Map((threadsQ.data ?? []).map((th) => [`${th.mailbox_id}|${th.thread_key}`, th])),
    [threadsQ.data],
  );
  const threadOf = (m: InboxMessage) => (m.mailbox_id ? threadMap.get(`${m.mailbox_id}|${threadKeyOf(m)}`) : undefined);
  /** Waiting or Done: off the to-do views until a new email reopens it. */
  const parked = (m: InboxMessage) => {
    const s = threadOf(m)?.status;
    return s === "waiting" || s === "done";
  };
  const teamOn = !!mailbox?.shared || (threadsQ.data?.length ?? 0) > 0;
  // Your follow-ups (0297), by conversation.
  const followupsQ = useInboxFollowups();
  const followMap = useMemo(
    () => new Map((followupsQ.data ?? []).map((fu) => [`${fu.mailbox_id}|${fu.thread_key}`, fu])),
    [followupsQ.data],
  );
  // Unanswered asks, as Motion AI read them (0300), by message.
  const outstandingQ = useInboxOutstanding();
  const outstandingMap = useMemo(() => new Map((outstandingQ.data ?? []).map((o) => [o.id, o])), [outstandingQ.data]);
  const followOf = (m: InboxMessage): InboxFollowup | undefined =>
    m.mailbox_id ? followMap.get(`${m.mailbox_id}|${threadKeyOf(m)}`) : undefined;
  const followDue = (m: InboxMessage) => {
    const fu = followOf(m);
    return !!fu && (fu.status === "due" || Date.parse(fu.due_at) <= Date.now());
  };
  const scheduledQ = useInboxScheduled();
  const twoWay = !!mailbox?.write_back;
  const foldersQ = useMailboxFolders(mailbox?.id);
  const roleOf = useMemo(() => {
    const map = new Map((foldersQ.data ?? []).map((f) => [f.path, f.role]));
    return (path: string | null | undefined) =>
      !path ? null : path.toUpperCase() === "INBOX" ? "inbox" : path.startsWith("\\") ? path.slice(1) : map.get(path) ?? null;
  }, [foldersQ.data]);
  /** Your own folders on the mail server, not the Inbox, Sent, Archive, Trash or Junk. */
  const ownFolders = useMemo(
    () => (foldersQ.data ?? []).filter((f) => !f.role && !f.hidden && f.path.toUpperCase() !== "INBOX"),
    [foldersQ.data],
  );
  /** …less the ones you've hidden in Motion (0228). */
  const myFolders = useMemo(() => ownFolders.filter((f) => !f.hidden_by_user), [ownFolders]);
  const setHidden = useSetFolderHidden();
  // Your folders folds open / closed (remembered), and can be edited to hide some.
  const [foldersOpen, setFoldersOpen] = useState(() => {
    try {
      return localStorage.getItem("inbox.foldersOpen") !== "0";
    } catch {
      return true;
    }
  });
  const [editFolders, setEditFolders] = useState(false);
  /** Filed in one of your own folders (so not in the Inbox). */
  const inOwnFolder = (m: InboxMessage) =>
    !!m.folder && !m.folder.startsWith("\\") && m.folder.toUpperCase() !== "INBOX" && !roleOf(m.folder) && !!foldersQ.data;
  const [showMailbox, setShowMailbox] = useState(false);
  const [newFolder, setNewFolder] = useState(false);
  const [folder, setFolder] = useState<Folder>("all");
  const [view, setView] = useState<View>("all");
  const [jobFilter, setJobFilter] = useState("");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const [tasking, setTasking] = useState<InboxMessage | null>(null);
  const [compose, setCompose] = useState<ComposeState | null>(null);
  // Double-click a message: the reading pane takes the whole width.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded || compose || tasking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, compose, tasking]);
  // Draggable divider between the list and the reading pane (width kept per browser).
  const [listWidth, setListWidth] = useState<number>(() => {
    try {
      return Number(localStorage.getItem("inbox-list-width")) || 380;
    } catch {
      return 380;
    }
  });
  // The panel runs from where it starts down to the bottom of the window,
  // whatever sits above it (header, tabs, notices); see .panel.inbox.
  const panelRef = useRef<HTMLDivElement>(null);
  const noMailbox = mailboxQ.isSuccess && mailboxesQ.isFetched && !mailbox;
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return;
    const fit = () => el.style.setProperty("--inbox-top", `${Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY))}px`);
    fit();
    const ro = new ResizeObserver(fit);
    if (el.parentElement) ro.observe(el.parentElement);
    window.addEventListener("resize", fit);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [noMailbox]); // the panel only exists once a mailbox is connected
  function startResize(e: React.MouseEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = listWidth;
    let w = startW;
    const move = (ev: MouseEvent) => {
      w = Math.min(1100, Math.max(260, startW + ev.clientX - startX));
      setListWidth(w);
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      document.body.classList.remove("inbox-resizing");
      try {
        localStorage.setItem("inbox-list-width", String(w));
      } catch {
        /* storage unavailable */
      }
    };
    document.body.classList.add("inbox-resizing");
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }

  // The list holds the newest mail; a search (3+ letters) also looks through
  // the whole history on the server and adds what it finds.
  const recent = useMemo(
    () => (q.data ?? []).filter((m) => !multiMailbox || !mailbox || !m.mailbox_id || m.mailbox_id === mailbox.id),
    [q.data, multiMailbox, mailbox],
  );
  const [searchTerm, setSearchTerm] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setSearchTerm(search.trim()), 400);
    return () => window.clearTimeout(t);
  }, [search]);
  // Search filters (0299): from, to, dates, attachments, linked, status, label.
  const [filters, setFilters] = useState<InboxSearchFilters>(EMPTY_FILTERS);
  const serverFilters = hasServerFilters(filters);
  const filtersOn = filterCount(filters) > 0;
  const foundQ = useInboxSearchFiltered(searchTerm, filters, serverFilters, multiMailbox ? mailbox?.id ?? null : null);
  const [showRules, setShowRules] = useState(false);
  const isAdminHere = useMyProfile().data?.role === "admin";
  const found = useMemo(() => new Set((foundQ.data ?? []).map((m) => m.id)), [foundQ.data]);
  const all = useMemo(() => {
    const extra = (foundQ.data ?? []).filter((m) => !recent.some((r) => r.id === m.id));
    return extra.length ? [...recent, ...extra] : recent;
  }, [recent, foundQ.data]);
  const lastOut = useMemo(() => lastOutByThread(all), [all]);
  const allLabels = useMemo(() => [...new Set(all.flatMap((m) => m.labels ?? []))].sort(), [all]);
  // ?thread=<key> (a notification link): open that conversation's newest email.
  const wantThread = params.get("thread");
  // ?folder=scheduled (a "scheduled email not sent" notification).
  const wantFolder = params.get("folder");
  useEffect(() => {
    if (wantFolder !== "scheduled") return;
    setFolder("scheduled");
    setView("all");
    const next = new URLSearchParams(params);
    next.delete("folder");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantFolder]);
  useEffect(() => {
    if (!wantThread || !q.data) return;
    const hit = (q.data ?? [])
      .filter((m) => threadKeyOf(m) === wantThread)
      .sort((a, b) => b.sent_at.localeCompare(a.sent_at))[0];
    if (hit) {
      if (hit.mailbox_id && hit.mailbox_id !== mailbox?.id && myMailboxes.some((b) => b.id === hit.mailbox_id)) setPickedMailbox(hit.mailbox_id);
      setFolder("all");
      setView("all");
      setOpenId(hit.id);
    }
    const next = new URLSearchParams(params);
    next.delete("thread");
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantThread, q.data]);
  const jobs = useMemo(() => jobsQ.data ?? [], [jobsQ.data]);
  const sentQ = useSentMail();
  const sent = useMemo(() => sentQ.data ?? [], [sentQ.data]);
  const [pickedSent, setOpenSent] = useState<SentMail | null>(null);

  // Address book: everyone mailed / heard from, plus CRM contacts.
  const clientsQ = useClients();
  const leadsQ = useLeads();
  const partnerLists = [useSuppliers(), useAgents(), useTransporters(), useClearingAgents(), useDestinationAgents()];
  const partnerData = partnerLists.map((p) => p.data);
  const book = useMemo<BookEntry[]>(() => {
    const map = new Map<string, BookEntry>();
    const add = (email: string | null | undefined, name?: string | null, org?: string | null) => {
      const e = (email ?? "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster)/.test(e)) return;
      const had = map.get(e);
      map.set(e, { email: e, name: had?.name || name || null, org: had?.org || org || null });
    };
    for (const c of clientsQ.data ?? []) add(c.email, c.contact, c.company);
    for (const l of leadsQ.data ?? []) add(l.email, l.contact, l.company);
    for (const list of partnerData) for (const p of list ?? []) add(p.email, p.contact, p.company);
    for (const m of all) {
      if (m.direction === "in") add(m.from_email, m.from_name, m.record_name);
      for (const t of [...(m.to_emails ?? []), ...(m.cc_emails ?? [])]) add(t);
    }
    for (const s of sent) for (const t of [...s.to_emails, ...s.cc_emails]) add(t);
    return [...map.values()].sort((a, b) => a.email.localeCompare(b.email));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientsQ.data, leadsQ.data, all, sent, ...partnerData]);

  // Sync once when the inbox opens (the cron keeps it fresh after that).
  useEffect(() => {
    sync.mutate(undefined, { onError: () => undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const incoming = all.filter((m) => m.direction === "in");
  const needle = search.trim().toLowerCase();
  // Organise (0182) is on once the list carries its columns.
  const organiseOn = recent.length === 0 || "flagged" in recent[0];
  // Trash, Spam, Snoozed and Archive each keep their mail out of the other
  // folders; a search still finds archived mail.
  const ownKey = folder.startsWith("f:") ? folder.slice(2) : null;
  const inFolder = (m: InboxMessage) => {
    if (folder === "trash") return !!m.deleted_at;
    if (m.deleted_at) return false;
    if (folder === "spam") return !!m.spam;
    if (m.spam) return false;
    if (ownKey !== null) return m.folder === ownKey;
    if (inOwnFolder(m) && !needle) return false;
    if (folder === "snoozed") return isSnoozed(m);
    if (isSnoozed(m)) return false;
    if (folder === "archive") return !!m.archived_at;
    if (m.archived_at && !needle) return false;
    return folder === "all" || cat(m) === folder;
  };
  // Team views list each conversation once (its newest email).
  const newestOfThread = useMemo(() => {
    const best = new Map<string, InboxMessage>();
    for (const m of all) {
      if (m.direction !== "in") continue;
      const k = `${m.mailbox_id ?? ""}|${threadKeyOf(m)}`;
      const had = best.get(k);
      if (!had || m.sent_at > had.sent_at) best.set(k, m);
    }
    return new Set([...best.values()].map((m) => m.id));
  }, [all]);
  // Follow-up due (0297): each conversation once, its newest email either way.
  const newestAny = useMemo(() => {
    const best = new Map<string, InboxMessage>();
    for (const m of all) {
      const k = `${m.mailbox_id ?? ""}|${threadKeyOf(m)}`;
      const had = best.get(k);
      if (!had || m.sent_at > had.sent_at) best.set(k, m);
    }
    return new Set([...best.values()].map((m) => m.id));
  }, [all]);
  const teamView = (v: View, m: InboxMessage) => {
    const th = threadOf(m);
    if (!newestOfThread.has(m.id)) return false;
    if (v === "mine") return !!me && th?.assigned_to === me && th.status !== "done";
    if (v === "unassigned") return !th?.assigned_to && !parked(m) && needsReply(m, lastOut);
    if (v === "waiting") return th?.status === "waiting";
    return false;
  };
  const inView = (m: InboxMessage) =>
    view === "mine" || view === "unassigned" || view === "waiting"
      ? teamView(view, m)
      : view === "followup"
      ? newestAny.has(m.id) && followDue(m)
      : view === "outstanding"
      ? outstandingMap.has(m.id)
      : view === "today"
      ? forToday(m, lastOut) && !parked(m)
      : view === "unread"
      ? isUnread(m)
      : view === "needs"
        ? needsReply(m, lastOut) && !parked(m)
        : view === "flagged"
          ? !!m.flagged
          : view === "job"
            ? !!m.job_id && (!jobFilter || m.job_id === jobFilter)
            : true;
  /** The filters, on the mail Motion holds (the server search adds older mail). */
  const passFilters = (m: InboxMessage) => {
    if (!filtersOn) return true;
    const f = filters;
    const has = (v: string | null | undefined, w: string) => (v ?? "").toLowerCase().includes(w.trim().toLowerCase());
    if (f.from.trim() && !has(m.from_email, f.from) && !has(m.from_name, f.from)) return false;
    if (f.to.trim() && ![...(m.to_emails ?? []), ...(m.cc_emails ?? [])].some((a) => has(a, f.to))) return false;
    const day = m.sent_at.slice(0, 10);
    if (f.after && day < f.after) return false;
    if (f.before && day > f.before) return false;
    if (f.attach && m.has_attachments !== (f.attach === "yes")) return false;
    const anyLink = !!(m.job_id || m.quote_id || m.client_id || m.supplier_id);
    if (f.linked === "any" && !anyLink) return false;
    if (f.linked === "none" && anyLink) return false;
    if (f.linked === "job" && !m.job_id) return false;
    if (f.linked === "quote" && !m.quote_id) return false;
    if (f.linked === "client" && !m.client_id) return false;
    if (f.linked === "supplier" && !m.supplier_id) return false;
    if (f.kind && m.ai_category !== f.kind) return false;
    if (f.label.trim() && !(m.labels ?? []).some((l) => l.toLowerCase() === f.label.trim().toLowerCase())) return false;
    if (f.status === "unread" && !isUnread(m)) return false;
    if (f.status === "needs" && !(needsReply(m, lastOut) && !parked(m))) return false;
    if (f.status === "open" || f.status === "waiting" || f.status === "done") {
      if ((threadOf(m)?.status ?? "open") !== f.status) return false;
    }
    return true;
  };
  const rows = (view === "job" || view === "followup" || filtersOn ? all : incoming)
    .filter(
      (m) =>
        inFolder(m) &&
        inView(m) &&
        passFilters(m) &&
        (!needle ||
          found.has(m.id) ||
          [m.subject, m.from_name, m.from_email, m.snippet, m.record_name, m.job_reference, m.quote_reference, m.client_name, m.supplier_name, ...(m.to_emails ?? [])]
            .some((v) => (v ?? "").toLowerCase().includes(needle))),
    )
    // Back from a snooze: sorts as if it arrived then. Outstanding: most
    // urgent first, then the oldest waiting.
    .sort((a, b) =>
      view === "outstanding"
        ? (AI_PRIORITY_RANK[a.ai_priority ?? "normal"] ?? 1) - (AI_PRIORITY_RANK[b.ai_priority ?? "normal"] ?? 1) ||
          a.sent_at.localeCompare(b.sent_at)
        : listDate(b).localeCompare(listDate(a)),
    );
  // Nothing picked yet: the reading pane shows the top message of the list
  // (not marked read until it's actually clicked).
  const open = openId === null ? rows[0] ?? null : all.find((m) => m.id === openId) ?? null;
  const sentRows = sent.filter(
    (s) =>
      !needle ||
      [s.subject, s.preview, s.job_reference, s.quote_reference, ...s.to_emails, ...s.cc_emails].some((v) =>
        (v ?? "").toLowerCase().includes(needle),
      ),
  );

  // Same for Sent: the newest sent email shows until one is picked.
  const openSent = pickedSent ?? sentRows[0] ?? null;

  // Drafts (0180): until the migration is run the query fails, and the
  // folder and autosave stay off.
  const draftsQ = useInboxDrafts();
  const draftsOn = draftsQ.isSuccess;
  const drafts = useMemo(() => draftsQ.data ?? [], [draftsQ.data]);
  const draftRows = drafts.filter(
    (d) => !needle || [d.subject, d.to_emails, d.cc_emails, htmlToText(d.body_html)].some((v) => v.toLowerCase().includes(needle)),
  );
  /** A draft reopens in compose, with the email it answers or forwards. */
  function openDraft(d: InboxDraft) {
    const replyTo = d.reply_to_id ? all.find((m) => m.id === d.reply_to_id) : undefined;
    const forward = d.forward_id ? all.find((m) => m.id === d.forward_id) : undefined;
    setCompose({ draft: d, replyTo, replyAll: d.reply_all, forward });
  }
  const folders = FOLDERS.filter(
    (f) => ((f.key !== "drafts" && f.key !== "scheduled") || draftsOn) && (organiseOn || !ORGANISE_FOLDERS.includes(f.key)),
  );

  // In the main folders: not deleted, spam, snoozed or archived.
  const live = (m: InboxMessage) => !m.deleted_at && !m.spam && !isSnoozed(m) && !m.archived_at && !inOwnFolder(m);
  const folderCount = (f: Folder) =>
    f.startsWith("f:")
      ? incoming.filter((m) => !m.deleted_at && !m.spam && m.folder === f.slice(2) && isUnread(m)).length
      : f === "drafts"
      ? drafts.length
      : f === "scheduled"
      ? (scheduledQ.data ?? []).length
      : f === "snoozed"
        ? incoming.filter((m) => !m.deleted_at && isSnoozed(m)).length
        : f === "archive" || f === "trash"
          ? 0
          : f === "spam"
            ? incoming.filter((m) => m.spam && !m.deleted_at && isUnread(m)).length
            : incoming.filter((m) => live(m) && (f === "all" || cat(m) === f) && isUnread(m)).length;
  const viewCount = (v: View) =>
    v === "mine" || v === "unassigned" || v === "waiting"
      ? incoming.filter((m) => live(m) && teamView(v, m)).length
      : v === "followup"
      ? all.filter((m) => live(m) && newestAny.has(m.id) && followDue(m)).length
      : v === "outstanding"
      ? incoming.filter((m) => outstandingMap.has(m.id)).length
      : v === "today"
      ? incoming.filter((m) => live(m) && forToday(m, lastOut) && !parked(m)).length
      : v === "unread"
      ? incoming.filter((m) => live(m) && isUnread(m)).length
      : v === "needs"
        ? incoming.filter((m) => live(m) && needsReply(m, lastOut) && !parked(m)).length
        : v === "flagged"
          ? incoming.filter((m) => live(m) && m.flagged).length
          : v === "job"
            ? all.filter((m) => live(m) && m.job_id).length
            : 0;

  /* ---------- Organise (0182): archive, delete, flag, snooze, in bulk too ---------- */
  const updateMany = useUpdateInboxMessages();
  // Ticked emails (cleared when the folder or view changes).
  const [checked, setChecked] = useState<Set<string>>(new Set());
  /** One pick in the rail at a time: a folder, or a To do view over the Inbox. */
  const pickFolder = (f: Folder) => {
    setFolder(f);
    setView("all");
    setChecked(new Set());
  };
  const pickView = (v: View) => {
    setFolder("all");
    setView(v);
    setChecked(new Set());
  };
  const toggleChecked = (id: string) =>
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  /** Apply a change; when it moves the open email out of view, open the next one. */
  function organise(ids: string[], patch: InboxMessagePatch, done: string, leaves = true) {
    if (!ids.length) return;
    if (leaves && open && ids.includes(open.id)) {
      const at = rows.findIndex((m) => m.id === open.id);
      const next = rows.slice(at + 1).find((m) => !ids.includes(m.id)) ?? rows.slice(0, at).reverse().find((m) => !ids.includes(m.id));
      setOpenId(next?.id ?? null);
    }
    updateMany.mutate(
      { ids, patch },
      {
        onSuccess: () => toast(done),
        onError: (e) => error(e instanceof Error ? e.message : "Could not update the email"),
      },
    );
    setChecked(new Set());
  }
  const now = () => new Date().toISOString();
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const actions = {
    archive: (ids: string[]) => organise(ids, { archived_at: now(), snoozed_until: null }, `${plural(ids.length, "email")} archived`),
    unarchive: (ids: string[]) => organise(ids, { archived_at: null }, `${plural(ids.length, "email")} moved back to the inbox`),
    remove: (ids: string[]) => organise(ids, { deleted_at: now() }, `${plural(ids.length, "email")} moved to Trash`),
    restore: (ids: string[]) => organise(ids, { deleted_at: null }, `${plural(ids.length, "email")} restored`),
    flag: (ids: string[], on: boolean) =>
      organise(ids, { flagged: on }, on ? `${plural(ids.length, "email")} flagged` : "Flag removed", view === "flagged" && !on),
    read: (ids: string[], on: boolean) =>
      organise(
        ids,
        on ? { read_at: now(), marked_unread: false } : { read_at: null, marked_unread: true },
        on ? "Marked read" : "Marked unread",
        false,
      ),
    snooze: (ids: string[], until: Date | null) =>
      organise(
        ids,
        until ? { snoozed_until: until.toISOString(), archived_at: null } : { snoozed_until: null },
        until ? `Snoozed until ${formatDateTime(until.toISOString())}` : "Back in the inbox",
      ),
    // Two-way (0227): file in one of your folders, on the mail server too.
    move: (ids: string[], path: string, label: string) =>
      organise(
        ids,
        { folder: path, archived_at: null, deleted_at: null, spam: false, snoozed_until: null },
        `${plural(ids.length, "email")} moved to ${label}`,
        ownKey !== path,
      ),
    folders: twoWay ? myFolders : [],
  };
  const linkedJobs = jobs.filter((j) => all.some((m) => m.job_id === j.id));

  // Every reply, forward, new email and reopened draft opens in the same
  // popup, whichever view you're in (list, full view or Drafts).
  function select(m: InboxMessage) {
    setOpenId(m.id);
    if (isUnread(m))
      update.mutate({ id: m.id, patch: { read_at: new Date().toISOString(), marked_unread: false } });
  }
  /** Reply (or reply all); a reply already started carries on from its draft. */
  function startReply(m: InboxMessage, parsed: Parsed | undefined, replyAll: boolean, aiDraft?: string) {
    const d = drafts.find((x) => x.reply_to_id === m.id);
    if (d && !aiDraft) openDraft(d);
    else setCompose({ replyTo: m, replyAll, parsed, aiDraft });
  }

  /* ---------- Desktop alerts (switched on per browser) ---------- */
  const [alerts, setAlertsState] = useState(alertsOn);
  async function toggleAlerts() {
    const r = await setAlerts(!alerts);
    if (r === "blocked") {
      error("Your browser is blocking notifications for this site. Allow them in the site settings (the icon left of the address), then try again.");
      setAlertsState(false);
      return;
    }
    setAlertsState(r);
    toast(r ? "Desktop alerts on: you'll get a pop-up when new mail arrives" : "Desktop alerts off");
  }

  /* ---------- Keyboard shortcuts ---------- */
  const [showKeys, setShowKeys] = useState(false);
  // "g" then a letter jumps to a folder (g s = Sent); the "g" waits 1.5 s.
  const goKey = useRef(0);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || compose || tasking || showKeys) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector(".modal")) return;
      const k = e.key;
      if (k === "?") return void (e.preventDefault(), setShowKeys(true));
      if (k === "/") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>(".search-box input")?.focus();
        return;
      }
      if (goKey.current && e.timeStamp - goKey.current < 1500) {
        goKey.current = 0;
        const to = ({ i: "all", s: "sent", d: "drafts", a: "archive", t: "trash", z: "snoozed" } as Record<string, Folder>)[k];
        if (to) {
          e.preventDefault();
          setFolder(to);
          setView("all");
          setChecked(new Set());
          setExpanded(false);
        }
        return;
      }
      if (k === "g") return void (goKey.current = e.timeStamp);
      if (k === "c" || k === "n") return void (e.preventDefault(), setCompose({}));
      if (folder === "sent" || folder === "drafts" || folder === "scheduled") return;
      const at = open ? rows.findIndex((m) => m.id === open.id) : -1;
      const go = (i: number) => {
        const m = rows[Math.max(0, Math.min(rows.length - 1, i))];
        if (m) select(m);
      };
      if (k === "j" || k === "ArrowDown") return void (e.preventDefault(), go(at + 1));
      if (k === "k" || k === "ArrowUp") return void (e.preventDefault(), go(at - 1));
      if (!open) return;
      const parsed = open.raw_path ? qc.getQueryData<Parsed>(["inbox_raw", open.raw_path]) : undefined;
      const ids = checked.size ? [...checked] : [open.id];
      switch (k) {
        case "Enter":
          e.preventDefault();
          setExpanded(true);
          return;
        case "r":
          if (open.direction === "in") startReply(open, parsed, false);
          return;
        case "a":
          if (open.direction === "in") startReply(open, parsed, true);
          return;
        case "f":
          setCompose({ forward: open, parsed });
          return;
      }
      if (!organiseOn) return;
      switch (k) {
        case "e":
          if (folder === "archive") actions.unarchive(ids);
          else actions.archive(ids);
          return;
        case "#":
        case "Delete":
          if (folder === "trash") actions.restore(ids);
          else actions.remove(ids);
          return;
        case "s":
          actions.flag(ids, !open.flagged);
          return;
        case "u":
          actions.read(ids, false);
          return;
        case "x":
          toggleChecked(open.id);
          return;
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  // Keep the open email in sight when moving with the keys.
  useEffect(() => {
    document.querySelector(".inbox-list .inbox-row.on")?.scrollIntoView({ block: "nearest" });
  }, [open?.id]);

  async function onSync() {
    try {
      const r = await sync.mutateAsync();
      toast(
        r.added
          ? `${r.added} new message${r.added === 1 ? "" : "s"}${r.pending ? ` · ${r.pending} more on the way` : ""}`
          : "Inbox is up to date",
      );
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not sync the inbox");
    }
  }

  const st = stateQ.data;
  const syncNote = sync.isPending
    ? "Syncing…"
    : st?.last_error
      ? `Last sync failed: ${st.last_error}`
      : st?.last_sync_at
        ? `Synced ${formatDateTime(st.last_sync_at)}`
        : "Not synced yet";

  // 0227 is run but this login has no mailbox yet: connect it first.
  if (noMailbox) return <MailboxConnect />;

  return (
    <>
      {newFolder && <NewFolderModal folders={myFolders} onClose={() => setNewFolder(false)} />}
      {showRules && mailbox && (
        <RulesModal
          mailbox={mailbox}
          canManage={isAdminHere || (!!me && mailbox.owner_id === me)}
          onClose={() => setShowRules(false)}
        />
      )}
      {showMailbox && mailbox && (
        <MailboxPanel mailbox={mailbox} folders={foldersQ.data ?? []} me={me} onClose={() => setShowMailbox(false)} />
      )}
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder="Search sender, subject, text, shipment…" />}
        filters={<SearchFilters value={filters} onChange={setFilters} labels={allLabels} />}
        count={
          folder === "sent"
            ? `${sentRows.length} sent`
            : folder === "drafts"
              ? `${draftRows.length} draft${draftRows.length === 1 ? "" : "s"}`
              : folder === "scheduled"
              ? `${(scheduledQ.data ?? []).length} scheduled`
              : q.isLoading
              ? undefined
              : `${rows.length} message${rows.length === 1 ? "" : "s"}`
        }
        hint={
          searchTerm.length >= 3 || serverFilters
            ? foundQ.isFetching
              ? "Searching the whole mail history…"
              : `Searched the whole mail history (sender, subject, and the text of emails opened in Motion). ${syncNote}`
            : `${st?.mailbox ?? "support@expac.co.za"}${twoWay ? " · two-way with Outlook" : ""}, sorted by who the sender is in the CRM. ${syncNote}${
                st?.push_error ? ` · Could not update the mail server: ${st.push_error}` : ""
              }${
                st?.pending ? ` · Older mail still coming in (${st.pending} to go)` : ""
              }`
        }
        primary={
          <button className="btn" onClick={() => setCompose({})}>
            + New email
          </button>
        }
      >
        <button className="btn outline" onClick={onSync} disabled={sync.isPending}>
          {sync.isPending ? "Syncing…" : "Sync now"}
        </button>
      </PageTools>

      {st?.last_error && /isn't connected/i.test(st.last_error) && (
        <p className="hint">The inbox isn't connected yet, add the IMAP settings in Cloudflare.</p>
      )}

      <div
        ref={panelRef}
        className={`panel inbox${expanded ? " expanded" : ""}`}
        style={{ "--inbox-list": `${listWidth}px` } as React.CSSProperties}
      >
        {expanded && <div className="inbox-full-backdrop" onClick={() => setExpanded(false)} aria-hidden="true" />}
        {expanded && (
          <button type="button" className="inbox-full-close" onClick={() => setExpanded(false)} title="Close full view (Esc)" aria-label="Close full view">
            ✕
          </button>
        )}
        <nav className="inbox-nav">
          {/* Motion Inbox rail: what needs doing first, then who it's from,
              then the mail folders. One pick at a time. */}
          {multiMailbox && (
            <>
              <div className="inbox-nav-head">Mailboxes</div>
              {myMailboxes.map((b) => {
                const n = (q.data ?? []).filter((m) => m.mailbox_id === b.id && live(m) && isUnread(m)).length;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className={`inbox-nav-item${mailbox?.id === b.id ? " on" : ""}`}
                    title={b.shared ? "Shared team mailbox" : "Your own mailbox"}
                    onClick={() => {
                      setPickedMailbox(b.id);
                      try {
                        localStorage.setItem("inbox.mailbox", b.id);
                      } catch {
                        /* private mode */
                      }
                      setOpenId(null);
                      pickFolder("all");
                    }}
                  >
                    <span className={`inbox-dot ${b.shared ? "mb-shared" : "mb-own"}`} />
                    <span className="inbox-nav-label">{b.display_name || b.email}</span>
                    {n > 0 && <span className="inbox-count">{n}</span>}
                  </button>
                );
              })}
            </>
          )}
          <div className="inbox-nav-head">To do</div>
          {VIEWS.filter((v) => teamOn || !TEAM_VIEWS.includes(v.key)).map((v) => {
            const n = viewCount(v.key);
            return (
              <button
                key={v.key}
                type="button"
                className={`inbox-nav-item${folder === "all" && view === v.key ? " on" : ""}`}
                onClick={() => pickView(v.key)}
              >
                <span className={`inbox-dot view-${v.key}`} />
                <span className="inbox-nav-label">{v.label}</span>
                {n > 0 && <span className="inbox-count">{n}</span>}
              </button>
            );
          })}
          {view === "job" && folder === "all" && (
            <select className="inbox-nav-select" value={jobFilter} onChange={(e) => setJobFilter(e.target.value)}>
              <option value="">Every shipment</option>
              {linkedJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {jobLabel(j)}
                </option>
              ))}
            </select>
          )}
          {[
            { head: "By who", list: folders.filter((f) => BY_WHO.includes(f.key)) },
            { head: "Mail folders", list: folders.filter((f) => !BY_WHO.includes(f.key)) },
          ].map((g) => (
            <Fragment key={g.head}>
              <div className="inbox-nav-head">{g.head}</div>
              {g.list.map((f) => {
                const n = folderCount(f.key);
                return (
                  <button
                    key={f.key}
                    type="button"
                    className={`inbox-nav-item${folder === f.key && view === "all" ? " on" : ""}`}
                    onClick={() => pickFolder(f.key)}
                  >
                    <span className={`inbox-dot cat-${f.key}`} />
                    <span className="inbox-nav-label">{f.label}</span>
                    {n > 0 && <span className="inbox-count">{n}</span>}
                  </button>
                );
              })}
            </Fragment>
          ))}
          {mailbox && foldersQ.isSuccess && (
            <>
              <div className="inbox-nav-fold">
                <button
                  type="button"
                  className="inbox-nav-head"
                  aria-expanded={foldersOpen}
                  onClick={() => {
                    const v = !foldersOpen;
                    setFoldersOpen(v);
                    if (!v) setEditFolders(false);
                    try {
                      localStorage.setItem("inbox.foldersOpen", v ? "1" : "0");
                    } catch {
                      /* private mode */
                    }
                  }}
                >
                  {foldersOpen ? "▾" : "▸"} Your Outlook folders
                  {!foldersOpen && myFolders.length > 0 && <span className="muted"> ({myFolders.length})</span>}
                </button>
                {foldersOpen && ownFolders.length > 0 && (
                  <button
                    type="button"
                    className="link-btn inbox-nav-edit"
                    onClick={() => setEditFolders((v) => !v)}
                    title="Show or hide your folders here"
                  >
                    {editFolders ? "Done" : "Edit"}
                  </button>
                )}
              </div>
              {foldersOpen &&
                (editFolders
                  ? ownFolders.map((f) => (
                      <label key={f.path} className="inbox-nav-item inbox-nav-check" style={{ paddingLeft: 12 + folderDepth(f) * 14 }}>
                        <input
                          type="checkbox"
                          checked={!f.hidden_by_user}
                          onChange={(e) => {
                            const hidden = !e.target.checked;
                            if (hidden && folder === `f:${f.path}`) setFolder("all");
                            setHidden.mutate(
                              { mailboxId: f.mailbox_id, path: f.path, hidden },
                              { onError: (err) => error(err instanceof Error ? err.message : "Could not change the folder") },
                            );
                          }}
                        />
                        {f.name}
                      </label>
                    ))
                  : myFolders.map((f) => {
                      const key = `f:${f.path}` as Folder;
                      const n = folderCount(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          className={`inbox-nav-item${folder === key ? " on" : ""}`}
                          style={{ paddingLeft: 12 + folderDepth(f) * 14 }}
                          title={f.backlog ? `${f.path}: ${f.backlog} older emails still coming in` : f.path}
                          onClick={() => pickFolder(key)}
                        >
                          <span className="inbox-dot cat-folder" />
                          <span className="inbox-nav-label">{f.name}</span>
                          {n > 0 && <span className="inbox-count">{n}</span>}
                        </button>
                      );
                    }))}
              {foldersOpen && editFolders && (
                <p className="hint inbox-nav-hint">Hidden folders stay in Outlook and keep syncing; tick to show again.</p>
              )}
              {foldersOpen && !editFolders && (
                <button
                  type="button"
                  className="inbox-nav-item muted"
                  onClick={() => setNewFolder(true)}
                  title="Create a folder in your mailbox (Outlook shows it too)"
                >
                  + New folder
                </button>
              )}
            </>
          )}
          <div className="inbox-nav-foot">
            {alertsSupported() && (
              <button
                type="button"
                className={`inbox-nav-item${alerts ? " on" : ""}`}
                onClick={() => void toggleAlerts()}
                title="A pop-up from your browser when new mail arrives, on any Motion page"
              >
                {alerts ? "🔔 Desktop alerts on" : "🔕 Desktop alerts off"}
              </button>
            )}
            {mailbox && (
              <button
                type="button"
                className="inbox-nav-item"
                onClick={() => setShowMailbox(true)}
                title="Your mailbox: connection, two-way with Outlook"
              >
                ✉ Mailbox{(mailbox.last_error || mailbox.push_error) && <span className="inbox-count warn">!</span>}
              </button>
            )}
            {mailbox && (
              <button type="button" className="inbox-nav-item" onClick={() => setShowRules(true)} title="Rules: what Motion does with new mail">
                ⚙ Rules
              </button>
            )}
            <button type="button" className="inbox-nav-item" onClick={() => setShowKeys(true)} title="Keyboard shortcuts (?)">
              ⌨ Keyboard shortcuts
            </button>
          </div>
        </nav>

        <div className="inbox-list">
          {folder === "scheduled" ? (
            <ScheduledList needle={needle} />
          ) : folder === "drafts" ? (
            draftRows.length === 0 ? (
              <EmptyState>No drafts. Emails you start and close without sending are kept here.</EmptyState>
            ) : (
              draftRows.map((d) => (
                <div
                  key={d.id}
                  role="button"
                  tabIndex={0}
                  className="inbox-row"
                  title="Carry on writing this email"
                  onClick={() => openDraft(d)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") openDraft(d);
                  }}
                >
                  <div className="inbox-row-gutter">
                    <span className="inbox-dot cat-draft" />
                  </div>
                  <div className="inbox-row-main">
                    <div className="inbox-row-top">
                      <span className="inbox-from">To: {d.to_emails || "(no recipient yet)"}</span>
                      <span className="inbox-date">{shortDate(d.updated_at)}</span>
                    </div>
                    <div className="inbox-subject">
                      {d.attachments.length > 0 && <span title="Attachments">📎 </span>}
                      {d.subject || "(no subject)"}
                    </div>
                    <div className="inbox-meta">
                      <span className="inbox-chip needs">Draft</span>
                      {d.reply_to_id && <span className="inbox-chip">{d.reply_all ? "Reply all" : "Reply"}</span>}
                      {d.forward_id && <span className="inbox-chip">Forward</span>}
                      <span className="inbox-snippet">{htmlToText(d.body_html).replace(/\s+/g, " ").slice(0, 160)}</span>
                    </div>
                  </div>
                </div>
              ))
            )
          ) : folder === "sent" ? (
            sentQ.isLoading ? (
              <Loading />
            ) : sentQ.isError ? (
              <ErrorNote error={sentQ.error} />
            ) : sentRows.length === 0 ? (
              <EmptyState>Nothing sent yet.</EmptyState>
            ) : (
              sentRows.map((s) => (
                <div
                  key={`${s.source}-${s.id}`}
                  role="button"
                  tabIndex={0}
                  className={`inbox-row${openSent?.id === s.id ? " on" : ""}`}
                  onClick={() => setOpenSent(s)}
                  onDoubleClick={() => {
                    setOpenSent(s);
                    setExpanded(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setOpenSent(s);
                  }}
                >
                  <div className="inbox-row-gutter">
                    <span className={`inbox-dot ${DELIVERY[deliveryKey(s.status)].dot}`} title={DELIVERY[deliveryKey(s.status)].label} />
                  </div>
                  <div className="inbox-row-main">
                    <div className="inbox-row-top">
                      <span className="inbox-from">To: {s.to_emails.join(", ") || "—"}</span>
                      <span className="inbox-date">{shortDate(s.sent_at)}</span>
                    </div>
                    <div className="inbox-subject">{s.subject || "(no subject)"}</div>
                    <div className="inbox-meta">
                      <DeliveryChip status={s.status} />
                      <span className="inbox-chip">{SOURCE_LABEL[s.source]}</span>
                      {s.job_reference && <span className="inbox-chip job">{s.job_reference}</span>}
                      {s.quote_reference && <span className="inbox-chip job">{s.quote_reference}</span>}
                      {s.preview && <span className="inbox-snippet">{s.preview}</span>}
                    </div>
                  </div>
                </div>
              ))
            )
          ) : q.isLoading ? (
            <Loading />
          ) : q.isError ? (
            <ErrorNote error={q.error} />
          ) : rows.length === 0 ? (
            <EmptyState>
              {all.length === 0 ? "No mail yet, it arrives with the next sync." : "Nothing here."}
            </EmptyState>
          ) : (
            <>
            {organiseOn && checked.size > 0 && (
              <BulkBar
                ids={rows.filter((m) => checked.has(m.id)).map((m) => m.id)}
                rows={rows}
                folder={folder}
                actions={actions}
                onAll={() => setChecked(new Set(rows.map((m) => m.id)))}
                onClear={() => setChecked(new Set())}
              />
            )}
            {rows.map((m) => (
              <div
                key={m.id}
                role="button"
                tabIndex={0}
                className={`inbox-row${m.id === open?.id ? " on" : ""}${isUnread(m) ? " unread" : ""}${
                  checked.has(m.id) ? " checked" : ""
                }`}
                onClick={() => select(m)}
                onDoubleClick={() => {
                  select(m);
                  setExpanded(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    select(m);
                  }
                }}
              >
                <div className="inbox-row-gutter">
                  {organiseOn && (
                    <input
                      type="checkbox"
                      className="inbox-check"
                      checked={checked.has(m.id)}
                      title="Select (to archive, delete, flag… several at once)"
                      aria-label="Select this email"
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onChange={() => toggleChecked(m.id)}
                    />
                  )}
                  <span className={`inbox-dot cat-${cat(m)}`} title={CATEGORY_LABEL[cat(m)]} />
                  <button
                    type="button"
                    className="inbox-task-btn"
                    title="Create a task from this email"
                    aria-label="Create a task from this email"
                    onClick={(e) => {
                      e.stopPropagation();
                      setTasking(m);
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="3" y="5" width="18" height="16" rx="2" />
                      <path d="M3 9h18" />
                      <path d="M8 14l2.5 2.5L16 11" />
                    </svg>
                  </button>
                </div>
                <div className="inbox-row-main">
                <div className="inbox-row-top">
                  <span className="inbox-from">
                    {m.direction === "out"
                      ? `To: ${m.to_emails[0] ?? ""}`
                      : m.from_name || m.from_email || "(unknown sender)"}
                  </span>
                  {organiseOn && (
                    <button
                      type="button"
                      className={`inbox-flag${m.flagged ? " on" : ""}`}
                      title={m.flagged ? "Remove the flag" : "Flag (find it under Views › Flagged)"}
                      aria-label={m.flagged ? "Remove the flag" : "Flag this email"}
                      onClick={(e) => {
                        e.stopPropagation();
                        actions.flag([m.id], !m.flagged);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      {m.flagged ? "⚑" : "⚐"}
                    </button>
                  )}
                  <span className="inbox-date">{shortDate(m.sent_at)}</span>
                </div>
                <div className="inbox-subject">
                  {m.has_attachments && <span title="Attachments">📎 </span>}
                  {m.subject || "(no subject)"}
                </div>
                <div className="inbox-meta">
                  {m.ai_priority === "high" && m.direction === "in" && (
                    <span className="inbox-chip ai-high" title="Motion AI: high priority">
                      High
                    </span>
                  )}
                  {m.ai_category && m.ai_category !== "other" && (
                    <span className={`inbox-chip ai ai-${m.ai_category}`} title="Motion AI's type for this email">
                      {AI_CATEGORY_LABEL[m.ai_category]}
                    </span>
                  )}
                  {m.record_name && <span className={`inbox-chip cat-${cat(m)}`}>{m.record_name}</span>}
                  {m.job_reference && <span className="inbox-chip job">{m.job_reference}</span>}
                  {(m.labels ?? []).map((l) => (
                    <span key={l} className="inbox-chip label" title="Label">
                      {l}
                    </span>
                  ))}
                  {m.quote_reference && m.quote_reference !== m.job_reference && (
                    <span className="inbox-chip quote" title="Linked quotation">
                      {m.quote_reference}
                    </span>
                  )}
                  {checkSafety(m).suspicious && (
                    <span className="inbox-chip warn" title={checkSafety(m).reasons.join(". ")}>
                      ⚠ Suspicious
                    </span>
                  )}
                  {needsReply(m, lastOut) && !parked(m) && <span className="inbox-chip needs">Needs reply</span>}
                  {teamOn &&
                    (() => {
                      const th = threadOf(m);
                      if (!th) return null;
                      const who = th.assigned_to ? staff.find((p) => p.id === th.assigned_to) : undefined;
                      return (
                        <>
                          {th.assigned_to && (
                            <span className="inbox-chip owner" title={`Owner: ${personName(who)}`}>
                              {th.assigned_to === me ? "Mine" : personName(who).split(/[\s@]/)[0]}
                            </span>
                          )}
                          {th.status !== "open" && <span className={`inbox-chip st-${th.status}`}>{STATUS_LABEL[th.status]}</span>}
                        </>
                      );
                    })()}
                  {m.direction === "out" && <span className="inbox-chip">Sent</span>}
                  {(() => {
                    const fu = followOf(m);
                    if (!fu) return null;
                    return followDue(m) ? (
                      <span className="inbox-chip needs" title="Your follow-up on this conversation is due">
                        Follow-up due
                      </span>
                    ) : (
                      <span className="inbox-chip" title={`Follow up on ${formatDateTime(fu.due_at)}${fu.if_no_reply ? " if nobody replies" : ""}`}>
                        ⏰ {shortDate(fu.due_at)}
                      </span>
                    );
                  })()}
                  {isSnoozed(m) && <span className="inbox-chip">Snoozed until {shortDate(m.snoozed_until as string)}</span>}
                  {backFromSnooze(m) && <span className="inbox-chip job">Back from snooze</span>}
                  {m.archived_at && folder !== "archive" && <span className="inbox-chip">Archived</span>}
                  {inOwnFolder(m) && ownKey === null && <span className="inbox-chip">📁 {folderLabel(foldersQ.data, m.folder)}</span>}
                  {m.ai_summary ? (
                    <span className="inbox-snippet ai" title={m.snippet ?? undefined}>
                      ✦ {view === "outstanding" && m.ai_ask ? `Asks: ${m.ai_ask}` : m.ai_summary}
                    </span>
                  ) : (
                    m.snippet && <span className="inbox-snippet">{m.snippet}</span>
                  )}
                </div>
                </div>
              </div>
            ))}
            </>
          )}
        </div>

        <div
          className="inbox-splitter"
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize · double-click to reset"
          onMouseDown={startResize}
          onDoubleClick={() => {
            setListWidth(380);
            try {
              localStorage.removeItem("inbox-list-width");
            } catch {
              /* storage unavailable */
            }
          }}
        />

        <div className="inbox-reader">
          {folder === "sent" && openSent && (
            <div className="inbox-reader-bar">
              {expanded ? (
                <button type="button" className="btn ghost small" onClick={() => setExpanded(false)} title="Close full view (Esc)">
                  ✕ Close
                </button>
              ) : (
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => setExpanded(true)}
                  title="Open the email full width (or double-click it in the list)"
                >
                  ⤢ Full view
                </button>
              )}
            </div>
          )}
          {folder === "scheduled" ? (
            <EmptyState>Each email goes at its time, from your mailbox. Cancel one to change it in Drafts.</EmptyState>
          ) : folder === "drafts" ? (
            <EmptyState>Click a draft to carry on writing it.</EmptyState>
          ) : folder === "sent" ? (
            openSent ? (
              <SentReader key={`${openSent.source}-${openSent.id}`} mail={openSent} />
            ) : (
              <EmptyState>Pick a sent email to see it and whether it was delivered.</EmptyState>
            )
          ) : open ? (
            <Reader
              key={open.id}
              msg={open}
              team={teamOn ? <ThreadTeam msg={open} thread={threadOf(open)} /> : undefined}
              followup={<FollowUpBar msg={open} followup={followOf(open)} />}
              thread={all.filter((m) => open.thread_key && m.thread_key === open.thread_key && m.id !== open.id)}
              jobs={jobs}
              replyDraft={drafts.find((d) => d.reply_to_id === open.id)}
              lastOut={lastOut}
              organise={organiseOn ? actions : undefined}
              onOpen={(id) => {
                const m = all.find((x) => x.id === id);
                if (m) select(m);
              }}
              onReply={(parsed, replyAll, aiDraft) => startReply(open, parsed, replyAll, aiDraft)}
              onForward={(parsed) => setCompose({ forward: open, parsed })}
              onTask={() => setTasking(open)}
              viewToggle={
                expanded ? (
                  <button type="button" className="btn ghost small" onClick={() => setExpanded(false)} title="Close full view (Esc)">
                    ✕ Close
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn ghost small"
                    onClick={() => setExpanded(true)}
                    title="Open the email full width (or double-click it in the list)"
                  >
                    ⤢ Full view
                  </button>
                )
              }
            />
          ) : (
            <EmptyState>Pick a message.</EmptyState>
          )}
        </div>
      </div>

      {tasking && (
        <TaskEditModal
          key={tasking.id}
          task={null}
          defaults={{
            title: `Email: ${tasking.subject || "(no subject)"}`,
            body: [
              `From ${tasking.from_name ? `${tasking.from_name} <${tasking.from_email ?? ""}>` : tasking.from_email ?? ""}, ${formatDateTime(tasking.sent_at)}`,
              tasking.snippet ?? "",
            ]
              .filter(Boolean)
              .join("\n\n"),
            job_id: tasking.job_id,
            client_id: tasking.record_kind === "client" ? tasking.record_id : null,
            lead_id: tasking.record_kind === "lead" ? tasking.record_id : null,
            supplier_id: tasking.record_kind === "supplier" ? tasking.record_id : null,
          }}
          onClose={() => setTasking(null)}
        />
      )}
      {showKeys && (
        <Modal title="Keyboard shortcuts" onClose={() => setShowKeys(false)}>
          <table className="inbox-keys">
            <tbody>
              {KEYS.map(([keys, what]) => (
                <tr key={what}>
                  <td>
                    {keys.split(" ").map((x) => (
                      <kbd key={x}>{x}</kbd>
                    ))}
                  </td>
                  <td>{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">Shortcuts work in the Inbox while you're not typing in a box. Archive, delete, flag and mark unread act on the ticked emails when some are ticked.</p>
        </Modal>
      )}
      {compose && (
        <ComposeModal
          {...compose}
          draftsOn={draftsOn}
          jobs={jobs}
          book={book}
          onClose={() => setCompose(null)}
        />
      )}
    </>
  );
}

/** The Inbox's keyboard shortcuts, as listed in the help (?). */
const KEYS: [string, string][] = [
  ["j ↓", "Next email"],
  ["k ↑", "Previous email"],
  ["Enter", "Open full view"],
  ["Esc", "Close full view"],
  ["r", "Reply"],
  ["a", "Reply all"],
  ["f", "Forward"],
  ["c", "New email"],
  ["e", "Archive (in Archive: move back to the inbox)"],
  ["# Delete", "Delete (in Trash: restore)"],
  ["s", "Flag / remove the flag"],
  ["u", "Mark unread"],
  ["x", "Tick / untick the open email"],
  ["g s", "Go to Sent"],
  ["g i", "Go to the Inbox (All mail)"],
  ["g d", "Go to Drafts"],
  ["g a", "Go to Archive"],
  ["g t", "Go to Trash"],
  ["g z", "Go to Snoozed"],
  ["/", "Search"],
  ["?", "These shortcuts"],
];

/** Archive / Trash / Flag / Snooze / Read (0182), on one email or several. */
interface OrganiseActions {
  archive: (ids: string[]) => void;
  unarchive: (ids: string[]) => void;
  remove: (ids: string[]) => void;
  restore: (ids: string[]) => void;
  flag: (ids: string[], on: boolean) => void;
  read: (ids: string[], on: boolean) => void;
  snooze: (ids: string[], until: Date | null) => void;
  /** Two-way (0227): move to one of your folders on the mail server. */
  move?: (ids: string[], path: string, label: string) => void;
  /** Your folders, when two-way is on (else empty: no Move to…). */
  folders?: MailboxFolder[];
}

/** New folder: created on the mail server only when you ask for it here. */
function NewFolderModal({ folders, onClose }: { folders: MailboxFolder[]; onClose: () => void }) {
  const create = useCreateMailFolder();
  const { toast, error } = useToast();
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await create.mutateAsync({ name: name.trim(), parent: parent || null });
      toast(`Folder "${name.trim()}" created`);
      onClose();
    } catch (err) {
      error(err instanceof Error ? err.message : "Could not create the folder");
    }
  }
  return (
    <Modal title="New folder" onClose={onClose}>
      <form onSubmit={submit} className="inbox-connect-form">
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={120} />
        </label>
        <label className="field">
          <span>Inside</span>
          <select value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">(top level)</option>
            {folders.map((f) => (
              <option key={f.path} value={f.path}>
                {"   ".repeat(folderDepth(f)) + f.name}
              </option>
            ))}
          </select>
        </label>
        <p className="hint">The folder is made in your mailbox, so Outlook shows it too.</p>
        <div>
          <button className="btn" disabled={create.isPending || !name.trim()}>
            {create.isPending ? "Creating…" : "Create folder"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** How deep a folder sits ("Clients/2026" is one level down). */
function folderDepth(f: MailboxFolder): number {
  return f.delim ? f.path.split(f.delim).length - 1 : 0;
}
function folderLabel(folders: MailboxFolder[] | undefined, path: string | null | undefined): string {
  return folders?.find((f) => f.path === path)?.name ?? path ?? "";
}

/** Move to: the Inbox or one of your own folders (two-way, 0227). */
function MoveMenu({
  folders,
  current,
  onPick,
}: {
  folders: MailboxFolder[];
  current?: string | null;
  onPick: (path: string, label: string) => void;
}) {
  return (
    <select
      className="inbox-snooze"
      value=""
      title="File it in one of your folders (Outlook shows it there too)"
      onChange={(e) => {
        const v = e.target.value;
        if (!v) return;
        onPick(v, v === "INBOX" ? "the Inbox" : folderLabel(folders, v));
      }}
    >
      <option value="">📁 Move to…</option>
      {(current ?? "").toUpperCase() !== "INBOX" && <option value="INBOX">Inbox</option>}
      {folders
        .filter((f) => f.path !== current)
        .map((f) => (
          <option key={f.path} value={f.path}>
            {"\u00a0\u00a0\u00a0".repeat(folderDepth(f)) + f.name}
          </option>
        ))}
    </select>
  );
}

/** Connect your own mailbox (0227): its address and password, tested on the mail server. */
function MailboxConnectForm({ email: startEmail, onDone }: { email?: string; onDone?: () => void }) {
  const connect = useConnectMailbox();
  const { toast, error } = useToast();
  const [email, setEmail] = useState(startEmail ?? "");
  const [password, setPassword] = useState("");
  const [more, setMore] = useState(false);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("993");
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await connect.mutateAsync({
        email: email.trim(),
        password,
        host: host.trim() || undefined,
        port: Number(port) || undefined,
      });
      setPassword("");
      toast(`Mailbox connected (${r.folders} folder${r.folders === 1 ? "" : "s"}). Your mail starts coming in now.`);
      onDone?.();
    } catch (err) {
      error(err instanceof Error ? err.message : "Could not connect the mailbox");
    }
  }
  return (
    <form onSubmit={submit} className="inbox-connect-form">
      <label className="field">
        <span>Email address</span>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@expac.co.za" required autoComplete="username" />
      </label>
      <label className="field">
        <span>Mailbox password</span>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
      </label>
      {more ? (
        <>
          <label className="field">
            <span>Mail server (IMAP)</span>
            <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="Leave empty for ExPac's mail server" />
          </label>
          <label className="field">
            <span>Port</span>
            <input value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
          </label>
        </>
      ) : (
        <button type="button" className="link-btn" onClick={() => setMore(true)} style={{ justifySelf: "start" }}>
          Another mail server?
        </button>
      )}
      <p className="hint">
        Motion signs in to the mailbox to read your mail and folders. The password is kept encrypted and only the
        server can read it. Nobody else in Motion sees this mailbox, only mail you link to a shipment.
      </p>
      <div>
        <button className="btn" disabled={connect.isPending}>
          {connect.isPending ? "Testing the login…" : "Connect mailbox"}
        </button>
      </div>
    </form>
  );
}

/** No mailbox on this login yet. */
function MailboxConnect() {
  return (
    <div className="panel" style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>Connect your mailbox</h2>
      <p>
        The Inbox shows your own mailbox, with all your Outlook folders. Connect it once with its address and password.
      </p>
      <MailboxConnectForm />
    </div>
  );
}

/** Inbox › Mailbox: the connection, its folders, and two-way with Outlook. */
function MailboxPanel({ mailbox, folders, me, onClose }: { mailbox: Mailbox; folders: MailboxFolder[]; me: string | null; onClose: () => void }) {
  const update = useUpdateMailbox();
  const isAdmin = useMyProfile().data?.role === "admin";
  // Connection and two-way stay with the owner (or an admin for an unowned one).
  const isOwner = mailbox.owner_id ? mailbox.owner_id === me : isAdmin;
  const { toast, error } = useToast();
  const [reconnect, setReconnect] = useState(false);
  const synced = folders.filter((f) => !f.hidden);
  const backlog = synced.reduce((n, f) => n + (f.backlog || 0), 0);
  function setTwoWay(on: boolean) {
    update.mutate(
      { id: mailbox.id, patch: { write_back: on } },
      {
        onSuccess: () => {
          toast(on ? "Two-way is on: what you do here happens in Outlook too" : "Two-way is off: changes stay in Motion");
          if (on) void pushInbox();
        },
        onError: (e) => error(e instanceof Error ? e.message : "Could not change the setting"),
      },
    );
  }
  return (
    <Modal title={isOwner ? "Your mailbox" : "Shared mailbox"} onClose={onClose}>
      <p>
        <strong>{mailbox.email}</strong>
        <br />
        <span className="muted">
          {mailbox.secret_id ? mailbox.imap_host || "ExPac's mail server" : "Connected through the company's mail settings"}
          {" · "}
          {mailbox.last_sync_at ? `synced ${formatDateTime(mailbox.last_sync_at)}` : "not synced yet"}
        </span>
      </p>
      {mailbox.last_error && <p className="inbox-error-note">Last sync failed: {mailbox.last_error}</p>}
      <p className="muted">
        {synced.length} folder{synced.length === 1 ? "" : "s"} synced
        {backlog > 0 ? ` · ${backlog} older emails still coming in (a batch every minute)` : ""}
      </p>

      <MailboxMembers mailbox={mailbox} isAdmin={isAdmin} />

      {isOwner && (
        <>
      <h3>Two-way with Outlook</h3>
      <label className="inbox-check-row">
        <input type="checkbox" checked={mailbox.write_back} disabled={update.isPending} onChange={(e) => setTwoWay(e.target.checked)} />
        Make my changes on the mail server too
      </label>
      <p className="hint">
        On: reading, marking unread, flagging, archiving, deleting, spam and moving to a folder here do the same in
        Outlook, and mail you send from Motion shows in Outlook's Sent Items. Off: those stay in Motion only. Either
        way, what you do in Outlook shows here.
      </p>
      {mailbox.write_back && mailbox.push_error && <p className="inbox-error-note">Last update of the mail server failed: {mailbox.push_error}</p>}
      {mailbox.write_back && mailbox.last_push_at && !mailbox.push_error && (
        <p className="muted">Mail server last updated {formatDateTime(mailbox.last_push_at)}.</p>
      )}

      <h3>Connection</h3>
      {reconnect ? (
        <MailboxConnectForm email={mailbox.email} onDone={() => setReconnect(false)} />
      ) : (
        <button type="button" className="btn outline small" onClick={() => setReconnect(true)}>
          {mailbox.secret_id ? "Change the password or mailbox" : "Connect with its own password"}
        </button>
      )}
        </>
      )}
    </Modal>
  );
}

/** Snooze: later today / tomorrow / next week, or a date and time. */
function SnoozeMenu({ onPick }: { onPick: (until: Date) => void }) {
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState("");
  if (custom) {
    const at = value ? new Date(value) : null;
    const ok = !!at && !isNaN(at.getTime()) && at.getTime() > Date.now();
    return (
      <span className="inbox-snooze-custom">
        <input type="datetime-local" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
        <button
          type="button"
          className="btn small outline"
          disabled={!ok}
          onClick={() => {
            if (at && ok) onPick(at);
            setCustom(false);
            setValue("");
          }}
        >
          Snooze
        </button>
        <button type="button" className="btn ghost small" onClick={() => setCustom(false)} aria-label="Cancel">
          ✕
        </button>
      </span>
    );
  }
  return (
    <select
      className="inbox-snooze"
      value=""
      title="Hide it until later; it comes back to the top as unread"
      onChange={(e) => {
        const v = e.target.value;
        if (v === "custom") setCustom(true);
        else if (v) onPick(new Date(v));
      }}
    >
      <option value="">⏰ Snooze…</option>
      {snoozeChoices().map((c) => (
        <option key={c.label} value={c.at.toISOString()}>
          {c.label}
        </option>
      ))}
      <option value="custom">Pick a date and time…</option>
    </select>
  );
}

/** Shown above the list while emails are ticked. */
function BulkBar({
  ids,
  rows,
  folder,
  actions,
  onAll,
  onClear,
}: {
  ids: string[];
  rows: InboxMessage[];
  folder: Folder;
  actions: OrganiseActions;
  onAll: () => void;
  onClear: () => void;
}) {
  const picked = rows.filter((m) => ids.includes(m.id));
  const anyUnread = picked.some(isUnread);
  const allFlagged = picked.length > 0 && picked.every((m) => m.flagged);
  return (
    <div className="inbox-bulk">
      <div className="inbox-bulk-head">
        <strong>{ids.length} selected</strong>
        {ids.length < rows.length && (
          <button type="button" className="link-btn" onClick={onAll}>
            Select all {rows.length}
          </button>
        )}
        <button type="button" className="btn ghost small" onClick={onClear} title="Clear the selection" style={{ marginLeft: "auto" }}>
          ✕
        </button>
      </div>
      <div className="inbox-bulk-actions">
        {folder === "trash" ? (
          <button type="button" className="btn small" onClick={() => actions.restore(ids)}>
            Restore
          </button>
        ) : (
          <>
            {folder === "archive" ? (
              <button type="button" className="btn small outline" onClick={() => actions.unarchive(ids)}>
                Move to inbox
              </button>
            ) : (
              <button type="button" className="btn small" onClick={() => actions.archive(ids)}>
                Archive
              </button>
            )}
            <button type="button" className="btn small outline warn" onClick={() => actions.remove(ids)}>
              Delete
            </button>
            <button type="button" className="btn small outline" onClick={() => actions.read(ids, anyUnread)}>
              {anyUnread ? "Mark read" : "Mark unread"}
            </button>
            <button type="button" className="btn small outline" onClick={() => actions.flag(ids, !allFlagged)}>
              {allFlagged ? "Remove flag" : "Flag"}
            </button>
            {folder === "snoozed" ? (
              <button type="button" className="btn small outline" onClick={() => actions.snooze(ids, null)}>
                Unsnooze
              </button>
            ) : (
              <SnoozeMenu onPick={(d) => actions.snooze(ids, d)} />
            )}
            {actions.move && !!actions.folders?.length && (
              <MoveMenu
                folders={actions.folders}
                current={folder.startsWith("f:") ? folder.slice(2) : folder === "all" ? "INBOX" : null}
                onPick={(path, label) => actions.move?.(ids, path, label)}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Delivery status (Resend events via /api/mail-webhook) as shown on Sent. */
const DELIVERY = {
  delivered: { label: "Delivered", dot: "cat-customer", chip: "cat-customer" },
  opened: { label: "Opened", dot: "cat-customer", chip: "cat-customer" },
  bounced: { label: "Bounced, not delivered", dot: "cat-bounced", chip: "needs" },
  sending: { label: "Sent, awaiting delivery", dot: "cat-unknown", chip: "" },
  saved: { label: "Sent (no delivery tracking)", dot: "cat-unknown", chip: "" },
} as const;
type DeliveryKey = keyof typeof DELIVERY;
function deliveryKey(status: string): DeliveryKey {
  const st = (status || "").toLowerCase();
  if (st === "delivered") return "delivered";
  if (st === "opened" || st === "clicked") return "opened";
  if (st === "bounced" || st === "failed" || st === "complained") return "bounced";
  if (st === "saved") return "saved";
  return "sending";
}
function DeliveryChip({ status }: { status: string }) {
  const d = DELIVERY[deliveryKey(status)];
  return <span className={`inbox-chip ${d.chip}`}>{d.label}</span>;
}
const SOURCE_LABEL: Record<SentMail["source"], string> = {
  inbox: "Inbox",
  outlook: "Outlook",
  shipment: "Shipment Comms",
  quote: "Quotation",
};

function SentReader({ mail }: { mail: SentMail }) {
  const navigate = useNavigate();
  return (
    <div className="inbox-read">
      {/* Frozen while the email scrolls: subject, sender, tags and the actions. */}
      <div className="inbox-read-top">
        <div className="inbox-read-head">
          <h3>{mail.subject || "(no subject)"}</h3>
          <div className="inbox-read-from">
            <strong>To: {mail.to_emails.join(", ") || "—"}</strong>
            <span className="muted"> · {formatDateTime(mail.sent_at)}</span>
          </div>
          {mail.cc_emails.length > 0 && (
            <div className="muted" style={{ fontSize: "0.78rem" }}>
              Cc: {mail.cc_emails.join(", ")}
            </div>
          )}
          <div className="inbox-read-tags">
            <DeliveryChip status={mail.status} />
            <span className="inbox-chip">{SOURCE_LABEL[mail.source]}</span>
            {mail.job_id && (
              <button
                type="button"
                className="btn ghost small"
                onClick={() => navigate(`/jobs/${mail.job_id}?comms=1`)}
              >
                Open shipment {mail.job_reference} ›
              </button>
            )}
            {mail.quote_id && (
              <button type="button" className="btn ghost small" onClick={() => navigate(`/quotes/${mail.quote_id}/view?comms=1`)}>
                Open quotation {mail.quote_reference} ›
              </button>
            )}
          </div>
          {mail.error && <p className="hint" style={{ color: "var(--orange-ink)" }}>{mail.error}</p>}
        </div>
      </div>
      <div className="inbox-body">
        {mail.body ? (
          <iframe
            title="Sent message"
            className="inbox-frame"
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            srcDoc={`<base target="_blank"><style>body{font-family:Aptos,Calibri,"Segoe UI",sans-serif;font-size:14px;color:#2e2e2e;margin:12px;word-wrap:break-word}img{max-width:100%;height:auto}</style>${
              /<[a-z][\s\S]*>/i.test(mail.body) ? mail.body : mail.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")
            }`}
          />
        ) : (
          <p className="muted">{mail.preview || "No body stored."}</p>
        )}
      </div>
    </div>
  );
}

/** Plain text (Motion AI's draft) as editor HTML: one div per line, a blank line between paragraphs. */
function textToHtml(text: string): string {
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .replace(/\r/g, "")
    .trim()
    .split(/\n{2,}/)
    .map((para) => para.split("\n").map((line) => `<div>${esc(line) || "<br>"}</div>`).join(""))
    .join("<div><br></div>");
}

/** A message's raw source, parsed once and shared (reader, conversation, shortcuts). */
function useParsed(m: InboxMessage) {
  return useQuery({
    queryKey: ["inbox_raw", m.raw_path],
    queryFn: () => parseRaw(m.raw_path as string),
    enabled: !!m.raw_path,
    staleTime: Infinity,
  });
}

/** Who wrote a message, as the conversation shows it. */
function senderLabel(m: InboxMessage): string {
  if (m.direction === "out") return m.from_name && !/^expac$/i.test(m.from_name) ? `${m.from_name} (ExPac)` : "ExPac";
  return m.from_name || m.from_email || "(unknown sender)";
}

/** One email's body: HTML (sized to fit, remote images held for unknown
 *  senders), else its text; then its attachments. */
function MessageBody({ msg }: { msg: InboxMessage }) {
  const update = useUpdateInboxMessage();
  const parsedQ = useParsed(msg);
  const parsed = parsedQ.data;
  const [showImages, setShowImages] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  // First open: keep a snippet + text so search and shipment linking can use it.
  useEffect(() => {
    if (!parsed || msg.snippet || msg.direction !== "in") return;
    const text = (parsed.text ?? (parsed.html ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!text) return;
    update.mutate({ id: msg.id, patch: { snippet: text.slice(0, 180), body_text: text.slice(0, 20000) } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed, msg.id]);

  const holdImages = (cat(msg) === "unknown" || msg.spam) && !showImages;
  const rawBody = parsed?.html ?? msg.body_html;
  const html = rawBody && holdImages ? holdRemoteImages(rawBody) : rawBody;
  const imagesHeld = !!rawBody && holdImages && /<img\b[^>]*\ssrc=("|')https?:/i.test(rawBody);
  const text = parsed?.text ?? msg.body_text;

  /** The email's own height, so the conversation reads as one page. */
  function fit() {
    const f = frame.current;
    const doc = f?.contentDocument;
    if (!f || !doc?.documentElement) return;
    f.style.height = `${Math.max(80, doc.documentElement.scrollHeight + 2)}px`;
  }

  return (
    <div className="inbox-msg-body">
      {imagesHeld && (
        <div className="inbox-images-bar">
          Images from this unknown sender are hidden.
          <button type="button" className="btn small outline" onClick={() => setShowImages(true)}>
            Show images
          </button>
        </div>
      )}
      {parsedQ.isLoading ? (
        <Loading />
      ) : parsedQ.isError ? (
        <ErrorNote error={parsedQ.error} />
      ) : html ? (
        <iframe
          ref={frame}
          title="Message"
          className="inbox-frame fit"
          // No scripts ever run; same-origin only lets Motion measure the email to size it.
          sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin"
          srcDoc={`<base target="_blank"><style>html,body{overflow:hidden}body{font-family:Aptos,Calibri,"Segoe UI",sans-serif;font-size:14px;color:#2e2e2e;margin:4px 2px;word-wrap:break-word}img{max-width:100%;height:auto}</style>${html}`}
          onLoad={() => {
            fit();
            const doc = frame.current?.contentDocument;
            doc?.querySelectorAll("img").forEach((img) => img.addEventListener("load", fit));
          }}
        />
      ) : text ? (
        <pre className="inbox-text">{text}</pre>
      ) : (
        <p className="muted">{msg.raw_path ? "This message has no text." : "The message body wasn't stored (too large)."}</p>
      )}
      {parsed && parsed.attachments.filter((a) => !a.inline).length > 0 && (
        <div className="inbox-attachments">
          {parsed.attachments
            .filter((a) => !a.inline)
            .map((a) => (
              <span key={a.url} className="inbox-attachment-wrap">
                <a href={a.url} download={a.name} className="inbox-attachment">
                  📎 {a.name}
                  <span className="muted"> {Math.max(1, Math.round(a.size / 1024))} KB</span>
                </a>
                {msg.job_id && <SaveToShipment msg={msg} att={a} />}
              </span>
            ))}
        </div>
      )}
    </div>
  );
}

/** One email in the conversation: a line until opened, then the whole email. */
function ConvoCard({
  msg,
  current,
  open,
  onToggle,
  onSelect,
}: {
  msg: InboxMessage;
  current?: boolean;
  open: boolean;
  onToggle?: () => void;
  onSelect?: () => void;
}) {
  const show = current || open;
  const name = senderLabel(msg);
  return (
    <div className={`inbox-card${current ? " current" : ""}${msg.direction === "out" ? " ours" : ""}${show ? " open" : ""}`}>
      <button
        type="button"
        className="inbox-card-head"
        onClick={current ? undefined : onToggle}
        disabled={current}
        aria-expanded={show}
      >
        <span className="inbox-avatar" aria-hidden>
          {name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 1).toUpperCase() || "?"}
        </span>
        <span className="inbox-card-who">
          <strong>{name}</strong>
          {msg.direction === "in" && msg.from_name && msg.from_email && <span className="muted"> &lt;{msg.from_email}&gt;</span>}
          {show ? (
            <span className="inbox-card-to muted">
              To: {msg.to_emails.join(", ") || "—"}
              {msg.cc_emails.length > 0 && ` · Cc: ${msg.cc_emails.join(", ")}`}
            </span>
          ) : (
            <span className="inbox-card-snippet muted">{msg.snippet || msg.subject}</span>
          )}
        </span>
        <span className="inbox-card-date muted">
          {msg.has_attachments && "📎 "}
          {formatDateTime(msg.sent_at)}
          {msg.deleted_at && <span className="inbox-chip">In Trash</span>}
        </span>
      </button>
      {show && <MessageBody msg={msg} />}
      {open && !current && onSelect && (
        <div className="inbox-card-foot">
          <button type="button" className="link-btn" onClick={onSelect}>
            Reply to / work on this email ›
          </button>
        </div>
      )}
    </div>
  );
}

const ANF_RE = /(arrival\s+notice|arrival\s+notification|notice\s+of\s+arrival|arrival\s+advice|cargo\s+arrival|pre-?\s?arrival|\bANF\b|\bA\/N\b)/i;
/** Document types offered when saving an attachment to its shipment. */
const SAVE_TYPES = ["Arrival Notification (ANF)", "Commercial Invoice", "Packing List", "HBL", "HAWB", "Bill of Lading / AWB", "Certificate of Origin", "Customs Release Note", "Customs", "Invoice", "Proof of Delivery", "Other"];

/** Save an email attachment to the linked shipment's Document Vault (an ANF
 *  also marks the shipment's customs file, 0231). */
function SaveToShipment({ msg, att }: { msg: InboxMessage; att: Parsed["attachments"][number] }) {
  const upload = useUploadShipmentDocument();
  const { toast, error } = useToast();
  const [saved, setSaved] = useState<string | null>(null);
  const guessAnf = ANF_RE.test(att.name) || ANF_RE.test(msg.subject ?? "");
  const types = guessAnf ? SAVE_TYPES : [...SAVE_TYPES.slice(1, 3), SAVE_TYPES[0], ...SAVE_TYPES.slice(3)];
  async function saveAs(docType: string) {
    if (!msg.job_id) return;
    try {
      const blob = await (await fetch(att.url)).blob();
      const file = new File([blob], att.name, { type: att.type || blob.type });
      await upload.mutateAsync({ jobId: msg.job_id, file, docType });
      setSaved(docType);
      toast(docType.startsWith("Arrival") ? "ANF saved to the shipment (customs file marked)" : `Saved to the shipment as ${docType}`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save the attachment");
    }
  }
  if (saved) return <span className="inbox-att-saved" title={`Saved as ${saved}`}>✓ Saved</span>;
  return (
    <MenuButton label={upload.isPending ? "Saving…" : "Save to shipment ▾"} title="Save this attachment to the shipment's Document Vault">
      {(close) =>
        types.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => {
              close();
              void saveAs(t);
            }}
          >
            {t === "Arrival Notification (ANF)" ? "As the carrier's ANF" : `As ${t}`}
          </button>
        ))
      }
    </MenuButton>
  );
}

/** A small menu under a button; closes on a pick or a click elsewhere. */
function MenuButton({ label, title, children }: { label: ReactNode; title?: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="inbox-menu" ref={box}>
      <button type="button" className="btn small outline" title={title} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
      </button>
      {open && <div className="inbox-menu-pop">{children(() => setOpen(false))}</div>}
    </div>
  );
}

/** The open email, as a conversation: one action bar; the thread oldest
 *  first with this email open and the reply under it; who the sender is
 *  (their shipments, quotes, what to do next) alongside. */
function Reader({
  msg,
  thread,
  jobs,
  replyDraft,
  lastOut,
  organise,
  onOpen,
  onReply,
  onForward,
  onTask,
  composer,
  viewToggle,
  team,
  followup,
}: {
  msg: InboxMessage;
  /** Your follow-up on the conversation (0297). */
  followup?: ReactNode;
  /** Owner, status and notes of the conversation (0295). */
  team?: ReactNode;
  /** Full view / Close, beside the subject. */
  viewToggle?: ReactNode;
  /** The reply being written to this email, shown under it. */
  composer?: ReactNode;
  lastOut: LastOut;
  /** A reply to this email already started (Drafts). */
  replyDraft?: InboxDraft;
  thread: InboxMessage[];
  jobs: Job[];
  /** Archive / Delete / Flag / Snooze (0182); absent until it's run. */
  organise?: OrganiseActions;
  /** Open another email of the conversation. */
  onOpen: (id: string) => void;
  onReply: (parsed: Parsed | undefined, replyAll: boolean, aiDraft?: string) => void;
  onForward: (parsed: Parsed | undefined) => void;
  /** Create a task from this email. */
  onTask: () => void;
}) {
  const update = useUpdateInboxMessage();
  const { toast, error } = useToast();
  const parsedQ = useParsed(msg);
  const parsed = parsedQ.data;
  const busy = !!msg.raw_path && parsedQ.isLoading;
  const [addingAs, setAddingAs] = useState(false);
  const qc = useQueryClient();
  const can = useCan();

  // Scam check on the whole email once it's loaded (the list only sees the sender).
  const safety = checkSafety(
    msg,
    parsed || msg.body_html || msg.body_text
      ? {
          html: parsed?.rawHtml ?? parsed?.html ?? msg.body_html,
          text: parsed?.text ?? msg.body_text,
          replyTo: parsed?.replyTo,
        }
      : undefined,
  );

  /* ---------- Motion AI: summary and a drafted reply (only when asked) ---------- */
  const [summary, setSummary] = useState<AiMailSummary | null>(null);
  const [aiBusy, setAiBusy] = useState<"summary" | "draft" | null>(null);
  const [instruction, setInstruction] = useState("");
  /** The conversation as text (each email loaded if it hasn't been yet). */
  async function aiInput(): Promise<AiMailInput> {
    const list = [...thread, msg].sort((a, b) => a.sent_at.localeCompare(b.sent_at)).slice(-10);
    const emails = await Promise.all(
      list.map(async (t) => {
        let p = t.raw_path ? qc.getQueryData<Parsed>(["inbox_raw", t.raw_path]) : undefined;
        if (!p && t.raw_path) {
          p = await qc
            .fetchQuery({ queryKey: ["inbox_raw", t.raw_path], queryFn: () => parseRaw(t.raw_path as string), staleTime: Infinity })
            .catch(() => undefined);
        }
        const text = p?.text || htmlToText(p?.html ?? t.body_html ?? "") || t.body_text || t.snippet || "";
        return {
          from: t.direction === "out" ? senderLabel(t) : `${t.from_name ?? ""} <${t.from_email ?? ""}>`.trim(),
          to: [...t.to_emails, ...t.cc_emails].join(", "),
          date: formatDateTime(t.sent_at),
          direction: t.direction,
          text,
          current: t.id === msg.id,
        };
      }),
    );
    return {
      subject: msg.subject ?? "",
      sender: {
        name: msg.from_name,
        email: msg.direction === "in" ? msg.from_email : msg.to_emails[0] ?? null,
        relation: msg.record_name ? `${CATEGORY_LABEL[cat(msg)]}: ${msg.record_name}` : CATEGORY_LABEL[cat(msg)],
      },
      emails,
    };
  }
  async function summarise() {
    setAiBusy("summary");
    try {
      setSummary(await summariseMail(await aiInput()));
    } catch (e) {
      error(e instanceof Error ? e.message : "Motion AI couldn't summarise this");
    } finally {
      setAiBusy(null);
    }
  }
  async function draftReply() {
    setAiBusy("draft");
    try {
      const r = await draftMailReply({ ...(await aiInput()), instruction: instruction.trim() || undefined });
      setInstruction("");
      onReply(parsed, false, textToHtml(r.reply));
      toast("Motion AI drafted a reply: read it and change what you need before sending");
    } catch (e) {
      error(e instanceof Error ? e.message : "Motion AI couldn't draft a reply");
    } finally {
      setAiBusy(null);
    }
  }
  function askChat() {
    const body = (parsed?.text ?? msg.body_text ?? "").trim().slice(0, 3000);
    const text = `About this email from ${senderLabel(msg)}, "${msg.subject || "(no subject)"}" (${formatDateTime(msg.sent_at)}):\n\n${body}\n\n`;
    window.dispatchEvent(new CustomEvent("motion-ai:ask", { detail: { text } }));
  }
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());

  // Wide enough: the sender panel sits alongside; else above the conversation.
  const root = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width >= 760));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The sender panel scrolls on its own, never taller than the visible
  // reading area, so its top never slides up under the header.
  useEffect(() => {
    const el = root.current;
    const scroller = el?.closest<HTMLElement>(".inbox-reader");
    if (!el || !scroller || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const pad = parseFloat(getComputedStyle(el).paddingBottom) || 0;
      el.style.setProperty("--side-h", `${Math.max(200, scroller.clientHeight - pad - 4)}px`);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, []);
  const [side, setSide] = useState(() => {
    try {
      return localStorage.getItem("inbox.side") !== "0";
    } catch {
      return true;
    }
  });
  // Narrow: folded until asked for, so the email comes first.
  const [sideNarrow, setSideNarrow] = useState(false);
  const showSide = wide ? side : sideNarrow;
  function toggleSide() {
    if (!wide) return setSideNarrow((v) => !v);
    setSide((v) => {
      try {
        localStorage.setItem("inbox.side", v ? "0" : "1");
      } catch {
        /* private mode */
      }
      return !v;
    });
  }

  async function patch(p: InboxMessagePatch, done: string) {
    try {
      await update.mutateAsync({ id: msg.id, patch: p });
      toast(done);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }

  const incoming = msg.direction === "in";
  const replied = !!msg.replied_at || msg.answered || !!(msg.thread_key && (lastOut.get(msg.thread_key) ?? "") > msg.sent_at);
  const needs = needsReply(msg, lastOut);
  const convo = [...thread, msg].sort((a, b) => a.sent_at.localeCompare(b.sent_at));
  const panel = (
    <SenderPanel
      msg={msg}
      jobs={jobs}
      text={parsed?.text ?? msg.body_text ?? ""}
      needs={needs}
      replied={replied}
      onTask={onTask}
      onAddAs={() => setAddingAs(true)}
    />
  );

  return (
    <div ref={root} className={`inbox-read v2${wide && showSide ? " with-side" : ""}`}>
      <div className="inbox-read-main">
        {/* Frozen while the conversation scrolls: subject and the actions. */}
        <div className="inbox-read-top">
          <div className="inbox-read-subject">
            <h3>{msg.subject || "(no subject)"}</h3>
            {convo.length > 1 && <span className="inbox-chip">{convo.length} emails</span>}
            <button type="button" className="btn ghost small inbox-side-toggle" onClick={toggleSide} title="Sender, shipments and quotes">
              {showSide ? "Hide details" : "Details"}
            </button>
            {viewToggle}
          </div>
          <div className="inbox-bar">
            {incoming && (
              <button
                type="button"
                className="btn small"
                onClick={() => onReply(parsed, false)}
                disabled={busy}
                title={replyDraft ? `Carry on with the reply you started (saved ${formatDateTime(replyDraft.updated_at)})` : "Reply (r)"}
              >
                {replyDraft ? "Continue draft" : "Reply"}
              </button>
            )}
            {incoming && !replyDraft && msg.to_emails.length + msg.cc_emails.length > 1 && (
              <button type="button" className="btn small outline" onClick={() => onReply(parsed, true)} disabled={busy} title="Reply all (a)">
                Reply all
              </button>
            )}
            <button type="button" className="btn small outline" onClick={() => onForward(parsed)} disabled={busy} title="Forward, with its attachments (f)">
              Forward
            </button>
            {incoming && organise && (
              <>
                <span className="inbox-bar-gap" />
                {msg.deleted_at ? (
                  <button type="button" className="btn small outline" onClick={() => organise.restore([msg.id])}>
                    Restore
                  </button>
                ) : (
                  <>
                    {msg.archived_at ? (
                      <button type="button" className="btn small outline" onClick={() => organise.unarchive([msg.id])} title="Back to the Inbox (e)">
                        Move to inbox
                      </button>
                    ) : (
                      <button type="button" className="btn small outline" onClick={() => organise.archive([msg.id])} title="Archive (e)">
                        Archive
                      </button>
                    )}
                    <button type="button" className="btn small outline warn" onClick={() => organise.remove([msg.id])} title="Move to Trash (Delete)">
                      Delete
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className={`btn small outline inbox-flag-btn${msg.flagged ? " inbox-flagged" : ""}`}
                  onClick={() => organise.flag([msg.id], !msg.flagged)}
                  title={msg.flagged ? "Remove the flag (s)" : "Flag (s)"}
                  aria-label={msg.flagged ? "Remove the flag" : "Flag"}
                >
                  {msg.flagged ? "⚑" : "⚐"}
                </button>
              </>
            )}
            {
              <MenuButton label="More ▾" title="Follow up, unread, snooze, move, spam, reply status">
                {(close) => (
                  <>
                    <FollowUpMenu msg={msg} onDone={close} />
                    {incoming && (
                    <>
                    {isUnread(msg) ? (
                      <button type="button" onClick={() => (close(), patch({ read_at: new Date().toISOString(), marked_unread: false }, "Marked read"))}>
                        Mark read
                      </button>
                    ) : (
                      <button type="button" onClick={() => (close(), patch({ read_at: null, marked_unread: true }, "Marked unread"))}>
                        Mark unread
                      </button>
                    )}
                    {needs ? (
                      <button type="button" onClick={() => (close(), patch({ done_at: new Date().toISOString() }, "Marked as no reply needed"))}>
                        No reply needed
                      </button>
                    ) : !replied ? (
                      <button type="button" onClick={() => (close(), patch({ done_at: null }, "Back on Needs reply"))}>
                        Needs reply
                      </button>
                    ) : null}
                    {msg.spam ? (
                      <button type="button" onClick={() => (close(), patch({ spam: false }, "Moved to the inbox"))}>
                        Not spam
                      </button>
                    ) : (
                      <button type="button" className="warn" onClick={() => (close(), patch({ spam: true }, "Moved to Spam"))}>
                        Spam
                      </button>
                    )}
                    {organise && !msg.deleted_at && (
                      <div className="inbox-menu-row">
                        {isSnoozed(msg) ? (
                          <button type="button" onClick={() => (close(), organise.snooze([msg.id], null))}>
                            Unsnooze
                          </button>
                        ) : (
                          <SnoozeMenu onPick={(d) => (close(), organise.snooze([msg.id], d))} />
                        )}
                      </div>
                    )}
                    {organise?.move && !!organise.folders?.length && !msg.deleted_at && (
                      <div className="inbox-menu-row">
                        <MoveMenu
                          folders={organise.folders}
                          current={msg.folder}
                          onPick={(path, label) => (close(), organise.move?.([msg.id], path, label))}
                        />
                      </div>
                    )}
                    </>
                    )}
                  </>
                )}
              </MenuButton>
            }
            <MenuButton label={aiBusy ? "✦ Working…" : "✦ Motion AI ▾"} title="Summarise this conversation or draft a reply">
              {(close) => (
                <>
                  <button type="button" disabled={!!aiBusy} onClick={() => (close(), void summarise())}>
                    Summarise the conversation
                  </button>
                  {incoming && (
                    <div className="inbox-menu-row inbox-ai-draft">
                      <textarea
                        rows={2}
                        value={instruction}
                        onChange={(e) => setInstruction(e.target.value)}
                        placeholder="What should the reply say? (optional, e.g. rate is R12 400, ETD Friday)"
                      />
                      <button type="button" className="btn small" disabled={!!aiBusy} onClick={() => (close(), void draftReply())}>
                        Draft a reply
                      </button>
                    </div>
                  )}
                  {can("motion_ai") && (
                    <button type="button" onClick={() => (close(), askChat())}>
                      Ask Motion AI something else…
                    </button>
                  )}
                </>
              )}
            </MenuButton>
          </div>
          {(isSnoozed(msg) || msg.deleted_at) && (
            <div className="inbox-bar-note muted">
              {msg.deleted_at ? "In Trash." : `Snoozed until ${formatDateTime(msg.snoozed_until as string)}.`}
            </div>
          )}
        </div>

        {!wide && showSide && <div className="inbox-side stacked">{panel}</div>}

        {safety.suspicious && (
          <div className="inbox-scam" role="alert">
            <strong>⚠ This email looks like a scam</strong>
            <ul>
              {safety.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <p>
              Don't click its links, open its attachments or pay anything. If it claims to be from a company you deal
              with, check with them another way (their number, or their website typed in yourself).
            </p>
            {incoming && !msg.spam && (
              <button type="button" className="btn small outline warn" onClick={() => patch({ spam: true }, "Moved to Spam")}>
                Move to Spam
              </button>
            )}
          </div>
        )}

        {(summary || aiBusy === "summary") && (
          <div className="inbox-ai-summary">
            <div className="inbox-ai-head">
              <strong>✦ Summary</strong>
              {summary && (
                <button type="button" className="btn ghost small" onClick={() => setSummary(null)} aria-label="Close the summary">
                  ✕
                </button>
              )}
            </div>
            {!summary ? (
              <p className="muted">Motion AI is reading the conversation…</p>
            ) : (
              <>
                <p>{summary.summary}</p>
                {summary.points.length > 0 && (
                  <ul className="inbox-ai-points">
                    {summary.points.map((x) => (
                      <li key={x}>{x}</li>
                    ))}
                  </ul>
                )}
                {summary.asks.length > 0 && (
                  <>
                    <div className="inbox-ai-label">They ask</div>
                    <ul>
                      {summary.asks.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  </>
                )}
                <div className="inbox-ai-label">Next step</div>
                <p>{summary.next_step}</p>
                {summary.warning && <p className="inbox-error-note">⚠ {summary.warning}</p>}
                <p className="hint">Written by Motion AI from the emails; check before acting on it.</p>
              </>
            )}
          </div>
        )}

        {team}
        {followup}
        <div className="inbox-convo2">
          {/* Newest email first, like Outlook. */}
          {[...convo].reverse().map((t) =>
            t.id === msg.id ? (
              <div key={t.id}>
                <ConvoCard msg={t} current open />
                {composer}
              </div>
            ) : (
              <ConvoCard
                key={t.id}
                msg={t}
                open={openIds.has(t.id)}
                onToggle={() =>
                  setOpenIds((s) => {
                    const n = new Set(s);
                    if (n.has(t.id)) n.delete(t.id);
                    else n.add(t.id);
                    return n;
                  })
                }
                onSelect={() => onOpen(t.id)}
              />
            ),
          )}
        </div>
      </div>
      {wide && showSide && <aside className="inbox-side">{panel}</aside>}
      {addingAs && <AddPartnerModal msg={msg} text={parsed?.text ?? msg.body_text ?? ""} onClose={() => setAddingAs(false)} />}
    </div>
  );
}
