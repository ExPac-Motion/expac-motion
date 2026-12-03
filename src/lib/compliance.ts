/**
 * Supplier Compliance (0255, Phase 1 in 0306): legal agreements suppliers
 * review and sign in the supplier portal.
 *
 * - Agreement versions are drafted by staff and published by an
 *   administrator; a published version never changes (database guard).
 * - Placeholders {{ group.field }} come from a fixed allowlist held in the
 *   database (compliance_placeholders); unknown tokens block publishing.
 * - Signing needs a verified legal entity, an admin-granted signing
 *   authority, three confirmations and the review token, all checked by
 *   the server. The executed record (resolved text + snapshot + SHA-256)
 *   is permanent; the executed copy is rebuilt from that snapshot only.
 *
 * Design: docs/supplier-compliance-phase1.md
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";
import type { PartnerKind } from "./types";
import type { MergeCode } from "./mailMerge";

export type ComplianceKind = string;

export const ALL_PARTNER_KINDS: PartnerKind[] = ["agent", "transporter", "clearing_agent", "destination_agent"];

export type DocStatus = "draft" | "published" | "superseded" | "retired" | "archived";

export const DOC_STATUS_LABEL: Record<DocStatus, string> = {
  draft: "Draft",
  published: "Published",
  superseded: "Superseded",
  retired: "Retired",
  archived: "Archived",
};

export type EntityStatus = "not_submitted" | "pending_verification" | "verified" | "changes_pending" | "rejected";

export const ENTITY_STATUS_LABEL: Record<EntityStatus, string> = {
  not_submitted: "Not Submitted",
  pending_verification: "Pending Verification",
  verified: "Verified",
  changes_pending: "Changes Pending Review",
  rejected: "Rejected",
};

export interface ComplianceCategory {
  key: string;
  label: string;
  ref_code: string;
  is_credit_form: boolean;
  sort: number;
  active: boolean;
}

export interface Placeholder {
  token: string;
  label: string;
  grp: string;
  required: boolean;
  at_signing: boolean;
}

export interface ComplianceDocument {
  id: string;
  kind: ComplianceKind;
  version: number;
  title: string;
  summary: string | null;
  body: string;
  required_for: PartnerKind[];
  blocks_portal: boolean;
  published_at: string | null;
  published_by: string | null;
  reference: string | null;
  effective_mode: "on_acceptance" | "fixed";
  effective_date: string | null;
  created_at: string;
  updated_at: string;
  status: DocStatus;
  bad_tokens: string[];
  acceptances: number;
  events: { event: string; reason: string | null; occurred_at: string }[];
}

export interface ComplianceAdmin {
  documents: ComplianceDocument[];
  categories: ComplianceCategory[];
  placeholders: Placeholder[];
  settings: { agreement_ref_prefix: string; acceptance_ref_prefix: string } | null;
  declaration: { version: number; text: string; created_at: string } | null;
  is_admin: boolean;
}

/** The legal entity fields (verified values or a submission). */
export interface EntityFields {
  legal_name: string | null;
  registration_number: string | null;
  country: string | null;
  registered_address: string | null;
  postal_address: string | null;
  vat_number: string | null;
  vat_not_applicable: boolean;
}

export const ENTITY_FIELDS: { key: keyof EntityFields; label: string; required?: boolean }[] = [
  { key: "legal_name", label: "Registered legal name", required: true },
  { key: "registration_number", label: "Company registration number", required: true },
  { key: "country", label: "Country of registration", required: true },
  { key: "registered_address", label: "Registered physical address", required: true },
  { key: "postal_address", label: "Postal address" },
  { key: "vat_number", label: "VAT / tax registration number" },
];

export const EMPTY_ENTITY: EntityFields = {
  legal_name: "",
  registration_number: "",
  country: "",
  registered_address: "",
  postal_address: "",
  vat_number: "",
  vat_not_applicable: false,
};

export const vatText = (e: Pick<EntityFields, "vat_number" | "vat_not_applicable">) =>
  e.vat_not_applicable ? "Not applicable (not VAT registered)" : e.vat_number || "";

/** The executed record as the supplier and staff see it. */
export interface ExecutedAgreement {
  id: string;
  document_id: string;
  reference: string;
  agreement_reference: string;
  title: string;
  version: number;
  kind: string;
  signer_name: string;
  signer_title: string;
  signer_email: string;
  signature: string;
  accepted_at: string;
  effective_date: string;
  form_data: Record<string, string>;
  snapshot: ExecutedSnapshot;
  rendered_body: string;
  snapshot_hash: string;
  hash_algorithm: string;
  canonical_version: string;
  entity_identity_version: number;
  valid: boolean;
  credit: {
    decision: "approved" | "declined";
    credit_limit: number | null;
    credit_currency: string | null;
    payment_terms: string | null;
    note: string | null;
    decided_at: string;
  } | null;
  events: { event: string; reason: string; occurred_at: string }[];
  /* staff only */
  ip?: string | null;
  ip_source?: string | null;
  user_agent?: string | null;
  is_credit_form?: boolean;
}

export interface ExecutedSnapshot {
  canonical_version: string;
  agreement: {
    id: string;
    category: string;
    category_label: string;
    title: string;
    reference: string;
    version: number;
    published_at: string;
    publication_date: string;
    effective_mode: string;
    effective_date: string;
  };
  expac: Record<string, string | null>;
  supplier: EntityFields & {
    partner_kind: string;
    partner_id: string;
    trading_name: string | null;
    legal_entity_id: string;
    identity_version: number;
  };
  representative: { name: string; designation: string; email: string; user_id: string; typed_signature: string; signature_type: string };
  declaration: { version: number; text: string; read_confirmed: boolean; authority_confirmed: boolean; esign_consent: boolean };
  acceptance: { reference: string; accepted_at: string; timestamp_utc: string; ip: string | null; ip_source: string; user_agent: string | null };
  form: Record<string, string>;
  rendered_body: string;
}

export interface PartnerComplianceDoc {
  id: string;
  kind: string;
  category: string;
  is_credit_form: boolean;
  title: string;
  summary: string | null;
  reference: string;
  version: number;
  blocks_portal: boolean;
  /** Null for a draft (admin preview only). */
  published_at: string | null;
  accepted: boolean;
  /** Admin preview only: an unpublished draft shown as the supplier will see it. */
  draft?: boolean;
  /** Blocking agreements only: the portal locks after this if still unsigned (0308). */
  sign_by?: string | null;
}

export interface PartnerEntity extends EntityFields {
  status: EntityStatus;
  verified_at: string | null;
  pending: (EntityFields & { submitted_at: string }) | null;
  last_rejection: { note: string | null; reviewed_at: string } | null;
}

export interface PartnerCompliance {
  /** An admin viewing the portal as this supplier: read-only, drafts included. */
  preview?: boolean;
  /** The portal is open: every blocking agreement is accepted or still inside its signing window. */
  ok: boolean;
  /** Earliest sign-by date among unsigned blocking agreements; null when nothing is due (0308). */
  sign_by?: string | null;
  can_sign: boolean;
  entity: PartnerEntity;
  documents: PartnerComplianceDoc[];
  history: ExecutedAgreement[];
}

/** Still to sign: never accepted, a newer version was published, or the legal identity changed. */
export const needsSigning = (d: PartnerComplianceDoc) => !d.accepted;

export interface AgreementReview {
  document: PartnerComplianceDoc & { effective_mode: string; effective_date: string | null };
  body: string;
  entity: EntityFields & { status: EntityStatus };
  signer_email: string | null;
  missing: string[];
  can_sign: boolean;
  accepted: boolean;
  declaration: { version: number; text: string };
  /** Null in the admin preview (nothing can be signed there). */
  review_token: string | null;
  preview?: boolean;
  draft?: boolean;
}

/** The credit application's fields (stored as form_data). */
export const CREDIT_FIELDS: { key: string; label: string; group: string; required?: boolean; wide?: boolean }[] = [
  { key: "registered_name", label: "Registered company name", group: "Company", required: true, wide: true },
  { key: "registration_no", label: "Company registration no.", group: "Company", required: true },
  { key: "vat_no", label: "VAT / tax no.", group: "Company" },
  { key: "years_trading", label: "Years trading", group: "Company" },
  { key: "physical_address", label: "Physical address", group: "Company", required: true, wide: true },
  { key: "accounts_contact", label: "Accounts contact name", group: "Accounts", required: true },
  { key: "accounts_email", label: "Accounts email", group: "Accounts", required: true },
  { key: "accounts_phone", label: "Accounts phone", group: "Accounts" },
  { key: "credit_amount", label: "Credit limit requested", group: "Credit", required: true },
  { key: "credit_currency", label: "Currency", group: "Credit", required: true },
  { key: "monthly_volume", label: "Expected monthly spend", group: "Credit" },
  { key: "bank_name", label: "Bank", group: "Bank", required: true },
  { key: "bank_branch", label: "Branch / SWIFT", group: "Bank" },
  { key: "bank_account_holder", label: "Account holder", group: "Bank" },
  { key: "bank_account_no", label: "Account number", group: "Bank" },
  { key: "ref1_company", label: "Trade reference 1: company", group: "Trade references", required: true },
  { key: "ref1_contact", label: "Contact & phone / email", group: "Trade references", required: true },
  { key: "ref2_company", label: "Trade reference 2: company", group: "Trade references" },
  { key: "ref2_contact", label: "Contact & phone / email", group: "Trade references" },
];

/** Countries for "country of registration" (English names from the browser's ISO region list). */
export const COUNTRIES: string[] = (() => {
  const skip = new Set(["EU", "EZ", "UN", "QO", "ZZ", "AA", "XA", "XB", "XK"]);
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "region" });
    const out = new Set<string>();
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const a of A)
      for (const b of A) {
        const code = a + b;
        if (skip.has(code) || code.startsWith("Q") || code.startsWith("X")) continue;
        const n = dn.of(code);
        if (n && n !== code && !/unknown/i.test(n)) out.add(n);
      }
    return [...out].sort((x, y) => x.localeCompare(y));
  } catch {
    return [];
  }
})();

/** dd/mm/yyyy HH:MM:SS UTC, for acceptance times. */
export function utcStamp(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC`;
}

/* ---------------- Placeholders ---------------- */

const TOKEN_RE = /\{\{([^{}]*)\}\}/g;

/** Unknown tokens and stray braces (mirrors compliance_bad_tokens on the server). */
export function badTokens(body: string, allow: Placeholder[]): string[] {
  const known = new Set(allow.map((p) => p.token));
  const bad = new Set<string>();
  for (const m of body.matchAll(TOKEN_RE)) if (!known.has(m[1].trim())) bad.add(`{{${m[1]}}}`);
  const rest = body.replace(TOKEN_RE, "");
  if (rest.includes("{{") || rest.includes("}}")) bad.add("unmatched {{ or }}");
  return [...bad];
}

export const placeholderCodes = (allow: Placeholder[]): MergeCode[] =>
  allow.map((p) => ({ token: `{{ ${p.token} }}`, label: `${p.grp}: ${p.label}` }));

/** Editor preview: each token shown as its label in brackets. */
export function previewTokens(body: string, allow: Placeholder[]): string {
  const byToken = new Map(allow.map((p) => [p.token, p.label]));
  return body.replace(TOKEN_RE, (all, t: string) => {
    const label = byToken.get(t.trim());
    return label ? `[${label}]` : all;
  });
}

/* ---------------- Rendering ---------------- */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
/**
 * Inline text as HTML, with **bold**. Values filled into an agreement arrive
 * with Markdown characters backslash-escaped (\*); those are shown plainly and
 * can never start or end bold, so supplier details cannot add formatting.
 */
function inlineHtml(raw: string): string {
  const kept: string[] = [];
  const guarded = raw.replace(/\\([\\`*_#[\]<>|~{}])/g, (_, c: string) => `\u0000${kept.push(c) - 1}\u0001`);
  return esc(guarded)
    .replace(/\*\*(?=\S)([^*\n]+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?![*\w])/g, "$1<i>$2</i>")
    .replace(/\u0000(\d+)\u0001/g, (_, i: string) => esc(kept[Number(i)]))
    .replace(/\n/g, "<br/>");
}

/**
 * Agreement text as HTML. A block starting "# " is the document title and
 * "## " a heading (only that line; text below it is a paragraph); blank lines
 * split paragraphs; **bold** inside text. All HTML is escaped.
 */
export function legalHtml(body: string): string {
  return body
    .split(/\n{2,}/)
    .map((block) => {
      const t = block.trim();
      if (!t) return "";
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) return "<hr/>";
      const m = /^(#{1,2}) /.exec(t);
      if (m) {
        const [head, ...rest] = t.split("\n");
        const para = rest.join("\n").trim();
        const text = inlineHtml(head.slice(m[0].length).trim());
        return (m[1] === "#" ? `<h2 class="lg-title">${text}</h2>` : `<h2>${text}</h2>`) + (para ? `<p>${inlineHtml(para)}</p>` : "");
      }
      return `<p>${inlineHtml(t)}</p>`;
    })
    .join("");
}

/** Opens the executed copy, built only from the stored snapshot (save as PDF from the print dialog). */
export function printExecutedCopy(a: Pick<ExecutedAgreement, "snapshot" | "snapshot_hash" | "hash_algorithm" | "canonical_version">) {
  const s = a.snapshot;
  const w = window.open("", "_blank");
  if (!w) return;
  const row = (k: string, v: string | null | undefined) => (v ? `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>` : "");
  const sup = s.supplier;
  const form = s.form && Object.keys(s.form).length
    ? `<h2>Application details</h2><table>${CREDIT_FIELDS.filter((f) => s.form[f.key])
        .map((f) => row(f.label, s.form[f.key]))
        .join("")}</table>`
    : "";
  w.document.write(`<!doctype html><html><head><title>${esc(s.agreement.reference)} ${esc(s.acceptance.reference)}</title>
<style>body{font:14px/1.55 system-ui,sans-serif;color:#1d2433;max-width:760px;margin:32px auto;padding:0 24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 6px}h2.lg-title{font-size:17px;text-align:center}hr{border:0;border-top:1px solid #ccd;margin:18px 0}.meta{color:#667;margin-bottom:20px}
.box{margin-top:28px;border:1px solid #ccd;border-radius:8px;padding:14px 16px}.box h2{margin-top:0}
.s{font:italic 22px Georgia,serif}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:4px 8px;border-bottom:1px solid #eee}
th{width:38%;color:#556;font-weight:600}.hash{font:12px ui-monospace,monospace;word-break:break-all}.note{color:#667;font-size:12px;margin-top:8px}
img{height:40px}</style></head><body>
<img src="${location.origin}/ExPac-Final_Maybe-300x106.png" alt="ExPac"/>
<h1>${esc(s.agreement.title)}</h1>
<div class="meta">${esc(s.agreement.reference)} · Version ${s.agreement.version} · Published ${esc(s.agreement.publication_date)} · Effective ${esc(s.agreement.effective_date)}</div>
${legalHtml(s.rendered_body)}${form}
<div class="box"><h2>Electronic execution</h2><table>
${row("Acceptance reference", s.acceptance.reference)}
${row("Accepted on", utcStamp(s.acceptance.accepted_at))}
${row("Supplier (registered legal name)", sup.legal_name)}
${row("Registration number", sup.registration_number)}
${row("Country of registration", sup.country)}
${row("Registered address", sup.registered_address)}
${row("VAT / tax number", vatText(sup))}
${row("Trading name", sup.trading_name)}
${row("Authorised representative", s.representative.name)}
${row("Designation", s.representative.designation)}
${row("Email (authenticated)", s.representative.email)}
${row("Contracting party", s.expac.legal_name)}
</table>
<h2 style="margin-top:14px">Declaration (version ${s.declaration.version})</h2>
<p>${esc(s.declaration.text)}</p>
<table>
${row("Read and understood", s.declaration.read_confirmed ? "Confirmed" : "")}
${row("Authority to bind the supplier", s.declaration.authority_confirmed ? "Confirmed" : "")}
${row("Consent to electronic execution", s.declaration.esign_consent ? "Confirmed" : "")}
</table>
<div style="margin-top:12px"><b>Typed electronic signature:</b> <span class="s">${esc(s.representative.typed_signature)}</span></div>
<h2 style="margin-top:14px">Document integrity</h2>
<div class="hash">${esc(a.hash_algorithm)} (${esc(a.canonical_version)}): ${esc(a.snapshot_hash)}</div>
<div class="note">The hash is calculated by ExPac Motion over the stored acceptance record at the moment of signing. It shows whether the record has changed since; it is not proof of the signer's identity. Accepted electronically in the ExPac Supplier Portal by a signed-in user.</div>
</div>
<script>window.onload=function(){window.print()}</script></body></html>`);
  w.document.close();
}

function fail(error: unknown): never {
  const e = error as { message?: string };
  throw new Error(e?.message || "Something went wrong");
}
async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) fail(error);
  return data as T;
}

/* ---------------- Supplier portal ---------------- */

export function usePartnerCompliance(enabled = true) {
  return useQuery({
    queryKey: ["partner_compliance"],
    enabled,
    retry: false,
    queryFn: () => rpc<PartnerCompliance>("partner_compliance"),
  });
}

export function useAgreementReview(documentId: string | null) {
  return useQuery({
    queryKey: ["agreement_review", documentId],
    enabled: !!documentId,
    retry: false,
    // A fresh review every time it opens: the token must match what is shown.
    staleTime: 0,
    gcTime: 0,
    queryFn: () => rpc<AgreementReview>("partner_agreement_review", { p_document: documentId }),
  });
}

export function useAcceptAgreement() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      documentId: string;
      reviewToken: string;
      name: string;
      designation: string;
      signature: string;
      emailConfirmed: boolean;
      read: boolean;
      authority: boolean;
      consent: boolean;
      form?: Record<string, string>;
    }) =>
      rpc<{ id: string; reference: string }>("partner_accept_agreement", {
        p_document: v.documentId,
        p_review_token: v.reviewToken,
        p_name: v.name,
        p_designation: v.designation,
        p_signature: v.signature,
        p_email_confirmed: v.emailConfirmed,
        p_read: v.read,
        p_authority: v.authority,
        p_consent: v.consent,
        p_form: v.form ?? {},
      }),
    // A signed NDA opens shipments: refresh everything the portal shows.
    onSettled: () => qc.invalidateQueries(),
  });
}

export function useSubmitLegalEntity() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fields: EntityFields) => rpc<void>("partner_submit_legal_entity", { p_fields: fields }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["partner_compliance"] });
      qc.invalidateQueries({ queryKey: ["agreement_review"] });
    },
  });
}

export function useRequestSigningHelp() {
  return useMutation({
    mutationFn: (v: { documentId: string; message: string }) =>
      rpc<void>("partner_request_signing_help", { p_document: v.documentId, p_message: v.message }),
  });
}

/* ---------------- Staff: agreements ---------------- */

export function useComplianceAdmin() {
  return useQuery({
    queryKey: ["compliance_admin"],
    retry: false,
    queryFn: () => rpc<ComplianceAdmin>("staff_compliance_documents"),
  });
}

export function useSaveComplianceDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (
      v: Pick<ComplianceDocument, "kind" | "version" | "title" | "summary" | "body" | "required_for" | "blocks_portal" | "effective_mode" | "effective_date"> & {
        id?: string;
      },
    ) => {
      const row = {
        kind: v.kind,
        version: v.version,
        title: v.title,
        summary: v.summary ?? null,
        body: v.body ?? "",
        required_for: v.required_for,
        blocks_portal: v.blocks_portal,
        effective_mode: v.effective_mode,
        effective_date: v.effective_mode === "fixed" ? v.effective_date : null,
      };
      const { error } = v.id
        ? await supabase.from("compliance_documents").update(row).eq("id", v.id)
        : await supabase.from("compliance_documents").insert(row);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance_admin"] }),
  });
}

/** Publishing: the server sets the time and publisher, validates, and refuses non-admins. */
export function usePublishComplianceDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("compliance_documents").update({ published_at: new Date().toISOString() }).eq("id", id);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance_admin"] }),
  });
}

export function useDeleteComplianceDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("compliance_documents").delete().eq("id", id).is("published_at", null);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance_admin"] }),
  });
}

export function useWithdrawDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; event: "retired" | "archived"; reason: string }) =>
      rpc<void>("compliance_withdraw_document", { p_document: v.id, p_event: v.event, p_reason: v.reason }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance_admin"] }),
  });
}

export function useSetDeclaration() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => rpc<number>("compliance_set_declaration", { p_text: text }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance_admin"] }),
  });
}

export function useSetPrefixes() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { agreement: string; acceptance: string }) =>
      rpc<void>("compliance_set_prefixes", { p_agreement: v.agreement, p_acceptance: v.acceptance }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["compliance_admin"] }),
  });
}

/* ---------------- Staff: one supplier ---------------- */

export interface StaffLogin {
  profile_id: string;
  name: string | null;
  email: string | null;
  signatory: { id: string; granted_at: string; grant_reason: string | null } | null;
}

export interface StaffSubmission {
  id: string;
  fields: EntityFields;
  submitted_at: string;
  submitted_by_email: string | null;
  decision: "approved" | "rejected" | null;
  note: string | null;
  reviewed_at: string | null;
}

export interface StaffPartnerCompliance {
  is_admin: boolean;
  current: { id: string; kind: string; version: number; title: string; reference: string; blocks_portal: boolean; accepted: boolean }[];
  acceptances: ExecutedAgreement[];
  entity: EntityFields & {
    id: string;
    status: EntityStatus;
    identity_version: number;
    verified_at: string | null;
    trading_name: string | null;
    partner_deleted_at: string | null;
  };
  submissions: StaffSubmission[];
  entity_history: {
    id: string;
    change_type: "verified" | "correction";
    previous: EntityFields | null;
    current: EntityFields;
    reason: string | null;
    identity_change: boolean;
    requires_reacceptance: boolean;
    identity_version: number;
    occurred_at: string;
  }[];
  same_registration: { partner_kind: string; partner_id: string; trading_name: string | null }[];
  logins: StaffLogin[];
  signatory_history: {
    id: string;
    email: string | null;
    granted_at: string;
    grant_reason: string | null;
    revoked_at: string | null;
    revoke_reason: string | null;
  }[];
}

const staffKey = ["staff_partner_compliance"];

export function useStaffPartnerCompliance(kind: PartnerKind, partnerId: string) {
  return useQuery({
    queryKey: [...staffKey, kind, partnerId],
    retry: false,
    queryFn: () => rpc<StaffPartnerCompliance>("staff_partner_compliance", { p_kind: kind, p_partner: partnerId }),
  });
}

function useStaffMutation<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: staffKey }) });
}

export const useCreditDecision = () =>
  useStaffMutation((v: { id: string; approve: boolean; limit?: number; currency?: string; terms?: string; note?: string }) =>
    rpc("staff_credit_decision", {
      p_id: v.id,
      p_approve: v.approve,
      p_limit: v.limit ?? null,
      p_currency: v.currency ?? null,
      p_terms: v.terms ?? null,
      p_note: v.note ?? null,
    }),
  );

export const useAcceptanceEvent = () =>
  useStaffMutation((v: { id: string; event: "note" | "correction" | "cancellation" | "revocation"; reason: string }) =>
    rpc("staff_acceptance_event", { p_acceptance: v.id, p_event: v.event, p_reason: v.reason }),
  );

export const useSetSignatory = () =>
  useStaffMutation((v: { profileId: string; grant: boolean; reason: string }) =>
    rpc("staff_set_signatory", { p_profile: v.profileId, p_grant: v.grant, p_reason: v.reason }),
  );

export const useReviewLegalEntity = () =>
  useStaffMutation((v: { submissionId: string; approve: boolean; note: string; reaccept: boolean }) =>
    rpc("staff_review_legal_entity", {
      p_submission: v.submissionId,
      p_approve: v.approve,
      p_note: v.note,
      p_requires_reacceptance: v.reaccept,
    }),
  );

export const useCorrectLegalEntity = () =>
  useStaffMutation((v: { kind: PartnerKind; partnerId: string; fields: EntityFields; reason: string; reaccept: boolean }) =>
    rpc("staff_correct_legal_entity", {
      p_kind: v.kind,
      p_partner: v.partnerId,
      p_fields: v.fields,
      p_reason: v.reason,
      p_requires_reacceptance: v.reaccept,
    }),
  );

export async function verifyAcceptance(id: string) {
  return rpc<{ match: boolean; stored: string; computed: string; algorithm: string }>("compliance_verify", { p_acceptance: id });
}

/** The fields that identify the contracting entity (a change may need fresh acceptance). */
export function identityChanged(a: EntityFields | null | undefined, b: EntityFields): boolean {
  if (!a || !a.legal_name) return false;
  const n = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  return n(a.legal_name) !== n(b.legal_name) || n(a.registration_number) !== n(b.registration_number) || n(a.country) !== n(b.country);
}
