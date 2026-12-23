import { useJobHouses, useSetDocumentHouse } from "../lib/houses";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import DateInput from "../components/DateInput";
import DataTable, { type DataColumn } from "../components/DataTable";
import TaskEditModal from "./ops/TaskEditModal";
import {
  BulkEditModal,
  EmptyState,
  ErrorNote,
  Loading,
  PageHeader,
  PageTools,
  RowActions,
  RowActionsHead,
  useDeepLinkReturn,
  useRowSelection,
  SearchInput,
} from "../components/common";
import StatusFilter from "./shipments/StatusFilter";
import { useToast } from "../components/Toast";
import {
  useCreateJob,
  useCreateQuoteForJob,
  useDeleteJob,
  useDuplicateJobQuote,
  useDeleteShipmentDocument,
  useJobs,
  useMarkJobMessagesRead,
  useOpsTasks,
  useJobTracking,
  useProfiles,
  useSetJobMilestone,
  refreshShipmentData,
  useShipmentDocuments,
  useUnreadMessages,
  useEmailsSentToday,
  useUpdateJob,
  useUpdateJobsBulk,
  useUpdateShipmentDocument,
  useUploadShipmentDocument,
  useCan,
  useDocumentTypes,
  useQuotes,
  useAgents,
  useClearingAgents,
  useDestinationAgents,
  useTransporters,
} from "../lib/hooks";
import DocumentDrop, { type DocumentDropHandle } from "./shipments/DocumentDrop";
import ConsolidateModal from "./wms/ConsolidateModal";
import { AddToMasterModal } from "./shipments/MasterLink";
import { KIND_LABEL, kindOf } from "../lib/masters";
import PodModal from "../components/PodModal";
import ShipmentQuickUpdate from "../components/ShipmentQuickUpdate";
import { notifyText, stepLabel, timelineDb, timelineSteps } from "../lib/timeline";
import StatusDateModal, { type StatusDateInput } from "../components/StatusDateModal";
import { ALL_STEPS } from "../lib/steps";
import { saveShipmentPod } from "../lib/pod";
import { useQueryClient } from "@tanstack/react-query";
import { useWmsConsols } from "../lib/wms";
import { useHubSync, wmsLeg, WMS_LEG_TONE, type HubSyncRow } from "../lib/wmsSync";
import { houseLabel, houseNo, masterLabel } from "./wms/WmsConsols";
import { consolModeFor } from "./wms/houseFromShipment";
import { getShipmentDocumentUrl } from "../lib/db";
import { DOCUMENT_TYPES_LIST, carrierLabel, docFitsMode } from "../lib/docTemplates";
import { formatDate, formatDateTime, newReference, portCode } from "../lib/format";
import { transshipPorts, type SailingLeg } from "../lib/legs";
import { LOCODES } from "../lib/locodes";
import { isTracked } from "../lib/tracking";
import { downloadXlsx } from "../lib/xlsx";
import {
  DELIVERED_STATUS,
  isShipmentComplete,
  DOCUMENT_TYPES,
  MILESTONE_BY_STATUS,
  SHIPMENT_STATUSES,
  shipmentStatusSlug,
  type Job,
  type JobPatch,
  type ShipmentDocument,
} from "../lib/types";
import CommsRail from "./shipments/CommsRail";
import { sharedWithPartner } from "../lib/partnerShipments";

/** The shipment's master bill field: "MAWB" for air/courier, "MBL" for
 *  sea, "Ref" otherwise. (House numbers, HAWB / HBL, are on the quotation.) */
export function docLabel(mode: string): string {
  if (mode.startsWith("Air") || mode.startsWith("Courier")) return "MAWB No";
  if (mode.startsWith("Sea")) return "MBL No";
  return "Ref No";
}

/** Port fields on a job hold just the UN/LOCODE (e.g. "ZADUR"), not the
 *  "CODE, City, Country" string used on the quote. */
export function codeOf(s: string | null | undefined): string {
  if (!s || !s.trim()) return "";
  const c = portCode(s);
  return c === "—" ? "" : c;
}

/* The Shipments board only edits four fields inline (notes + the three
   dates); everything else is read-only here and changed on the quotation.
   Each editable cell owns its draft so a background refetch never clobbers
   what's being typed. */
function JobTextCell({
  value,
  onCommit,
  placeholder,
}: {
  value: string | null | undefined;
  onCommit: (v: string) => void;
  placeholder?: string;
}) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  return (
    <input
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v !== (value ?? "")) onCommit(v);
      }}
      placeholder={placeholder}
    />
  );
}
/** Days from today (local) to a YYYY-MM-DD date; negative once it's passed. */
function daysUntil(date: string | null | undefined): number | null {
  if (!date) return null;
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const target = new Date(y, m - 1, d);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/** ETA is 5 days or less away, or already passed (arrived). */
function etaIsDue(eta: string | null | undefined): boolean {
  const n = daysUntil(eta);
  return n !== null && n <= 5;
}

/** Statuses at which clearance is done, nothing left to lodge before arrival. */
const CLEARED_STATUSES = new Set(["Released", "On-Delivery", "Delivered"]);

/**
 * ETA urgency on the Active board. "risk": ETA due (≤5 days / passed) with
 * work still outstanding, an open task, or not yet cleared (status before
 * Released). "due": ETA due but nothing outstanding. These are the shipments
 * where a pending clearance or delivery lodgement starts costing money.
 */
function etaUrgency(j: Job, hasOpenTask: boolean): "risk" | "due" | null {
  if (!etaIsDue(j.eta)) return null;
  const outstanding =
    hasOpenTask || !CLEARED_STATUSES.has(j.shipment_status ?? "");
  return outstanding ? "risk" : "due";
}

function JobDateCell({
  value,
  onCommit,
  title,
  iconTitle,
  className,
}: {
  value: string | null | undefined;
  onCommit: (v: string) => void;
  title?: string;
  iconTitle?: string;
  className?: string;
}) {
  return (
    <DateInput
      value={value ?? ""}
      className={className}
      title={title}
      iconTitle={iconTitle}
      onChange={onCommit}
    />
  );
}

/** "Previously 05/12/2026 (changed by live tracking 10/11/2026 22:02)". */
function prevLine(prev: string | null | undefined, at: string | null | undefined, source: string | null | undefined): string | null {
  if (!at) return null;
  const by = source === "tracking" ? " by live tracking" : source === "manual" ? " manually" : "";
  return `Previously ${prev ? formatDate(prev) : "blank"} (changed${by} ${formatDateTime(at)})`;
}

/** Calendar-icon hover on the ETD cell: the current ETD and what it replaced (0237). */
function etdHistory(j: Job): string {
  const now = j.etd ? `ETD ${formatDate(j.etd)}` : "No ETD yet";
  return [now, prevLine(j.etd_prev, j.etd_changed_at, j.etd_changed_source) ?? "No ETD change recorded"].join("\n");
}

/** ETA change lines for the calendar-icon hover: what it replaced (0234)
 *  and what the client was last told. */
function etaHistory(j: Job): string[] {
  return [
    j.eta ? `ETA ${formatDate(j.eta)}` : "No ETA yet",
    prevLine(j.eta_prev, j.eta_changed_at, j.eta_changed_source) ?? "No ETA change recorded",
    j.eta_told ? `Client last told ${formatDate(j.eta_told)} on ${formatDate(j.eta_told_at)}` : null,
  ].filter((s): s is string => !!s);
}

/** Tooltip line when the shipment's ETA is the one live tracking last
 *  reported (teal date + calendar), else null. */
function liveEta(j: Job, t: { eta: string | null; synced_at?: string | null; provider?: string | null } | undefined): string | null {
  if (!t?.eta || !j.eta || t.eta.slice(0, 10) !== j.eta.slice(0, 10)) return null;
  const how = t.provider === "ais" ? "vessel tracking" : "live tracking";
  return `Live ETA from ${how}` + (t.synced_at ? `, last sync ${formatDateTime(t.synced_at)}` : "");
}

/** Tooltip line when live tracking follows the shipment but has no ETA for
 *  it yet, so the date shown was typed in (faded teal calendar). */
function trackedNoEta(t: { eta: string | null; status?: string | null; provider?: string | null; synced_at?: string | null } | undefined): string | null {
  if (!t || t.eta) return null;
  const how = t.provider === "ais" ? "Vessel tracking" : "Live tracking";
  return `${how} has no ETA yet${t.status ? ` (${t.status})` : ""}, this date was typed in` +
    (t.synced_at ? `. Last sync ${formatDateTime(t.synced_at)}` : "");
}

/** Sailing legs for the board: tracked (0239), else typed in. */
function legsOf(j: Job, t: { legs?: SailingLeg[] | null } | undefined): SailingLeg[] {
  return t?.legs?.length ? t.legs : j.manual_legs ?? [];
}

/** "CARL SCHULTE 018W CNNGB → SGSIN" per leg, for the T/S chip. */
function legsSummary(legs: SailingLeg[]): string {
  return [
    `Transshipment via ${transshipPorts(legs).join(", ")}`,
    ...legs.map((l, i) => `${i + 1}. ${[l.vessel, l.voyage].filter(Boolean).join(" ")}  ${l.pol ?? "?"} → ${l.pod ?? "?"}${l.eta ? `, arrives ${formatDate(l.eta)}` : ""}`),
  ].join("\n");
}

/** ETA hover lines for a transshipment (none for a direct sailing). */
function transshipLines(legs: SailingLeg[]): string[] {
  return legs.length > 1 ? ["", legsSummary(legs)] : [];
}

/** Legend for the ETA column header. */
const ETA_LEGEND = [
  "ETA colours:",
  "Teal date + teal calendar = live ETA from tracking (flashes when it updates)",
  "Faded teal calendar = tracked, but tracking has no ETA yet (typed-in date)",
  "Amber corner = ETA moved since the client was last told",
  "Orange date = arriving within 5 days or passed; orange fill = work still outstanding",
  "Hover a date for source, last sync and previous ETA.",
].join("\n");

/** ETA cell: no leading icons. Tracking state shows on the date and its
 *  calendar icon, urgency on the date colour, a moved ETA as a corner mark,
 *  and a brief teal flash when the ETA changes while the board is open. */
function EtaCell({
  value,
  urgency,
  live,
  pending,
  moved,
  urgencyText,
  history,
  onCommit,
}: {
  value: string | null | undefined;
  urgency: "risk" | "due" | null;
  live: string | null;
  pending: string | null;
  moved: string | null;
  urgencyText: string | null;
  history: string[];
  onCommit: (v: string) => void;
}) {
  const prev = useRef(value);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (prev.current === value) return;
    prev.current = value;
    setFlash(true);
    const t = window.setTimeout(() => setFlash(false), 2600);
    return () => window.clearTimeout(t);
  }, [value]);
  const cls = [
    "job-eta",
    urgency === "risk" ? "is-risk" : urgency === "due" ? "is-due" : "",
    live ? "eta-live" : pending ? "eta-pending" : "",
    moved ? "eta-moved" : "",
    flash ? "eta-flash" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const title = [live ?? pending ?? "Typed-in ETA (not tracked)", moved, urgencyText]
    .filter(Boolean)
    .join("\n");
  // Calendar hover: the change history first, then the same state lines.
  const iconTitle = [...history, "", title].join("\n");
  return (
    <JobDateCell value={value} className={cls} title={title} iconTitle={iconTitle} onCommit={onCommit} />
  );
}

/** Tooltip line for the amber corner: the client was told a different ETA
 *  in the last Shipment Comms, or (never told) the ETA moved in the last 7 days. */
function etaMoved(j: Job): string | null {
  if (!j.eta) return null;
  const by = j.eta_changed_source === "tracking" ? " by live tracking" : j.eta_changed_source === "manual" ? " manually" : "";
  const when = j.eta_changed_at ? ` (changed${by} ${formatDateTime(j.eta_changed_at)})` : "";
  if (j.eta_told) {
    if (j.eta_told.slice(0, 10) === j.eta.slice(0, 10)) return null;
    return `ETA moved since the last comms: client was told ${formatDate(j.eta_told)} on ${formatDate(j.eta_told_at)}${when}. Send an update.`;
  }
  if (!j.eta_prev || !j.eta_changed_at) return null;
  if (Date.now() - new Date(j.eta_changed_at).getTime() > 7 * 86_400_000) return null;
  return `ETA moved from ${formatDate(j.eta_prev)}${when}.`;
}

type BoardMode = "active" | "completed";
type ModeTab = "All" | "Air" | "Sea" | "Road" | "Courier";

const MODE_TABS: { key: ModeTab; label: string }[] = [
  { key: "All", label: "All Shipments" },
  { key: "Air", label: "Air Freight" },
  { key: "Courier", label: "Courier Express" },
  { key: "Sea", label: "Sea Freight" },
  { key: "Road", label: "Road Freight" },
];

/** One mode per family (sea, air, courier, road) for naming the steps. */
const MODE_SAMPLES = ["Sea Freight (LCL)", "Air Freight (AIR)", "Courier Express (CX)", "Road Freight (RDX)"];

/** Columns that only apply to some transport modes (grid key -> mode tabs).
 *  Any column not listed here shows on every tab. */
const MODE_COLUMNS: Record<string, ModeTab[]> = {
  hawb_no: ["Air", "Courier"],
  hbl_no: ["Sea"],
  container_no: ["Sea", "Road"],
  shipping_line: ["Sea"],
  vessel_name: ["Sea"],
  mbl_no: ["Sea"],
  carrier_name: ["Air", "Courier"],
  mawb_no: ["Air"],
};

/** A job's transport mode label starts with "Air (AIR)", "Sea (FCL)"… */
function matchesModeTab(mode: string, tab: ModeTab): boolean {
  return tab === "All" || (mode ?? "").startsWith(tab);
}

/** The mode filter is driven by the top nav's Shipments sub-links (?mode=). */
function modeTabFromParam(v: string | null): ModeTab {
  if (v === "air") return "Air";
  if (v === "sea") return "Sea";
  if (v === "road") return "Road";
  if (v === "courier") return "Courier";
  return "All";
}

const COPY: Record<
  BoardMode,
  {
    eyebrow: string;
    title: string;
    heading: string;
    sub: (n: number) => string;
    empty: string;
  }
> = {
  active: {
    eyebrow: "Post-acceptance tracking",
    title: "Active Shipments",
    heading: "All Shipments",
    sub: (n) => `${n} in progress · every field edits in place`,
    empty: "No active shipments. Accept a quote to create one automatically.",
  },
  completed: {
    eyebrow: "Closed out",
    title: "Completed Shipments",
    heading: "Delivered Shipments",
    sub: (n) => `${n} delivered`,
    empty:
      "No completed shipments yet. A shipment lands here the moment its Shipment Status is set to Delivered.",
  },
};

/**
 * One editable jobs board, shown twice: Active (everything not yet delivered)
 * and Completed (delivered). Both read the same `jobs` query, so flipping a
 * row's Shipment Status to / from "Delivered" moves it between the two views
 * on the next refetch.
 */
type PartnerKey = "agent" | "clearing_agent" | "destination_agent" | "transporter";
const PARTNER_LABEL: Record<PartnerKey, string> = {
  agent: "Agent",
  clearing_agent: "Clearing Agent",
  destination_agent: "Destination Agent",
  transporter: "Transporter",
};
const PARTNER_KEYS = Object.keys(PARTNER_LABEL) as PartnerKey[];

export default function JobsBoard({ mode }: { mode: BoardMode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: jobs, isLoading, isError, error } = useJobs();
  const updateJob = useUpdateJob();
  const bulkUpdate = useUpdateJobsBulk();
  const deleteJob = useDeleteJob();
  const createJob = useCreateJob();
  const duplicateJobQuote = useDuplicateJobQuote();
  const setMilestone = useSetJobMilestone();
  const { toast, error: toastError } = useToast();
  const [params, setParams] = useSearchParams();
  const modeTab = modeTabFromParam(params.get("mode"));
  // Status filter and search are part of the address (?status=, ?q=), so
  // opening a shipment and going Back returns to the same filtered list.
  function setParam(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const [commsJob, setCommsJob] = useState<Job | null>(null);
  // Scroll position per view (board + tab + filter + search), restored on
  // Back. The list scrolls inside its own box (.table-wrap, up and across),
  // so that box is remembered as well as the page. Saved as you scroll:
  // on leaving, the grid is already gone from the page.
  const scrollKey = `jobs-scroll:${mode}:${location.search}`;
  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRestored = useRef(false);
  const gridBox = () => panelRef.current?.querySelector<HTMLElement>(".table-wrap") ?? null;
  useEffect(() => {
    if (!jobs || scrollRestored.current) return;
    scrollRestored.current = true;
    let saved: { x?: number; y?: number; page?: number } = {};
    try {
      saved = JSON.parse(sessionStorage.getItem(scrollKey) || "{}");
    } catch {
      /* storage blocked */
    }
    requestAnimationFrame(() => {
      if (saved.page) window.scrollTo(0, saved.page);
      const box = gridBox();
      if (box) box.scrollTo(saved.x ?? 0, saved.y ?? 0);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs]);
  useEffect(() => {
    const panel = panelRef.current;
    let frame = 0;
    const remember = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const box = gridBox();
        try {
          sessionStorage.setItem(
            scrollKey,
            JSON.stringify({ x: box?.scrollLeft ?? 0, y: box?.scrollTop ?? 0, page: window.scrollY }),
          );
        } catch {
          /* storage blocked */
        }
      });
    };
    // Scroll doesn't bubble: listen in the capture phase for the grid box.
    panel?.addEventListener("scroll", remember, true);
    window.addEventListener("scroll", remember);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      panel?.removeEventListener("scroll", remember, true);
      window.removeEventListener("scroll", remember);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);
  // Pre-filled message for the rail's next email (Notify customer).
  const [commsRemarks, setCommsRemarks] = useState("");
  const [railOpen, setRailOpen] = useState(false);
  const [quickJob, setQuickJob] = useState<Job | null>(null);
  const [taskingJob, setTaskingJob] = useState<Job | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [consolidating, setConsolidating] = useState<Job[] | null>(null);
  // Consolidate: houses on a master shipment of one customer (0223); the WMS
  // co-load (several customers on one MBL) is one click away inside it.
  const [mastering, setMastering] = useState<Job[] | null>(null);
  // Proof of delivery (0151): asked for when a shipment is set to Delivered.
  const [podJob, setPodJob] = useState<Job | null>(null);
  // Status picked in the grid, waiting for its date (StatusDateModal).
  const [statusJob, setStatusJob] = useState<{ job: Job; status: string } | null>(null);
  const qc = useQueryClient();
  const canWms = useCan()("warehouse");
  const unreadMessagesQ = useUnreadMessages();
  const unreadJobIds = useMemo(
    () => new Set((unreadMessagesQ.data ?? []).map((m) => m.job_id)),
    [unreadMessagesQ.data],
  );
  const markRead = useMarkJobMessagesRead();
  // Daily Shipment Comms: shipments with no email to the customer since
  // midnight get an orange envelope (Active Shipments only).
  const sentTodayQ = useEmailsSentToday();
  const mailedToday = useMemo(() => {
    const domain = (e: string) => e.trim().toLowerCase().split("@")[1] ?? "";
    const byJob = new Map<string, string[]>();
    for (const m of sentTodayQ.data ?? [])
      byJob.set(m.job_id, [...(byJob.get(m.job_id) ?? []), ...(m.to_emails ?? []), ...(m.cc_emails ?? [])]);
    const set = new Set<string>();
    for (const j of jobs ?? []) {
      const to = byJob.get(j.id);
      if (!to || to.length === 0) continue;
      const ce = (j.client?.email ?? "").trim().toLowerCase();
      // To the customer (their address or company domain); no customer email = any.
      if (!ce || to.some((e) => e.trim().toLowerCase() === ce || domain(e) === domain(ce))) set.add(j.id);
    }
    return set;
  }, [sentTodayQ.data, jobs]);
  const tasksQ = useOpsTasks();
  // Live ETA marker (0234): which shipments' ETA is the tracked one.
  const trackingQ = useJobTracking();
  const trackingByJob = useMemo(
    () => new Map((trackingQ.data ?? []).map((t) => [t.job_id, t])),
    [trackingQ.data],
  );
  // Motion WMS hubs per shipment, for the WMS status column (0278).
  const hubSyncQ = useHubSync();
  const hubsByJob = useMemo(() => {
    const m = new Map<string, HubSyncRow[]>();
    for (const h of hubSyncQ.data ?? []) m.set(h.job_id, [...(m.get(h.job_id) ?? []), h]);
    return m;
  }, [hubSyncQ.data]);
  // Staff logins, for the shipment Owner column (0281).
  const profilesQ = useProfiles();
  const staff = useMemo(
    () => (profilesQ.data ?? []).filter((p) => p.role === "admin" || p.role === "user"),
    [profilesQ.data],
  );
  const openTaskJobIds = useMemo(
    () =>
      new Set(
        (tasksQ.data ?? [])
          .filter((t) => t.kind === "task" && t.status !== "done" && t.job_id)
          .map((t) => t.job_id as string),
      ),
    [tasksQ.data],
  );

  const { closeAndReturn } = useDeepLinkReturn();
  const search = params.get("q") ?? "";
  const setSearch = (v: string) => setParam("q", v);
  // One or more statuses, "|" between them (?status=Arrived|In Transit).
  const statusParam = params.get("status") ?? "";
  const statusPicks = statusParam ? statusParam.split("|") : [];
  const setStatusPicks = (v: string[]) => setParam("status", v.join("|"));
  const [toolsSlot, setToolsSlot] = useState<HTMLDivElement | null>(null);
  // The record filter (At risk, chips from Control Tower) is in the address
  // too (?f=), so Back keeps it.
  type RecordFilter = "nostatus" | "notracking" | "atrisk" | "uninvoiced" | "seanotrack";
  const recordFilter = (params.get("f") as RecordFilter | null) || null;
  const setRecordFilter = (v: RecordFilter | null) => setParam("f", v ?? "");

  // Partners and master numbers live on the shipment's quotation (internal
  // only, never shown to the customer). Partner filter in the address
  // (?partner=clearing_agent:<id>) so Back keeps it.
  const quotesQ = useQuotes();
  const agentsQ = useAgents();
  const clearingQ = useClearingAgents();
  const destAgentsQ = useDestinationAgents();
  const transportersQ = useTransporters();
  const quoteById = useMemo(() => new Map((quotesQ.data ?? []).map((x) => [x.id, x])), [quotesQ.data]);
  const partnerNames = useMemo(() => {
    const byId = (l?: { id: string; company: string | null }[]) => new Map((l ?? []).map((c) => [c.id, c.company ?? ""]));
    return {
      agent: byId(agentsQ.data),
      clearing_agent: byId(clearingQ.data),
      destination_agent: byId(destAgentsQ.data),
      transporter: byId(transportersQ.data),
    } satisfies Record<PartnerKey, Map<string, string>>;
  }, [agentsQ.data, clearingQ.data, destAgentsQ.data, transportersQ.data]);
  function partnerId(j: Job, k: PartnerKey): string | null {
    const qt = j.quote_id ? quoteById.get(j.quote_id) : undefined;
    if (!qt) return null;
    return k === "agent"
      ? qt.agent_id
      : k === "clearing_agent"
        ? qt.clearing_agent_id
        : k === "destination_agent"
          ? (qt.destination_agent_id ?? null)
          : qt.transporter_id;
  }
  function partnerName(j: Job, k: PartnerKey): string {
    const id = partnerId(j, k);
    return id ? (partnerNames[k].get(id) ?? "") : "";
  }
  /** MBL (sea) / MAWB (air): the quotation's master number, else the
   *  shipment's own master bill field (AWB/MBL) for that mode. */
  function masterNo(j: Job, kind: "mbl" | "mawb"): string {
    const qt = j.quote_id ? quoteById.get(j.quote_id) : undefined;
    const air = (j.mode ?? "").startsWith("Air") || (j.mode ?? "").startsWith("Courier");
    if (kind === "mbl") return (qt?.mbl_no || "").trim() || ((j.mode ?? "").startsWith("Sea") ? (j.awb_mbl ?? "").trim() : "");
    return (qt?.mawb_no || "").trim() || (air ? (j.awb_mbl ?? "").trim() : "");
  }
  /** HBL (sea) / HAWB (air): the house bill number on the quotation. */
  function houseNo(j: Job, kind: "hbl" | "hawb"): string {
    const qt = j.quote_id ? quoteById.get(j.quote_id) : undefined;
    return ((kind === "hbl" ? qt?.hbl_no : qt?.hawb_no) || "").trim();
  }
  /** Incoterm from the quotation; a house without its own quotation uses
   *  its master shipment's. */
  function incotermOf(j: Job): string {
    const own = j.quote_id ? quoteById.get(j.quote_id) : undefined;
    if (own) return (own.incoterms ?? "").trim();
    const master = j.master_job_id ? (jobs ?? []).find((x) => x.id === j.master_job_id) : undefined;
    const mq = master?.quote_id ? quoteById.get(master.quote_id) : undefined;
    return (mq?.incoterms ?? "").trim();
  }
  const partnerPick = params.get("partner") ?? "";
  const setPartnerPick = (v: string) => setParam("partner", v);
  const [pickKind, pickId] = partnerPick.split(":") as [PartnerKey | "", string | undefined];

  function openComms(j: Job, remarks = "") {
    setCommsJob(j);
    setCommsRemarks(remarks);
    setRailOpen(true);
    if (unreadJobIds.has(j.id)) markRead.mutate(j.id);
  }

  // Deep-link from a Notification: navigate here with
  // { state: { openJobId, openComms? } } to pop the shipment's view modal
  // (or its Comms rail for a message notification) open directly, instead
  // of landing on the board and having to search for it. Closing whichever
  // one opened then returns to Notifications instead of stranding the user
  // on the board.
  useEffect(() => {
    const state = location.state as
      | { openJobId?: string; openComms?: boolean }
      | null;
    if (!state?.openJobId || !jobs?.length) return;
    // Old links (openJobId) now open the shipment's workspace page.
    navigate(`/jobs/${state.openJobId}${state.openComms ? "?comms=1" : ""}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state, jobs]);

  // Deep-link from a Control Tower chip: navigate here with
  // { state: { filter: "nostatus" | "notracking" } } to land pre-filtered to
  // just the shipments that chip counted, instead of the full board.
  useEffect(() => {
    const state = location.state as
      | { filter?: "nostatus" | "notracking" | "uninvoiced" }
      | null;
    if (!state?.filter) return;
    const next = new URLSearchParams(location.search);
    next.set("f", state.filter);
    navigate(`${location.pathname}?${next}`, { replace: true, state: {} });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  async function onDeleteJob(j: Job) {
    if (!window.confirm(`Delete shipment ${j.reference}? This cannot be undone.`))
      return;
    try {
      await deleteJob.mutateAsync(j.id);
      toast("Shipment deleted");
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Could not delete shipment");
    }
  }

  async function onDuplicateJob(j: Job) {
    try {
      // With a quote: copy the quote too and open the copy in the Quote
      // Builder, the new shipment is created linked to it.
      if (j.quote_id) {
        const newQuoteId = await duplicateJobQuote.mutateAsync(j);
        if (newQuoteId) {
          toast("Shipment duplicated with its quote");
          navigate(`/quotes/${newQuoteId}`);
          return;
        }
      }
      const created = await createJob.mutateAsync({
        reference: newReference(j.mode),
        mode: j.mode,
        client_id: j.client_id,
        supplier_id: j.supplier_id,
        origin: j.origin,
        destination: j.destination,
        shipping_line: j.shipping_line,
        carrier_name: j.carrier_name,
      });
      toast("Shipment duplicated");
      navigate(`/jobs/${created.id}`);
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Could not duplicate shipment");
    }
  }

  // Active until Admin marks it Ops Complete (0199); Delivered alone stays here.
  const stageRows = (jobs ?? []).filter((j) => (mode === "completed") === isShipmentComplete(j));
  // Quick search: shipment no., customer, shipper, PO / reference, AWB/MBL,
  // container, vessel, carrier, ports, notes.
  const q = search.trim().toLowerCase();
  // Status dropdown (header band): one Shipment Status, "" = all.
  const statusCounts = new Map<string, number>();
  for (const j of stageRows.filter((x) => matchesModeTab(x.mode, modeTab))) {
    const k = j.shipment_status || "__none";
    statusCounts.set(k, (statusCounts.get(k) ?? 0) + 1);
  }
  // Every timeline status by its full name, in timeline order. On All
  // Shipments a step named differently per mode is listed once per name
  // (Received at Origin CFS / Received at Destination CFS ...) and
  // filters just those shipments. Plus any older status still on a
  // shipment here (e.g. In Transit) so it can be found.
  const tabRows = stageRows.filter((x) => matchesModeTab(x.mode, modeTab));
  const statusOpts: { value: string; label: string; test: (j: Job) => boolean }[] = [];
  const stepList = modeTab === "All" ? ALL_STEPS : timelineSteps(modeTab);
  for (const st of stepList) {
    if (modeTab !== "All") {
      statusOpts.push({ value: st, label: stepLabel(st, modeTab), test: (j) => j.shipment_status === st });
      continue;
    }
    const labels = [...new Set(MODE_SAMPLES.filter((m) => timelineSteps(m).includes(st)).map((m) => stepLabel(st, m)))];
    if (labels.length === 1) {
      statusOpts.push({ value: st, label: labels[0], test: (j) => j.shipment_status === st });
    } else {
      for (const l of labels)
        statusOpts.push({
          value: `${st}::${l}`,
          label: l,
          test: (j) => j.shipment_status === st && stepLabel(st, j.mode) === l,
        });
    }
  }
  for (const k of statusCounts.keys())
    if (k !== "__none" && !stepList.includes(k))
      statusOpts.push({ value: k, label: k, test: (j) => j.shipment_status === k });
  if (mode !== "completed") statusOpts.push({ value: "__none", label: "No status", test: (j) => !j.shipment_status });
  const pickTests = statusPicks.map((v) => statusOpts.find((o) => o.value === v)?.test ?? ((j: Job) => j.shipment_status === v));
  const pickLabels = statusPicks.map((v) => statusOpts.find((o) => o.value === v)?.label ?? v.split("::").pop() ?? v);
  const modeRows = stageRows
    .filter((j) => pickTests.length === 0 || pickTests.some((t) => t(j)))
    .filter((j) => matchesModeTab(j.mode, modeTab))
    .filter(
      (j) =>
        !q ||
        [
          j.reference,
          j.client?.company,
          j.supplier?.company,
          j.po_no,
          j.awb_mbl,
          houseNo(j, "hbl"),
          houseNo(j, "hawb"),
          j.container_no,
          j.vessel_name,
          j.carrier_name,
          j.origin,
          j.destination,
          j.notes,
        ].some((v) => v && String(v).toLowerCase().includes(q)),
    );
  const recordRows =
    recordFilter === "nostatus"
      ? modeRows.filter((j) => !j.shipment_status || j.shipment_status === "Booked")
      : recordFilter === "notracking"
        ? modeRows.filter((j) => !isTracked(j))
        : recordFilter === "uninvoiced"
          ? modeRows.filter((j) => !j.invoiced_at)
          : recordFilter === "atrisk"
          ? modeRows.filter((j) => etaUrgency(j, openTaskJobIds.has(j.id)) === "risk")
          : recordFilter === "seanotrack"
          ? modeRows.filter(seaNotTracked)
          : modeRows;
  const rows =
    pickKind && pickId && PARTNER_KEYS.includes(pickKind)
      ? recordRows.filter((j) => partnerId(j, pickKind) === pickId)
      : recordRows;
  // Partner dropdown: every partner on a shipment in this view (before the
  // partner filter), grouped by role, with its count.
  const partnerOpts = PARTNER_KEYS.map((k) => {
    const counts = new Map<string, number>();
    for (const j of recordRows) {
      const id = partnerId(j, k);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return {
      kind: k,
      items: [...counts.entries()]
        .map(([id, n]) => ({ id, n, name: partnerNames[k].get(id) || "(unnamed)" }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }).filter((g) => g.items.length > 0);
  const pickName = pickKind && pickId && PARTNER_KEYS.includes(pickKind) ? partnerNames[pickKind].get(pickId) : "";

  function exportRows() {
    const header = [
      "Shipment",
      "Created On",
      "Customer",
      "Shipper",
      "Reference",
      "Mode",
      "Status",
      "POL",
      "POD",
      "ETD",
      "ETA",
      "ETB",
      "PDD",
      "Shipping Line",
      "Airline",
      "Vessel",
      "Voyage No",
      "Container No",
      "Container Type",
      "MBL No",
      "MAWB No",
      "HBL No",
      "HAWB No",
      "Agent",
      "Clearing Agent",
      "Destination Agent",
      "Transporter",
      "Invoiced",
      "Invoice No",
      "Notes",
    ];
    const body = rows.map((j) => [
      j.reference,
      formatDate(j.created_at),
      j.client?.company ?? "",
      j.supplier?.company ?? "",
      j.po_no ?? "",
      j.mode,
      j.shipment_status ? stepLabel(j.shipment_status, j.mode) : "",
      codeOf(j.origin),
      codeOf(j.destination),
      j.etd ? formatDate(j.etd) : "",
      j.eta ? formatDate(j.eta) : "",
      j.etb ? formatDate(j.etb) : "",
      j.provisional_delivery_date ? formatDate(j.provisional_delivery_date) : "",
      j.shipping_line ?? "",
      j.carrier_name ?? "",
      j.vessel_name ?? "",
      j.voyage_no ?? "",
      j.container_no ?? "",
      j.container_type ?? "",
      masterNo(j, "mbl"),
      masterNo(j, "mawb"),
      houseNo(j, "hbl"),
      houseNo(j, "hawb"),
      partnerName(j, "agent"),
      partnerName(j, "clearing_agent"),
      partnerName(j, "destination_agent"),
      partnerName(j, "transporter"),
      j.invoiced_at ? formatDate(j.invoiced_at) : "",
      j.invoice_no ?? "",
      j.notes ?? "",
    ]);
    const who = pickName ? `-${pickName.replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "")}` : "";
    const day = formatDate(new Date().toISOString()).replace(/\//g, "-");
    downloadXlsx(`${mode === "completed" ? "completed" : "active"}-shipments${who}-${day}.xlsx`, copy.title, header, body);
    toast(`Exported ${rows.length} shipment${rows.length === 1 ? "" : "s"}`);
  }
  // Sea shipments neither live tracking method can follow yet: no real
  // container / BL for ShipsGo and no vessel MMSI for AIS (0204, 0205).
  function seaNotTracked(j: Job) {
    return (j.mode ?? "").startsWith("Sea") && !isTracked(j) && !/^\d{9}$/.test((j.vessel_mmsi ?? "").trim());
  }
  const seaNotTrackedCount = mode === "active" ? modeRows.filter(seaNotTracked).length : 0;
  const atRiskCount =
    mode === "active"
      ? modeRows.filter((j) => etaUrgency(j, openTaskJobIds.has(j.id)) === "risk")
          .length
      : 0;
  const modeLabel = MODE_TABS.find((t) => t.key === modeTab)?.label ?? "";
  const sel = useRowSelection(jobs ?? [], rows);

  function save(id: string, patch: JobPatch) {
    const toDone = patch.shipment_status === DELIVERED_STATUS;
    if (toDone) {
      const j = (jobs ?? []).find((x) => x.id === id);
      if (j && !j.pod_signed_by && !j.pod_delivered_at) setPodJob(j);
    }
    updateJob.mutate(
      { id, patch },
      {
        onSuccess: () =>
          toast(
            toDone
              ? "Shipment delivered. It stays on Active Shipments until Admin marks it Ops Complete"
              : "Shipment updated",
          ),
        onError: (e) =>
          toastError(e instanceof Error ? e.message : "Could not save"),
      },
    );

    // Advance the milestone funnel (+ log a job_events row) whenever the
    // Shipment Status moves into a different stage, nothing else does this.
    if (patch.shipment_status) {
      const milestone = MILESTONE_BY_STATUS[patch.shipment_status];
      if (milestone) {
        setMilestone.mutate({
          jobId: id,
          milestone,
          note: `Shipment Status set to "${patch.shipment_status}"`,
        });
      }
    }
  }

  /** Status picked on the board, with its date from the pop-up: save the
   *  status, then put the date (and note) on that timeline step. */
  async function saveStatus(j: Job, status: string, input: StatusDateInput) {
    try {
      await updateJob.mutateAsync({ id: j.id, patch: { shipment_status: status } });
      const step = (await timelineDb.steps(j.id)).find((s) => s.step === status);
      if (step && (step.actual_date !== input.date || input.note)) {
        await timelineDb.set({
          stepId: step.id,
          patch: { actual_date: input.date, ...(input.note ? { note: input.note } : {}) },
        });
      }
      const milestone = MILESTONE_BY_STATUS[status];
      if (milestone) {
        setMilestone.mutate({ jobId: j.id, milestone, note: `Shipment Status set to "${status}"` });
      }
      refreshShipmentData(qc);
      if (status === DELIVERED_STATUS) {
        toast("Shipment delivered. It stays on Active Shipments until Admin marks it Ops Complete");
        if (!j.pod_signed_by && !j.pod_delivered_at) setPodJob(j);
      } else {
        toast(`${j.reference} moved to ${stepLabel(status, j.mode)}`);
      }
      if (input.email) openComms(j, notifyText(j.mode, { step: status, date: input.date }));
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Could not save");
      throw e;
    }
  }

  const copy = COPY[mode];

  const jobCols = useMemo<DataColumn<Job>[]>(
    () => [
      {
        key: "actions",
        fixed: true,
        width: 220,
        header: (
          <RowActionsHead
            checked={sel.allChecked}
            indeterminate={sel.someChecked}
            onToggle={sel.toggleAll}
          />
        ),
        render: (j) => (
          <RowActions
            selected={sel.isSelected(j.id)}
            onSelectToggle={() => sel.toggle(j.id)}
            onMail={() => openComms(j)}
            mailTitle="Messages / email the customer"
            mailUnread={unreadJobIds.has(j.id)}
            mailDue={mode === "active" && !sentTodayQ.isLoading && !mailedToday.has(j.id)}
            onTask={() => setTaskingJob(j)}
            taskTitle="Create a task for this shipment"
            taskOpen={openTaskJobIds.has(j.id)}
            onView={() => navigate(`/jobs/${j.id}`)}
            viewTitle="Open the shipment"
            onEdit={() => setQuickJob(j)}
            editTitle="Quick update: move it on, dates, missing details"
            onDelete={() => onDeleteJob(j)}
            onDuplicate={() => onDuplicateJob(j)}
          />
        ),
      },
      {
        key: "created",
        header: "Created On",
        width: 110,
        cellClass: "nowrap",
        sortValue: (j) => j.created_at,
        render: (j) => formatDate(j.created_at),
      },
      {
        key: "shipment",
        header: "Shipment",
        width: 135,
        cellClass: "nowrap",
        sortValue: (j) => j.reference,
        render: (j) =>
          j.quote_id ? (
            <Link className="job-ref" to={`/quotes/${j.quote_id}/view`}>
              {j.reference}
            </Link>
          ) : (
            <strong>{j.reference}</strong>
          ),
      },
      {
        key: "customer",
        header: "Customer",
        width: 220,
        sortValue: (j) => (j.client?.company ?? "").toLowerCase(),
        render: (j) => j.client?.company ?? "—",
      },
      {
        key: "shipper",
        header: "Shipper",
        width: 220,
        sortValue: (j) => (j.supplier?.company ?? "").toLowerCase(),
        render: (j) => j.supplier?.company ?? "—",
      },
      {
        key: "reference",
        header: "Reference",
        width: 150,
        sortValue: (j) => j.po_no ?? "",
        render: (j) => j.po_no || "—",
      },
      {
        key: "mode",
        header: "Mode",
        width: 130,
        cellClass: "nowrap",
        sortValue: (j) => j.mode,
        render: (j) => j.mode,
      },
      {
        key: "kind",
        header: "Type",
        width: 150,
        cellClass: "nowrap",
        sortValue: (j) => `${kindOf(j)} ${j.house_no ?? ""}`,
        render: (j) => {
          const k = kindOf(j);
          if (k === "house") {
            const m = (jobs ?? []).find((x) => x.id === j.master_job_id);
            return (
              <span title={m ? `House on master ${m.reference}` : "House"}>
                {j.house_no ?? "House"}
                {m ? <span className="hint"> on {m.reference}</span> : null}
              </span>
            );
          }
          if (k === "master") {
            const n = (jobs ?? []).filter((x) => x.master_job_id === j.id).length;
            return (
              <span>
                <b>Master</b>
                {n ? <span className="hint"> {n} house{n === 1 ? "" : "s"}</span> : null}
              </span>
            );
          }
          return <span className="hint">{KIND_LABEL[k]}</span>;
        },
      },
      {
        key: "shipment_status",
        header: mode === "completed" ? "Shipment Status" : "Status",
        width: 170,
        sortValue: (j) =>
          SHIPMENT_STATUSES.indexOf(
            j.shipment_status as (typeof SHIPMENT_STATUSES)[number],
          ),
        render: (j) => (
          <select
            className={`job-status is-${shipmentStatusSlug(j.shipment_status)}`}
            value={j.shipment_status ?? ""}
            onChange={(e) =>
              e.target.value
                ? setStatusJob({ job: j, status: e.target.value })
                : save(j.id, { shipment_status: "" })
            }
          >
            <option value="">— set status —</option>
            {/* This mode's timeline steps (0196); an older status outside
                the list (e.g. In Transit) stays selectable as it is. */}
            {j.shipment_status && !timelineSteps(j.mode).includes(j.shipment_status) && (
              <option value={j.shipment_status}>{j.shipment_status}</option>
            )}
            {timelineSteps(j.mode).map((s) => (
              <option key={s} value={s}>
                {stepLabel(s, j.mode)}
              </option>
            ))}
          </select>
        ),
      },
      {
        key: "owner",
        header: "Owner",
        width: 150,
        sortValue: (j) => staff.find((p) => p.id === j.ops_owner_id)?.full_name ?? "",
        render: (j) => (
          <select
            className="job-owner"
            value={j.ops_owner_id ?? ""}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => save(j.id, { ops_owner_id: e.target.value || null })}
            aria-label={`Owner of ${j.reference}`}
            title="Shipment owner: hears about this shipment and owns its tasks"
          >
            <option value="">No owner</option>
            {staff.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name || "Unnamed"}
              </option>
            ))}
          </select>
        ),
      },
      {
        key: "wms_status",
        header: "WMS Status",
        width: 190,
        sortValue: (j) => wmsLeg(j.shipment_status, hubsByJob.get(j.id) ?? [])?.label ?? "",
        render: (j) => {
          const leg = wmsLeg(j.shipment_status, hubsByJob.get(j.id) ?? []);
          if (!leg) return <span className="hint">No hub</span>;
          return (
            <span className={`badge ${WMS_LEG_TONE[leg.label]}`} style={{ whiteSpace: "nowrap" }} title={leg.hub ?? undefined}>
              {leg.label}
              {leg.hub ? `, ${leg.hub}` : ""}
            </span>
          );
        },
      },
      {
        key: "notes",
        header: "Notes",
        width: 220,
        cellClass: "job-notes",
        sortValue: (j) => j.notes ?? "",
        render: (j) => (
          <JobTextCell
            value={j.notes}
            placeholder="Add an update…"
            onCommit={(v) => save(j.id, { notes: v })}
          />
        ),
      },
      {
        key: "hbl_no",
        header: "HBL No",
        width: 150,
        sortValue: (j) => houseNo(j, "hbl"),
        render: (j) => houseNo(j, "hbl") || "—",
      },
      {
        key: "hawb_no",
        header: "HAWB No",
        width: 150,
        sortValue: (j) => houseNo(j, "hawb"),
        render: (j) => houseNo(j, "hawb") || "—",
      },
      {
        key: "container_no",
        header: "Container No",
        width: 150,
        sortValue: (j) => j.container_no ?? "",
        render: (j) => j.container_no || "—",
      },
      {
        key: "shipping_line",
        header: "Shipping Line",
        width: 150,
        sortValue: (j) => j.shipping_line ?? "",
        render: (j) => j.shipping_line || "—",
      },
      {
        key: "carrier_name",
        header: "Airline",
        width: 160,
        sortValue: (j) => j.carrier_name ?? "",
        render: (j) => j.carrier_name || "—",
      },
      {
        key: "vessel_name",
        header: "Vessel",
        width: 160,
        defaultHidden: true,
        sortValue: (j) => (j.vessel_name ?? "").toLowerCase(),
        render: (j) => {
          const ts = legsOf(j, trackingByJob.get(j.id));
          return (
            <>
              {j.vessel_name || "—"}
              {ts.length > 1 && (
                <span className="bd-ts" title={legsSummary(ts)}>
                  T/S
                </span>
              )}
            </>
          );
        },
      },
      {
        key: "mbl_no",
        header: "MBL No",
        width: 150,
        defaultHidden: true,
        sortValue: (j) => masterNo(j, "mbl"),
        render: (j) => masterNo(j, "mbl") || "—",
      },
      {
        key: "mawb_no",
        header: "MAWB No",
        width: 150,
        defaultHidden: true,
        sortValue: (j) => masterNo(j, "mawb"),
        render: (j) => masterNo(j, "mawb") || "—",
      },
      ...PARTNER_KEYS.map(
        (k): DataColumn<Job> => ({
          key: `partner_${k}`,
          header: PARTNER_LABEL[k],
          width: 180,
          defaultHidden: true,
          sortValue: (j) => partnerName(j, k).toLowerCase(),
          render: (j) => partnerName(j, k) || "—",
        }),
      ),
      {
        key: "etd",
        header: "ETD",
        width: 120,
        sortValue: (j) => j.etd ?? "",
        render: (j) => (
          <JobDateCell value={j.etd} iconTitle={etdHistory(j)} onCommit={(v) => save(j.id, { etd: v })} />
        ),
      },
      {
        key: "eta",
        header: <span title={ETA_LEGEND}>ETA</span>,
        label: "ETA",
        width: 140,
        sortValue: (j) => j.eta ?? "",
        render: (j) => {
          // Active board only: flag shipments arriving within 5 days or
          // already past their ETA.
          const level =
            mode === "active" ? etaUrgency(j, openTaskJobIds.has(j.id)) : null;
          const n = daysUntil(j.eta);
          const when =
            n === null
              ? ""
              : n < 0
                ? `ETA passed ${-n} day${n === -1 ? "" : "s"} ago`
                : n === 0
                  ? "Arriving today"
                  : `Arriving in ${n} day${n === 1 ? "" : "s"}`;
          const live = liveEta(j, trackingByJob.get(j.id));
          const pending = live ? null : trackedNoEta(trackingByJob.get(j.id));
          return (
            <EtaCell
              value={j.eta}
              urgency={level}
              live={live}
              pending={pending}
              moved={etaMoved(j)}
              history={[...etaHistory(j), ...transshipLines(legsOf(j, trackingByJob.get(j.id)))]}
              urgencyText={
                level === "risk"
                  ? `${when}, work outstanding (open task or not yet cleared)`
                  : level === "due"
                    ? `${when}, nothing outstanding`
                    : null
              }
              onCommit={(v) => save(j.id, { eta: v })}
            />
          );
        },
      },
      {
        key: "etb",
        header: <span title="Estimated Berth Date, as published by Transnet">ETB</span>,
        label: "ETB",
        width: 120,
        placeAfter: "eta",
        sortValue: (j) => j.etb ?? "",
        render: (j) =>
          j.mode.startsWith("Sea") ? (
            <JobDateCell value={j.etb} title="Estimated Berth Date (Transnet)" onCommit={(v) => save(j.id, { etb: v })} />
          ) : (
            "-"
          ),
      },
      {
        key: "pdd",
        header: "PDD",
        width: 120,
        sortValue: (j) => j.provisional_delivery_date ?? "",
        render: (j) => (
          <JobDateCell
            value={j.provisional_delivery_date}
            title="Provisional delivery date"
            onCommit={(v) =>
              save(j.id, { provisional_delivery_date: v })
            }
          />
        ),
      },
      {
        key: "invoiced_at",
        header: "Invoiced",
        width: 120,
        sortValue: (j) => j.invoiced_at ?? "",
        render: (j) => (
          <JobDateCell
            value={j.invoiced_at}
            title="Date invoiced, blank = not yet invoiced"
            onCommit={(v) => save(j.id, { invoiced_at: v })}
          />
        ),
      },
      {
        key: "invoice_no",
        header: "Invoice No",
        width: 120,
        sortValue: (j) => j.invoice_no ?? "",
        render: (j) => (
          <JobTextCell
            value={j.invoice_no}
            placeholder="—"
            onCommit={(v) => save(j.id, { invoice_no: v })}
          />
        ),
      },
      {
        key: "pol",
        header: "POL",
        width: 110,
        sortValue: (j) => codeOf(j.origin),
        render: (j) => codeOf(j.origin) || "—",
      },
      {
        key: "pod",
        header: "POD",
        width: 110,
        sortValue: (j) => codeOf(j.destination),
        render: (j) => codeOf(j.destination) || "—",
      },
      {
        key: "incoterm",
        header: "Incoterm",
        width: 110,
        sortValue: (j) => incotermOf(j).toUpperCase(),
        render: (j) => {
          const v = incotermOf(j);
          return v ? <span title={v}>{v}</span> : "—";
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sel, mode, modeTab, unreadJobIds, openTaskJobIds, mailedToday, sentTodayQ.isLoading, quoteById, partnerNames, hubsByJob, staff],
  );
  // On a mode tab (Air, Sea, ...) only that mode's columns are shown and
  // offered in Table settings; All Shipments keeps every column.
  const tabCols = useMemo(
    () => (modeTab === "All" ? jobCols : jobCols.filter((c) => !MODE_COLUMNS[c.key] || MODE_COLUMNS[c.key].includes(modeTab))),
    [jobCols, modeTab],
  );

  return (
    <>
      <div className={railOpen ? "board-shift" : ""}>
      <PageHeader eyebrow={copy.eyebrow} title={copy.title} />

      <PageTools
        search={
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search shipment no., customer, shipper, PO…"
          />
        }
        filters={
          <>
          <StatusFilter
            options={statusOpts.map((o) => ({ value: o.value, label: o.label, count: tabRows.filter(o.test).length }))}
            total={tabRows.length}
            picked={statusPicks}
            pickedLabels={pickLabels}
            pickedCount={tabRows.filter((j) => pickTests.some((t) => t(j))).length}
            onChange={setStatusPicks}
          />
          <select
            value={partnerPick}
            onChange={(e) => setPartnerPick(e.target.value)}
            aria-label="Filter by agent, clearing agent, destination agent or transporter"
            title="Show only the shipments of one agent, clearing agent, destination agent or transporter"
            className={partnerPick ? "status-pick-on" : undefined}
            style={{ width: 125 }}
          >
            <option value="">All suppliers</option>
            {partnerPick && !pickName && <option value={partnerPick}>Selected supplier</option>}
            {partnerOpts.map((g) => (
              <optgroup key={g.kind} label={PARTNER_LABEL[g.kind]}>
                {g.items.map((p) => (
                  <option key={p.id} value={`${g.kind}:${p.id}`}>
                    {p.name} ({p.n})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          {recordFilter && (
            <span className="topbar-filter">
              Filtered to{" "}
              <strong>
                {recordFilter === "nostatus"
                  ? "shipments without status"
                  : recordFilter === "uninvoiced"
                    ? "shipments not yet invoiced"
                    : recordFilter === "atrisk"
                      ? "at-risk shipments (ETA ≤5 days, work outstanding)"
                      : recordFilter === "seanotrack"
                        ? "sea shipments not tracking yet (no container / BL, no vessel MMSI)"
                        : "shipments without a tracking no."}
              </strong>{" "}
              ·{" "}
              <button className="link-btn" onClick={() => setRecordFilter(null)}>
                clear
              </button>
            </span>
          )}
          </>
        }
        count={
          isLoading
            ? undefined
            : `${copy.sub(rows.length).split(" · ")[0]}${modeTab !== "All" ? ` · ${modeLabel}` : ""}`
        }
        onToolsSlot={setToolsSlot}
      >
        {mode === "active" && (
          <button
            className={`btn ${recordFilter === "atrisk" ? "at-risk-on" : "outline warn"}`}
            onClick={() =>
              setRecordFilter(recordFilter === "atrisk" ? null : "atrisk")
            }
            title="ETA within 5 days (or passed) with an open task or not yet cleared"
          >
            At risk ({atRiskCount})
          </button>
        )}
        {mode === "active" && (
          <button
            className={`btn ${recordFilter === "seanotrack" ? "notrack-on" : "outline notrack"}`}
            onClick={() => setRecordFilter(recordFilter === "seanotrack" ? null : "seanotrack")}
            title="Sea shipments with no container / BL number for ShipsGo and no vessel MMSI for AIS: add one of them to start live tracking"
          >
            🚢 Not tracking ({seaNotTrackedCount})
          </button>
        )}
        <button
          className="btn outline bulk"
          onClick={() => setBulkOpen(true)}
          disabled={sel.count === 0}
          title={
            sel.count === 0
              ? "Tick rows in the Actions column to bulk edit"
              : undefined
          }
        >
          Bulk Edit{sel.count ? ` (${sel.count})` : ""}
        </button>
        <button
          className="btn outline"
          onClick={exportRows}
          disabled={isLoading || rows.length === 0}
          title="Download the shipments listed (with the filters applied) as an Excel file"
        >
          Export
        </button>
        {mode === "active" && (
          <button
            className="btn outline"
            onClick={() => setMastering((jobs ?? []).filter((j) => sel.isSelected(j.id)))}
            disabled={sel.count === 0}
            title={
              sel.count === 0
                ? "Tick shipments of one customer to make them houses (HBL / HAWB) on a master shipment"
                : "Make the ticked shipments houses on a master shipment"
            }
          >
            Consolidate{sel.count ? ` (${sel.count})` : ""}
          </button>
        )}
      </PageTools>

      <div className="panel jobs-panel" ref={panelRef}>
        {isLoading ? (
          <Loading />
        ) : isError ? (
          <ErrorNote error={error} />
        ) : rows.length === 0 ? (
          <EmptyState>
            {q
              ? `No shipments match "${search.trim()}".`
              : statusPicks.length > 0
              ? `No shipments with status ${pickLabels.join(" or ")} in this view.`
              : partnerPick
              ? `No shipments for ${pickName || "that supplier"} in this view.`
              : recordFilter
              ? "Nothing matches that filter, every shipment in this view has one."
              : modeTab !== "All" && stageRows.length > 0
                ? `No ${modeLabel} shipments in this view.`
                : copy.empty}
          </EmptyState>
        ) : (
          <DataTable
            tableKey={modeTab === "All" ? `jobs-${mode}` : `jobs-${mode}-${modeTab.toLowerCase()}`}
            prefsFallbackKey={modeTab === "All" ? undefined : `jobs-${mode}`}
            className="jobs-table"
            columns={tabCols}
            rows={rows}
            rowKey={(j) => j.id}
            toolsPortal={toolsSlot}
          />
        )}
      </div>
      </div>

      <CommsRail
        job={(jobs ?? []).find((x) => x.id === commsJob?.id) ?? commsJob}
        open={railOpen}
        initialRemarks={commsRemarks}
        onToggle={() =>
          railOpen
            ? closeAndReturn(() => setRailOpen(false))
            : setRailOpen(true)
        }
      />

      {quickJob && (
        <ShipmentQuickUpdate
          job={(jobs ?? []).find((x) => x.id === quickJob.id) ?? quickJob}
          onClose={() => closeAndReturn(() => setQuickJob(null))}
          onDelivered={() => {
            const j = (jobs ?? []).find((x) => x.id === quickJob.id) ?? quickJob;
            if (!j.pod_signed_by && !j.pod_delivered_at) setPodJob(j);
          }}
          onEmail={(m) => openComms((jobs ?? []).find((x) => x.id === quickJob.id) ?? quickJob, m)}
        />
      )}

      {taskingJob && (
        <TaskEditModal
          key={taskingJob.id}
          task={null}
          defaults={{
            job_id: taskingJob.id,
            client_id: taskingJob.client_id,
            title: `Follow up: ${taskingJob.reference}`,
          }}
          onClose={() => setTaskingJob(null)}
        />
      )}

      {podJob && <ShipmentPodModal job={podJob} onClose={() => setPodJob(null)} />}

      {statusJob && (
        <StatusDateModal
          job={statusJob.job}
          status={statusJob.status}
          onClose={() => setStatusJob(null)}
          onSave={(input) => saveStatus(statusJob.job, statusJob.status, input)}
        />
      )}
      {mastering && (
        <AddToMasterModal
          jobs={mastering}
          onClose={() => {
            setMastering(null);
            sel.clear();
          }}
          onWmsConsol={
            canWms
              ? () => {
                  setConsolidating(mastering);
                  setMastering(null);
                }
              : undefined
          }
        />
      )}
      {consolidating && (
        <ConsolidateModal
          jobs={consolidating}
          onClose={() => {
            setConsolidating(null);
            sel.clear();
          }}
        />
      )}
      {bulkOpen && (
        <BulkEditModal
          title={`Bulk edit ${sel.count} shipment${sel.count === 1 ? "" : "s"}`}
          count={sel.count}
          noun="shipment"
          busy={bulkUpdate.isPending}
          fields={[
            { key: "invoiced_at", label: "Invoiced (date)", type: "date" },
            {
              key: "shipment_status",
              label: "Shipment Status",
              type: "select",
              allowClear: false,
              // On a mode tab: that mode's timeline steps; All: every status.
              options:
                modeTab === "All"
                  ? SHIPMENT_STATUSES.map((s) => ({ value: s, label: s }))
                  : timelineSteps(modeTab).map((s) => ({ value: s, label: stepLabel(s, modeTab) })),
            },
            {
              key: "shipping_line",
              label: "Shipping Line",
              type: "text",
            },
            { key: "carrier_name", label: "Airline", type: "text" },
          ]}
          onApply={async (patch) => {
            const ids = sel.ids;
            const n = sel.count;
            const status = patch.shipment_status;
            try {
              await bulkUpdate.mutateAsync({
                ids,
                patch: patch as unknown as JobPatch,
              });
              if (typeof status === "string" && status) {
                const milestone = MILESTONE_BY_STATUS[status];
                if (milestone) {
                  for (const id of ids) {
                    setMilestone.mutate({
                      jobId: id,
                      milestone,
                      note: `Shipment Status set to "${status}"`,
                    });
                  }
                }
              }
              toast(
                status === DELIVERED_STATUS
                  ? `${n} shipment${n === 1 ? "" : "s"} delivered, they stay active until Ops Complete`
                  : `Updated ${n} shipment${n === 1 ? "" : "s"}`,
              );
              sel.clear();
              setBulkOpen(false);
            } catch (e) {
              toastError(
                e instanceof Error ? e.message : "Could not update shipments",
              );
            }
          }}
          onClose={() => setBulkOpen(false)}
        />
      )}
    </>
  );
}

/** For a shipment with no quote (e.g. duplicated before Duplicate copied
 *  quotes): builds a quote from the shipment's fields, links it, and opens it
 *  in the Quote Builder so its details can be completed. */
export function CreateQuoteForJob({ job, onDone }: { job: Job; onDone: () => void }) {
  const navigate = useNavigate();
  const createQuote = useCreateQuoteForJob();
  const { toast, error: toastError } = useToast();
  return (
    <p style={{ marginTop: 8 }}>
      <span className="hint">This shipment has no quotation. </span>
      <button
        type="button"
        className="btn small outline"
        disabled={createQuote.isPending}
        onClick={async () => {
          try {
            const quoteId = await createQuote.mutateAsync(job);
            toast("Quotation created and linked");
            onDone();
            navigate(`/quotes/${quoteId}`);
          } catch (e) {
            toastError(e instanceof Error ? e.message : "Could not create quotation");
          }
        }}
      >
        {createQuote.isPending ? "Creating…" : "Create quotation"}
      </button>
    </p>
  );
}

/** Which master (MAWB / MBL) this shipment travels on, as a house, or a
 *  button to put it on one (WMS consolidations, 0139). */
export function ConsolSection({ job }: { job: Job }) {
  const can = useCan();
  const navigate = useNavigate();
  const consolsQ = useWmsConsols();
  const [adding, setAdding] = useState(false);
  const mode = consolModeFor(job.mode);
  if (!can("warehouse") || !mode) return null;
  const on = (consolsQ.data ?? []).flatMap((c) =>
    c.houses.map((h, i) => ({ c, h, i })).filter(({ h }) => h.job_id === job.id),
  );
  return (
    <div className="job-consol">
      <span className="k">Warehouse co-load</span>
      {on.length ? (
        on.map(({ c, h, i }) => (
          <button
            key={c.id}
            type="button"
            className="link-btn"
            onClick={() => navigate(`/wms/consols/${c.id}`)}
          >
            {houseLabel(c.mode)} {houseNo(c, h, i)} on {c.consol_no}
            {c.master_no ? `, ${masterLabel(c.mode)} ${c.master_no}` : ""} ({c.status})
          </button>
        ))
      ) : (
        <>
          <span className="hint">Not on a warehouse co-load</span>
          <button type="button" className="link-btn" onClick={() => setAdding(true)} title="Several customers on one MBL / MAWB, in Motion WMS">
            Add to a co-load
          </button>
        </>
      )}
      {adding && <ConsolidateModal jobs={[job]} onClose={() => setAdding(false)} />}
    </div>
  );
}

function bytesLabel(n: number | null): string {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function DocumentsSection({ job }: { job: Job }) {
  const { data, isLoading } = useShipmentDocuments(job.id);
  const upload = useUploadShipmentDocument();
  const updateDoc = useUpdateShipmentDocument();
  const del = useDeleteShipmentDocument();
  const { toast, error: toastError } = useToast();
  const fileInput = useRef<HTMLInputElement>(null);
  const dropRef = useRef<DocumentDropHandle>(null);
  const [docType, setDocType] = useState<string>(DOCUMENT_TYPES[0]);
  const [visibleToClient, setVisibleToClient] = useState(false);
  const docTypes = useDocumentTypes().filter((d) => docFitsMode(d, job.mode));
  const [printDoc, setPrintDoc] = useState<string>(DOCUMENT_TYPES_LIST[0].slug);
  // Master shipments (0164): a document can belong to one house.
  const housesQ = useJobHouses(job.id);
  const houses = housesQ.data ?? [];
  const setDocHouse = useSetDocumentHouse();
  const [forHouse, setForHouse] = useState<string>("");

  async function save(file: File, type: string) {
    const doc = await upload.mutateAsync({ jobId: job.id, file, docType: type, visibleToClient });
    if (forHouse && doc?.id) await setDocHouse.mutateAsync({ docId: doc.id, jobId: job.id, houseId: forHouse });
    toast("Document uploaded");
  }

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (!files.length) return;
    // Several at once: check the type of each first.
    if (files.length > 1) return dropRef.current?.add(files);
    try {
      await save(files[0], docType);
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Could not upload");
    }
  }

  async function onToggleVisible(doc: ShipmentDocument) {
    try {
      await updateDoc.mutateAsync({
        id: doc.id,
        jobId: job.id,
        patch: { visible_to_client: !doc.visible_to_client },
      });
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Could not update");
    }
  }

  async function onTogglePartner(doc: ShipmentDocument) {
    try {
      await updateDoc.mutateAsync({
        id: doc.id,
        jobId: job.id,
        patch: { visible_to_partner: !sharedWithPartner(doc) },
      });
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Could not update");
    }
  }

  async function onDownload(doc: ShipmentDocument) {
    // Open the tab synchronously (still inside the click gesture) so the
    // browser doesn't block it as a popup once the signed URL is awaited.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    try {
      const url = await getShipmentDocumentUrl(doc.storage_path);
      if (tab) tab.location.href = url;
      else window.open(url, "_blank", "noopener");
    } catch (err) {
      tab?.close();
      toastError(err instanceof Error ? err.message : "Could not open document");
    }
  }

  async function onDelete(doc: ShipmentDocument) {
    if (!window.confirm(`Delete "${doc.name}"?`)) return;
    try {
      await del.mutateAsync(doc);
      toast("Document deleted");
    } catch (err) {
      toastError(err instanceof Error ? err.message : "Could not delete");
    }
  }

  return (
    <div style={{ marginTop: 18, borderTop: "1px solid var(--line)", paddingTop: 14 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 10,
        }}
      >
        <strong>Documents</strong>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <select
            value={printDoc}
            onChange={(e) => setPrintDoc(e.target.value)}
            title="Document to print"
            style={{ width: "auto" }}
          >
            {docTypes.map((d) => (
              <option key={d.slug} value={d.slug}>
                {d.title}
              </option>
            ))}
          </select>
          <Link
            className="btn outline small"
            to={`/jobs/${job.id}/documents/${printDoc}/print`}
            target="_blank"
            rel="noopener"
          >
            Print
          </Link>
          <select
            value={docType}
            onChange={(e) => setDocType(e.target.value)}
            title="Document type"
            style={{ width: "auto" }}
          >
            {DOCUMENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          {houses.length > 0 && (
            <select value={forHouse} onChange={(e) => setForHouse(e.target.value)} title="Which house this document is for" style={{ width: "auto" }}>
              <option value="">Master {job.reference}</option>
              {houses.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.house_no}
                </option>
              ))}
            </select>
          )}
          <label
            className="check small"
            style={{ whiteSpace: "nowrap" }}
            title="Show this document in the customer's portal"
          >
            <input
              type="checkbox"
              checked={visibleToClient}
              onChange={(e) => setVisibleToClient(e.target.checked)}
            />
            Visible to customer
          </label>
          <button
            type="button"
            className="btn small"
            onClick={() => fileInput.current?.click()}
            disabled={upload.isPending}
          >
            {upload.isPending ? "Uploading…" : "+ Upload"}
          </button>
          <input
            ref={fileInput}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={onPick}
          />
        </div>
      </div>
      <DocumentDrop
        ref={dropRef}
        onUpload={save}
        note={`${forHouse ? `For house ${houses.find((h) => h.id === forHouse)?.house_no}. ` : ""}${
          visibleToClient ? "The customer will see these in the portal." : "The customer won't see these. Tick Visible to customer to share them."
        }`}
      />
      {isLoading ? (
        <Loading />
      ) : (data ?? []).length === 0 ? (
        <p className="muted small">No documents yet.</p>
      ) : (
        <div className="stack-sm">
          {(data ?? []).map((doc) => (
            <div
              key={doc.id}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "6px 0",
              }}
            >
              <button
                className="btn ghost small"
                style={{ textAlign: "left" }}
                onClick={() => onDownload(doc)}
                title="Open / download"
              >
                {doc.name}
                {doc.doc_type && (
                  <span className="muted small"> · {doc.doc_type}</span>
                )}
                {doc.from_client && <span className="badge sent" style={{ marginLeft: 6 }}>From customer</span>}
                {doc.from_partner_kind && (
                  <span className="badge sent" style={{ marginLeft: 6 }}>
                    From {PARTNER_LABEL[doc.from_partner_kind].toLowerCase()} (supplier portal)
                  </span>
                )}
              </button>
              {houses.length > 0 && (
                <select
                  className="doc-house-tag"
                  value={doc.house_id ?? ""}
                  onChange={(e) => setDocHouse.mutate({ docId: doc.id, jobId: job.id, houseId: e.target.value || null })}
                  title="Which house this document is for"
                  style={{ width: "auto" }}
                >
                  <option value="">Master</option>
                  {houses.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.house_no}
                    </option>
                  ))}
                </select>
              )}
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="muted small">
                  {bytesLabel(doc.size_bytes)} · {formatDate(doc.created_at)}
                </span>
                <button
                  type="button"
                  className={`btn outline small${doc.visible_to_client ? " on" : ""}`}
                  title="Toggle visibility in the customer's portal"
                  onClick={() => onToggleVisible(doc)}
                >
                  {doc.visible_to_client ? "Visible to customer" : "Staff only"}
                </button>
                {!doc.from_partner_kind && (
                  <button
                    type="button"
                    className={`btn outline small${sharedWithPartner(doc) ? " on" : ""}`}
                    title="Suppliers see Commercial Invoice, Packing List, MAWB / HAWB / MBL / HBL, Manifest and Cargo Photos by default; click to override for this document"
                    onClick={() => onTogglePartner(doc)}
                  >
                    {sharedWithPartner(doc) ? "Supplier can see" : "Hidden from supplier"}
                  </button>
                )}
                <button
                  className="row-icon-btn danger"
                  title="Delete"
                  onClick={() => onDelete(doc)}
                >
                  ✕
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Route & transport / Parties / References, each card editable in place.
 *  Shared by the View window and the shipment workspace page. */
export function ShipmentCards({
  job,
  onEmail,
  onLeave,
}: {
  job: Job;
  /** Opens the shipment's Comms rail (email is logged there). */
  onEmail: () => void;
  /** Called before following a link away (e.g. to the quotation). */
  onLeave?: () => void;
}) {
  const air = job.mode.startsWith("Air") || job.mode.startsWith("Courier");
  const sea = job.mode.startsWith("Sea");
  const [editCard, setEditCard] = useState<"route" | "refs" | null>(null);
  const onClose = () => onLeave?.();
  return (
        <div className="jv-cards">
          <div className="jv-card">
            <h4>
              Route &amp; transport
              {editCard !== "route" && (
                <button type="button" className="jv-edit" onClick={() => setEditCard("route")} title="Edit route & transport">
                  ✎
                </button>
              )}
            </h4>
            {editCard === "route" ? (
              <JvRouteEdit job={job} air={air} sea={sea} onDone={() => setEditCard(null)} />
            ) : (
              <>
                <div className="jv-route">
                  <b>{codeOf(job.origin) || "—"}</b>
                  <span aria-hidden>→</span>
                  <b>{codeOf(job.destination) || "—"}</b>
                </div>
                <JvField label="Mode" value={job.mode} />
                <JvField label={docLabel(job.mode)} value={job.awb_mbl} onAdd={() => setEditCard("route")} />
                {sea && (
                  <JvField
                    label="Container"
                    value={[job.container_no, job.container_type, job.seal_no && `Seal ${job.seal_no}`].filter(Boolean).join(" · ")}
                    onAdd={() => setEditCard("route")}
                  />
                )}
                {air ? (
                  <>
                    <JvField label="Airline" value={job.carrier_name} onAdd={() => setEditCard("route")} />
                    {job.shipping_line && <JvField label={carrierLabel(job.mode)} value={job.shipping_line} />}
                  </>
                ) : (
                  <JvField label={carrierLabel(job.mode)} value={job.shipping_line} onAdd={() => setEditCard("route")} />
                )}
                {sea && <JvField label="Vessel" value={job.vessel_name} onAdd={() => setEditCard("route")} />}
              </>
            )}
          </div>
          <div className="jv-card">
            <h4>Parties</h4>
            <JvParty label="Customer" p={job.client} onEmail={onEmail} />
            <JvParty label="Shipper" p={job.supplier} />
          </div>
          <div className="jv-card">
            <h4>
              References
              {editCard !== "refs" && (
                <button type="button" className="jv-edit" onClick={() => setEditCard("refs")} title="Edit references & notes">
                  ✎
                </button>
              )}
            </h4>
            {editCard === "refs" ? (
              <JvRefsEdit job={job} onDone={() => setEditCard(null)} />
            ) : (
              <>
                <JvField label="Our reference" value={job.reference} />
                <JvField label="Customer ref / PO" value={job.po_no} onAdd={() => setEditCard("refs")} />
                <JvField
                  label="Quotation"
                  value={
                    job.quote_id ? (
                      <Link to={`/quotes/${job.quote_id}/view`} onClick={onClose}>
                        View quotation →
                      </Link>
                    ) : null
                  }
                />
                <JvField label="Created" value={formatDate(job.created_at)} />
                {job.invoice_no && (
                  <JvField
                    label="Invoice"
                    value={job.invoice_no + (job.invoiced_at ? " · " + formatDate(job.invoiced_at) : "")}
                  />
                )}
              </>
            )}
          </div>
        </div>
  );
}

/** Route & transport card in edit mode (replaces the old Edit window). */
function JvRouteEdit({ job, air, sea, onDone }: { job: Job; air: boolean; sea: boolean; onDone: () => void }) {
  const updateJob = useUpdateJob();
  const { toast, error: toastError } = useToast();
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const v = (k: string) => String(fd.get(k) ?? "").trim();
    const patch: JobPatch = {
      origin: codeOf(v("origin")),
      destination: codeOf(v("destination")),
      awb_mbl: v("awb_mbl"),
      shipping_line: v("shipping_line"),
    };
    if (air) patch.carrier_name = v("carrier_name");
    if (sea) {
      patch.container_no = v("container_no");
      patch.container_type = v("container_type");
      patch.seal_no = v("seal_no");
      patch.vessel_name = v("vessel_name");
    }
    updateJob.mutate(
      { id: job.id, patch },
      {
        onSuccess: () => {
          toast("Route & transport saved");
          onDone();
        },
        onError: (err) => toastError(err instanceof Error ? err.message : "Could not save"),
      },
    );
  }
  return (
    <form className="jv-form" onSubmit={onSubmit}>
      <datalist id="jv-locodes">
        {LOCODES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.city}, {l.country}
          </option>
        ))}
      </datalist>
      <div className="jv-form-2">
        <label>
          POL
          <input name="origin" list="jv-locodes" defaultValue={codeOf(job.origin)} autoFocus />
        </label>
        <label>
          POD
          <input name="destination" list="jv-locodes" defaultValue={codeOf(job.destination)} />
        </label>
      </div>
      <label>
        {docLabel(job.mode)}
        <input name="awb_mbl" defaultValue={job.awb_mbl ?? ""} />
      </label>
      {sea && (
        <div className="jv-form-2">
          <label>
            Container No
            <input name="container_no" defaultValue={job.container_no ?? ""} />
          </label>
          <label>
            Container Type
            <input name="container_type" defaultValue={job.container_type ?? ""} placeholder="1x 20GP" />
          </label>
        </div>
      )}
      {sea && (
        <label>
          Seal No
          <input name="seal_no" defaultValue={job.seal_no ?? ""} />
        </label>
      )}
      {air && (
        <label>
          Airline
          <input name="carrier_name" defaultValue={job.carrier_name ?? ""} />
        </label>
      )}
      <label>
        {carrierLabel(job.mode)}
        <input name="shipping_line" defaultValue={job.shipping_line ?? ""} />
      </label>
      {sea && (
        <label>
          Vessel
          <input name="vessel_name" defaultValue={job.vessel_name ?? ""} />
        </label>
      )}
      <div className="jv-form-foot">
        <button type="button" className="btn ghost small" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn small" disabled={updateJob.isPending}>
          Save
        </button>
      </div>
    </form>
  );
}

/** References card in edit mode: customer ref / PO, notes, remarks. */
function JvRefsEdit({ job, onDone }: { job: Job; onDone: () => void }) {
  const updateJob = useUpdateJob();
  const { toast, error: toastError } = useToast();
  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const v = (k: string) => String(fd.get(k) ?? "").trim();
    updateJob.mutate(
      { id: job.id, patch: { po_no: v("po_no"), notes: v("notes"), ops_remarks: v("ops_remarks") } },
      {
        onSuccess: () => {
          toast("References saved");
          onDone();
        },
        onError: (err) => toastError(err instanceof Error ? err.message : "Could not save"),
      },
    );
  }
  return (
    <form className="jv-form" onSubmit={onSubmit}>
      <label>
        Customer ref / PO
        <input name="po_no" defaultValue={job.po_no ?? ""} autoFocus />
      </label>
      <label>
        Notes
        <textarea name="notes" rows={2} defaultValue={job.notes ?? ""} />
      </label>
      <label>
        Remarks <span className="muted">(default Expac Remarks on documents; a document can have its own)</span>
        <textarea name="ops_remarks" rows={2} defaultValue={job.ops_remarks ?? ""} />
      </label>
      <div className="jv-form-foot">
        <button type="button" className="btn ghost small" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn small" disabled={updateJob.isPending}>
          Save
        </button>
      </div>
    </form>
  );
}

/** One line on a shipment View card; empty shows "+ add" (edits the card). */
function JvField({ label, value, onAdd }: { label: string; value: ReactNode; onAdd?: () => void }) {
  const empty = value == null || value === "";
  return (
    <div className="jv-field">
      <span className="k">{label}</span>
      {empty ? (
        onAdd ? (
          <button type="button" className="jv-add" onClick={onAdd}>
            + add
          </button>
        ) : (
          <span className="muted">—</span>
        )
      ) : (
        <span className="v">{value}</span>
      )}
    </div>
  );
}

/** Customer / shipper with contact, phone and email. */
function JvParty({
  label,
  p,
  onEmail,
}: {
  label: string;
  p: { company: string; contact?: string | null; email?: string | null; phone?: string | null; company_phone?: string | null } | null | undefined;
  onEmail?: () => void;
}) {
  if (!p) return <JvField label={label} value={null} />;
  const phone = p.phone || p.company_phone;
  return (
    <div className="jv-party">
      <span className="k">{label}</span>
      <b>{p.company}</b>
      {p.contact && <span>{p.contact}</span>}
      <span className="jv-contact">
        {phone && <a href={`tel:${phone.replace(/[^+d]/g, "")}`}>📞 {phone}</a>}
        {p.email &&
          (onEmail ? (
            <button type="button" className="link-btn" onClick={() => onEmail()} title="Email from the shipment's Comms (logged)">
              ✉ {p.email}
            </button>
          ) : (
            <a href={`mailto:${p.email}`}>✉ {p.email}</a>
          ))}
      </span>
    </div>
  );
}

/** Proof of delivery upload for a shipment (0151). */
export function ShipmentPodModal({ job, onClose }: { job: Job; onClose: () => void }) {
  const qc = useQueryClient();
  return (
    <PodModal
      title={"Proof of delivery, " + job.reference}
      intro="Delivered. Upload the signed POD now, or later from the shipment's View."
      customerEmail={job.client?.email}
      onClose={onClose}
      onSave={async (pod) => {
        const r = await saveShipmentPod(job, pod);
        qc.invalidateQueries({ queryKey: ["jobs"] });
        qc.invalidateQueries({ queryKey: ["shipment_documents"] });
        return r;
      }}
    />
  );
}

/** Shipment view: POD status + upload (0151). */
export function PodSection({ job }: { job: Job }) {
  const [open, setOpen] = useState(false);
  const has = !!(job.pod_signed_by || job.pod_delivered_at);
  return (
    <div className="job-consol">
      <span className="k">Proof of delivery</span>
      {has ? (
        <span>
          ✓ Delivered {formatDate(job.pod_delivered_at)}
          {job.pod_signed_by ? ", signed for by " + job.pod_signed_by : ""} (in Documents below)
        </span>
      ) : (
        <span className="hint">Not uploaded yet</span>
      )}
      <button type="button" className="btn outline btn-sm" onClick={() => setOpen(true)}>
        {has ? "Replace POD" : "Upload POD"}
      </button>
      {open && <ShipmentPodModal job={job} onClose={() => setOpen(false)} />}
    </div>
  );
}
