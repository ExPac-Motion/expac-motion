// Shipment › Documents: Delivery Release Orders (0326). One per transport
// leg: draft it (nominated transporter, collection warehouse, delivery
// company, references and dates), preview, issue (needs the transporter;
// numbers it, stores a PDF copy on the shipment and logs it), download and
// email it to the transporter.
import { useState } from "react";
import { Link } from "react-router-dom";
import Modal from "../../components/Modal";
import QuickMailModal from "../../components/QuickMailModal";
import { useToast } from "../../components/Toast";
import { useCustomerConsignees } from "../../lib/customers";
import { uploadShipmentDocument } from "../../lib/db";
import {
  EMPTY_DRO,
  RELEASE_STATUSES,
  droPrintPath,
  issueDro,
  markDroEmailed,
  setDroDocument,
  useCancelDro,
  useDeleteDro,
  useJobDros,
  useSaveDro,
  type DeliveryReleaseOrder,
  type DroDraft,
} from "../../lib/dro";
import { formatDate } from "../../lib/format";
import { useQuote, useShipmentDocuments, useTransporters } from "../../lib/hooks";
import { buildPrintSheetPdf, fetchStoredDocument } from "../../lib/shipmentAttachments";
import type { Job, ShipmentDocument } from "../../lib/types";
import { useWmsWarehouses } from "../../lib/wms";

const DRO_DOC_TYPE = "Delivery Release Order";

function base64File(b64: string, name: string): File {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], name, { type: "application/pdf" });
}

function download(b64: string, name: string) {
  const url = URL.createObjectURL(base64File(b64, name));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The issued DRO's PDF, made from its print page and kept on the shipment. */
async function storeIssuedCopy(job: Job, d: DeliveryReleaseOrder, droNo: string): Promise<ShipmentDocument> {
  const pdf = await buildPrintSheetPdf(droPrintPath(job.id, d.id), "Delivery Release Order", droNo);
  const doc = await uploadShipmentDocument(job.id, base64File(pdf.content, `${droNo}.pdf`), DRO_DOC_TYPE, false);
  await setDroDocument(d.id, doc.id);
  return doc;
}

export default function DeliveryReleaseOrders({ job }: { job: Job }) {
  const drosQ = useJobDros(job.id);
  const docsQ = useShipmentDocuments(job.id);
  const del = useDeleteDro();
  const cancel = useCancelDro();
  const { toast, error } = useToast();
  const [editing, setEditing] = useState<DeliveryReleaseOrder | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [mail, setMail] = useState<{ d: DeliveryReleaseOrder; doc: ShipmentDocument } | null>(null);
  const dros = drosQ.data ?? [];
  const docOf = (d: DeliveryReleaseOrder) => docsQ.data?.find((x) => x.id === d.document_id);

  async function run(id: string, fn: () => Promise<void>) {
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
      void drosQ.refetch();
      void docsQ.refetch();
    }
  }

  const issue = (d: DeliveryReleaseOrder) =>
    run(d.id, async () => {
      if (!d.transporter_id) throw new Error("Nominate a transporter before issuing the Delivery Release Order");
      const no = await issueDro(d.id);
      try {
        await storeIssuedCopy(job, d, no);
        toast(`${no} issued; its PDF is saved on the shipment`);
      } catch (e) {
        toast(`${no} issued, but its PDF could not be saved: ${e instanceof Error ? e.message : "unknown error"}. Use Save PDF copy.`);
      }
    });

  /** The stored copy, made now if issuing couldn't save it. */
  async function ensureCopy(d: DeliveryReleaseOrder): Promise<ShipmentDocument> {
    const have = docOf(d);
    if (have) return have;
    return storeIssuedCopy(job, d, d.dro_no ?? "DRO");
  }

  return (
    <div className="panel ws-panel">
      <div className="ws-sec-head">
        <h3>Delivery Release Orders</h3>
        <button type="button" className="btn small" onClick={() => setEditing("new")}>
          + New DRO
        </button>
      </div>
      {drosQ.isLoading ? (
        <p className="hint">Loading…</p>
      ) : drosQ.error ? (
        <p className="hint">{drosQ.error instanceof Error ? drosQ.error.message : "Could not load"}</p>
      ) : dros.length === 0 ? (
        <p className="hint">
          No Delivery Release Orders yet. Add one per transport leg; each is issued to its nominated transporter.
        </p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
            {dros.map((d) => {
              const b = busy === d.id;
              return (
                <div
                  key={d.id}
                  style={{ border: "1px solid var(--line, #e3e3e3)", borderRadius: 8, padding: "8px 12px", fontSize: 13, ...(d.status === "CANCELLED" ? { opacity: 0.55 } : {}) }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 14px", alignItems: "baseline" }}>
                    <b>{d.dro_no ?? "Draft"}</b>
                    <span>{d.leg || "No leg name"}</span>
                    <span>
                      <span className="hint">Transporter </span>
                      {d.transporter_company || <span className="hint">not nominated</span>}
                    </span>
                    <span>
                      {d.collection_company || "—"} → {d.delivery_company || "—"}
                    </span>
                    <span style={{ marginLeft: "auto" }}>
                      {d.status === "DRAFT"
                        ? "Draft"
                        : d.status === "CANCELLED"
                          ? "Cancelled"
                          : `Issued ${formatDate(d.issued_at?.slice(0, 10))}`}
                      {d.emailed_at && (
                        <span className="hint"> · emailed {formatDate(d.emailed_at.slice(0, 10))} to {d.emailed_to}</span>
                      )}
                    </span>
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <Link className="btn outline small" to={droPrintPath(job.id, d.id)} target="_blank" rel="noopener">
                        Preview
                      </Link>
                      {d.status === "DRAFT" && (
                        <>
                          <button type="button" className="btn outline small" onClick={() => setEditing(d)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={b || !d.transporter_id}
                            title={d.transporter_id ? undefined : "Nominate a transporter first"}
                            onClick={() => void issue(d)}
                          >
                            {b ? "Issuing…" : "Issue"}
                          </button>
                          <button
                            type="button"
                            className="btn outline small"
                            disabled={b}
                            onClick={() => {
                              if (!window.confirm("Delete this draft Delivery Release Order?")) return;
                              void run(d.id, () => del.mutateAsync(d));
                            }}
                          >
                            Delete
                          </button>
                        </>
                      )}
                      {d.status === "ISSUED" && (
                        <>
                          <button
                            type="button"
                            className="btn outline small"
                            disabled={b}
                            onClick={() =>
                              void run(d.id, async () => {
                                const pdf = await fetchStoredDocument(await ensureCopy(d));
                                download(pdf.content, `${d.dro_no}.pdf`);
                              })
                            }
                          >
                            {docOf(d) ? "Download PDF" : "Save PDF copy"}
                          </button>
                          <button
                            type="button"
                            className="btn small"
                            disabled={b}
                            onClick={() =>
                              void run(d.id, async () => {
                                setMail({ d, doc: await ensureCopy(d) });
                              })
                            }
                          >
                            Email transporter
                          </button>
                          <button
                            type="button"
                            className="btn outline small"
                            disabled={b}
                            onClick={() => {
                              if (!window.confirm(`Cancel ${d.dro_no}? It stays on record, marked cancelled.`)) return;
                              void run(d.id, () => cancel.mutateAsync(d));
                            }}
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {editing && (
        <DroEditor job={job} existing={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      {mail && (
        <QuickMailModal
          to={mail.d.transporter_email}
          company={mail.d.transporter_company ?? ""}
          name={mail.d.transporter_contact}
          job={{ id: job.id, reference: job.reference }}
          initialSubject={`Delivery Release Order ${mail.d.dro_no} – ${job.reference}`}
          initialBody={
            `<p>Dear ${mail.d.transporter_contact || mail.d.transporter_company || "Sir / Madam"},</p>` +
            `<p>Please find attached Delivery Release Order ${mail.d.dro_no} for shipment ${job.reference}` +
            (mail.d.collection_company ? `, for collection from ${mail.d.collection_company}` : "") +
            (mail.d.collection_date ? ` on ${formatDate(mail.d.collection_date)}` : "") +
            (mail.d.delivery_company ? ` and delivery to ${mail.d.delivery_company}` : "") +
            (mail.d.delivery_date ? ` by ${formatDate(mail.d.delivery_date)}` : "") +
            `.</p><p>Please confirm receipt and the collection time.</p>`
          }
          initialFiles={[{ key: `file-${mail.doc.id}`, label: mail.doc.name, kind: "file", doc: mail.doc }]}
          onSent={(info) => {
            void markDroEmailed(mail.d.id, info.to)
              .catch(() => undefined)
              .finally(() => void drosQ.refetch());
          }}
          onClose={() => setMail(null)}
        />
      )}
    </div>
  );
}

/* ---------- Draft editor ---------- */
function DroEditor({ job, existing, onClose }: { job: Job; existing: DeliveryReleaseOrder | null; onClose: () => void }) {
  const quoteQ = useQuote(job.quote_id ?? undefined);
  const transportersQ = useTransporters();
  const warehousesQ = useWmsWarehouses();
  const consigneesQ = useCustomerConsignees(job.client_id ?? undefined);
  const save = useSaveDro();
  const { toast, error } = useToast();
  const transporters = (transportersQ.data ?? []).slice().sort((a, b) => a.company.localeCompare(b.company));
  const warehouses = (warehousesQ.data ?? []).filter((w) => w.active && !w.in_transit);
  const consignees = consigneesQ.data ?? [];

  const [v, setV] = useState<DroDraft>(() => {
    if (existing) {
      const { id: _i, dro_no: _n, status: _s, issued_at: _a, issued_by: _b, document_id: _d, emailed_at: _e, emailed_to: _t, created_by: _c, created_at: _ca, updated_at: _u, ...rest } = existing;
      return rest;
    }
    return EMPTY_DRO(job.id);
  });
  // A new DRO starts from the quote's transporter and the customer / consignee.
  const [seeded, setSeeded] = useState(!!existing);
  if (!seeded && transportersQ.data && !quoteQ.isLoading && !consigneesQ.isLoading) {
    setSeeded(true);
    const q = quoteQ.data;
    const t = q?.transporter_id ? transportersQ.data.find((x) => x.id === q.transporter_id) : undefined;
    const cons = consignees.find((c) => c.id === q?.client_consignee_id);
    setV((p) => ({
      ...p,
      ...(t ? transporterFields(t) : {}),
      // The transporter's reference is ExPac's shipment number.
      transporter_reference: p.transporter_reference ?? job.reference,
      delivery_company: cons?.company ?? job.client?.company ?? null,
      delivery_address: cons?.address ?? job.client?.address ?? null,
      delivery_contact: cons?.contact ?? job.client?.contact ?? null,
      delivery_phone: cons?.phone ?? (job.client?.company_phone || job.client?.phone) ?? null,
      delivery_reference: job.po_no || q?.customer_reference || null,
      delivery_date: job.provisional_delivery_date ?? null,
    }));
  }

  const set = (p: Partial<DroDraft>) => setV((x) => ({ ...x, ...p }));
  const field = (k: keyof DroDraft, label: string, type: "text" | "date" | "area" = "text") => (
    <div className="field">
      <label>{label}</label>
      {type === "area" ? (
        <textarea rows={2} value={(v[k] as string | null) ?? ""} onChange={(e) => set({ [k]: e.target.value || null })} />
      ) : (
        <input type={type} value={(v[k] as string | null) ?? ""} onChange={(e) => set({ [k]: e.target.value || null })} />
      )}
    </div>
  );

  async function submit() {
    try {
      await save.mutateAsync({ id: existing?.id, values: v });
      toast(existing ? "Draft saved" : "Draft Delivery Release Order added");
      onClose();
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
    }
  }

  return (
    <Modal
      wide
      title={existing ? "Edit Delivery Release Order (draft)" : "New Delivery Release Order"}
      onClose={onClose}
      footer={
        <>
          <span className="hint" style={{ marginRight: "auto" }}>
            Saved as a draft. Issue it from the list once a transporter is nominated.
          </span>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={save.isPending} onClick={() => void submit()}>
            {save.isPending ? "Saving…" : "Save draft"}
          </button>
        </>
      }
    >
      <div className="field">
        <label>Transport leg</label>
        <input
          value={v.leg ?? ""}
          placeholder="e.g. Port to warehouse, Warehouse to customer"
          onChange={(e) => set({ leg: e.target.value || null })}
        />
      </div>

      <h4 style={{ margin: "14px 0 6px" }}>Issued to – nominated transporter</h4>
      <div className="field">
        <label>Transporter (from your transporters)</label>
        <select
          value={v.transporter_id ?? ""}
          onChange={(e) => {
            const t = transporters.find((x) => x.id === e.target.value);
            set(t ? transporterFields(t) : { transporter_id: null });
          }}
        >
          <option value="">Choose a transporter…</option>
          {transporters.map((t) => (
            <option key={t.id} value={t.id}>
              {t.company}
            </option>
          ))}
        </select>
      </div>
      <div className="grid2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 14px" }}>
        {field("transporter_company", "Company name")}
        {field("transporter_contact", "Contact person")}
        {field("transporter_phone", "Telephone")}
        {field("transporter_email", "Email")}
        {field("transporter_reference", "Transporter reference")}
      </div>
      {field("transporter_address", "Physical address", "area")}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 22px", marginTop: 8 }}>
        <div>
          <h4 style={{ margin: "8px 0 6px" }}>Collection warehouse</h4>
          <div className="field">
            <label>Fill from</label>
            <select
              value=""
              onChange={(e) => {
                const val = e.target.value;
                if (val === "shipper" && job.supplier) {
                  set({
                    collection_warehouse_id: null,
                    collection_company: job.supplier.company,
                    collection_address: job.supplier.address ?? null,
                    collection_contact: job.supplier.contact ?? null,
                    collection_phone: job.supplier.phone ?? null,
                  });
                } else if (val.startsWith("wh:")) {
                  const w = warehouses.find((x) => x.id === val.slice(3));
                  if (w) set({ collection_warehouse_id: w.id, collection_company: w.name, collection_address: w.address });
                }
              }}
            >
              <option value="">Pick a warehouse or the shipper…</option>
              {warehouses.map((w) => (
                <option key={w.id} value={`wh:${w.id}`}>
                  Warehouse: {w.name}
                </option>
              ))}
              {job.supplier && <option value="shipper">Shipper: {job.supplier.company}</option>}
            </select>
          </div>
          {field("collection_company", "Warehouse / company name")}
          {field("collection_address", "Physical collection address", "area")}
          {field("collection_contact", "Contact person")}
          {field("collection_phone", "Telephone")}
          {field("collection_reference", "Collection reference")}
          {field("collection_date", "Collection date", "date")}
        </div>
        <div>
          <h4 style={{ margin: "8px 0 6px" }}>Delivery company / consignee</h4>
          <div className="field">
            <label>Fill from</label>
            <select
              value=""
              onChange={(e) => {
                const val = e.target.value;
                if (val === "customer" && job.client) {
                  set({
                    delivery_company: job.client.company,
                    delivery_address: job.client.address ?? null,
                    delivery_contact: job.client.contact ?? null,
                    delivery_phone: job.client.company_phone || job.client.phone || null,
                  });
                } else if (val.startsWith("c:")) {
                  const c = consignees.find((x) => x.id === val.slice(2));
                  if (c) set({ delivery_company: c.company, delivery_address: c.address, delivery_contact: c.contact, delivery_phone: c.phone });
                }
              }}
            >
              <option value="">Pick the customer or a consignee…</option>
              {job.client && <option value="customer">Customer: {job.client.company}</option>}
              {consignees.map((c) => (
                <option key={c.id} value={`c:${c.id}`}>
                  Consignee: {c.company}
                </option>
              ))}
            </select>
          </div>
          {field("delivery_company", "Company / recipient name")}
          {field("delivery_address", "Physical delivery address", "area")}
          {field("delivery_contact", "Contact person")}
          {field("delivery_phone", "Telephone")}
          {field("delivery_reference", "Delivery reference")}
          {field("delivery_date", "Required delivery date", "date")}
        </div>
      </div>

      <div className="field">
        <label>Release status</label>
        <select
          value={v.release_status ?? ""}
          onChange={(e) => set({ release_status: (e.target.value || null) as DroDraft["release_status"] })}
        >
          <option value="">—</option>
          {RELEASE_STATUSES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>Expac Remarks (this DRO only)</label>
        <textarea
          rows={4}
          value={v.remarks ?? ""}
          placeholder="Collection instructions, delivery instructions, special handling"
          onChange={(e) => set({ remarks: e.target.value || null })}
        />
      </div>
    </Modal>
  );
}

function transporterFields(t: { id: string; company: string; address?: string | null; contact: string | null; phone: string | null; email: string | null }): Partial<DroDraft> {
  return {
    transporter_id: t.id,
    transporter_company: t.company,
    transporter_address: t.address ?? null,
    transporter_contact: t.contact,
    transporter_phone: t.phone,
    transporter_email: t.email,
  };
}
