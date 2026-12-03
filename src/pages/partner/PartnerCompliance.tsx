// Supplier portal › Compliance (0255, Phase 1 in 0306): the Document Vault.
// 1. Company legal details: submitted by the supplier, verified by ExPac.
// 2. Agreements to sign: the server prepares the exact text (placeholders
//    filled in) and a review token; an authorised signatory confirms the
//    declaration and signs. Users without signing authority can ask for help.
// 3. Executed agreements: every signed version, downloadable from the
//    permanent snapshot.
import { useState, type FormEvent } from "react";
import { ErrorNote, Loading, PageHeader } from "../../components/common";
import { useToast } from "../../components/Toast";
import { formatDate } from "../../lib/format";
import {
  COUNTRIES,
  CREDIT_FIELDS,
  EMPTY_ENTITY,
  ENTITY_FIELDS,
  ENTITY_STATUS_LABEL,
  legalHtml,
  needsSigning,
  printExecutedCopy,
  useAcceptAgreement,
  useAgreementReview,
  usePartnerCompliance,
  useRequestSigningHelp,
  useSubmitLegalEntity,
  utcStamp,
  vatText,
  type AgreementReview,
  type EntityFields,
  type ExecutedAgreement,
  type PartnerCompliance as PartnerComplianceData,
  type PartnerComplianceDoc,
} from "../../lib/compliance";

const ENTITY_PILL: Record<string, string> = {
  verified: "is-ok",
  pending_verification: "is-due",
  changes_pending: "is-due",
  rejected: "is-due",
  not_submitted: "is-due",
};

function EntityForm({ initial, onDone }: { initial: EntityFields; onDone: () => void }) {
  const submit = useSubmitLegalEntity();
  const { toast, error } = useToast();
  const [f, setF] = useState<EntityFields>(initial);
  const set = <K extends keyof EntityFields>(k: K, v: EntityFields[K]) => setF((x) => ({ ...x, [k]: v }));
  async function go(e: FormEvent) {
    e.preventDefault();
    try {
      await submit.mutateAsync(f);
      toast("Sent to ExPac for verification");
      onDone();
    } catch (err) {
      error(err instanceof Error ? err.message : "Could not send");
    }
  }
  return (
    <form onSubmit={go}>
      <div className="pb-grid">
        {ENTITY_FIELDS.filter((x) => x.key !== "vat_number").map((x) => (
          <div key={x.key} className={`field${x.key.includes("address") || x.key === "legal_name" ? " wide" : ""}`}>
            <label>
              {x.label}
              {x.required ? " *" : ""}
            </label>
            <input
              required={x.required}
              list={x.key === "country" ? "pc-countries" : undefined}
              value={(f[x.key] as string | null) ?? ""}
              onChange={(e) => set(x.key, e.target.value as never)}
            />
          </div>
        ))}
        <div className="field">
          <label>VAT / tax registration number{f.vat_not_applicable ? "" : " *"}</label>
          <input
            required={!f.vat_not_applicable}
            disabled={f.vat_not_applicable}
            value={f.vat_not_applicable ? "" : f.vat_number ?? ""}
            onChange={(e) => set("vat_number", e.target.value)}
          />
        </div>
        <label className="pc-agree" style={{ alignSelf: "end" }}>
          <input type="checkbox" checked={f.vat_not_applicable} onChange={(e) => set("vat_not_applicable", e.target.checked)} />
          <span>Not VAT / tax registered</span>
        </label>
      </div>
      <datalist id="pc-countries">
        {COUNTRIES.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      <p className="hint">ExPac checks these details before they can be used in an agreement. Your registered legal name is the name on your company registration, not your trading name.</p>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <button type="button" className="btn outline" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn" disabled={submit.isPending}>
          {submit.isPending ? "Sending…" : "Send to ExPac for verification"}
        </button>
      </div>
    </form>
  );
}

function EntityCard({ data }: { data: PartnerComplianceData }) {
  const preview = !!data.preview;
  const e = data.entity;
  const [editing, setEditing] = useState(false);
  const shown: EntityFields = e.pending ?? e;
  const hasValues = !!shown.legal_name;
  return (
    <div className="pc-card open">
      <div className="pc-card-head" style={{ cursor: "default" }}>
        <div>
          <div className="pc-title">Company legal details</div>
          <div className="hint">The registered legal entity that signs ExPac's agreements.</div>
        </div>
        <div className="pc-state">
          <span className={`pc-pill ${ENTITY_PILL[e.status] ?? ""}`}>{ENTITY_STATUS_LABEL[e.status]}</span>
        </div>
      </div>
      <div className="pc-body">
        {e.status === "rejected" && e.last_rejection && (
          <div className="pc-decision is-declined">Not accepted by ExPac{e.last_rejection.note ? `: ${e.last_rejection.note}` : "."} Please correct and send again.</div>
        )}
        {e.status === "changes_pending" && (
          <div className="pc-decision is-pending">
            Your proposed changes are waiting for ExPac. Your verified details below stay in use until they are approved.
          </div>
        )}
        {e.status === "pending_verification" && <div className="pc-decision is-pending">ExPac is verifying these details.</div>}
        {editing ? (
          <EntityForm initial={{ ...EMPTY_ENTITY, ...(e.verified_at ? e : shown) }} onDone={() => setEditing(false)} />
        ) : (
          <>
            {hasValues && (
              <table className="customs-table">
                <tbody>
                  {ENTITY_FIELDS.map((x) => {
                    const src: EntityFields = e.status === "changes_pending" ? e : shown;
                    const v = x.key === "vat_number" ? vatText(src) : (src[x.key] as string | null);
                    return v ? (
                      <tr key={x.key}>
                        <th style={{ width: "38%" }}>{x.label}</th>
                        <td>{v}</td>
                      </tr>
                    ) : null;
                  })}
                </tbody>
              </table>
            )}
            {!e.pending && !preview && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                <button type="button" className={`btn${hasValues ? " outline small" : ""}`} onClick={() => setEditing(true)}>
                  {hasValues ? "Propose changes" : "Enter company details"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function HelpPanel({ doc }: { doc: PartnerComplianceDoc }) {
  const help = useRequestSigningHelp();
  const { toast, error } = useToast();
  const [msg, setMsg] = useState("");
  const [sent, setSent] = useState(false);
  return (
    <div className="pc-decision is-pending">
      <p style={{ marginTop: 0 }}>
        Only a representative authorised by ExPac can sign agreements for your company. Ask your company's authorised
        representative to sign in, or ask ExPac to enable signing for the right person.
      </p>
      {sent ? (
        <b>ExPac has been asked to help.</b>
      ) : (
        <div style={{ display: "flex", gap: 8 }}>
          <input placeholder="Optional message, e.g. who should sign" value={msg} onChange={(e) => setMsg(e.target.value)} style={{ flex: 1 }} />
          <button
            type="button"
            className="btn small"
            disabled={help.isPending}
            onClick={async () => {
              try {
                await help.mutateAsync({ documentId: doc.id, message: msg });
                setSent(true);
                toast("ExPac has been asked to help");
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not send");
              }
            }}
          >
            Ask ExPac
          </button>
        </div>
      )}
    </div>
  );
}

function SignPanel({ doc, r, preview }: { doc: PartnerComplianceDoc; r: AgreementReview; preview?: boolean }) {
  const accept = useAcceptAgreement();
  const { toast, error } = useToast();
  const [read, setRead] = useState(false);
  const [authority, setAuthority] = useState(false);
  const [consent, setConsent] = useState(false);
  const [emailOk, setEmailOk] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (preview || !r.review_token) return;
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    const form: Record<string, string> = {};
    if (doc.is_credit_form) for (const c of CREDIT_FIELDS) if (get(c.key)) form[c.key] = get(c.key);
    try {
      const res = await accept.mutateAsync({
        documentId: doc.id,
        reviewToken: r.review_token,
        name: get("name"),
        designation: get("designation"),
        signature: get("signature"),
        emailConfirmed: emailOk,
        read,
        authority,
        consent,
        form,
      });
      toast(`${doc.reference} signed. Your acceptance reference is ${res.reference}.`);
    } catch (err) {
      error(err instanceof Error ? err.message : "Could not sign");
    }
  }

  const groups = [...new Set(CREDIT_FIELDS.map((c) => c.group))];
  return (
    <form className="pc-accept" onSubmit={submit}>
      <fieldset disabled={preview} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      {doc.is_credit_form &&
        groups.map((g) => (
          <fieldset key={g} className="pc-group">
            <legend>{g}</legend>
            <div className="pb-grid">
              {CREDIT_FIELDS.filter((c) => c.group === g).map((c) => (
                <div key={c.key} className={`field${c.wide ? " wide" : ""}`}>
                  <label>
                    {c.label}
                    {c.required ? " *" : ""}
                  </label>
                  <input
                    name={c.key}
                    required={c.required}
                    defaultValue={
                      c.key === "registered_name" ? r.entity.legal_name ?? "" : c.key === "registration_no" ? r.entity.registration_number ?? "" : c.key === "credit_currency" ? "ZAR" : ""
                    }
                  />
                </div>
              ))}
            </div>
          </fieldset>
        ))}
      <fieldset className="pc-group">
        <legend>Accept & Sign</legend>
        <table className="customs-table" style={{ marginBottom: 10 }}>
          <tbody>
            <tr>
              <th style={{ width: "38%" }}>Supplier (registered legal name)</th>
              <td>{r.entity.legal_name}</td>
            </tr>
            <tr>
              <th>Registration number, country</th>
              <td>
                {r.entity.registration_number}, {r.entity.country}
              </td>
            </tr>
          </tbody>
        </table>
        <div className="pb-grid">
          <div className="field">
            <label>Your full name *</label>
            <input name="name" required autoComplete="name" />
          </div>
          <div className="field">
            <label>Your designation *</label>
            <input name="designation" required autoComplete="organization-title" placeholder="e.g. Director" />
          </div>
          <div className="field wide">
            <label>Your email address (from your login)</label>
            <input value={r.signer_email ?? ""} readOnly />
          </div>
        </div>
        <label className="pc-agree">
          <input type="checkbox" checked={emailOk} onChange={(e) => setEmailOk(e.target.checked)} />
          <span>This is my email address.</span>
        </label>
        <div className="pc-doc" style={{ margin: "10px 0" }}>
          <p>
            <b>Declaration:</b> {r.declaration.text}
          </p>
        </div>
        <label className="pc-agree">
          <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} />
          <span>I have read and understood this Agreement.</span>
        </label>
        <label className="pc-agree">
          <input type="checkbox" checked={authority} onChange={(e) => setAuthority(e.target.checked)} />
          <span>
            I am duly authorised to enter into this Agreement on behalf of <b>{r.entity.legal_name}</b>.
          </span>
        </label>
        <label className="pc-agree">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>I agree to sign this Agreement electronically.</span>
        </label>
        <div className="field" style={{ marginTop: 10 }}>
          <label>Typed electronic signature: type your full name *</label>
          <input name="signature" required className="pc-sig-input" />
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="submit" className="btn" disabled={!(read && authority && consent && emailOk) || accept.isPending}>
            {accept.isPending ? "Signing…" : "Accept & Sign Agreement"}
          </button>
        </div>
      </fieldset>
      </fieldset>
    </form>
  );
}

function Review({ doc, canSign, preview }: { doc: PartnerComplianceDoc; canSign: boolean; preview?: boolean }) {
  const q = useAgreementReview(doc.id);
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorNote error={q.error} />;
  const r = q.data;
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        {doc.reference} · version {doc.version} · {doc.draft ? "draft, not published" : `published ${formatDate(doc.published_at)}`}
      </p>
      <div className="pc-doc" dangerouslySetInnerHTML={{ __html: legalHtml(r.body) }} />
      {r.accepted ? null : preview ? (
        <>
          {r.missing.length > 0 && (
            <div className="pc-decision is-pending">
              The supplier can sign once the following is in place: <b>{r.missing.join(", ")}</b>.
            </div>
          )}
          <SignPanel doc={doc} r={r} preview />
        </>
      ) : !canSign ? (
        <HelpPanel doc={doc} />
      ) : r.missing.length > 0 ? (
        <div className="pc-decision is-pending">
          This agreement can be signed once the following is in place: <b>{r.missing.join(", ")}</b>.
          {r.entity.status !== "verified" && " Enter or confirm your company legal details above."}
        </div>
      ) : (
        <SignPanel doc={doc} r={r} />
      )}
    </>
  );
}

function ExecutedList({ items }: { items: ExecutedAgreement[] }) {
  if (!items.length) return <p className="hint">Nothing signed yet.</p>;
  return (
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
        {items.map((a) => (
          <tr key={a.id}>
            <td>
              {a.title} <span className="hint">{a.agreement_reference}</span>
              {!a.valid && <span className="pc-req is-warn">No longer in force</span>}
              {a.credit && (
                <div className="hint">
                  {a.credit.decision === "approved"
                    ? `Credit approved: ${a.credit.credit_currency} ${Number(a.credit.credit_limit).toLocaleString()}, ${a.credit.payment_terms}`
                    : `Credit not approved${a.credit.note ? `: ${a.credit.note}` : ""}`}
                </div>
              )}
            </td>
            <td>
              {a.signer_name}, {a.signer_title}
            </td>
            <td>{utcStamp(a.accepted_at)}</td>
            <td>{a.reference}</td>
            <td style={{ textAlign: "right" }}>
              <button type="button" className="btn outline small" onClick={() => printExecutedCopy(a)}>
                Download
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function PartnerCompliance(_props: { company?: string }) {
  const q = usePartnerCompliance();
  const [openId, setOpenId] = useState<string | null>(null);

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data)
    return (
      <>
        <PageHeader eyebrow="Document Vault" title="Compliance" />
        <ErrorNote error={q.error} />
      </>
    );

  const data = q.data;
  const docs = data.documents;
  const blocking = docs.filter((d) => d.blocks_portal && needsSigning(d));
  const open = openId === null ? blocking[0] ?? null : docs.find((d) => d.id === openId) ?? null;

  return (
    <>
      <PageHeader eyebrow="Document Vault" title="Compliance" />
      {data.preview && (
        <div className="pc-decision is-pending">
          <b>Preview.</b> This is the supplier's Compliance page. Drafts are included and marked Draft preview so you can see
          how they will look once published; suppliers never see drafts. Nothing can be signed or submitted here.
        </div>
      )}
      {data.ok && !data.preview && blocking.length > 0 && data.sign_by && (
        <div className="pc-gate">
          <b>
            Please sign {blocking.map((d) => d.title).join(" and ")} by {formatDate(data.sign_by)}.
          </b>
          <span>
            Your portal stays fully open until then. If {blocking.length > 1 ? "they are" : "it is"} not signed by that date,
            your shipments, customs files and documents close until your authorised representative signs.
          </span>
        </div>
      )}
      {(!data.ok || data.preview) && blocking.length > 0 && (
        <div className="pc-gate">
          <b>Please sign {blocking.map((d) => d.title).join(" and ")} to open your portal.</b>
          <span>
            ExPac shares its customers' details and shipment documents with you. Your shipments, customs files and documents
            open as soon as {blocking.length > 1 ? "they are" : "it is"} signed by your authorised representative.
          </span>
        </div>
      )}
      {!data.preview && !data.can_sign && docs.some(needsSigning) && (
        <p className="hint">You can read these agreements. Signing is done by your company's authorised representative.</p>
      )}
      <div className="pc-list">
        <EntityCard data={data} />
        {docs.length === 0 ? (
          <p className="hint">There are no agreements for you to sign at the moment.</p>
        ) : (
          docs.map((d) => {
            const due = needsSigning(d);
            return (
              <div key={d.id} className={`pc-card${open?.id === d.id ? " open" : ""}`}>
                <button type="button" className="pc-card-head" onClick={() => setOpenId(open?.id === d.id ? "" : d.id)}>
                  <div>
                    <div className="pc-title">
                      {d.title}
                      {d.blocks_portal && <span className="pc-req">Required</span>}
                    </div>
                    <div className="hint">{d.summary || d.category}</div>
                  </div>
                  <div className="pc-state">
                    <span className={`pc-pill ${d.draft ? "" : due ? "is-due" : "is-ok"}`}>
                      {d.draft ? "Draft preview" : due ? "To sign" : `Signed v${d.version}`}
                    </span>
                    <span className="hint">{d.reference}</span>
                  </div>
                </button>
                {open?.id === d.id && (
                  <div className="pc-body">
                    <Review doc={d} canSign={data.can_sign} preview={data.preview} />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
      <h3>Executed agreements</h3>
      <ExecutedList items={data.history} />
    </>
  );
}
