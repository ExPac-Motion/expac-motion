// Suppliers › Active Suppliers: which agents, transporters, clearing agents
// and destination agents are actually in use on shipments, and which active
// shipments still have a supplier to assign.
//
// A supplier is "on" a shipment when its quotation names it (agent_id,
// transporter_id, clearing_agent_id, destination_agent_id); a house
// shipment uses its master's supplier where its own quote has none.
// "Needed" means the quotation has charges that supplier type prices
// (codeSource), but no supplier is set yet.
import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import DataTable, { type DataColumn } from "../../components/DataTable";
import Modal from "../../components/Modal";
import { EmptyState, Loading, MailLink, PageHeader, PageTools, SearchInput } from "../../components/common";
import { ChipRow } from "./PartnerCoverage";
import { useToast } from "../../components/Toast";
import { supabase } from "../../lib/supabase";
import { formatDate } from "../../lib/format";
import { lineTotal } from "../../lib/calc";
import { codeSource, PARTNER_LABEL } from "../../lib/tariff";
import {
  refreshShipmentData,
  useAgents,
  useCan,
  useClearingAgents,
  useDestinationAgents,
  useJobs,
  useQuotes,
  useTransporters,
} from "../../lib/hooks";
import type { Job, PartnerKind, Quote } from "../../lib/types";

const KINDS: PartnerKind[] = ["agent", "transporter", "clearing_agent", "destination_agent"];
const COL: Record<PartnerKind, "agent_id" | "transporter_id" | "clearing_agent_id" | "destination_agent_id"> = {
  agent: "agent_id",
  transporter: "transporter_id",
  clearing_agent: "clearing_agent_id",
  destination_agent: "destination_agent_id",
};
const PATH: Record<PartnerKind, string> = {
  agent: "/agents",
  transporter: "/transporters",
  clearing_agent: "/clearing-agents",
  destination_agent: "/destination-agents",
};
const PLURAL: Record<PartnerKind, string> = {
  agent: "Agents",
  transporter: "Transporters",
  clearing_agent: "Clearing Agents",
  destination_agent: "Destination Agents",
};

type Named = {
  id: string;
  company: string | null;
  contact?: string | null;
  email?: string | null;
  phone?: string | null;
  modes?: string[] | null;
  countries?: string[] | null;
  ports?: string[] | null;
};
type Slot = { id: string | null; viaMaster: boolean; needed: boolean };
interface ShipRow {
  job: Job;
  quote: Quote | null;
  slots: Record<PartnerKind, Slot>;
  missing: PartnerKind[];
}
interface SupRow {
  key: string;
  kind: PartnerKind;
  id: string;
  name: string;
  info?: Named;
  active: Job[];
  /** Active shipments still waiting on this supplier's invoice. */
  awaitingOn: Job[];
  total: number;
  last: string | null;
  awaiting: number;
}

const shortPort = (s: string | null | undefined) => (s ? s.split(",")[0].trim() : "");
/** On the go: not Ops Complete and not yet delivered. */
const isActive = (j: Job) => !j.ops_completed_at && j.shipment_status !== "Delivered";
const refChips = (jobs: Job[], none: string) =>
  jobs.length ? (
    <span className="asup-refs">
      {jobs.slice(0, 8).map((j) => (
        <Link key={j.id} className="asup-ref" to={`/jobs/${j.id}`} onClick={(e) => e.stopPropagation()}>
          {j.reference}
        </Link>
      ))}
      {jobs.length > 8 && <span className="hint">+{jobs.length - 8} more</span>}
    </span>
  ) : (
    <span className="hint">{none}</span>
  );
const dash = (v: string | null | undefined) => v || "-";

export default function ActiveSuppliersPage() {
  const navigate = useNavigate();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  // One picker: suppliers (on active shipments / ever used) or shipments
  // (missing a supplier / all active).
  const pickRaw = params.get("view");
  const pick = pickRaw === "ever" || pickRaw === "gaps" || pickRaw === "shipments" ? pickRaw : "used";
  const view = pick === "gaps" || pick === "shipments" ? "gaps" : "used";
  const scope = pick === "ever" ? "all" : "active";
  const showAll = pick === "shipments";
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<PartnerKind | "all">("all");
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const [assigning, setAssigning] = useState<{ row: ShipRow; kind: PartnerKind } | null>(null);

  const jobsQ = useJobs();
  const quotesQ = useQuotes();
  const lists: Record<PartnerKind, Named[]> = {
    agent: (useAgents().data ?? []) as Named[],
    transporter: (useTransporters().data ?? []) as Named[],
    clearing_agent: (useClearingAgents().data ?? []) as Named[],
    destination_agent: (useDestinationAgents().data ?? []) as Named[],
  };
  const infoOf = (k: PartnerKind, id: string) => lists[k].find((p) => p.id === id);
  const nameOf = (k: PartnerKind, id: string) => infoOf(k, id)?.company || PARTNER_LABEL[k];

  // Supplier invoices on file and "No invoice required" marks (0251 / 0302).
  const invQ = useQuery({
    queryKey: ["active_supplier_invoices"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("partner_invoices").select("job_id, partner_kind, partner_id");
      if (error) throw new Error(error.message);
      return new Set((data ?? []).map((r) => `${r.job_id}|${r.partner_kind}:${r.partner_id}`));
    },
  });

  const jobs = useMemo(() => jobsQ.data ?? [], [jobsQ.data]);
  const quoteById = useMemo(() => new Map((quotesQ.data ?? []).map((q) => [q.id, q])), [quotesQ.data]);

  const ships: ShipRow[] = useMemo(() => {
    const jobById = new Map(jobs.map((j) => [j.id, j]));
    return jobs.map((job) => {
      const quote = job.quote_id ? (quoteById.get(job.quote_id) ?? null) : null;
      const master = job.master_job_id ? jobById.get(job.master_job_id) : undefined;
      const mQuote = master?.quote_id ? quoteById.get(master.quote_id) : undefined;
      const priced = new Set<PartnerKind>();
      for (const l of quote?.quote_lines ?? []) {
        const k = codeSource(l.code, l.category);
        if (k && lineTotal(l) !== 0) priced.add(k);
      }
      const slots = {} as Record<PartnerKind, Slot>;
      for (const k of KINDS) {
        const own = (quote?.[COL[k]] as string | null | undefined) ?? null;
        const viaM = !own ? ((mQuote?.[COL[k]] as string | null | undefined) ?? null) : null;
        slots[k] = { id: own ?? viaM, viaMaster: !!viaM, needed: priced.has(k) };
      }
      const missing = KINDS.filter((k) => !slots[k].id && (slots[k].needed || !quote));
      return { job, quote, slots, missing };
    });
  }, [jobs, quoteById]);

  const activeShips = ships.filter((s) => isActive(s.job));
  const gaps = activeShips.filter((s) => s.missing.length > 0);

  const suppliers: SupRow[] = useMemo(() => {
    const m = new Map<string, SupRow>();
    for (const s of ships) {
      for (const k of KINDS) {
        const id = s.slots[k].id;
        if (!id) continue;
        const key = `${k}:${id}`;
        let r = m.get(key);
        if (!r) {
          r = { key, kind: k, id, name: "", active: [], awaitingOn: [], total: 0, last: null, awaiting: 0 };
          m.set(key, r);
        }
        r.total++;
        if (!r.last || s.job.created_at > r.last) r.last = s.job.created_at;
        if (isActive(s.job)) {
          r.active.push(s.job);
          const billed = invQ.data?.has(`${s.job.id}|${key}`);
          const waived = (s.job.supplier_no_invoice ?? []).includes(key);
          if (!billed && !waived && s.slots[k].needed) {
            r.awaiting++;
            r.awaitingOn.push(s.job);
          }
        }
      }
    }
    return [...m.values()];
  }, [ships, invQ.data]);

  const q = search.trim().toLowerCase();
  const supRows = suppliers
    .map((r) => ({ ...r, name: nameOf(r.kind, r.id), info: infoOf(r.kind, r.id) }))
    .filter((r) => (kind === "all" || r.kind === kind) && (scope === "all" || r.active.length > 0))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.active.some((j) => j.reference.toLowerCase().includes(q)))
    .sort((a, b) => b.active.length - a.active.length || a.name.localeCompare(b.name));

  const shipRows = (showAll ? activeShips : gaps)
    .filter((s) => kind === "all" || (showAll ? true : s.missing.includes(kind)))
    .filter(
      (s) =>
        !q ||
        s.job.reference.toLowerCase().includes(q) ||
        (s.job.client?.company ?? "").toLowerCase().includes(q) ||
        KINDS.some((k) => s.slots[k].id && nameOf(k, s.slots[k].id!).toLowerCase().includes(q)),
    );

  // Supplier count on file vs in use, per type, for the count line.
  const inUse = (k: PartnerKind) => new Set(suppliers.filter((r) => r.kind === k && r.active.length > 0).map((r) => r.id)).size;

  const supCols: DataColumn<SupRow>[] = [
    {
      key: "name",
      header: "Supplier",
      width: 290,
      sortValue: (r) => r.name.toLowerCase(),
      render: (r) => <strong className="row-name">{r.name}</strong>,
    },
    { key: "kind", header: "Type", width: 140, sortValue: (r) => PARTNER_LABEL[r.kind], render: (r) => PARTNER_LABEL[r.kind] },
    { key: "contact", header: "Contact", width: 160, sortValue: (r) => (r.info?.contact ?? "").toLowerCase(), render: (r) => dash(r.info?.contact) },
    {
      key: "email",
      header: "Email",
      width: 240,
      defaultHidden: true,
      sortValue: (r) => (r.info?.email ?? "").toLowerCase(),
      render: (r) =>
        r.info?.email ? (
          <span className="email-cell">
            {r.info.email}
            <MailLink email={r.info.email} />
          </span>
        ) : (
          "-"
        ),
    },
    { key: "phone", header: "Phone", width: 150, defaultHidden: true, sortValue: (r) => r.info?.phone ?? "", render: (r) => dash(r.info?.phone) },
    { key: "active", header: "Active shipments", width: 120, sortValue: (r) => r.active.length, render: (r) => (r.active.length ? <b>{r.active.length}</b> : "-") },
    { key: "refs", header: "On shipments", width: 520, render: (r) => refChips(r.active, "None active") },
    {
      key: "customers",
      header: "Customers",
      width: 240,
      defaultHidden: true,
      render: (r) => {
        const names = [...new Set(r.active.map((j) => j.client?.company).filter(Boolean))] as string[];
        return names.length ? <ChipRow items={names} /> : "-";
      },
    },
    {
      key: "next_eta",
      header: "Next ETA",
      width: 110,
      sortValue: (r) => r.active.map((j) => j.eta ?? "").filter(Boolean).sort()[0] ?? "",
      render: (r) => {
        const d = r.active.map((j) => j.eta ?? "").filter(Boolean).sort()[0];
        return d ? formatDate(d) : "-";
      },
    },
    { key: "total", header: "All shipments", width: 110, sortValue: (r) => r.total, render: (r) => r.total },
    { key: "last", header: "Last used", width: 110, sortValue: (r) => r.last ?? "", render: (r) => (r.last ? formatDate(r.last) : "-") },
    {
      key: "awaiting",
      header: "Awaiting invoice",
      width: 130,
      sortValue: (r) => r.awaiting,
      render: (r) => (r.awaiting ? <span className="inv-status is-draft">{r.awaiting}</span> : "-"),
    },
    { key: "awaiting_on", header: "Awaiting invoice on", width: 300, defaultHidden: true, render: (r) => refChips(r.awaitingOn, "-") },
    { key: "modes", header: "Services / Modes", width: 240, defaultHidden: true, render: (r) => <ChipRow items={r.info?.modes ?? []} /> },
    { key: "countries", header: "Countries", width: 200, defaultHidden: true, render: (r) => <ChipRow items={r.info?.countries ?? []} /> },
    { key: "ports", header: "Ports / Airports", width: 200, defaultHidden: true, render: (r) => <ChipRow items={r.info?.ports ?? []} /> },
  ];

  const slotCell = (s: ShipRow, k: PartnerKind) => {
    const slot = s.slots[k];
    if (slot.id)
      return (
        <span>
          <Link to={`${PATH[k]}/${slot.id}`} onClick={(e) => e.stopPropagation()}>
            {nameOf(k, slot.id)}
          </Link>
          {slot.viaMaster && <span className="hint"> (master)</span>}
        </span>
      );
    if (!s.quote) return <span className="asup-none">No quotation</span>;
    return (
      <span className="asup-slot">
        <span className={slot.needed ? "asup-need" : "asup-none"} title={slot.needed ? "The quotation has charges for this supplier" : "No charges for this supplier on the quotation"}>
          {slot.needed ? "Unassigned" : "Not needed"}
        </span>
        {can("quotes") && (
          <button
            type="button"
            className="btn small outline"
            onClick={(e) => {
              e.stopPropagation();
              setAssigning({ row: s, kind: k });
            }}
          >
            Assign
          </button>
        )}
      </span>
    );
  };

  const shipCols: DataColumn<ShipRow>[] = [
    {
      key: "ref",
      header: "Shipment",
      width: 120,
      sortValue: (s) => s.job.reference,
      render: (s) => <strong className="row-name">{s.job.reference}</strong>,
    },
    { key: "client", header: "Customer", width: 220, sortValue: (s) => s.job.client?.company ?? "", render: (s) => s.job.client?.company ?? "-" },
    { key: "mode", header: "Mode", width: 160, defaultHidden: true, sortValue: (s) => s.job.mode ?? "", render: (s) => dash(s.job.mode) },
    {
      key: "route",
      header: "Route",
      width: 180,
      render: (s) => [shortPort(s.job.origin), shortPort(s.job.destination)].filter(Boolean).join(" → ") || "-",
    },
    { key: "status", header: "Status", width: 150, defaultHidden: true, sortValue: (s) => s.job.shipment_status ?? "", render: (s) => dash(s.job.shipment_status) },
    { key: "etd", header: "ETD", width: 100, defaultHidden: true, sortValue: (s) => s.job.etd ?? "", render: (s) => (s.job.etd ? formatDate(s.job.etd) : "-") },
    { key: "eta", header: "ETA", width: 100, sortValue: (s) => s.job.eta ?? "", render: (s) => (s.job.eta ? formatDate(s.job.eta) : "-") },
    {
      key: "quote",
      header: "Quotation",
      width: 120,
      defaultHidden: true,
      render: (s) =>
        s.quote ? (
          <Link to={`/quotes/${s.quote.id}`} onClick={(e) => e.stopPropagation()}>
            {s.quote.reference}
          </Link>
        ) : (
          "-"
        ),
    },
    ...KINDS.map(
      (k): DataColumn<ShipRow> => ({
        key: k,
        header: PARTNER_LABEL[k],
        width: 230,
        sortValue: (s) => (s.slots[k].id ? nameOf(k, s.slots[k].id!) : s.slots[k].needed ? "" : "~"),
        render: (s) => slotCell(s, k),
      }),
    ),
    {
      key: "missing",
      header: "Missing",
      width: 90,
      sortValue: (s) => s.missing.length,
      render: (s) => (s.missing.length ? <span className="asup-need">{s.missing.length}</span> : "-"),
    },
  ];

  const loading = jobsQ.isLoading || quotesQ.isLoading;
  const count =
    view === "used"
      ? (
          <span title={KINDS.filter((k) => lists[k].length).map((k) => `${PLURAL[k]}: ${inUse(k)} of ${lists[k].length} in use`).join("\n")}>
            {KINDS.reduce((n, k) => n + inUse(k), 0)} of {KINDS.reduce((n, k) => n + lists[k].length, 0)} suppliers in use
          </span>
        )
      : `${shipRows.length} shipment${shipRows.length === 1 ? "" : "s"}${showAll ? " active" : " missing a supplier"}`;

  return (
    <>
      <PageHeader eyebrow="Suppliers" title="Active Suppliers" />
      <PageTools
        search={<SearchInput value={search} onChange={setSearch} placeholder={view === "used" ? "Search supplier or shipment…" : "Search shipment, customer or supplier…"} />}
        count={loading ? undefined : count}
        hint="Which suppliers are on your shipments, and which active shipments still need an agent, transporter, clearing agent or destination agent."
        filters={
          <>
            <select
              value={pick}
              onChange={(e) => setParams(e.target.value === "used" ? {} : { view: e.target.value }, { replace: true })}
              style={{ width: "auto" }}
              aria-label="View"
            >
              <option value="used">Suppliers on active shipments</option>
              <option value="ever">Suppliers ever used</option>
              <option value="gaps">Shipments missing a supplier ({gaps.length})</option>
              <option value="shipments">All active shipments</option>
            </select>
            <select value={kind} onChange={(e) => setKind(e.target.value as PartnerKind | "all")} style={{ width: "auto" }} aria-label="Supplier type">
              <option value="all">All types</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {PLURAL[k]}
                </option>
              ))}
            </select>
          </>
        }
        onToolsSlot={setToolsSlot}
      />
      {loading ? (
        <Loading />
      ) : view === "used" ? (
        supRows.length === 0 ? (
          <EmptyState>No suppliers on {scope === "active" ? "active " : ""}shipments yet.</EmptyState>
        ) : (
          <div className="panel jobs-panel">
            <DataTable
              tableKey="active-suppliers"
              columns={supCols}
              rows={supRows}
              rowKey={(r) => r.key}
              toolsPortal={toolsSlot}
              onRowClick={(r) => navigate(`${PATH[r.kind]}/${r.id}`)}
            />
          </div>
        )
      ) : shipRows.length === 0 ? (
        <EmptyState>Every active shipment has its suppliers assigned.</EmptyState>
      ) : (
        <div className="panel jobs-panel">
          <DataTable
            tableKey="active-suppliers-gaps"
            columns={shipCols}
            rows={shipRows}
            rowKey={(s) => s.job.id}
            toolsPortal={toolsSlot}
            onRowClick={(s) => navigate(`/jobs/${s.job.id}`)}
          />
        </div>
      )}
      {assigning && assigning.row.quote && (
        <AssignModal
          quote={assigning.row.quote}
          job={assigning.row.job}
          kind={assigning.kind}
          options={lists[assigning.kind]}
          onClose={() => setAssigning(null)}
        />
      )}
    </>
  );
}

/** Pick the supplier for one leg; saved on the shipment's quotation. */
function AssignModal({ quote, job, kind, options, onClose }: { quote: Quote; job: Job; kind: PartnerKind; options: Named[]; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const f = find.trim().toLowerCase();
  const list = options
    .filter((o) => !f || (o.company ?? "").toLowerCase().includes(f))
    .sort((a, b) => (a.company ?? "").localeCompare(b.company ?? ""))
    .slice(0, 60);

  async function pick(o: Named) {
    setBusy(true);
    try {
      const { error: e } = await supabase.from("quotes").update({ [COL[kind]]: o.id }).eq("id", quote.id).select("id");
      if (e) throw new Error(e.message);
      refreshShipmentData(qc);
      toast(`${o.company} is the ${PARTNER_LABEL[kind].toLowerCase()} on ${job.reference}`);
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not assign");
      setBusy(false);
    }
  }

  return (
    <Modal title={`Assign ${PARTNER_LABEL[kind].toLowerCase()}: ${job.reference}`} onClose={onClose}>
      <p className="hint" style={{ marginTop: 0 }}>
        Saved on quotation {quote.reference}. Buy rates on the quotation stay as they are; open the quotation to load this supplier's rates.
      </p>
      <SearchInput value={find} onChange={setFind} placeholder={`Search ${PLURAL[kind].toLowerCase()}…`} />
      <div className="asup-pick">
        {list.length === 0 ? (
          <p className="hint">No {PLURAL[kind].toLowerCase()} match.</p>
        ) : (
          list.map((o) => (
            <button key={o.id} type="button" disabled={busy} onClick={() => pick(o)}>
              {o.company || "(no name)"}
            </button>
          ))
        )}
      </div>
    </Modal>
  );
}
