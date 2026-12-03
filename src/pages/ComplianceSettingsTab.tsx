// Settings › Supplier Compliance (0255, Phase 1 in 0306): the agreements
// suppliers sign in the supplier portal. Staff edit drafts; an
// administrator publishes, retires or archives. A published version never
// changes (database guard): amend by creating a new version. Placeholders
// come from the server's allowlist; unknown ones block publishing.
import { useMemo, useRef, useState } from "react";
import Modal from "../components/Modal";
import DateInput from "../components/DateInput";
import MergeCodeMenu from "../components/MergeCodeMenu";
import { EmptyState, ErrorNote, Loading } from "../components/common";
import { useToast } from "../components/Toast";
import { formatDate } from "../lib/format";
import { PARTNER_LABEL } from "../lib/tariff";
import {
  ALL_PARTNER_KINDS,
  DOC_STATUS_LABEL,
  badTokens,
  legalHtml,
  placeholderCodes,
  previewTokens,
  useComplianceAdmin,
  useDeleteComplianceDraft,
  usePublishComplianceDocument,
  useSaveComplianceDocument,
  useSetDeclaration,
  useSetPrefixes,
  useWithdrawDocument,
  type ComplianceAdmin,
  type ComplianceDocument,
  type DocStatus,
  type Placeholder,
} from "../lib/compliance";

type Draft = Pick<
  ComplianceDocument,
  "kind" | "version" | "title" | "summary" | "body" | "required_for" | "blocks_portal" | "effective_mode" | "effective_date"
> & { id?: string };

const STATUS_PILL: Record<DocStatus, string> = {
  draft: "is-due",
  published: "is-ok",
  superseded: "",
  retired: "",
  archived: "",
};

function Editor({
  draft,
  label,
  placeholders,
  onClose,
}: {
  draft: Draft;
  label: string;
  placeholders: Placeholder[];
  onClose: () => void;
}) {
  const save = useSaveComplianceDocument();
  const { toast, error } = useToast();
  const [d, setD] = useState<Draft>(draft);
  const [preview, setPreview] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const bad = useMemo(() => badTokens(d.body, placeholders), [d.body, placeholders]);
  const codes = useMemo(() => placeholderCodes(placeholders), [placeholders]);

  async function onSave() {
    try {
      await save.mutateAsync(d);
      toast("Draft saved");
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }

  return (
    <Modal
      wide
      title={`${label}, version ${d.version} (draft)`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={() => setPreview((v) => !v)}>
            {preview ? "Edit text" : "Preview"}
          </button>
          <button type="button" className="btn" disabled={save.isPending || !d.title.trim()} onClick={onSave}>
            {save.isPending ? "Saving…" : "Save draft"}
          </button>
        </>
      }
    >
      <div className="pb-grid">
        <div className="field">
          <label>Title</label>
          <input value={d.title} onChange={(e) => set("title", e.target.value)} />
        </div>
        <div className="field">
          <label>Short description (shown to suppliers)</label>
          <input value={d.summary ?? ""} onChange={(e) => set("summary", e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label>Who must accept it</label>
        <div className="pc-kinds">
          {ALL_PARTNER_KINDS.map((k) => (
            <label key={k} className="pc-agree">
              <input
                type="checkbox"
                checked={d.required_for.includes(k)}
                onChange={(e) =>
                  set("required_for", e.target.checked ? [...d.required_for, k] : d.required_for.filter((x) => x !== k))
                }
              />
              <span>{PARTNER_LABEL[k]}</span>
            </label>
          ))}
        </div>
      </div>
      <label className="pc-agree">
        <input type="checkbox" checked={d.blocks_portal} onChange={(e) => set("blocks_portal", e.target.checked)} />
        <span>
          <b>Required before the supplier sees shipments</b> (their portal shows nothing about customers or shipments
          until they accept it)
        </span>
      </label>
      <div className="pb-grid">
        <div className="field">
          <label>Effective date</label>
          <select value={d.effective_mode} onChange={(e) => set("effective_mode", e.target.value as Draft["effective_mode"])}>
            <option value="on_acceptance">On electronic acceptance (the signing date)</option>
            <option value="fixed">A fixed date</option>
          </select>
        </div>
        {d.effective_mode === "fixed" && (
          <div className="field">
            <label>Fixed effective date</label>
            <DateInput value={d.effective_date ?? ""} onChange={(v) => set("effective_date", v || null)} />
          </div>
        )}
      </div>
      {preview ? (
        <div className="pc-doc pc-doc-preview" dangerouslySetInnerHTML={{ __html: legalHtml(previewTokens(d.body, placeholders)) }} />
      ) : (
        <div className="field">
          <label className="pc-editor-label">
            <span>Text: start a line with "## " for a heading; leave a blank line between paragraphs</span>
            <MergeCodeMenu targetRef={bodyRef} codes={codes} onChange={(v) => set("body", v)} title="Insert a placeholder" />
          </label>
          <textarea ref={bodyRef} className="pc-editor" value={d.body} onChange={(e) => set("body", e.target.value)} rows={22} />
        </div>
      )}
      {bad.length > 0 ? (
        <div className="pc-decision is-declined">
          Unknown or invalid placeholders (this version can't be published until they are fixed): <b>{bad.join(", ")}</b>
        </div>
      ) : (
        <p className="hint" style={{ margin: "6px 0 0" }}>
          Placeholders look like <code>{"{{ supplier.legal_name }}"}</code>. Use the "{"{ }"} code" menu to insert one.
        </p>
      )}
    </Modal>
  );
}

function AdminPanel({ data }: { data: ComplianceAdmin }) {
  const setDecl = useSetDeclaration();
  const setPre = useSetPrefixes();
  const { toast, error } = useToast();
  const [decl, setDeclText] = useState(data.declaration?.text ?? "");
  const [agr, setAgr] = useState(data.settings?.agreement_ref_prefix ?? "EXP");
  const [acc, setAcc] = useState(data.settings?.acceptance_ref_prefix ?? "ACC");
  return (
    <details className="pc-admin-kind">
      <summary className="pc-admin-head" style={{ cursor: "pointer" }}>
        <b>Declaration and references</b>
        <span className="hint">
          Declaration version {data.declaration?.version ?? "-"} · references {data.settings?.agreement_ref_prefix}-NDA-V001,{" "}
          {data.settings?.acceptance_ref_prefix}-{new Date().getFullYear()}-000001
        </span>
      </summary>
      <div className="field">
        <label>Acceptance declaration (shown in full and stored with every signature)</label>
        <textarea rows={4} value={decl} onChange={(e) => setDeclText(e.target.value)} disabled={!data.is_admin} />
      </div>
      {data.is_admin && (
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
          <button
            type="button"
            className="btn small"
            disabled={setDecl.isPending || decl.trim() === (data.declaration?.text ?? "")}
            onClick={async () => {
              if (!window.confirm("Save this wording as a new declaration version? Signatures already given keep their wording.")) return;
              try {
                const v = await setDecl.mutateAsync(decl);
                toast(`Declaration version ${v} saved`);
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not save");
              }
            }}
          >
            Save as new version
          </button>
        </div>
      )}
      <div className="pb-grid">
        <div className="field">
          <label>Agreement reference prefix</label>
          <input value={agr} onChange={(e) => setAgr(e.target.value.toUpperCase())} disabled={!data.is_admin} />
        </div>
        <div className="field">
          <label>Acceptance reference prefix</label>
          <input value={acc} onChange={(e) => setAcc(e.target.value.toUpperCase())} disabled={!data.is_admin} />
        </div>
      </div>
      {data.is_admin && (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn small outline"
            disabled={setPre.isPending}
            onClick={async () => {
              try {
                await setPre.mutateAsync({ agreement: agr, acceptance: acc });
                toast("Prefixes saved. Published references are unchanged.");
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not save");
              }
            }}
          >
            Save prefixes
          </button>
        </div>
      )}
      {!data.is_admin && <p className="hint">Only an administrator can change these.</p>}
    </details>
  );
}

export default function ComplianceSettingsTab() {
  const q = useComplianceAdmin();
  const publish = usePublishComplianceDocument();
  const remove = useDeleteComplianceDraft();
  const withdraw = useWithdrawDocument();
  const { toast, error } = useToast();
  const [editing, setEditing] = useState<{ draft: Draft; label: string } | null>(null);
  const [viewing, setViewing] = useState<ComplianceDocument | null>(null);

  if (q.isLoading) return <Loading />;
  if (q.error || !q.data)
    return (
      <div className="panel">
        <ErrorNote error={q.error} />
        <p className="hint">Supplier compliance needs migration 0306 in Supabase.</p>
      </div>
    );

  const data = q.data;
  const rows = data.documents;
  const placeholders = data.placeholders;
  const cats = data.categories.filter((c) => c.active || rows.some((r) => r.kind === c.key));

  async function onPublish(d: ComplianceDocument) {
    const replaces = rows.some((r) => r.kind === d.kind && r.status === "published");
    const msg = `Publish ${d.reference} (${d.title})? It can never be changed afterwards.${
      replaces ? " It replaces the current version and every supplier is asked to accept it again." : " Suppliers will be asked to accept it."
    }${d.blocks_portal ? " Their shipments are hidden until they do." : ""}`;
    if (!window.confirm(msg)) return;
    try {
      await publish.mutateAsync(d.id);
      toast(`${d.reference} published`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not publish");
    }
  }

  async function onWithdraw(d: ComplianceDocument, event: "retired" | "archived") {
    const reason = window.prompt(
      `${event === "retired" ? "Retire" : "Archive"} ${d.reference}? Suppliers will no longer be asked to accept it; signed copies stay. Reason:`,
    );
    if (!reason?.trim()) return;
    try {
      await withdraw.mutateAsync({ id: d.id, event, reason: reason.trim() });
      toast(`${d.reference} ${event}`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }

  function newVersion(kind: string, label: string) {
    const latest = rows.filter((r) => r.kind === kind).sort((a, b) => b.version - a.version)[0];
    setEditing({
      label,
      draft: {
        kind,
        version: (latest?.version ?? 0) + 1,
        title: latest?.title ?? label,
        summary: latest?.summary ?? "",
        body: latest?.body ?? "",
        required_for: latest?.required_for ?? ALL_PARTNER_KINDS,
        blocks_portal: latest?.blocks_portal ?? kind === "nda",
        effective_mode: latest?.effective_mode ?? "on_acceptance",
        effective_date: null,
      },
    });
  }

  return (
    <div className="panel">
      <h3 style={{ marginTop: 0 }}>Supplier compliance agreements</h3>
      <p className="hint" style={{ marginTop: 0 }}>
        The agreements suppliers sign on the supplier portal. Staff edit drafts; an administrator publishes them. A published
        version can never be changed: create a new version, and every supplier is asked to accept it again. See who signed
        what on each supplier's record › Compliance.
      </p>
      <AdminPanel data={data} />
      {cats.map((c) => {
        const versions = rows.filter((r) => r.kind === c.key);
        const current = versions.find((v) => v.status === "published");
        const hasDraft = versions.some((v) => v.status === "draft");
        return (
          <div key={c.key} className="pc-admin-kind">
            <div className="pc-admin-head">
              <div>
                <b>{c.label}</b> <span className="hint">({c.ref_code})</span>
                <span className="hint">
                  {current ? ` · current: ${current.reference}, published ${formatDate(current.published_at)}` : " · none in force"}
                </span>
              </div>
              {!hasDraft && (
                <button type="button" className="btn outline small" onClick={() => newVersion(c.key, c.label)}>
                  {versions.length ? "New version" : "Create"}
                </button>
              )}
            </div>
            {versions.length === 0 ? (
              <EmptyState>No agreement yet.</EmptyState>
            ) : (
              <table className="customs-table">
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td style={{ width: 130 }}>{v.reference}</td>
                      <td>
                        {v.title}
                        {v.blocks_portal && <span className="pc-req">Required</span>}
                        {v.body.startsWith("DRAFT") && <span className="pc-req is-warn">Draft text: legal review</span>}
                        {v.status === "draft" && v.bad_tokens.length > 0 && <span className="pc-req is-warn">Invalid placeholders</span>}
                        {v.acceptances > 0 && <span className="hint"> · {v.acceptances} signed</span>}
                      </td>
                      <td style={{ width: 120 }}>
                        <span className={`pc-pill ${STATUS_PILL[v.status]}`}>{DOC_STATUS_LABEL[v.status]}</span>
                      </td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        {v.status === "draft" ? (
                          <>
                            <button type="button" className="btn outline small" onClick={() => setEditing({ draft: v, label: c.label })}>
                              Edit
                            </button>{" "}
                            <button
                              type="button"
                              className="btn outline small"
                              onClick={async () => {
                                if (!window.confirm(`Delete draft ${v.reference}?`)) return;
                                try {
                                  await remove.mutateAsync(v.id);
                                } catch (e) {
                                  error(e instanceof Error ? e.message : "Could not delete");
                                }
                              }}
                            >
                              Delete
                            </button>{" "}
                            {data.is_admin && (
                              <button
                                type="button"
                                className="btn small"
                                onClick={() => onPublish(v)}
                                disabled={publish.isPending || v.bad_tokens.length > 0}
                                title={v.bad_tokens.length ? `Fix: ${v.bad_tokens.join(", ")}` : undefined}
                              >
                                Publish
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            <button type="button" className="btn outline small" onClick={() => setViewing(v)}>
                              View
                            </button>
                            {data.is_admin && v.status === "published" && (
                              <>
                                {" "}
                                <button type="button" className="btn outline small" onClick={() => onWithdraw(v, "retired")}>
                                  Retire
                                </button>
                              </>
                            )}
                            {data.is_admin && v.status !== "archived" && (
                              <>
                                {" "}
                                <button type="button" className="btn outline small" onClick={() => onWithdraw(v, "archived")}>
                                  Archive
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
      {editing && (
        <Editor draft={editing.draft} label={editing.label} placeholders={placeholders} onClose={() => setEditing(null)} />
      )}
      {viewing && (
        <Modal wide title={`${viewing.reference}: ${viewing.title}`} onClose={() => setViewing(null)}>
          <p className="hint" style={{ marginTop: 0 }}>
            {DOC_STATUS_LABEL[viewing.status]} · published {formatDate(viewing.published_at)} · effective{" "}
            {viewing.effective_mode === "fixed" ? formatDate(viewing.effective_date) : "on acceptance"}
            {viewing.events
              .filter((e) => e.event !== "published")
              .map((e) => ` · ${e.event} ${formatDate(e.occurred_at)}${e.reason ? ` (${e.reason})` : ""}`)
              .join("")}
          </p>
          <div className="pc-doc pc-doc-preview" dangerouslySetInnerHTML={{ __html: legalHtml(previewTokens(viewing.body, placeholders)) }} />
        </Modal>
      )}
    </div>
  );
}
