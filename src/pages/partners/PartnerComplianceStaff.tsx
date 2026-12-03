// Vendor record › Compliance (0255, Phase 1 in 0306):
//  * the current agreements this supplier must sign, and which are signed;
//  * the legal entity: verified values, the supplier's submissions
//    (administrator approves / rejects), corrections, history;
//  * authorised signatories: which portal logins may sign (administrator);
//  * executed agreements: download, hash check, credit decision, notes,
//    and (administrator) corrections / cancellations / revocations.
// The executed records never change; everything here is appended.
import { useState } from "react";
import Modal from "../../components/Modal";
import { EmptyState, ErrorNote, Loading } from "../../components/common";
import { useToast } from "../../components/Toast";
import { currencySymbol, formatDate } from "../../lib/format";
import type { PartnerKind } from "../../lib/types";
import {
  COUNTRIES,
  CREDIT_FIELDS,
  EMPTY_ENTITY,
  ENTITY_FIELDS,
  ENTITY_STATUS_LABEL,
  identityChanged,
  printExecutedCopy,
  useAcceptanceEvent,
  useCorrectLegalEntity,
  useCreditDecision,
  useReviewLegalEntity,
  useSetSignatory,
  useStaffPartnerCompliance,
  utcStamp,
  vatText,
  verifyAcceptance,
  type EntityFields,
  type ExecutedAgreement,
  type StaffPartnerCompliance,
  type StaffSubmission,
} from "../../lib/compliance";

const pickEntity = (e: Partial<EntityFields> | null | undefined): EntityFields => ({
  legal_name: e?.legal_name ?? "",
  registration_number: e?.registration_number ?? "",
  country: e?.country ?? "",
  registered_address: e?.registered_address ?? "",
  postal_address: e?.postal_address ?? "",
  vat_number: e?.vat_number ?? "",
  vat_not_applicable: !!e?.vat_not_applicable,
});

function EntityTable({ a, b }: { a: EntityFields | null; b?: EntityFields }) {
  return (
    <table className="customs-table">
      <tbody>
        {ENTITY_FIELDS.map((x) => {
          const va = a ? (x.key === "vat_number" ? vatText(a) : (a[x.key] as string | null)) : null;
          const vb = b ? (x.key === "vat_number" ? vatText(b) : (b[x.key] as string | null)) : undefined;
          const changed = b !== undefined && (va ?? "") !== (vb ?? "");
          return (
            <tr key={x.key}>
              <th style={{ width: "32%" }}>{x.label}</th>
              <td>{va || <span className="hint">-</span>}</td>
              {b !== undefined && <td style={changed ? { fontWeight: 700 } : undefined}>{vb || <span className="hint">-</span>}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ReviewModal({ s, current, onClose }: { s: StaffSubmission; current: EntityFields | null; onClose: () => void }) {
  const review = useReviewLegalEntity();
  const { toast, error } = useToast();
  const ident = identityChanged(current, s.fields);
  const [note, setNote] = useState("");
  const [reaccept, setReaccept] = useState(ident);
  async function go(approve: boolean) {
    try {
      await review.mutateAsync({ submissionId: s.id, approve, note, reaccept: approve && reaccept });
      toast(approve ? "Company details verified" : "Submission rejected");
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }
  return (
    <Modal
      wide
      title="Verify company details"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" disabled={review.isPending} onClick={() => go(false)}>
            Reject
          </button>
          <button type="button" className="btn" disabled={review.isPending} onClick={() => go(true)}>
            Approve and verify
          </button>
        </>
      }
    >
      <p className="hint" style={{ marginTop: 0 }}>
        Submitted {formatDate(s.submitted_at)}
        {s.submitted_by_email ? ` by ${s.submitted_by_email}` : ""}. Check them against the registration certificate.
        {current?.legal_name ? " Left: verified now. Right: proposed." : ""}
      </p>
      {current?.legal_name ? <EntityTable a={current} b={s.fields} /> : <EntityTable a={s.fields} />}
      {ident && (
        <div className="pc-decision is-pending" style={{ marginTop: 10 }}>
          The registered name, registration number or country changes. This may be a different contracting entity.
        </div>
      )}
      {current?.legal_name && (
        <label className="pc-agree">
          <input type="checkbox" checked={reaccept} onChange={(e) => setReaccept(e.target.checked)} />
          <span>Require fresh acceptance of current agreements (existing signatures stop counting; the records are kept)</span>
        </label>
      )}
      <div className="field">
        <label>Note (required to reject; shown to the supplier)</label>
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
    </Modal>
  );
}

function CorrectModal({ kind, partnerId, current, onClose }: { kind: PartnerKind; partnerId: string; current: EntityFields | null; onClose: () => void }) {
  const correct = useCorrectLegalEntity();
  const { toast, error } = useToast();
  const [f, setF] = useState<EntityFields>(pickEntity(current ?? EMPTY_ENTITY));
  const [reason, setReason] = useState("");
  const ident = identityChanged(current, f);
  const [reaccept, setReaccept] = useState(false);
  const set = <K extends keyof EntityFields>(k: K, v: EntityFields[K]) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Modal
      wide
      title={current?.legal_name ? "Correct verified company details" : "Enter and verify company details"}
      onClose={onClose}
      footer={
        <button
          type="button"
          className="btn"
          disabled={correct.isPending || !reason.trim()}
          onClick={async () => {
            try {
              await correct.mutateAsync({ kind, partnerId, fields: f, reason, reaccept });
              toast("Company details saved and verified");
              onClose();
            } catch (e) {
              error(e instanceof Error ? e.message : "Could not save");
            }
          }}
        >
          Save as verified
        </button>
      }
    >
      <div className="pb-grid">
        {ENTITY_FIELDS.filter((x) => x.key !== "vat_number").map((x) => (
          <div key={x.key} className={`field${x.key.includes("address") || x.key === "legal_name" ? " wide" : ""}`}>
            <label>
              {x.label}
              {x.required ? " *" : ""}
            </label>
            <input
              list={x.key === "country" ? "pcs-countries" : undefined}
              value={(f[x.key] as string | null) ?? ""}
              onChange={(e) => set(x.key, e.target.value as never)}
            />
          </div>
        ))}
        <div className="field">
          <label>VAT / tax registration number</label>
          <input disabled={f.vat_not_applicable} value={f.vat_not_applicable ? "" : f.vat_number ?? ""} onChange={(e) => set("vat_number", e.target.value)} />
        </div>
        <label className="pc-agree" style={{ alignSelf: "end" }}>
          <input type="checkbox" checked={f.vat_not_applicable} onChange={(e) => set("vat_not_applicable", e.target.checked)} />
          <span>Not VAT / tax registered</span>
        </label>
      </div>
      <datalist id="pcs-countries">
        {COUNTRIES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      {ident && (
        <label className="pc-agree">
          <input type="checkbox" checked={reaccept} onChange={(e) => setReaccept(e.target.checked)} />
          <span>The contracting entity changes: require fresh acceptance of current agreements</span>
        </label>
      )}
      <div className="field">
        <label>Reason (recorded in the history) *</label>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Typing error in registration number, per certificate" />
      </div>
    </Modal>
  );
}

function EntitySection({ kind, partnerId, data }: { kind: PartnerKind; partnerId: string; data: StaffPartnerCompliance }) {
  const e = data.entity;
  const verified = e.verified_at ? pickEntity(e) : null;
  const pending = data.submissions.find((s) => !s.decision) ?? null;
  const [reviewing, setReviewing] = useState<StaffSubmission | null>(null);
  const [correcting, setCorrecting] = useState(false);
  return (
    <>
      <h4>
        Legal entity <span className={`pc-pill ${e.status === "verified" ? "is-ok" : "is-due"}`}>{ENTITY_STATUS_LABEL[e.status]}</span>
      </h4>
      <p className="hint" style={{ marginTop: 0 }}>
        Trading name: {e.trading_name || "-"}
        {e.verified_at ? ` · verified ${formatDate(e.verified_at)}` : ""}
        {e.identity_version > 1 ? ` · identity version ${e.identity_version}` : ""}
      </p>
      {data.same_registration.length > 0 && (
        <div className="pc-decision is-pending">
          Same registration number as: {data.same_registration.map((o) => o.trading_name || o.partner_id).join(", ")}. Not merged.
        </div>
      )}
      {verified ? <EntityTable a={verified} /> : <EmptyState>No verified details yet.</EmptyState>}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
        {pending && (
          <button type="button" className="btn small" disabled={!data.is_admin} onClick={() => setReviewing(pending)}>
            Review submitted details
          </button>
        )}
        {data.is_admin && !pending && (
          <button type="button" className="btn outline small" onClick={() => setCorrecting(true)}>
            {verified ? "Correct details" : "Enter details"}
          </button>
        )}
      </div>
      {pending && !data.is_admin && <p className="hint">Submitted details are waiting for an administrator to verify them.</p>}
      {data.entity_history.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary className="hint" style={{ cursor: "pointer" }}>
            History ({data.entity_history.length})
          </summary>
          <table className="customs-table">
            <tbody>
              {data.entity_history.map((h) => (
                <tr key={h.id}>
                  <td style={{ width: 110 }}>{formatDate(h.occurred_at)}</td>
                  <td>
                    {h.change_type === "verified" ? "Verified" : "Correction"}: {h.current.legal_name}
                    {h.reason ? ` (${h.reason})` : ""}
                    {h.identity_change && <span className="pc-req is-warn">Entity changed</span>}
                    {h.requires_reacceptance && <span className="pc-req">Fresh acceptance required</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {reviewing && <ReviewModal s={reviewing} current={verified} onClose={() => setReviewing(null)} />}
      {correcting && <CorrectModal kind={kind} partnerId={partnerId} current={verified} onClose={() => setCorrecting(false)} />}
    </>
  );
}

function SignatoriesSection({ data }: { data: StaffPartnerCompliance }) {
  const setSig = useSetSignatory();
  const { toast, error } = useToast();
  async function toggle(profileId: string, grant: boolean, who: string) {
    const reason = window.prompt(
      grant
        ? `Allow ${who} to sign agreements for this supplier? This does not prove their legal authority; they still confirm it when signing. Reason / basis (optional):`
        : `Revoke ${who}'s signing authority? Agreements already signed stay valid. Reason:`,
    );
    if (reason === null || (!grant && !reason.trim())) return;
    try {
      await setSig.mutateAsync({ profileId, grant, reason });
      toast(grant ? "Signing enabled" : "Signing revoked");
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }
  return (
    <>
      <h4>Authorised signatories</h4>
      <p className="hint" style={{ marginTop: 0 }}>
        Portal access alone does not allow signing. An administrator enables it per person.
      </p>
      {data.logins.length === 0 ? (
        <EmptyState>This supplier has no portal logins.</EmptyState>
      ) : (
        <table className="customs-table">
          <tbody>
            {data.logins.map((l) => (
              <tr key={l.profile_id}>
                <td>
                  {l.name || l.email}
                  {l.name && <div className="hint">{l.email}</div>}
                </td>
                <td>
                  {l.signatory ? (
                    <span className="pc-pill is-ok">Can sign since {formatDate(l.signatory.granted_at)}</span>
                  ) : (
                    <span className="hint">Cannot sign</span>
                  )}
                </td>
                <td style={{ textAlign: "right" }}>
                  {data.is_admin && (
                    <button
                      type="button"
                      className="btn outline small"
                      disabled={setSig.isPending}
                      onClick={() => toggle(l.profile_id, !l.signatory, l.name || l.email || "this login")}
                    >
                      {l.signatory ? "Revoke" : "Enable signing"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.signatory_history.some((s) => s.revoked_at) && (
        <details style={{ marginTop: 6 }}>
          <summary className="hint" style={{ cursor: "pointer" }}>
            Grant history
          </summary>
          <table className="customs-table">
            <tbody>
              {data.signatory_history.map((s) => (
                <tr key={s.id}>
                  <td>{s.email}</td>
                  <td>
                    Granted {formatDate(s.granted_at)}
                    {s.revoked_at ? `, revoked ${formatDate(s.revoked_at)} (${s.revoke_reason})` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </>
  );
}

function CreditModal({ a, onClose }: { a: ExecutedAgreement; onClose: () => void }) {
  const decide = useCreditDecision();
  const { toast, error } = useToast();
  const f = a.form_data ?? {};
  const [limit, setLimit] = useState(f.credit_amount?.replace(/[^\d.]/g, "") ?? "");
  const [currency, setCurrency] = useState(f.credit_currency || "ZAR");
  const [terms, setTerms] = useState("30 days from statement");
  const [note, setNote] = useState("");

  async function go(approve: boolean) {
    try {
      await decide.mutateAsync({ id: a.id, approve, limit: Number(limit) || undefined, currency, terms, note });
      toast(approve ? "Credit approved" : "Credit application declined");
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save the decision");
    }
  }

  return (
    <Modal
      wide
      title={`Credit application ${a.reference}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" disabled={decide.isPending} onClick={() => go(false)}>
            Decline
          </button>
          <button type="button" className="btn" disabled={decide.isPending} onClick={() => go(true)}>
            Approve
          </button>
        </>
      }
    >
      <table className="customs-table">
        <tbody>
          {CREDIT_FIELDS.filter((c) => f[c.key]).map((c) => (
            <tr key={c.key}>
              <th style={{ width: "40%" }}>{c.label}</th>
              <td>{f[c.key]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        Signed by {a.signer_name}, {a.signer_title} on {utcStamp(a.accepted_at)}.
        {a.credit &&
          ` Current decision: ${a.credit.decision}${a.credit.decision === "approved" ? ` ${currencySymbol(a.credit.credit_currency)} ${Number(a.credit.credit_limit).toLocaleString()}, ${a.credit.payment_terms}` : ""} (${formatDate(a.credit.decided_at)}). A new decision is added; the earlier one stays on record.`}
      </p>
      <div className="pb-grid">
        <div className="field">
          <label>Credit limit</label>
          <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" />
        </div>
        <div className="field">
          <label>Currency</label>
          <input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </div>
        <div className="field">
          <label>Payment terms</label>
          <input value={terms} onChange={(e) => setTerms(e.target.value)} />
        </div>
        <div className="field wide">
          <label>Note to the supplier (required to decline)</label>
          <input value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

function ExecutedSection({ data }: { data: StaffPartnerCompliance }) {
  const addEvent = useAcceptanceEvent();
  const { toast, error } = useToast();
  const [credit, setCredit] = useState<ExecutedAgreement | null>(null);

  async function event(a: ExecutedAgreement, ev: "note" | "correction" | "cancellation" | "revocation") {
    const label = { note: "Note", correction: "Correction", cancellation: "Cancellation", revocation: "Revocation" }[ev];
    const reason = window.prompt(
      ev === "note"
        ? `Add a note to ${a.reference}:`
        : `${label} of ${a.reference}. The signed record is not changed; this is recorded beside it${ev !== "correction" ? " and the acceptance stops counting" : ""}. Reason:`,
    );
    if (!reason?.trim()) return;
    try {
      await addEvent.mutateAsync({ id: a.id, event: ev, reason: reason.trim() });
      toast(`${label} recorded`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }

  async function verify(a: ExecutedAgreement) {
    try {
      const r = await verifyAcceptance(a.id);
      if (r.match) toast(`${a.reference}: integrity check passed (${r.algorithm} matches)`);
      else error(`${a.reference}: integrity check FAILED. The stored record does not match its hash.`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not check");
    }
  }

  if (data.acceptances.length === 0) return <EmptyState>Nothing signed yet.</EmptyState>;
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="customs-table">
        <thead>
          <tr>
            <th>Agreement</th>
            <th>Signed by</th>
            <th>When</th>
            <th>Reference</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.acceptances.map((a) => (
            <tr key={a.id}>
              <td>
                {a.title} <span className="hint">{a.agreement_reference}</span>
                {!a.valid && <span className="pc-req is-warn">No longer in force</span>}
                {a.events.map((x, i) => (
                  <div key={i} className="hint">
                    {x.event}: {x.reason} ({formatDate(x.occurred_at)})
                  </div>
                ))}
              </td>
              <td>
                {a.signer_name}, {a.signer_title}
                <div className="hint">{a.signer_email}</div>
              </td>
              <td>
                {utcStamp(a.accepted_at)}
                <div className="hint" title={a.user_agent ?? ""}>
                  IP {a.ip || "-"} (indicative)
                </div>
              </td>
              <td>{a.reference}</td>
              <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                <button type="button" className="btn outline small" onClick={() => printExecutedCopy(a)}>
                  Download
                </button>{" "}
                <button type="button" className="btn outline small" onClick={() => verify(a)}>
                  Check
                </button>{" "}
                {a.is_credit_form && (
                  <>
                    <button type="button" className={`btn small${a.credit ? " outline" : ""}`} onClick={() => setCredit(a)}>
                      {a.credit
                        ? a.credit.decision === "approved"
                          ? `Approved ${currencySymbol(a.credit.credit_currency)} ${Number(a.credit.credit_limit).toLocaleString()}`
                          : "Declined"
                        : "Review credit"}
                    </button>{" "}
                  </>
                )}
                <select
                  className="merge-code-menu"
                  value=""
                  title="Record against this agreement"
                  onChange={(e) => {
                    const v = e.target.value as "note" | "correction" | "cancellation" | "revocation";
                    if (v) void event(a, v);
                  }}
                >
                  <option value="" disabled>
                    More
                  </option>
                  <option value="note">Add note</option>
                  {data.is_admin && <option value="correction">Record correction</option>}
                  {data.is_admin && <option value="cancellation">Record cancellation</option>}
                  {data.is_admin && <option value="revocation">Record revocation</option>}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {credit && <CreditModal a={credit} onClose={() => setCredit(null)} />}
    </div>
  );
}

export default function PartnerComplianceStaff({ kind, partnerId }: { kind: PartnerKind; partnerId: string }) {
  const q = useStaffPartnerCompliance(kind, partnerId);

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data)
    return (
      <div className="panel">
        <ErrorNote error={q.error} />
        <p className="hint">Supplier compliance needs migration 0306 in Supabase.</p>
      </div>
    );

  const data = q.data;
  return (
    <div className="panel">
      <h3 style={{ marginTop: 0 }}>Compliance</h3>
      {data.current.length === 0 ? (
        <EmptyState>No agreements are in force yet (Settings › Supplier Compliance).</EmptyState>
      ) : (
        <div className="pc-status-row">
          {data.current.map((d) => (
            <div key={d.id} className={`pc-status-card${d.accepted ? " ok" : ""}`}>
              <b>{d.title}</b>
              <span className="hint">{d.reference}</span>
              <span className={`pc-pill ${d.accepted ? "is-ok" : "is-due"}`}>{d.accepted ? "Signed" : "Outstanding"}</span>
              {!d.accepted && d.blocks_portal && <span className="hint">Shipments hidden until signed</span>}
            </div>
          ))}
        </div>
      )}
      <EntitySection kind={kind} partnerId={partnerId} data={data} />
      <SignatoriesSection data={data} />
      <h4>Executed agreements</h4>
      <ExecutedSection data={data} />
    </div>
  );
}
