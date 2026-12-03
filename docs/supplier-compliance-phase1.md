# Supplier Compliance, Phase 1: technical design

Status: built and tested in isolation, **not applied to production**. Migration
`supabase/migrations/0306_compliance_phase1.sql`, rollback
`supabase/rollback/0306_compliance_phase1_rollback.sql`, tests
`supabase/tests/compliance_phase1/`.

Phase 1 makes the existing Document Vault safe to publish against: versioned
and frozen agreements, a verified legal entity per supplier, an explicit
signing permission, a server-built executed record with a hash, and an
append-only audit trail. It publishes nothing and does not change the legal
text of the four drafts (NDA, Agency Agreement, Terms and Conditions, Credit
Application).

## 0. Starting point (live, read-only check on 03/12/2026)

- `compliance_documents`: 4 drafts, none published. `partner_compliance_acceptances`: 0 rows.
- The NDA gate (`partner_nda_ok()`) already hides shipments, documents and files from a supplier until the current NDA is accepted. Phase 1 keeps the gate and makes it identity-aware.
- pgcrypto is installed in the `extensions` schema (used for SHA-256).

## 1. Decisions (approved)

| | Decision | Where it is enforced |
|---|---|---|
| D1 | Only an administrator publishes, supersedes, retires or archives. Every event is audited. | `compliance_documents_guard` (publish), `compliance_withdraw_document` (retire/archive), `compliance_document_events` + `compliance_audit_events` |
| D2 | "Sign Agreements" is off by default and granted per supplier login by an admin. Grant and revoke are audited; revoking never invalidates an executed agreement. The signer still confirms authority. Users without it see what is outstanding and can ask for help. | `supplier_signatories`, `compliance_can_sign()`, checked inside `partner_accept_agreement`; `partner_request_signing_help` |
| D3 | No signing while the legal entity is unverified or a change is pending. Statuses: Not Submitted, Pending Verification, Verified, Changes Pending Review, Rejected. Verified values are kept apart from proposals and never overwritten without admin approval. An identity change (name, registration number, country) can require fresh acceptance; other changes never invalidate signatures. Admin corrections are a separate, reasoned path. | `supplier_legal_entities` (verified values), `supplier_legal_entity_submissions` (proposals), `supplier_legal_entity_reviews`, `supplier_legal_entity_history`, `staff_review_legal_entity`, `staff_correct_legal_entity` |
| D4 | Review before execution, isolated test first, drafts and supplier records preserved, zero acceptances confirmed immediately before applying (the migration aborts otherwise), backup confirmed, no test side effects, transactional tests, controlled production verification, results reported. | Section 10 and 11 |

## 2. Deployment approach

- **One transaction.** 0306 runs inside `begin ... commit`. Any failure leaves the database exactly as it was.
- **Pre-flight guard.** It aborts if any acceptance exists or any document is published, so it can only run against the state that was tested.
- **Re-runnable.** Running it twice is harmless (tested).
- **Backward compatible frontend.** The current live frontend keeps working after 0306 for editing drafts. New Settings fields (Registered Address, Legal Email) only appear once the columns exist.
- **No bypass.** The legacy `partner_accept_compliance` is replaced by a function that only raises "Motion has been updated. Please refresh". The old acceptance path cannot be used to sign without the new checks.
- **Order:** apply 0306, then merge the frontend PR (Cloudflare deploys it). Between the two steps suppliers cannot sign anything (nothing is published), so there is no window of risk.
- **Rollback.** `0306_compliance_phase1_rollback.sql` restores the exact live definitions captured before the change (not the older 0255 versions). It refuses to run once anything has been published or signed, because from then on the records are evidence and must not be dropped. After that point recovery is forward only (a corrective migration) or a Supabase restore.

## 3. Configuration

- `compliance_settings` (single row): agreement prefix `EXP`, acceptance prefix `ACC`, each `^[A-Z0-9]{2,8}$`. Admin changes them with `compliance_set_prefixes`; draft references follow, published references never change.
- `compliance_declarations`: versioned declaration text. Version 1 is the approved wording. `compliance_set_declaration` (admin) adds a new version; old versions stay, and each acceptance stores the version and the full text it showed.
- `company_settings` gains `registered_address` and `legal_email` (text, default empty), editable in Settings › Company.

## 4. Agreement categories

`compliance_categories` replaces the hard-coded kind check with a foreign key. Seeded:

| key | Label | Code | Credit form |
|---|---|---|---|
| nda | Confidentiality and Non-Disclosure Agreement | NDA | |
| non_circumvention | Non-Circumvention Agreement | NCA | |
| agency_agreement | Freight Forwarding Agency Agreement | FAA | |
| supplier_service | Supplier and Service Provider Agreement | SSA | |
| transporter | Transporter Agreement | TRA | |
| clearing_agent | Customs Clearing Agent Agreement | CCA | |
| warehousing | Warehousing Agreement | WHA | |
| sla | Service Level Agreement | SLA | |
| data_processing | Data Processing Agreement | DPA | |
| terms | Standard Terms and Conditions | TC | |
| credit_application | Credit Facility Application | CFA | yes |

Rules: categories are never deleted (set `active = false`); the key never changes; the code and credit flag freeze once a version in that category is published. Admin can add categories through the API; a management screen is Phase 2.

## 5. Agreement versions and lifecycle

- Columns added to `compliance_documents`: `reference` (unique, server-computed `EXP-NDA-V001`), `effective_mode` (`on_acceptance` or `fixed`), `effective_date`, `published_by`.
- **Draft:** editable by staff, deletable.
- **Publish (admin only):** the guard trigger requires a title and body, only valid placeholders, at least one supplier type, a fixed date when the mode is fixed, an active category and a version higher than every published version in the category. The server sets `published_at = now()` and `published_by`.
- **Published rows are frozen.** Every column, for every role including admin, through the API. Deleting a published row is refused.
- **Lifecycle is separate from content.** `compliance_document_events` records `published`, `superseded`, `retired`, `archived` (each at most once per version) with reason and actor. Publishing a new version writes `superseded` for the older one automatically.
- **Current agreement.** `compliance_current()` returns the highest published version per category unless that version has a `retired` or `archived` event. A retired or archived version can never become current again.

## 6. Placeholder system

Syntax `{{ group.field }}` (spaces inside the braces optional). Only the 23 tokens in section 13 are accepted. `compliance_bad_tokens()` lists every unknown token and stray brace; the editor shows them live and publishing is refused while any exist.

Rendering is server-side only (`compliance_render`):
- Values are put on one line and Markdown control characters are backslash-escaped, so a supplier name cannot inject headings, links or HTML. The client un-escapes exactly that set and HTML-escapes everything.
- A value not known until signing shows as `[Assigned on signing]` on the review screen.
- A required value that is missing shows as `[Missing: label]`, and signing is refused until it is supplied.
- Supplier values are used only from the verified record (status Verified, or Changes Pending Review, which still holds the verified values). Proposals are never rendered.

## 7. Supplier legal entity

- `supplier_legal_entities`: one row per supplier (`partner_kind` + `partner_id`, unique), created on first use. Holds only verified values, `status`, `identity_version`, `verified_by/at`, `partner_deleted_at`.
- Integrity trigger: the supplier must exist in its partner table; a row can never move to another supplier; `identity_version` never decreases; rows are never deleted.
- **Duplicates:** never merged automatically. The staff screen warns when another supplier has the same registration number. No matching on trading name.
- **Orphans:** deleting a supplier sets `partner_deleted_at` (trigger on all four partner tables); the entity and every executed record stay.
- **Proposals:** `partner_submit_legal_entity` adds a row to `supplier_legal_entity_submissions` (one pending at a time). Status becomes Pending Verification (first time) or Changes Pending Review. A task is created for ExPac.
- **Review (admin):** side-by-side diff of verified versus proposed. Approve copies the values into the entity and writes history; Reject requires a note shown to the supplier. If the identity fields change, the admin is warned and "require fresh acceptance" is ticked by default; ticking it increments `identity_version`.
- **Correction (admin):** `staff_correct_legal_entity` for administrative errors, reason required, blocked while a proposal is pending, recorded in history.
- **Future consolidation:** the entity is keyed by supplier, not merged across the four partner tables, so a later consolidation can link rows without rewriting any executed record (each record stores its `legal_entity_id` and full supplier details in the snapshot).

## 8. Signing

Portal flow: Review → Accept & Sign panel (entity summary, full name, designation, login email shown read-only with a confirmation tick, the full declaration, three unticked confirmations, typed signature equal to the full name).

`partner_accept_agreement` checks, in this order, all on the server:
1. A real supplier login (not staff, not portal preview).
2. The login holds "Sign Agreements".
3. The document is the current version, required for this supplier type, not retired or archived.
4. Transaction-scoped advisory lock on (document, supplier); then "not already accepted for this identity version".
5. All three confirmations, the email confirmation, name and designation present, signature equals name.
6. Entity Verified (not pending, not rejected) and no missing required value.
7. **Review token match.** The review screen returns `review_token = sha256(review basis)`, where the basis contains the publication time, the rendered text, the entity values, the signer email and the declaration version. If any of these changed after the supplier opened the review, signing is refused and they must review again. What was reviewed is what is signed.
8. Credit form fields present for the credit category.

Then, in the same transaction: reference from `compliance_next_acceptance_reference()` (`ACC-YYYY-NNNNNN`, gapless, row-locked counter), render, snapshot, hash, insert, audit event, ExPac task. A unique index on (document, supplier, identity_version) turns any race into "already accepted".

IP: `cf-connecting-ip`, else the right-most `x-forwarded-for` entry, else "unavailable". Stored with its source and labelled indicative.

## 9. The executed record

`partner_compliance_acceptances` now stores: reference, legal entity id and identity version, signer name, designation, email, user id, typed signature, the three confirmations, declaration version and full text, effective date, IP and source, forwarded-for, user agent, form data, the rendered body, the snapshot, `snapshot_hash`, `hash_algorithm = 'SHA-256'`, `canonical_version = 'motion-jsonb-v1'`.

**Snapshot** (jsonb, built by the server only): `canonical_version`, `agreement` (id, category, label, title, reference, version, published_at, publication date, effective mode and date), `expac` (company details at signing), `supplier` (kind, id, trading name, legal entity id, identity version, verified_at, verified fields), `representative` (name, designation, email, user id, typed signature, signature type), `declaration` (version, text, three confirmations), `acceptance` (reference, timestamp, UTC string, IP, source, forwarded-for, user agent), `form`, `rendered_body`. It does not depend on any live profile or settings row after signing.

**Canonical form `motion-jsonb-v1`:**

```
snapshot_hash = lower_hex( SHA-256( UTF-8 bytes of snapshot::jsonb::text ) )
```

PostgreSQL's jsonb text output is deterministic (keys sorted by length then bytes, single spaces after `:` and `,`). Anyone with the snapshot can recompute it:

```sql
select encode(extensions.digest(convert_to(snapshot::jsonb::text, 'UTF8'), 'sha256'), 'hex') = snapshot_hash
from partner_compliance_acceptances where reference = 'ACC-2026-000001';
```

`compliance_verify(id)` does this for staff or the owning supplier; the staff screen has a "Check" button.

**What the record is and is not.** It is a typed electronic signature with an evidence trail. It is not an advanced or accredited electronic signature. The hash shows the stored record has not changed since it was written; it is not proof of identity and does not protect against someone with database-owner access rewriting both the record and its hash.

**Executed copy.** "Download" opens a printable copy built only from the snapshot (reference, version, dates, execution table, declaration, confirmations, typed signature, hash and the disclaimer above). Save as PDF from the print dialog. A server-generated PDF is Phase 2.

**After signing:** records never change. Staff add notes; admins record a correction, cancellation or revocation (reason required) in `compliance_acceptance_events`. Credit decisions are appended to `compliance_credit_decisions`. A cancelled or revoked acceptance stops counting for the gate; the record stays.

## 10. Security controls

- **Immutability:** `compliance_immutable()` refuses UPDATE and DELETE, and a statement trigger refuses TRUNCATE, on acceptances, credit decisions, acceptance events, audit events, document events, declarations, submissions, reviews and history. Entities, signatories, counters and settings refuse TRUNCATE and delete, and allow only the guarded changes above.
- **No direct writes:** RLS on every new table; `anon` and `authenticated` have their privileges revoked and get SELECT only where a policy allows (staff read). Every write goes through a SECURITY DEFINER function that checks the caller.
- **Supplier isolation:** supplier functions derive the supplier from the login (`my_partner_kind()`, `my_partner_id()`), never from a parameter. A supplier cannot read or write another supplier's entity, records or reviews (tested).
- **Admin boundaries:** publish, retire, archive, signatory grants, entity review and correction, declaration and prefix changes, and correction/cancellation/revocation events are admin only. Delete stays admin only as before.
- **Internal helpers** (context, render internals, entity writer) are revoked from `authenticated`.
- **Gate:** `partner_nda_ok()` now uses `compliance_has_accepted()`, which requires the acceptance's identity version to match the entity's current one and no cancellation or revocation.
- **Audit:** `compliance_audit_events` records publication, lifecycle, acceptance, signatory, entity, correction, credit and settings events with actor and time.
- **Database owner:** the `postgres` role and the Supabase service role can disable triggers or RLS. These controls protect against the application, the API and staff accounts, not against the database owner. Supabase backups and the audit trail are the safeguards at that level.

## 11. Tests (isolated, nothing touched live)

Run on PGlite (PostgreSQL in-process, with pgcrypto) against a baseline that recreates the live tables, roles, grants and helper functions, plus the four drafts as seeded by migration 0255. Each test runs inside its own transaction and is rolled back. No mail, webhook or notification code exists in that environment, so no side effects are possible.

**Result: 106 of 106 passed** (`supabase/tests/compliance_phase1/results.json`).

| Area | Tests | Area | Tests |
|---|---|---|---|
| Migration (drafts preserved, text unchanged) | 4 | API bypass (direct table writes, RPC misuse) | 11 |
| Immutability (update, delete, truncate, admin included) | 25 | Isolation (cross-supplier) | 8 |
| Publish rules | 8 | Outdated / superseded / retired acceptance | 4 |
| Legal entity | 11 | Records and corrections | 5 |
| Signatories | 7 | Signing checks | 5 |
| Categories | 4 | Lifecycle | 3 |
| Integrity (hash recompute) | 2 | Concurrency (double accept) | 2 |
| Gate | 2 | References | 2 |
| Audit, history, retention | 3 | | |

**Deployment tests: all passed.** Runs twice without error and without duplicates; aborts (leaving nothing) when an acceptance exists; rollback restores the three changed tables, removes every new table, keeps the four drafts and restores the old acceptance flow; rollback refuses after a publication.

**Frontend:** `npx tsc -b` clean, oxlint clean on the changed files. The three screens were checked in a dev demo with sample data (`/dev/compliance`, dev builds only). That check found and fixed one rendering bug (a heading line followed directly by text was shown entirely as a heading).

## 12. Limitations

- Concurrency was tested sequentially (PGlite is single-connection). Protection rests on the advisory lock plus the unique index, both standard PostgreSQL guarantees.
- IP addresses are indicative; they come from proxy headers.
- The database owner can bypass triggers and RLS (section 10).
- Executed copies are browser print to PDF; a server-generated PDF and authenticated download links instead of emailing full copies are Phase 2.
- No category management screen yet (API only); Phase 2.
- No transition period when a new version is published: suppliers must re-accept before the gate opens again. Grace periods are Phase 2.
- Retention: records are protected from the application, but nothing forces indefinite retention. A legal-hold and disposal procedure (run by the database owner, audited) can be added later without changing the schema.
- Signing creates an ExPac task, which follows the normal notification rules for tasks.

## 13. Placeholder reference (definitive)

Write a placeholder as `{{ token }}`. Anything not in this table blocks publishing.

| Token | Value | Required | Filled |
|---|---|---|---|
| `expac.legal_name` | Settings › Company: legal name | yes | review |
| `expac.registration_number` | Settings › Company: registration number | yes | review |
| `expac.vat_number` | Settings › Company: VAT number, else "Not applicable" | no | review |
| `expac.address` | Settings › Company: postal address | yes | review |
| `expac.registered_address` | Settings › Company: registered address | yes | review |
| `expac.email` | Settings › Company: email | yes | review |
| `expac.phone` | Settings › Company: telephone, else "Not applicable" | no | review |
| `expac.legal_email` | Settings › Company: legal email, else the company email | yes | review |
| `supplier.legal_name` | Verified registered legal name | yes | review |
| `supplier.registration_number` | Verified registration number | yes | review |
| `supplier.country` | Verified country of registration | yes | review |
| `supplier.registered_address` | Verified registered address | yes | review |
| `supplier.vat_number` | Verified VAT / tax number, or "Not applicable" | yes | review |
| `representative.name` | Full name typed by the signer | yes | signing |
| `representative.designation` | Designation typed by the signer | yes | signing |
| `representative.email` | Email of the signed-in login | yes | review |
| `agreement.title` | Version title | yes | review |
| `agreement.reference` | e.g. EXP-NDA-V001 | yes | review |
| `agreement.version` | Version number | yes | review |
| `agreement.publication_date` | Publication date, dd/mm/yyyy (UTC) | yes | review |
| `agreement.effective_date` | Fixed date, or the signing date | yes | fixed: review; else signing |
| `acceptance.timestamp` | dd/mm/yyyy hh:mm:ss UTC | yes | signing |
| `acceptance.reference` | e.g. ACC-2026-000001 | yes | signing |

"Signing" values show as `[Assigned on signing]` on the review screen and are filled in the executed record. A required "review" value that is empty shows as `[Missing: label]` and blocks signing.

Formatting in agreement text: start a line with `## ` for a heading; leave a blank line between paragraphs. No other Markdown or HTML is interpreted.

## 14. Admin portal preview (0307)

"View portal as supplier" shows the supplier's Compliance page read-only to an administrator with an active preview. 0307 changes only `partner_compliance()` and `partner_agreement_review()`:

- In preview nothing is written (the legal entity is read, not created), `can_sign` is false and no review token is issued; `partner_accept_agreement` and `partner_submit_legal_entity` still require a supplier login.
- The preview also lists the latest draft per category, rendered as the supplier will see it and marked "Draft preview" (publication date shown as today, the signer's email as a marker). The Accept & Sign panel is shown disabled. Suppliers never see drafts.
- Tests: `preview_test.mjs`, 13 of 13 passed.

## 15. Signing window before the portal locks (0308)

An unsigned blocking agreement (NDA, NCA, FAA) no longer locks a supplier out the moment it is published. The supplier has 3 days (`compliance_signing_days()`), counted from the later of the version's publish date and the supplier's first portal login (`profiles.created_at`). During the window the portal stays fully open and shows "Please sign by dd/mm/yyyy" on every page; after it, `partner_nda_ok()` returns false and the existing lock applies unchanged. A new version gives everyone 3 days again. `partner_compliance()` returns `sign_by` overall and per blocking document. Tests: `supabase/tests/compliance_phase1/window_test.mjs` (11 checks).
