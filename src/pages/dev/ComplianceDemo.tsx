// DEV only (/dev/compliance): the Phase 1 compliance screens with sample
// data. Database calls are answered locally while this page is open, so
// nothing reaches Supabase.
import { useEffect, useState } from "react";
import { supabase } from "../../lib/supabase";
import ComplianceSettingsTab from "../ComplianceSettingsTab";
import PartnerCompliance from "../partner/PartnerCompliance";
import PartnerComplianceStaff from "../partners/PartnerComplianceStaff";

const PH = [
  ["expac.legal_name", "ExPac legal name", "ExPac", true, false],
  ["expac.registration_number", "ExPac registration number", "ExPac", true, false],
  ["supplier.legal_name", "Supplier registered legal name", "Supplier", true, false],
  ["supplier.registration_number", "Supplier registration number", "Supplier", true, false],
  ["supplier.country", "Supplier country of registration", "Supplier", true, false],
  ["supplier.registered_address", "Supplier registered address", "Supplier", true, false],
  ["representative.name", "Representative full name", "Authorised representative", true, true],
  ["representative.designation", "Representative designation", "Authorised representative", true, true],
  ["agreement.reference", "Agreement reference", "Agreement", true, false],
  ["acceptance.timestamp", "Acceptance date and time (UTC)", "Electronic acceptance", true, true],
  ["acceptance.reference", "Acceptance reference", "Electronic acceptance", true, true],
].map(([token, label, grp, required, at_signing]) => ({ token, label, grp, required, at_signing }));

const BODY = `## 1. Parties
This Agreement is entered into between {{ expac.legal_name }} (registration {{ expac.registration_number }}) and {{ supplier.legal_name }}, registration number {{ supplier.registration_number }}, {{ supplier.country }}.

## 2. Confidential Information
The Supplier shall keep all customer and shipment information confidential.

## Execution
Signed by {{ representative.name }}, {{ representative.designation }}, on {{ acceptance.timestamp }} (reference {{ acceptance.reference }}).`;

const now = new Date().toISOString();
const doc = (o: Record<string, unknown>) => ({
  id: "d1", kind: "nda", version: 1, title: "Non-Disclosure Agreement", summary: "Protects customer information.",
  body: BODY, required_for: ["agent", "transporter", "clearing_agent", "destination_agent"], blocks_portal: true,
  published_at: null, published_by: null, reference: "EXP-NDA-V001", effective_mode: "on_acceptance", effective_date: null,
  created_at: now, updated_at: now, status: "draft", bad_tokens: [], acceptances: 0, events: [], ...o,
});
const ENTITY = {
  legal_name: "Harbour Line Logistics (Shanghai) Co., Ltd", registration_number: "91420100MA4K", country: "China",
  registered_address: "1 Port Road, Shanghai", postal_address: null, vat_number: null, vat_not_applicable: true,
};
const SNAP = {
  canonical_version: "motion-jsonb-v1",
  agreement: { id: "d0", category: "non_circumvention", category_label: "Non-Circumvention Agreement", title: "Non-Circumvention Agreement", reference: "EXP-NCA-V001", version: 1, published_at: now, publication_date: "01/12/2026", effective_mode: "on_acceptance", effective_date: "02/12/2026" },
  expac: { legal_name: "ExPac (Pty) Ltd" },
  supplier: { ...ENTITY, partner_kind: "agent", partner_id: "a1", trading_name: "Harbour Line", legal_entity_id: "e1", identity_version: 1 },
  representative: { name: "Li Wei", designation: "Director", email: "li@harbourline.test", user_id: "u9", typed_signature: "Li Wei", signature_type: "typed electronic signature" },
  declaration: { version: 1, text: "I hereby confirm that I have read and understood this Agreement. I confirm that I am duly authorised to enter into this Agreement on behalf of the Supplier identified herein. By selecting Accept & Sign Agreement, I voluntarily provide my electronic signature and agree that the Supplier shall be bound by the terms and conditions of this Agreement.", read_confirmed: true, authority_confirmed: true, esign_consent: true },
  acceptance: { reference: "ACC-2026-000001", accepted_at: "2026-12-02T09:14:05Z", timestamp_utc: "2026-12-02T09:14:05.000000Z", ip: "198.51.100.7", ip_source: "cf-connecting-ip", user_agent: "demo" },
  form: {},
  rendered_body: "## 1. Non-Circumvention\nHarbour Line Logistics (Shanghai) Co., Ltd shall not contact ExPac's customers directly.",
};
const EXECUTED = {
  id: "acc1", document_id: "d0", reference: "ACC-2026-000001", agreement_reference: "EXP-NCA-V001", title: "Non-Circumvention Agreement",
  version: 1, kind: "non_circumvention", signer_name: "Li Wei", signer_title: "Director", signer_email: "li@harbourline.test", signature: "Li Wei",
  accepted_at: "2026-12-02T09:14:05Z", effective_date: "2026-12-02", form_data: {}, snapshot: SNAP, rendered_body: SNAP.rendered_body,
  snapshot_hash: "5b5438de24720ed8c0ffee0000000000000000000000000000000000000000ab", hash_algorithm: "SHA-256", canonical_version: "motion-jsonb-v1",
  entity_identity_version: 1, valid: true, credit: null, events: [], ip: "198.51.100.7", ip_source: "cf-connecting-ip", user_agent: "demo", is_credit_form: false,
};
const DECL = { version: 1, text: SNAP.declaration.text, created_at: now };

const RESPONSES: Record<string, unknown> = {
  staff_compliance_documents: {
    documents: [
      doc({ id: "d1", body: BODY + " {{ supplier.bank }}", bad_tokens: ["{{ supplier.bank }}"] }),
      doc({ id: "d0", kind: "non_circumvention", title: "Non-Circumvention Agreement", reference: "EXP-NCA-V001", status: "published", published_at: now, acceptances: 1, events: [{ event: "published", reason: null, occurred_at: now }] }),
      doc({ id: "d2", kind: "terms", title: "Terms & Conditions", reference: "EXP-TC-V002", version: 2, status: "published", published_at: now, blocks_portal: false }),
      doc({ id: "d3", kind: "terms", title: "Terms & Conditions", reference: "EXP-TC-V001", version: 1, status: "superseded", published_at: now, blocks_portal: false, events: [{ event: "superseded", reason: "Replaced by EXP-TC-V002", occurred_at: now }] }),
    ],
    categories: [
      { key: "nda", label: "Confidentiality and Non-Disclosure Agreement", ref_code: "NDA", is_credit_form: false, sort: 10, active: true },
      { key: "non_circumvention", label: "Non-Circumvention Agreement", ref_code: "NCA", is_credit_form: false, sort: 20, active: true },
      { key: "terms", label: "Standard Terms and Conditions", ref_code: "TC", is_credit_form: false, sort: 100, active: true },
    ],
    placeholders: PH,
    settings: { agreement_ref_prefix: "EXP", acceptance_ref_prefix: "ACC" },
    declaration: DECL,
    is_admin: true,
  },
  partner_compliance: {
    ok: false,
    can_sign: true,
    entity: { ...ENTITY, status: "verified", verified_at: now, pending: null, last_rejection: null },
    documents: [
      { id: "d1", kind: "nda", category: "Confidentiality and Non-Disclosure Agreement", is_credit_form: false, title: "Non-Disclosure Agreement", summary: "Protects customer information.", reference: "EXP-NDA-V001", version: 1, blocks_portal: true, published_at: now, accepted: false },
      { id: "d0", kind: "non_circumvention", category: "Non-Circumvention Agreement", is_credit_form: false, title: "Non-Circumvention Agreement", summary: null, reference: "EXP-NCA-V001", version: 1, blocks_portal: false, published_at: now, accepted: true },
    ],
    history: [EXECUTED],
  },
  partner_agreement_review: {
    document: { id: "d1", kind: "nda", category: "NDA", is_credit_form: false, title: "Non-Disclosure Agreement", summary: null, reference: "EXP-NDA-V001", version: 1, blocks_portal: true, published_at: now, accepted: false, effective_mode: "on_acceptance", effective_date: null },
    body: "## 1. Parties\nThis Agreement is entered into between ExPac (Pty) Ltd (registration 2010/000001/07, ref \\_A\\_) and Harbour Line Logistics (Shanghai) Co., Ltd, registration number 91420100MA4K, China.\n\n## Execution\nSigned by [Assigned on signing], [Assigned on signing], on [Assigned on signing] (reference [Assigned on signing]).",
    entity: { ...ENTITY, status: "verified" },
    signer_email: "li@harbourline.test",
    missing: [],
    can_sign: true,
    accepted: false,
    declaration: DECL,
    review_token: "demo",
  },
  staff_partner_compliance: {
    is_admin: true,
    current: [
      { id: "d1", kind: "nda", version: 1, title: "Non-Disclosure Agreement", reference: "EXP-NDA-V001", blocks_portal: true, accepted: false },
      { id: "d0", kind: "non_circumvention", version: 1, title: "Non-Circumvention Agreement", reference: "EXP-NCA-V001", blocks_portal: false, accepted: true },
    ],
    acceptances: [EXECUTED],
    entity: { ...ENTITY, id: "e1", status: "changes_pending", identity_version: 1, verified_at: now, trading_name: "Harbour Line", partner_deleted_at: null },
    submissions: [{ id: "s2", fields: { ...ENTITY, legal_name: "Harbour Line Global Ltd" }, submitted_at: now, submitted_by_email: "li@harbourline.test", decision: null, note: null, reviewed_at: null }],
    entity_history: [{ id: "h1", change_type: "verified", previous: null, current: ENTITY, reason: "Checked against certificate", identity_change: false, requires_reacceptance: false, identity_version: 1, occurred_at: now }],
    same_registration: [],
    logins: [
      { profile_id: "u9", name: "Li Wei", email: "li@harbourline.test", signatory: { id: "g1", granted_at: now, grant_reason: "Director" } },
      { profile_id: "u8", name: "Ops Clerk", email: "ops@harbourline.test", signatory: null },
    ],
    signatory_history: [],
  },
};

type View = "settings" | "portal" | "staff";

export default function ComplianceDemo() {
  const [view, setView] = useState<View>("portal");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const original = supabase.rpc.bind(supabase);
    (supabase as unknown as { rpc: unknown }).rpc = (fn: string) =>
      Promise.resolve(fn in RESPONSES ? { data: RESPONSES[fn], error: null } : { data: null, error: { message: `Demo: ${fn} is not available here` } });
    setReady(true);
    return () => {
      (supabase as unknown as { rpc: unknown }).rpc = original;
    };
  }, []);
  if (!ready) return null;
  return (
    <div className="main" style={{ padding: 20 }}>
      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        {(["portal", "staff", "settings"] as View[]).map((v) => (
          <button key={v} type="button" className={`btn small${view === v ? "" : " outline"}`} onClick={() => setView(v)}>
            {v === "portal" ? "Supplier portal" : v === "staff" ? "Vendor record" : "Settings"}
          </button>
        ))}
      </div>
      {view === "portal" && <PartnerCompliance />}
      {view === "staff" && <PartnerComplianceStaff kind="agent" partnerId="a1" />}
      {view === "settings" && <ComplianceSettingsTab />}
    </div>
  );
}
