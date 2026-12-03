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
import { EmptyState, Loading, PageHeader, PageTools, SearchInput } from "../../components/common";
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

type Named = { id: string; company: string | null };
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
  active: Job[];
  total: number;
  last: string | null;
  awaiting: number;
}

const shortPort = (s: string | null | undefined) => (s ? s.split(",")[0].trim() : "");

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
  const nameOf = (k: PartnerKind, id: string) => lists[k].find((p) => p.id === id)?.company || PARTNER_LABEL[k];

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

  const activeShips = ships.filter((s) => !s.job.ops_completed_at);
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
          r = { key, kind: k, id, name: "", active: [], total: 0, last: null, awaiting: 0 };
          m.set(key, r);
        }
        r.total++;
        if (!r.last || s.job.created_at > r.last) r.last = s.job.created_at;
        if (!s.job.ops_completed_at) {
          r.active.push(s.job);
          const billed = invQ.data?.has(`${s.job.id}|${key}`);
          const waived = (s.job.supplier_no_invoice ?? []).includes(key);
          if (!billed && !waived && s.slots[k].needed) r.awaiting++;
        }
      }
    }
    return [...m.values()];
  }, [ships, invQ.data]);

  const q = search.trim().toLowerCase();
  const supRows = suppliers
    .map((r) => ({ ...r, name: nameOf(r.kind, r.id) }))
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
      width: 260,
      sortValue: (r) => r.name.toLowerCase(),
      render: (r) => (
        <Link to={`${PATH[r.kind]}/${r.id}`} onClick={(e) => e.stopPropagation()}>
          {r.name}
        </Link>
      ),
    },
    { key: "kind", header: "Type", width: 140, sortValue: (r) => PARTNER_LABEL[r.kind], render: (r) => PARTNER_LABEL[r.kind] },
    { key: "active", header: "Active shipments", width: 130, sortValue: (r) => r.active.length, render: (r) => (r.active.length ? <b>{r.active.length}</b> : "-") },
    {
      key: "refs",
      header: "On shipments",
      width: 420,
      label: "On shipments",
      render: (r) =>
        r.active.length ? (
          <span className="asup-refs">
            {r.active.slice(0, 8).map((j) => (
              <Link key={j.id} className="asup-ref" to={`/jobs/${j.id}`} onClick={(e) => e.stopPropagation()}>
                {j.reference}
              </Link>
            ))}
            {r.active.length > 8 && <span className="hint">+{r.active.length - 8} more</span>}
          </span>
        ) : (
          <span className="hint">None active</span>
        ),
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
      render: (s) => (
        <Link to={`/jobs/${s.job.id}`} onClick={(e) => e.stopPropagation()}>
          <b>{s.job.reference}</b>
        </Link>
      ),
    },
    { key: "client", header: "Customer", width: 200, sortValue: (s) => s.job.client?.company ?? "", render: (s) => s.job.client?.company ?? "-" },
    {
      key: "route",
      header: "Route",
      width: 180,
      render: (s) => [shortPort(s.job.origin), shortPort(s.job.destination)].filter(Boolean).join(" → ") || "-",
    },
    { key: "eta", header: "ETA", width: 100, sortValue: (s) => s.job.eta ?? "", render: (s) => (s.job.eta ? formatDate(s.job.eta) : "-") },
    ...KINDS.map(
      (k): DataColumn<ShipRow> => ({
        key: k,
        header: PARTNER_LABEL[k],
        width: 210,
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
