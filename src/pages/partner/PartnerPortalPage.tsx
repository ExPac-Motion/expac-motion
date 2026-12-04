// Partner portal (migration 0121): an agent / transporter / clearing agent /
// destination agent login. Same sidebar shell as the customer portal
// (pt-* classes, PortalLayout), with real routes under /partner so refresh,
// back and shared links work. The database only ever returns this partner's
// own shipments, RFQs and rate sheets (RLS / SECURITY DEFINER RPCs).
import { useEffect, useState } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useOutletContext, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../../auth/AuthProvider";
import { ErrorNote, Loading, PageHeader } from "../../components/common";
import { useCan, useMyPartner, useMyProfile } from "../../lib/hooks";
import { logPortalVisit, partnerPreviewActive, setPortalPreview } from "../../lib/db";
import { updateMyCoverage } from "../../lib/db";
import { useToast } from "../../components/Toast";
import { CoverageEditor, CoverageView, coverageOf, type Coverage } from "../partners/PartnerCoverage";
import type { MyPartner } from "../../lib/types";
import { PARTNER_LABEL } from "../../lib/tariff";
import { formatDate } from "../../lib/format";
import { greetingFor } from "../../lib/portal";
import { usePartnerRfqs, usePartnerShipments } from "../../lib/partnerShipments";
import PartnerRateSheets from "../partners/PartnerRateSheets";
import BrokerDesk from "./BrokerDesk";
import PartnerInvoices from "./PartnerInvoices";
import PartnerGallery from "./PartnerGallery";
import PartnerDocuments from "./PartnerDocuments";
import { usePartnerBookings } from "../../lib/partnerBookings";
import HubGrid from "../../components/HubGrid";
import { useHubItems } from "../../lib/hub";
import { usePartnerInvoices } from "../../lib/partnerInvoices";
import PartnerShipments from "./PartnerShipments";
import PartnerCompliance from "./PartnerCompliance";
import { needsSigning, usePartnerCompliance } from "../../lib/compliance";
import { PartnerDashboard, PartnerQuotes, PartnerTracking } from "./PartnerHome";
import { PortalIcon } from "../portal/PortalLayout";

interface PartnerCtx {
  me: MyPartner;
  can: ReturnType<typeof useCan>;
}
const usePartnerCtx = () => useOutletContext<PartnerCtx>();

type Tab = "shipments" | "tracking" | "quotes" | "invoices";
const TAB_PATH: Record<Tab, string> = {
  shipments: "/partner/shipments",
  tracking: "/partner/tracking",
  quotes: "/partner/quotes",
  invoices: "/partner/invoices",
};

/** The partner's own coverage, editable with the edit_coverage permission. */
function MyCoverage({ me, canEdit }: { me: MyPartner; canEdit: boolean }) {
  const qc = useQueryClient();
  const { toast, error } = useToast();
  const [editing, setEditing] = useState<Coverage | null>(null);
  const [saving, setSaving] = useState(false);
  const current = coverageOf(me);

  if (!editing)
    return (
      <>
        <CoverageView value={current} />
        {canEdit && (
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" className="btn outline" onClick={() => setEditing(current)}>
              Edit coverage
            </button>
          </div>
        )}
      </>
    );
  return (
    <>
      <CoverageEditor value={editing} onChange={setEditing} />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
        <button type="button" className="btn outline" onClick={() => setEditing(null)}>
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          disabled={saving}
          onClick={async () => {
            setSaving(true);
            try {
              await updateMyCoverage(editing);
              qc.invalidateQueries({ queryKey: ["my_partner"] });
              setEditing(null);
              toast("Coverage saved");
            } catch (e) {
              error(e instanceof Error ? e.message : "Could not save your coverage");
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Saving…" : "Save coverage"}
        </button>
      </div>
    </>
  );
}

/* ---------------- Route pages ---------------- */

export function PartnerDashboardRoute() {
  const { me } = usePartnerCtx();
  const navigate = useNavigate();
  const { user } = useAuth();
  const profile = useMyProfile().data;
  // The person logged in, as on the customer portal; the company in View portal as.
  const greeting = partnerPreviewActive(profile) ? undefined : greetingFor(profile, user?.email);
  return (
    <PartnerDashboard
      kind={me.partner_kind}
      company={me.company || undefined}
      greeting={greeting}
      onOpen={(id) => navigate(`/partner/shipments/${id}`)}
      onTab={(t) => navigate(TAB_PATH[t])}
    />
  );
}

export function PartnerShipmentsRoute() {
  const { me } = usePartnerCtx();
  const { id } = useParams();
  const navigate = useNavigate();
  return (
    <PartnerShipments
      kind={me.partner_kind}
      openId={id ?? null}
      onOpen={(next) => navigate(next ? `/partner/shipments/${next}` : "/partner/shipments")}
    />
  );
}

export function PartnerTrackingRoute() {
  const { me } = usePartnerCtx();
  const navigate = useNavigate();
  return <PartnerTracking kind={me.partner_kind} onOpen={(id) => navigate(`/partner/shipments/${id}`)} />;
}

export function PartnerInvoicesRoute() {
  const { me } = usePartnerCtx();
  return <PartnerInvoices company={me.company || "Your company"} />;
}

export function PartnerDocumentsRoute() {
  const { me } = usePartnerCtx();
  const readOnly = partnerPreviewActive(useMyProfile().data);
  return <PartnerDocuments kind={me.partner_kind} partnerId={me.partner_id} readOnly={readOnly} />;
}

export function PartnerComplianceRoute() {
  const { me } = usePartnerCtx();
  return <PartnerCompliance company={me.company || "your company"} />;
}

export function PartnerHubRoute() {
  const q = useHubItems();
  return (
    <>
      <PageHeader eyebrow="Help & resources" title="Information Hub" />
      <p className="hint" style={{ marginTop: 0 }}>
        ExPac's Supplier Portal manual, presentations and marketing material, to read online, download or share.
      </p>
      {q.isLoading ? <Loading /> : q.error ? <ErrorNote error={q.error} /> : (q.data ?? []).length === 0 ? <p className="hint">Nothing here yet.</p> : <HubGrid items={q.data ?? []} />}
    </>
  );
}

export function PartnerGalleryRoute() {
  return <PartnerGallery />;
}

export function PartnerQuotesRoute() {
  return <PartnerQuotes />;
}

export function PartnerCustomsRoute() {
  const { me } = usePartnerCtx();
  if (me.partner_kind !== "clearing_agent") return <p className="hint">Customs files are for clearing agents.</p>;
  return (
    <>
      <PageHeader eyebrow="Instructed by ExPac" title="Customs Files" />
      <p className="hint" style={{ margin: "0 0 14px" }}>
        Customs files ExPac Forwarding has instructed you to clear: the shipment, importer and documents, ready to
        download. Update each file as you go (entry lodged, queries, cleared) and upload the release note; ExPac sees
        every step.
      </p>
      <BrokerDesk />
    </>
  );
}

export function PartnerRatesRoute() {
  const { me, can } = usePartnerCtx();
  return (
    <>
      <PageHeader eyebrow="Your rates to ExPac" title="Rate Sheets & Coverage" />
      <p className="hint" style={{ margin: "0 0 14px" }}>
        Keep your air and sea freight rates to ExPac Forwarding up to date, one rate sheet per mode and trade route,
        using ExPac's charge codes. Update them whenever your rates change (at least weekly); ExPac sees each change.
      </p>
      <div className="panel">
        <PartnerRateSheets
          kind={me.partner_kind}
          partnerId={me.partner_id}
          partnerName={me.company || "your company"}
          modes={me.modes}
          countries={me.countries}
          canDelete={can("delete_sheets")}
          showHistory={can("see_history")}
        />
      </div>
      <div className="panel" style={{ marginTop: 14 }}>
        <MyCoverage me={me} canEdit={can("edit_coverage")} />
      </div>
    </>
  );
}

/** Admin preview (0257): whose portal this is, read-only, and Exit. */
function PartnerPreviewBanner({ company }: { company?: string | null }) {
  const qc = useQueryClient();
  async function exit() {
    try {
      await setPortalPreview(null);
    } finally {
      qc.clear();
      const back = sessionStorage.getItem("partnerPreviewReturn");
      sessionStorage.removeItem("partnerPreviewReturn");
      window.location.href = back || "/agents";
    }
  }
  return (
    <div className="pt-preview-banner" role="status">
      <span>
        👁 <b>Preview</b>: you're viewing the portal as <b>{company || "this supplier"}</b>. Read-only, nothing can be
        accepted, updated, uploaded, sent or signed. While previewing, Motion shows no data until you exit. Ends
        automatically after 2 hours.
      </span>
      <button type="button" className="btn outline btn-sm" onClick={() => void exit()}>
        Exit preview
      </button>
    </div>
  );
}

/* ---------------- Shell ---------------- */

interface NavItem {
  to: string;
  label: string;
  icon: string;
  badge?: number;
}

function isActive(to: string, pathname: string): boolean {
  if (to === "/partner") return pathname === "/partner" || pathname === "/partner/";
  return pathname === to || pathname.startsWith(to + "/");
}

/** Sidebar shell for every partner page (route element for /partner/*). */
export default function PartnerPortalPage() {
  const { user, signOut } = useAuth();
  const { pathname } = useLocation();
  const q = useMyPartner();
  const preview = partnerPreviewActive(useMyProfile().data);
  const me = q.data;
  const can = useCan();
  const shipmentsQ = usePartnerShipments(!!me);
  const rfqsQ = usePartnerRfqs(!!me);
  const invoicesQ = usePartnerInvoices(!!me);
  const bookingsQ = usePartnerBookings(!!me);
  const complianceQ = usePartnerCompliance(!!me);
  // Sign-in history (0316): a visit on load, kept alive while the tab is in
  // view. Staff previews are skipped here and in the database.
  const signedIn = !!me && !preview;
  useEffect(() => {
    if (!signedIn) return;
    void logPortalVisit();
    const t = window.setInterval(() => {
      if (document.visibilityState === "visible") void logPortalVisit();
    }, 5 * 60 * 1000);
    return () => window.clearInterval(t);
  }, [signedIn]);
  // Until the NDA is accepted only Compliance, the Hub and rate sheets open
  // (the database returns no shipments either). No migration yet = no gate.
  const gated = complianceQ.data ? !complianceQ.data.ok : false;
  const gateOpen = ["/partner/compliance", "/partner/documents", "/partner/hub", "/partner/gallery", "/partner/rates"].some((p) => isActive(p, pathname));
  const toSign = (complianceQ.data?.documents ?? []).filter(needsSigning).length;
  // Inside the 3-day signing window (0308): open, with a sign-by reminder.
  const signBy = complianceQ.data?.ok && !complianceQ.data.preview ? complianceQ.data.sign_by ?? null : null;
  const quotesReady = (bookingsQ.data ?? []).filter((b) => b.status === "sent").length;
  const queried = (invoicesQ.data ?? []).filter((i) => i.status === "queried").length;
  const [navOpen, setNavOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const todo = (shipmentsQ.data ?? []).filter((r) => !r.completed && (r.action || r.acceptance === "pending")).length;
  const openRfqs = (rfqsQ.data ?? []).filter((r) => r.status === "awaiting").length;
  const nav: NavItem[] = [
    { to: "/partner", label: "Dashboard", icon: "dashboard" },
    { to: "/partner/shipments", label: "Shipments", icon: "shipments", badge: todo },
    { to: "/partner/tracking", label: "Tracking", icon: "ship" },
    { to: "/partner/quotes", label: "Quotes", icon: "quotes", badge: openRfqs },
    { to: "/partner/bookings", label: "Send us a shipment", icon: "plane", badge: quotesReady },
    { to: "/partner/invoices", label: "Invoices", icon: "invoices", badge: queried },
    ...(me?.partner_kind === "clearing_agent"
      ? [{ to: "/partner/customs", label: "Customs Files", icon: "reports" }]
      : []),
    { to: "/partner/rates", label: "Rate Sheets", icon: "tariff" },
    { to: "/partner/compliance", label: "Compliance", icon: "compliance", badge: toSign },
    { to: "/partner/documents", label: "Supplier Documents", icon: "documents" },
    { to: "/partner/hub", label: "Information Hub", icon: "hub" },
    { to: "/partner/gallery", label: "Gallery", icon: "gallery" },
  ];

  const email = user?.email ?? "";
  const initials = (me?.company || email)
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");

  return (
    <div className={`pt-shell${navOpen ? " nav-open" : ""}`}>
      <aside className="pt-side">
        <div className="pt-brand-row">
          <Link to="/partner" className="pt-brand" onClick={() => setNavOpen(false)}>
            <img className="pt-brand-full" src="/ExPac-Final_Maybe-300x106.png" alt="ExPac" />
          </Link>
        </div>
        <nav className="pt-nav">
          {nav.map((n) => (
            <Link
              key={n.to}
              to={n.to}
              className={`pt-nav-item${isActive(n.to, pathname) ? " active" : ""}`}
              onClick={() => setNavOpen(false)}
            >
              <PortalIcon name={n.icon} />
              <span>{n.label}</span>
              {!!n.badge && <span className="pp-nav-badge">{n.badge}</span>}
            </Link>
          ))}
        </nav>
        <div className="pt-user">
          <button type="button" className="pt-user-btn" onClick={() => setMenuOpen((v) => !v)}>
            <span className="pt-avatar">{initials || "•"}</span>
            <span className="pt-user-text">
              <b>{me?.company || "Supplier"}</b>
              <span>{email}</span>
            </span>
          </button>
          {menuOpen && (
            <div className="pt-user-menu">
              {me && (
                <div className="pt-user-menu-note">
                  ExPac Supplier · <b>{PARTNER_LABEL[me.partner_kind]}</b>
                </div>
              )}
              <button type="button" onClick={() => signOut()}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="pt-body">
        <header className="pt-top">
          <button type="button" className="pt-burger" onClick={() => setNavOpen((v) => !v)} aria-label="Menu">
            ☰
          </button>
          <span className="pp-top-title">ExPac Supplier Portal</span>
          <div className="pt-top-right">
            {me && (
              <span className="pp-top-company">
                {PARTNER_LABEL[me.partner_kind]} · <b>{me.company || "Your company"}</b>
              </span>
            )}
          </div>
        </header>
        {preview && <PartnerPreviewBanner company={me?.company} />}
        <main className="main pt-main">
          {q.isLoading ? (
            <Loading />
          ) : q.isError ? (
            <div className="panel">
              <h2 style={{ marginTop: 0 }}>Couldn't open your supplier portal</h2>
              <ErrorNote error={q.error} />
              <p className="hint">Send this message to ExPac.</p>
            </div>
          ) : !me ? (
            <div className="panel">
              <h2 style={{ marginTop: 0 }}>Your login isn't linked yet</h2>
              <p className="hint">
                Open the invite link ExPac sent you and sign up with that email address, or ask ExPac for a new invite.
              </p>
            </div>
          ) : (
            gated && !gateOpen ? (
              <Navigate to="/partner/compliance" replace />
            ) : (
              <>
                {signBy && !isActive("/partner/compliance", pathname) && (
                  <div className="pc-gate">
                    <b>Please sign your ExPac agreements by {formatDate(signBy)}.</b>
                    <span>
                      Your portal stays open until then. <Link to="/partner/compliance">Open Compliance to sign</Link>
                    </span>
                  </div>
                )}
                <Outlet context={{ me, can } satisfies PartnerCtx} />
              </>
            )
          )}
        </main>
      </div>
    </div>
  );
}
