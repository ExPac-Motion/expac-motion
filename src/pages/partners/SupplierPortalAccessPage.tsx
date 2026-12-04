/**
 * Suppliers › Portal Access (0317). Admin only: every supplier portal login
 * in one list, with its supplier, status, what it may do (same checklist as
 * Settings › Team), last sign-in / last seen and visits in 30 days. Switch a
 * login off or back on here; invites and new logins stay on each supplier's
 * Logins tab.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import DataTable, { type DataColumn } from "../../components/DataTable";
import {
  EmptyState,
  ErrorNote,
  Loading,
  PageHeader,
  PageTools,
  SearchInput,
} from "../../components/common";
import { useToast } from "../../components/Toast";
import {
  useMyProfile,
  useSetPartnerAccess,
  useSupplierLogins,
} from "../../lib/hooks";
import { formatDateTime } from "../../lib/format";
import { PARTNER_LABEL } from "../../lib/tariff";
import type { PartnerKind, Profile, SupplierLogin } from "../../lib/types";
import { AccessChecklist } from "../SettingsPage";

const RECORD_PATH: Record<PartnerKind, string> = {
  agent: "/agents",
  transporter: "/transporters",
  clearing_agent: "/clearing-agents",
  destination_agent: "/destination-agents",
};

export default function SupplierPortalAccessPage() {
  const me = useMyProfile();
  const q = useSupplierLogins();
  const setAccess = useSetPartnerAccess();
  const { toast, error } = useToast();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "off">("all");
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);

  const rows = useMemo(() => {
    const n = search.trim().toLowerCase();
    return (q.data ?? []).filter(
      (u) =>
        (status === "all" ||
          (status === "active") === (u.role === "partner")) &&
        (!n ||
          [u.full_name, u.email, u.company, PARTNER_LABEL[u.partner_kind]].some(
            (v) => v?.toLowerCase().includes(n),
          )),
    );
  }, [q.data, search, status]);

  if (me.isLoading) return <Loading />;
  if (me.data?.role !== "admin") {
    return (
      <>
        <PageHeader eyebrow="Suppliers" title="Portal Access" />
        <div className="panel">
          <EmptyState>
            Only Admin can see and manage supplier portal logins.
          </EmptyState>
        </div>
      </>
    );
  }

  async function toggle(u: SupplierLogin) {
    const on = u.role !== "partner";
    try {
      await setAccess.mutateAsync({ profileId: u.id, enabled: on });
      await q.refetch();
      toast(on ? `${u.email} can sign in again` : `${u.email} switched off`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not change access");
    }
  }

  const columns: DataColumn<SupplierLogin>[] = [
    {
      key: "name",
      header: "Name",
      width: 170,
      render: (u) => u.full_name || "—",
      sortValue: (u) => u.full_name ?? "",
    },
    {
      key: "email",
      header: "Email",
      width: 230,
      render: (u) => u.email || "—",
      sortValue: (u) => u.email ?? "",
    },
    {
      key: "company",
      header: "Supplier",
      width: 240,
      render: (u) => (
        <Link
          className="ref-link"
          to={`${RECORD_PATH[u.partner_kind]}/${u.partner_id}?tab=logins`}
        >
          {u.company || "—"}
        </Link>
      ),
      sortValue: (u) => u.company ?? "",
    },
    {
      key: "kind",
      header: "Type",
      width: 140,
      render: (u) => PARTNER_LABEL[u.partner_kind] ?? u.partner_kind,
      sortValue: (u) => u.partner_kind,
    },
    {
      key: "status",
      header: "Status",
      width: 110,
      render: (u) =>
        u.role === "partner" ? (
          <span className="tag">Active</span>
        ) : (
          <span
            className="tag"
            style={{
              background: "var(--orange-tint)",
              color: "var(--orange-ink)",
            }}
          >
            Access off
          </span>
        ),
      sortValue: (u) => (u.role === "partner" ? 0 : 1),
    },
    {
      key: "access",
      header: "Permissions",
      width: 150,
      render: (u) =>
        u.role === "partner" ? (
          <AccessChecklist
            profile={{ ...u, portal_permissions: {} } as unknown as Profile}
            canEdit
          />
        ) : (
          "—"
        ),
    },
    {
      key: "signin",
      header: "Last sign-in",
      width: 140,
      render: (u) =>
        u.last_sign_in_at ? formatDateTime(u.last_sign_in_at) : "Never",
      sortValue: (u) => u.last_sign_in_at ?? "",
    },
    {
      key: "seen",
      header: "Last seen",
      width: 140,
      render: (u) => (u.last_seen_at ? formatDateTime(u.last_seen_at) : "—"),
      sortValue: (u) => u.last_seen_at ?? "",
    },
    {
      key: "visits",
      header: "Visits (30 days)",
      width: 120,
      render: (u) => Number(u.visits_30d) || "—",
      sortValue: (u) => Number(u.visits_30d),
    },
    {
      key: "created",
      header: "Login created",
      width: 130,
      defaultHidden: true,
      render: (u) => formatDateTime(u.created_at),
      sortValue: (u) => u.created_at,
    },
    {
      key: "actions",
      header: "",
      width: 110,
      render: (u) => (
        <button
          type="button"
          className={`btn small outline${u.role === "partner" ? " warn" : ""}`}
          disabled={setAccess.isPending}
          onClick={() => toggle(u)}
        >
          {u.role === "partner" ? "Switch off" : "Restore"}
        </button>
      ),
    },
  ];

  const active = (q.data ?? []).filter((u) => u.role === "partner").length;

  return (
    <>
      <PageHeader eyebrow="Suppliers" title="Portal Access" />
      <PageTools
        search={
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Search name, email, supplier…"
          />
        }
        filters={
          <div className="wms-seg">
            {(["all", "active", "off"] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={status === s ? "active" : ""}
                onClick={() => setStatus(s)}
              >
                {s === "all" ? "All" : s === "active" ? "Active" : "Access off"}
              </button>
            ))}
          </div>
        }
        count={
          q.isLoading
            ? undefined
            : `${rows.length} login${rows.length === 1 ? "" : "s"} · ${active} active`
        }
        hint="Every supplier portal login. Permissions follow Settings › Roles & Permissions unless changed here for one login. Add logins and see each one's sign-ins and activity on the supplier's Logins tab."
        onToolsSlot={setToolsSlot}
      />
      <div className="panel">
        {q.isLoading ? (
          <Loading />
        ) : q.isError ? (
          /function .* does not exist|list_supplier_logins/i.test(
            String((q.error as Error)?.message),
          ) ? (
            <EmptyState>
              Supplier Portal Access needs migration 0317 in Supabase.
            </EmptyState>
          ) : (
            <ErrorNote error={q.error} />
          )
        ) : rows.length === 0 ? (
          <EmptyState>
            {search.trim()
              ? `No logins match "${search.trim()}".`
              : "No supplier portal logins yet."}
          </EmptyState>
        ) : (
          <DataTable
            tableKey="supplier-portal-access"
            className="table--compact"
            toolsPortal={toolsSlot}
            columns={columns}
            rows={rows}
            rowKey={(u) => u.id}
          />
        )}
      </div>
    </>
  );
}
