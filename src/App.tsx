import { lazy, Suspense, type ReactNode } from "react";
import { partnerPreviewActive, previewActive } from "./lib/db";
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
} from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthProvider";
import LoginPage from "./auth/LoginPage";
import SetNewPasswordPage from "./auth/SetNewPasswordPage";
import Layout from "./components/Layout";
import type { Profile } from "./lib/types";
import DashboardPage from "./pages/DashboardPage";
import QuotesListPage from "./pages/QuotesListPage";
import QuoteBuilderPage from "./pages/QuoteBuilderPage";
import QuotePrintPage from "./pages/QuotePrintPage";
import QuotePrintDemoPage from "./pages/QuotePrintDemoPage";
import TimelineDemoPage from "./pages/TimelineDemoPage";
import InboxDemoPage from "./pages/InboxDemoPage";
import MotionAiDemoPage from "./pages/MotionAiDemoPage";
import DocQuoteDemoPage from "./pages/DocQuoteDemoPage";
import PreAlertDemoPage from "./pages/shipments/PreAlertDemoPage";
import { CustomerMessagesDemo, MastersDemo, SageCustomerDemo, SageDemoSeed, SageSettingsDemo } from "./pages/SageDemoPage";
// Presentation screenshot mode (dev only). The flag is written out here, not
// imported, so a production build folds it to false and drops the sample
// data module (DeckDemoSeed.tsx) altogether.
const DECK_DEMO = import.meta.env.DEV && import.meta.env.VITE_DECK_DEMO === "1";
const DeckDemoSeed = DECK_DEMO
  ? lazy(() => import("./pages/DeckDemoSeed").then((m) => ({ default: m.DeckDemoSeed })))
  : null;
import ImportVatDutyPage from "./pages/ImportVatDutyPage";
import OpsControlTowerPage from "./pages/OpsControlTowerPage";
import JobsPage from "./pages/JobsPage";
import CompletedJobsPage from "./pages/CompletedJobsPage";
import MastersPage from "./pages/shipments/MastersPage";
import ShipmentWorkspacePage from "./pages/shipments/ShipmentWorkspacePage";
import QuoteWorkspacePage from "./pages/quotes/QuoteWorkspacePage";
import LeadWorkspacePage from "./pages/crm/LeadWorkspacePage";
import { WmsConsolPage, WmsCountPage, WmsReceiptPage } from "./pages/wms/WmsRecordPages";
import { ShipmentWorkspaceSeed } from "./pages/shipments/ShipmentWorkspaceDemo";
import HousePrintPage from "./pages/shipments/HousePrintPage";
import ClientsPage from "./pages/ClientsPage";
import SuppliersPage from "./pages/SuppliersPage";
import AgentsPage from "./pages/AgentsPage";
import { InvoiceDetailPage } from "./pages/accounting/InvoicesPage";
import InvoicePrintPage from "./pages/accounting/InvoicePrintPage";
import AccountingDashboard from "./pages/accounting/AccountingDashboard";
import AgeAnalysisPage from "./pages/accounting/AgeAnalysisPage";
import { CreditorsGrid, DueInvoicingGrid, InvoicesGrid, PaymentsGrid } from "./pages/accounting/AccountingGrids";
import BusinessBudgetPage from "./pages/accounting/BusinessBudgetPage";
import BankingPage from "./pages/accounting/BankingPage";
import AccountantsArea from "./pages/accounting/AccountantsArea";
import { StatementsPage } from "./pages/accounting/LedgerPages";
import StatementPrintPage from "./pages/accounting/StatementPrintPage";
import TransportersPage from "./pages/TransportersPage";
import RateStructureDemoPage from "./pages/partners/RateStructureDemoPage";
import TierSheetsPage from "./pages/rates/TierSheetsPage";
import ClearingAgentsPage from "./pages/ClearingAgentsPage";
import DestinationAgentsPage from "./pages/DestinationAgentsPage";
import ActiveSuppliersPage from "./pages/partners/ActiveSuppliersPage";
import SupplierPortalAccessPage from "./pages/partners/SupplierPortalAccessPage";
import { ActiveSuppliersSeed } from "./pages/partners/ActiveSuppliersDemo";
import SettingsPage from "./pages/SettingsPage";
import ShipmentDocPrintPage from "./pages/ShipmentDocPrintPage";
import RfqPrintPage from "./pages/RfqPrintPage";
import RfqDemoPage from "./pages/RfqDemoPage";
import PartnerShipmentsDemo from "./pages/partner/PartnerShipmentsDemo";
import ComplianceDemo from "./pages/dev/ComplianceDemo";
import RfqReplyPage from "./pages/RfqReplyPage";
import CrmPage from "./pages/CrmPage";
import InboxPage from "./pages/inbox/InboxPage";
import RatesPage from "./pages/RatesPage";
import PortalLayout from "./pages/portal/PortalLayout";
import WmsPage from "./pages/WmsPage";
import CustomsPage from "./pages/customs/CustomsPage";
import CustomsDemoPage from "./pages/customs/CustomsDemoPage";
import BrokerDemoPage from "./pages/partner/BrokerDemoPage";
import CustomerRecordPage from "./pages/clients/CustomerRecordPage";
import WmsPrintPage from "./pages/wms/WmsPrintPage";
import WmsPrintDemoPage from "./pages/wms/WmsPrintDemoPage";
import PortalPendingPage from "./pages/portal/PortalPendingPage";
import PortalSignupPage from "./pages/portal/PortalSignupPage";
import PortalDashboardPage from "./pages/portal/PortalDashboardPage";
import PortalShipmentPage from "./pages/portal/PortalShipmentPage";
import PortalShipmentsPage from "./pages/portal/PortalShipmentsPage";
import PortalQuotesPage from "./pages/portal/PortalQuotesPage";
import PortalInvoicesPage from "./pages/portal/PortalInvoicesPage";
import PortalSuppliersPage from "./pages/portal/PortalSuppliersPage";
import PortalRatesPage from "./pages/portal/PortalRatesPage";
import PortalWarehousePage from "./pages/portal/PortalWarehousePage";
import PortalQuotePrintPage from "./pages/portal/PortalQuotePrintPage";
import PortalTasksPage from "./pages/portal/PortalTasksPage";
import PortalRequestQuotePage from "./pages/portal/PortalRequestQuotePage";
import PortalItemsPage from "./pages/portal/PortalItemsPage";
import PortalReportsPage from "./pages/portal/PortalReportsPage";
import PortalInfoHubPage from "./pages/portal/PortalInfoHubPage";
import { PartnerBookingNew, PartnerBookingsList } from "./pages/partner/PartnerBookings";
import PartnerPortalPage, {
  PartnerComplianceRoute,
  PartnerCustomsRoute,
  PartnerDashboardRoute,
  PartnerHubRoute,
  PartnerGalleryRoute,
  PartnerDocumentsRoute,
  PartnerInvoicesRoute,
  PartnerQuotesRoute,
  PartnerRatesRoute,
  PartnerShipmentsRoute,
  PartnerTrackingRoute,
} from "./pages/partner/PartnerPortalPage";
import PartnerSignupPage from "./pages/partner/PartnerSignupPage";
import RestrictedAccountPage from "./pages/RestrictedAccountPage";
import UnsubscribePage from "./pages/UnsubscribePage";
import FormPublicPage from "./pages/FormPublicPage";
import PublicTrackPage from "./pages/PublicTrackPage";
import { isSupabaseConfigured } from "./lib/supabase";
import { useCan, useMyProfile, useTierMargins } from "./lib/hooks";
import type { PermKey } from "./lib/permissions";

function RequireAuth() {
  const { session, loading } = useAuth();
  if (loading) return <div className="center-note">Loading…</div>;
  if (!session) return <Navigate to="/login" replace />;
  return <Outlet />;
}

/** Staff-only app shell, a client-role login is bounced to /portal. */
function Protected() {
  const { session, loading } = useAuth();
  const profileQ = useMyProfile();
  // Editable tier margins (0130) applied app-wide once settings load.
  useTierMargins();
  if (loading || (session && profileQ.isLoading)) {
    return <div className="center-note">Loading…</div>;
  }
  if (!session) return <Navigate to="/login" replace />;
  if (profileQ.data?.role === "client") return <Navigate to="/portal" replace />;
  if (profileQ.data?.role === "partner") return <Navigate to="/partner" replace />;
  // Only real staff (Admin / Standard User) get Motion; a restricted login,
  // or one whose profile is missing / unreadable, never sees the staff shell.
  if (profileQ.data?.role !== "admin" && profileQ.data?.role !== "user") return <RestrictedAccountPage />;
  return <Layout />;
}

/** Partner portal (0121), agent / transporter / clearing agent logins only. */
function PartnerProtected() {
  const { session, loading } = useAuth();
  const profileQ = useMyProfile();
  if (loading || (session && profileQ.isLoading)) {
    return <div className="center-note">Loading…</div>;
  }
  if (!session) return <Navigate to="/login" replace />;
  if (profileQ.data?.role === "restricted") return <RestrictedAccountPage />;
  // An Admin previewing a partner (0257) sees the partner portal read-only.
  if (profileQ.data?.role !== "partner" && !partnerPreviewActive(profileQ.data)) return <Navigate to="/" replace />;
  return <PartnerPortalPage />;
}

/** Admin-only pages (Rates & Tariff, buy rates, margins, partner rates).
 *  Renders inside Protected, so the profile has already loaded. The tables
 *  themselves are locked to is_admin() (0120); this just keeps other staff
 *  logins off an empty page. */
/** A page that needs a role permission (0131), Admin always passes. */
function NeedsPerm({ perm, fallback = "/", children }: { perm: PermKey; fallback?: string; children: ReactNode }) {
  const can = useCan();
  if (!can(perm)) return <Navigate to={fallback} replace />;
  return <>{children}</>;
}

/** Masters & Houses: ops (shipments) or the warehouse team. */
function NeedsAnyPerm({ perms, children }: { perms: PermKey[]; children: ReactNode }) {
  const can = useCan();
  if (!perms.some((p) => can(p))) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Customer-facing shell, a staff login is bounced back to the main app. */
function PortalProtected() {
  const { session, loading } = useAuth();
  const profileQ = useMyProfile();
  // Presentation screenshots (dev only): the sample customer, no login.
  if (DECK_DEMO) return <PortalLayout />;
  if (loading || (session && profileQ.isLoading)) {
    return <div className="center-note">Loading…</div>;
  }
  if (!session) return <Navigate to="/login" replace />;
  if (profileQ.data?.role === "restricted") return <RestrictedAccountPage />;
  // An Admin previewing a customer (0167) sees that customer's portal, read-only.
  if (previewActive(profileQ.data)) return <PortalLayout />;
  if (profileQ.data?.role !== "client") return <Navigate to="/" replace />;
  // null (pre-0068 accounts) and 'approved' both mean "go ahead".
  const status = profileQ.data?.portal_status;
  if (status === "pending" || status === "rejected") {
    return <PortalPendingPage status={status} />;
  }
  return <PortalLayout />;
}

/** Gates one portal section on the caller's own portal_permissions, set
 *  per login from Customers > Portal Access. Renders inside PortalProtected
 *  (already confirmed role='client' + approved), so profileQ.data is
 *  populated by the time this runs; still redirects to the dashboard on a
 *  hidden section instead of guessing, since a disabled permission can be
 *  toggled off at any time by an admin. */
function PortalSection({
  permission,
  children,
}: {
  permission: keyof Profile["portal_permissions"];
  children: ReactNode;
}) {
  const profileQ = useMyProfile();
  if (profileQ.data && profileQ.data.portal_permissions[permission] === false) {
    return <Navigate to="/portal" replace />;
  }
  return <>{children}</>;
}

function LoginRoute() {
  const { session, loading } = useAuth();
  if (loading) return <div className="center-note">Loading…</div>;
  if (session) return <Navigate to="/" replace />;
  return <LoginPage />;
}

function SetupNeeded() {
  return (
    <div className="center-note">
      <div style={{ maxWidth: 460 }}>
        <h1 style={{ marginBottom: 12 }}>Finish setup</h1>
        <p>
          The app can't reach a backend yet. Create a Supabase project, then copy{" "}
          <code>.env.example</code> to <code>.env.local</code> and fill in{" "}
          <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>.
        </p>
        <p>
          Full steps are in <code>SETUP.md</code> in the project root. Restart{" "}
          <code>npm run dev</code> after editing the env file.
        </p>
      </div>
    </div>
  );
}

/** Password-recovery links land the user in a valid session before any
 *  route gets a say in it, so this has to pre-empt routing entirely --
 *  otherwise LoginRoute or Protected would just bounce them into their
 *  normal dashboard/portal without ever prompting for a new password. */
function AppGate() {
  const { passwordRecovery } = useAuth();
  if (passwordRecovery) return <SetNewPasswordPage />;
  return <AppRoutes />;
}

function AppRoutes() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginRoute />} />
          {import.meta.env.DEV && (
            <Route path="/quotes/demo/print" element={<QuotePrintDemoPage />} />
          )}
          {import.meta.env.DEV && <Route path="/quotes/demo/rfq" element={<RfqDemoPage />} />}
          {import.meta.env.DEV && (
            <Route path="/dev/wms-print" element={<WmsPrintDemoPage />} />
          )}
          {import.meta.env.DEV && <Route path="/dev/customer/:id" element={<div className="main"><CustomerRecordPage /></div>} />}
          {import.meta.env.DEV && (
            <Route path="/dev/portal" element={<SageDemoSeed><PortalLayout /></SageDemoSeed>}>
              <Route index element={<PortalDashboardPage />} />
              <Route path="invoices" element={<PortalInvoicesPage />} />
              <Route path="party" element={<PortalSuppliersPage />} />
              <Route path="shipments/:id" element={<PortalShipmentPage />} />
              <Route path="quote" element={<PortalRequestQuotePage />} />
            </Route>
          )}
          {import.meta.env.DEV && (
            <Route path="/dev/active-suppliers" element={<ActiveSuppliersSeed><div className="main"><ActiveSuppliersPage /></div></ActiveSuppliersSeed>} />
          )}
          {import.meta.env.DEV && (
            <Route path="/dev/shipment/:id" element={<ShipmentWorkspaceSeed><div className="main"><ShipmentWorkspacePage /></div></ShipmentWorkspaceSeed>} />
          )}
          {import.meta.env.DEV && (
            <Route path="/dev/quote/:id" element={<ShipmentWorkspaceSeed><div className="main"><QuoteWorkspacePage /></div></ShipmentWorkspaceSeed>} />
          )}
          {import.meta.env.DEV && (
            <Route path="/dev/lead/:id" element={<ShipmentWorkspaceSeed><div className="main"><LeadWorkspacePage /></div></ShipmentWorkspaceSeed>} />
          )}
          {import.meta.env.DEV && (
            <Route path="/dev/agents/:id" element={<ShipmentWorkspaceSeed><div className="main"><AgentsPage /></div></ShipmentWorkspaceSeed>} />
          )}
          {import.meta.env.DEV && <Route path="/dev/timeline" element={<TimelineDemoPage />} />}
          {import.meta.env.DEV && <Route path="/dev/sage-settings" element={<SageSettingsDemo />} />}
          {import.meta.env.DEV && <Route path="/dev/sage-customer" element={<SageCustomerDemo />} />}
          {import.meta.env.DEV && <Route path="/dev/customer-messages" element={<CustomerMessagesDemo />} />}
          {import.meta.env.DEV && <Route path="/dev/masters" element={<MastersDemo />} />}
          {import.meta.env.DEV && <Route path="/dev/houses" element={<MastersDemo view="houses" />} />}
          {import.meta.env.DEV && <Route path="/dev/inbox" element={<InboxDemoPage />} />}
          {import.meta.env.DEV && <Route path="/dev/customs" element={<CustomsDemoPage />} />}
          {import.meta.env.DEV && <Route path="/dev/broker" element={<BrokerDemoPage />} />}
          {import.meta.env.DEV && <Route path="/dev/partner-shipments" element={<PartnerShipmentsDemo />} />}
          {import.meta.env.DEV && <Route path="/dev/compliance" element={<ComplianceDemo />} />}
          {import.meta.env.DEV && <Route path="/dev/motion-ai" element={<MotionAiDemoPage />} />}
          {import.meta.env.DEV && <Route path="/dev/doc-quote" element={<DocQuoteDemoPage />} />}
          {import.meta.env.DEV && <Route path="/dev/pre-alert" element={<PreAlertDemoPage />} />}
          {import.meta.env.DEV && (
            <Route path="/dev/rate-structure" element={<RateStructureDemoPage />} />
          )}
          <Route path="/unsubscribe" element={<UnsubscribePage />} />
          <Route path="/forms/:id" element={<FormPublicPage />} />
          <Route path="/rfq/reply/:token" element={<RfqReplyPage />} />
          <Route path="/track" element={<PublicTrackPage />} />
          <Route path="/portal/signup" element={<PortalSignupPage />} />
          <Route path="/partner/signup" element={<PartnerSignupPage />} />
          <Route path="/partner" element={<PartnerProtected />}>
            <Route index element={<PartnerDashboardRoute />} />
            <Route path="shipments" element={<PartnerShipmentsRoute />} />
            <Route path="shipments/:id" element={<PartnerShipmentsRoute />} />
            <Route path="tracking" element={<PartnerTrackingRoute />} />
            <Route path="quotes" element={<PartnerQuotesRoute />} />
            <Route path="invoices" element={<PartnerInvoicesRoute />} />
            <Route path="bookings" element={<PartnerBookingsList />} />
            <Route path="bookings/new" element={<PartnerBookingNew />} />
            <Route path="customs" element={<PartnerCustomsRoute />} />
            <Route path="rates" element={<PartnerRatesRoute />} />
            <Route path="hub" element={<PartnerHubRoute />} />
            <Route path="gallery" element={<PartnerGalleryRoute />} />
            <Route path="compliance" element={<PartnerComplianceRoute />} />
            <Route path="documents" element={<PartnerDocumentsRoute />} />
            <Route path="*" element={<Navigate to="/partner" replace />} />
          </Route>
          <Route element={<PortalProtected />}>
            <Route path="portal" element={<PortalDashboardPage />} />
            <Route
              path="portal/shipments"
              element={
                <PortalSection permission="shipments">
                  <PortalShipmentsPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/shipments/:id"
              element={
                <PortalSection permission="shipments">
                  <PortalShipmentPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/quotes"
              element={
                <PortalSection permission="quotes">
                  <PortalQuotesPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/invoices"
              element={
                <PortalSection permission="invoices">
                  <PortalInvoicesPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/suppliers"
              element={
                <PortalSection permission="suppliers">
                  <PortalSuppliersPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/rates"
              element={
                <PortalSection permission="rates">
                  <PortalRatesPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/quotes/new"
              element={
                <PortalSection permission="quotes">
                  <PortalRequestQuotePage />
                </PortalSection>
              }
            />
            <Route
              path="portal/quotes/:id"
              element={
                <PortalSection permission="quotes">
                  <PortalQuotesPage />
                </PortalSection>
              }
            />
            <Route
              path="portal/items"
              element={
                <PortalSection permission="warehouse">
                  <PortalItemsPage />
                </PortalSection>
              }
            />
            <Route path="portal/reports" element={<PortalReportsPage />} />
            <Route path="portal/hub" element={<PortalInfoHubPage />} />
            <Route path="portal/tasks" element={<PortalTasksPage />} />
            <Route
              path="portal/warehouse"
              element={
                <PortalSection permission="warehouse">
                  <PortalWarehousePage />
                </PortalSection>
              }
            />
          </Route>
          <Route element={<RequireAuth />}>
            <Route path="quotes/:id/print" element={<QuotePrintPage />} />
            <Route path="accounting/documents/:id/print" element={<InvoicePrintPage />} />
            <Route path="accounting/statements/:id/print" element={<StatementPrintPage />} />
            <Route path="portal/statement/print" element={<StatementPrintPage portal />} />
            <Route path="portal/quotes/:id/print" element={<PortalQuotePrintPage />} />
            <Route path="quotes/:id/rfq" element={<RfqPrintPage />} />
            <Route
              path="jobs/:id/documents/:doc/print"
              element={<ShipmentDocPrintPage />}
            />
            <Route path="wms/print/:doc/:id" element={<WmsPrintPage />} />
          </Route>
          <Route element={<Protected />}>
            <Route index element={<DashboardPage />} />
            <Route path="ops" element={<NeedsPerm perm="ops"><OpsControlTowerPage /></NeedsPerm>} />
            <Route path="quotes" element={<NeedsPerm perm="quotes"><QuotesListPage /></NeedsPerm>} />
            <Route path="wms" element={<NeedsPerm perm="warehouse" fallback="/ops?tab=tasks"><WmsPage /></NeedsPerm>} />
            <Route path="wms/receipts/:id" element={<NeedsPerm perm="warehouse"><WmsReceiptPage /></NeedsPerm>} />
            <Route path="wms/receipts/:id/edit" element={<NeedsPerm perm="warehouse"><WmsReceiptPage edit /></NeedsPerm>} />
            <Route path="wms/counts/:id" element={<NeedsPerm perm="warehouse"><WmsCountPage /></NeedsPerm>} />
            <Route path="wms/consols/:id" element={<NeedsPerm perm="warehouse"><WmsConsolPage /></NeedsPerm>} />
            <Route path="customs" element={<NeedsPerm perm="customs"><CustomsPage /></NeedsPerm>} />
            <Route path="import-vat-duty" element={<NeedsPerm perm="customs"><ImportVatDutyPage /></NeedsPerm>} />
            <Route path="quotes/new" element={<NeedsPerm perm="quotes"><QuoteBuilderPage /></NeedsPerm>} />
            <Route path="quotes/:id/view" element={<NeedsPerm perm="quotes"><QuoteWorkspacePage /></NeedsPerm>} />
            <Route path="quotes/:id" element={<NeedsPerm perm="quotes"><QuoteBuilderPage /></NeedsPerm>} />
            <Route path="jobs" element={<NeedsPerm perm="shipments"><JobsPage /></NeedsPerm>} />
            <Route path="jobs/completed" element={<NeedsPerm perm="shipments"><CompletedJobsPage /></NeedsPerm>} />
            <Route path="jobs/:id/houses/print/:doc" element={<NeedsAnyPerm perms={["shipments", "warehouse"]}><HousePrintPage /></NeedsAnyPerm>} />
            <Route path="jobs/:id" element={<NeedsPerm perm="shipments"><ShipmentWorkspacePage /></NeedsPerm>} />
            <Route path="jobs/masters" element={<NeedsAnyPerm perms={["shipments", "warehouse"]}><MastersPage /></NeedsAnyPerm>} />
            <Route path="jobs/houses" element={<NeedsAnyPerm perms={["shipments", "warehouse"]}><MastersPage view="houses" /></NeedsAnyPerm>} />
            <Route path="clients" element={<NeedsPerm perm="customers"><ClientsPage /></NeedsPerm>} />
            <Route path="clients/:id" element={<NeedsPerm perm="customers"><CustomerRecordPage /></NeedsPerm>} />
            <Route path="inbox" element={<NeedsPerm perm="inbox"><InboxPage /></NeedsPerm>} />
            <Route path="crm" element={<CrmPage />} />
            <Route path="crm/leads/:id" element={<NeedsPerm perm="leads"><LeadWorkspacePage /></NeedsPerm>} />
            <Route path="rates" element={<NeedsPerm perm="rates"><TierSheetsPage /></NeedsPerm>} />
            <Route path="rates/list" element={<NeedsPerm perm="rates"><RatesPage /></NeedsPerm>} />
            <Route path="suppliers" element={<NeedsPerm perm="suppliers"><SuppliersPage /></NeedsPerm>} />
            <Route path="suppliers/:id" element={<NeedsPerm perm="suppliers"><SuppliersPage /></NeedsPerm>} />
            <Route path="agents" element={<NeedsPerm perm="suppliers"><AgentsPage /></NeedsPerm>} />
            <Route path="accounting" element={<NeedsPerm perm="accounting"><AccountingDashboard /></NeedsPerm>} />
            <Route path="accounting/due" element={<NeedsPerm perm="accounting"><DueInvoicingGrid /></NeedsPerm>} />
            <Route path="accounting/age-analysis" element={<NeedsPerm perm="accounting"><AgeAnalysisPage /></NeedsPerm>} />
            <Route path="accounting/invoices" element={<NeedsPerm perm="accounting"><InvoicesGrid /></NeedsPerm>} />
            <Route path="accounting/invoices/:id" element={<NeedsPerm perm="accounting"><InvoiceDetailPage /></NeedsPerm>} />
            <Route path="accounting/payments" element={<NeedsPerm perm="accounting"><PaymentsGrid /></NeedsPerm>} />
            <Route path="accounting/statements" element={<NeedsPerm perm="accounting"><StatementsPage /></NeedsPerm>} />
            <Route path="accounting/creditors" element={<NeedsPerm perm="accounting"><CreditorsGrid /></NeedsPerm>} />
            <Route path="accounting/budget" element={<NeedsPerm perm="accounting"><BusinessBudgetPage /></NeedsPerm>} />
            <Route path="accounting/banking" element={<NeedsPerm perm="accounting"><BankingPage /></NeedsPerm>} />
            <Route path="accounting/accountant" element={<NeedsPerm perm="accounting"><AccountantsArea /></NeedsPerm>} />
            <Route path="agents/:id" element={<NeedsPerm perm="suppliers"><AgentsPage /></NeedsPerm>} />
            <Route path="transporters" element={<NeedsPerm perm="suppliers"><TransportersPage /></NeedsPerm>} />
            <Route path="transporters/:id" element={<NeedsPerm perm="suppliers"><TransportersPage /></NeedsPerm>} />
            <Route path="clearing-agents" element={<NeedsPerm perm="suppliers"><ClearingAgentsPage /></NeedsPerm>} />
            <Route path="clearing-agents/:id" element={<NeedsPerm perm="suppliers"><ClearingAgentsPage /></NeedsPerm>} />
            <Route path="destination-agents" element={<NeedsPerm perm="suppliers"><DestinationAgentsPage /></NeedsPerm>} />
            <Route path="destination-agents/:id" element={<NeedsPerm perm="suppliers"><DestinationAgentsPage /></NeedsPerm>} />
            <Route path="active-suppliers" element={<NeedsPerm perm="suppliers"><ActiveSuppliersPage /></NeedsPerm>} />
            <Route path="supplier-access" element={<SupplierPortalAccessPage />} />
            <Route path="settings" element={<NeedsPerm perm="settings"><SettingsPage /></NeedsPerm>} />
          </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default function App() {
  if (!isSupabaseConfigured) return <SetupNeeded />;

  return (
    <AuthProvider>
      {DeckDemoSeed ? (
        <Suspense fallback={null}>
          <DeckDemoSeed>
            <AppGate />
          </DeckDemoSeed>
        </Suspense>
      ) : (
        <AppGate />
      )}
    </AuthProvider>
  );
}
