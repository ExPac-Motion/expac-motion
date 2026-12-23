import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  useAgents,
  useClearingAgents,
  useDestinationAgents,
  useTransporters,
  useClients,
  useCompanySettings,
  useMyProfile,
  useDocumentTypes,
  useJobTracking,
  useJobs,
  useProfiles,
  useQuote,
} from "../lib/hooks";
import { COMPANY } from "../lib/company";
import { useCustomerConsignees } from "../lib/customers";
import { droInfoRows, labelledBlock, partyBlock, shipmentInfoRows, shipmentPartyRows } from "../lib/docTemplates";
import { useDro, type DroDraft } from "../lib/dro";
import { useDocRemarks, useSaveDocRemarks } from "../lib/docRemarks";
import Modal from "../components/Modal";
import { useToast } from "../components/Toast";
import { useState } from "react";
import { formatDate } from "../lib/format";
import { packageTypeOf, type Contact } from "../lib/types";
import { packingRow, packingTotals, volumetricFactor } from "../lib/calc";
import { PreAlertDetails, PreAlertInstructions, type PreAlertData } from "./shipments/PreAlertSections";
import BackButton from "../components/BackButton";
import AwbInstructionPage from "./shipments/AwbInstructionPage";

function n2(v: number | string | null | undefined): string {
  return (Number(v) || 0).toLocaleString("en-ZA", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

type HandoverKind = "agent" | "transporter" | "clearing_agent" | "destination_agent";
const HANDOVER_LABEL: Record<HandoverKind, string> = {
  agent: "Agent",
  transporter: "Transporter",
  clearing_agent: "Clearing Agent",
  destination_agent: "Destination Agent",
};

/** A shipment document by its slug: the two air waybill instructions print the
 *  user's own templates, every other document the ExPac letterhead below. */
export default function ShipmentDocPrintPage() {
  const { id, doc } = useParams();
  if (doc === "mawb-instruction" || doc === "hawb-instruction") {
    return <AwbInstructionPage key={doc} jobId={id} slug={doc} />;
  }
  return <LetterheadDocPage />;
}

/**
 * Generic operational-document letterhead shared by every Document Vault
 * document type: shipment info + packing list + a Received By / Name & Last
 * Name / Signature / Date / Remarks sign-off block. Print-to-PDF only, same
 * pattern as QuotePrintPage, save the PDF, then attach it to an email or
 * upload it via the shipment's Documents section.
 */
function LetterheadDocPage() {
  const { id, doc } = useParams();
  const navigate = useNavigate();
  const { data: jobs, isLoading } = useJobs();
  const { data: settings } = useCompanySettings();
  const job = jobs?.find((j) => j.id === id);
  const quoteQ = useQuote(job?.quote_id ?? undefined);
  const consigneesQ = useCustomerConsignees(job?.client_id ?? undefined);
  const consignee = consigneesQ.data?.find((c) => c.id === quoteQ.data?.client_consignee_id);
  const profilesQ = useProfiles();
  const trackingQ = useJobTracking();
  const packingRows = quoteQ.data?.packing_list_items ?? [];
  const vFactor = volumetricFactor(job?.mode);
  const pack = packingTotals(packingRows, vFactor);
  // Titles as edited in Document Vault › Document titles (0140).
  const def = useDocumentTypes().find((d) => d.slug === doc);
  const preAlert = def?.layout === "pre-alert";
  // Import Pre-Alert only: the importer's customs code / VAT and who signs it.
  const clientsQ = useClients();
  const meQ = useMyProfile();
  // Booking Confirmation (layout "handover"): the partner on the quote the
  // shipment is handed over to. ?to=<kind> picks one; defaults to the first
  // assigned in Agent → Transporter → Clearing Agent → Destination Agent order.
  const handover = def?.layout === "handover";
  const [search, setSearch] = useSearchParams();
  const agentsQ = useAgents();
  const transportersQ = useTransporters();
  const clearingQ = useClearingAgents();
  const destQ = useDestinationAgents();
  const q = quoteQ.data;
  const handoverOptions: { kind: HandoverKind; partner: Contact }[] = (
    [
      ["agent", q?.agent_id, agentsQ.data],
      ["transporter", q?.transporter_id, transportersQ.data],
      ["clearing_agent", q?.clearing_agent_id, clearingQ.data],
      ["destination_agent", q?.destination_agent_id, destQ.data],
    ] as [HandoverKind, string | null | undefined, Contact[] | undefined][]
  ).flatMap(([kind, pid, list]) => {
    const partner = pid ? list?.find((c) => c.id === pid) : undefined;
    return partner ? [{ kind, partner }] : [];
  });
  const handoverTo =
    handoverOptions.find((o) => o.kind === search.get("to")) ?? handoverOptions[0] ?? null;
  const partnersLoading =
    agentsQ.isLoading || transportersQ.isLoading || clearingQ.isLoading || destQ.isLoading;
  // Delivery Release Order (0326): ?dro=<id> prints that DRO; without it, a
  // draft from the shipment (the quote's transporter, the consignee).
  const isDro = doc === "delivery-release-order";
  const droId = isDro ? search.get("dro") : null;
  const droQ = useDro(droId);
  // Expac Remarks (0327): this document's own, else the shipment's Remarks.
  const remarksQ = useDocRemarks(job?.id, doc);
  const saveRemarks = useSaveDocRemarks();
  const { toast, error: toastError } = useToast();
  const [remarksEdit, setRemarksEdit] = useState<string | null>(null);

  const company = settings
    ? {
        logoPrint: COMPANY.logoPrint,
        headerName: settings.legal_name,
        headerLine1: `Reg No: ${settings.reg_no}  ·  Vat No: ${settings.vat_no}  ·  Tel: ${settings.tel}`,
        headerEmail: `Email: ${settings.email}`,
        headerLine2: settings.postal_address,
      }
    : COMPANY;

  if (isLoading) return <div className="center-note">Loading shipment…</div>;
  if (!job) return <div className="center-note">Shipment not found</div>;
  if (!def) return <div className="center-note">Unknown document type</div>;
  if (droId && !droQ.isLoading && !droQ.data) {
    return <div className="center-note">Delivery Release Order not found</div>;
  }

  // What the DRO prints: the saved DRO, else defaults from the shipment.
  const quoteTransporter = q?.transporter_id ? transportersQ.data?.find((t) => t.id === q.transporter_id) : undefined;
  const dro: (Partial<DroDraft> & { dro_no: string | null; issued_at: string | null; status?: string }) | null = isDro
    ? (droQ.data ?? {
        dro_no: null,
        issued_at: null,
        transporter_company: quoteTransporter?.company ?? null,
        transporter_address: quoteTransporter?.address ?? null,
        transporter_contact: quoteTransporter?.contact ?? null,
        transporter_phone: quoteTransporter?.phone ?? null,
        transporter_email: quoteTransporter?.email ?? null,
        delivery_company: consignee?.company ?? job.client?.company ?? null,
        delivery_address: consignee?.address ?? job.client?.address ?? null,
        delivery_contact: consignee?.contact ?? job.client?.contact ?? null,
        delivery_phone: consignee?.phone ?? (job.client?.company_phone || job.client?.phone) ?? null,
      })
    : null;

  const preparedBy = profilesQ.data?.find(
    (p) => p.id === quoteQ.data?.sales_person_id,
  )?.full_name;
  const tracking = trackingQ.data?.find((t) => t.job_id === job.id);
  // A saved DRO prints its own remarks only (no warehouse / delivery address
  // typed into the shipment's Remarks); every other document prints its own,
  // or the shipment's Remarks while it has none.
  const ownRemarks = remarksQ.data;
  const remarksText = droQ.data
    ? (droQ.data.remarks ?? "")
    : ownRemarks
      ? (ownRemarks.remarks ?? "")
      : (job.ops_remarks ?? "");
  const remarksIsDefault = !droQ.data && !ownRemarks;

  async function saveOwnRemarks(value: string | null) {
    try {
      await saveRemarks.mutateAsync({ jobId: job!.id, slug: doc!, remarks: value });
      toast(value === null ? "Back to the shipment's Remarks" : "Expac Remarks saved for this document");
      setRemarksEdit(null);
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Could not save");
    }
  }

  const rows = dro
    ? droInfoRows(
        job,
        quoteQ.data,
        {
          dro_no: dro.dro_no,
          issued_at: dro.issued_at,
          release_status: dro.release_status ?? null,
          collection_date: dro.collection_date ?? null,
          delivery_date: dro.delivery_date ?? null,
        },
        preparedBy,
      )
    : shipmentInfoRows(job, quoteQ.data, preparedBy, tracking);
  const pa: PreAlertData | null = preAlert
    ? {
        job,
        importer: clientsQ.data?.find((c) => c.id === job.client_id) ?? null,
        clearingAgent: quoteQ.data?.clearing_agent?.company ?? null,
        packages: pack.qty || pack.pcs,
        massKg: pack.totalActual,
        signatory: meQ.data ?? null,
      }
    : null;

  return (
    <div className="qs-wrap">
      <div className="qs-toolbar">
        <BackButton onClick={() => navigate(-1)} />
        {handover && handoverOptions.length > 1 && (
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
            Handed over to
            <select
              className="input"
              value={handoverTo?.kind ?? ""}
              onChange={(e) => setSearch({ to: e.target.value }, { replace: true })}
            >
              {handoverOptions.map((o) => (
                <option key={o.kind} value={o.kind}>
                  {HANDOVER_LABEL[o.kind]}: {o.partner.company}
                </option>
              ))}
            </select>
          </label>
        )}
        {!preAlert && !droQ.data && (
          <button
            type="button"
            className="btn outline"
            title={remarksIsDefault ? "This document shows the shipment's Remarks" : "This document has its own Expac Remarks"}
            onClick={() => setRemarksEdit(remarksText)}
          >
            Edit Expac Remarks
          </button>
        )}
        {droQ.data && droQ.data.status === "DRAFT" && (
          <span className="hint">Expac Remarks: edit them on the shipment&apos;s DRO</span>
        )}
        <button className="btn" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>

      {remarksEdit !== null && (
        <Modal
          wide
          title={`Expac Remarks – ${def.title}`}
          onClose={() => setRemarksEdit(null)}
          footer={
            <>
              {!remarksIsDefault && (
                <button
                  type="button"
                  className="btn outline"
                  style={{ marginRight: "auto" }}
                  disabled={saveRemarks.isPending}
                  onClick={() => void saveOwnRemarks(null)}
                >
                  Use the shipment&apos;s Remarks
                </button>
              )}
              <button type="button" className="btn outline" onClick={() => setRemarksEdit(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                disabled={saveRemarks.isPending}
                onClick={() => void saveOwnRemarks(remarksEdit)}
              >
                {saveRemarks.isPending ? "Saving…" : "Save for this document"}
              </button>
            </>
          }
        >
          <p className="hint" style={{ marginTop: 0 }}>
            {remarksIsDefault
              ? `This ${def.title} shows the shipment's Remarks. Saving gives this document its own; the shipment's other documents are not changed.`
              : `These remarks print on this shipment's ${def.title} only.`}
          </p>
          <textarea rows={10} style={{ width: "100%" }} value={remarksEdit} onChange={(e) => setRemarksEdit(e.target.value)} />
        </Modal>
      )}

      <div
        className="qs-sheet"
        // Everything this sheet shows has loaded -- the Shipment Comms
        // "Attach document" PDF capture waits for this before rendering.
        data-ready={
          settings && !quoteQ.isLoading && !profilesQ.isLoading && !trackingQ.isLoading &&
          (!preAlert || (!clientsQ.isLoading && !meQ.isLoading)) &&
          (!handover || !partnersLoading) &&
          (!isDro || (!droQ.isLoading && !transportersQ.isLoading && !consigneesQ.isLoading)) &&
          !remarksQ.isLoading
            ? "1"
            : undefined
        }
      >
        <div className="qs-companyhead">
          <img
            className="logo"
            src={company.logoPrint}
            alt="ExPac"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
            }}
          />
          <div className="qs-companyhead-text">
            <div className="name">
              {def.title.toUpperCase()}
              <br />
              {company.headerName}
            </div>
            <div className="lines">{company.headerLine1}</div>
            <div className="lines">
              {company.headerEmail}&nbsp; &middot; &nbsp;{company.headerLine2}
            </div>
          </div>
        </div>

        {dro && (
          <>
            {dro.status === "CANCELLED" && (
              <p style={{ color: "#b42318", fontWeight: 700, fontSize: 12, margin: "4px 0" }}>CANCELLED: this Delivery Release Order is no longer valid.</p>
            )}
            <div className="qs-bar">Issued To – Nominated Transporter</div>
            <div className="qs-info" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <div>
                <div className="k">Transporter</div>
                <div className="v" style={{ whiteSpace: "pre-line" }}>
                  {dro.transporter_company
                    ? labelledBlock(dro.transporter_company, [
                        ["Add:", dro.transporter_address],
                        ["Attn:", dro.transporter_contact],
                        ["Tel:", dro.transporter_phone],
                        ["Email:", dro.transporter_email],
                      ])
                    : "No transporter nominated"}
                </div>
              </div>
              <div>
                <div className="k">Transporter Reference</div>
                <div className="v">{dro.transporter_reference || job.reference}</div>
              </div>
            </div>

            <div className="qs-bar">Collection &amp; Delivery Information</div>
            <div className="qs-info" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <div>
                <div className="k">Collection Warehouse</div>
                <div className="v" style={{ whiteSpace: "pre-line" }}>
                  {labelledBlock(dro.collection_company, [
                    ["Add:", dro.collection_address],
                    ["Attn:", dro.collection_contact],
                    ["Tel:", dro.collection_phone],
                    ["Collection Ref:", dro.collection_reference],
                    ["Collection Date:", dro.collection_date ? formatDate(dro.collection_date) : null],
                  ])}
                </div>
              </div>
              <div>
                <div className="k">Delivery Company / Consignee</div>
                <div className="v" style={{ whiteSpace: "pre-line" }}>
                  {labelledBlock(dro.delivery_company, [
                    ["Add:", dro.delivery_address],
                    ["Attn:", dro.delivery_contact],
                    ["Tel:", dro.delivery_phone],
                    ["Delivery Ref:", dro.delivery_reference],
                    ["Required Delivery Date:", dro.delivery_date ? formatDate(dro.delivery_date) : null],
                  ])}
                </div>
              </div>
            </div>
          </>
        )}

        <div className="qs-bar">Shipment Information</div>
        {/* Shipper + Consignee on their own two-column top row; pre-line prints
            company / address / tel on separate lines. Not on the DRO, whose
            Collection & Delivery Information takes their place. */}
        {!dro && (
        <div
          className="qs-info"
          style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 4 }}
        >
          {shipmentPartyRows(job, consignee).map(([k, v]) => (
            <div key={k}>
              <div className="k">{k}</div>
              <div className="v" style={{ whiteSpace: "pre-line" }}>
                {v}
              </div>
            </div>
          ))}
        </div>
        )}
        {/* Four equal columns; with the same gap as the 1fr 1fr row above,
            column 3 (Port of Load) starts exactly under Customer / Consignee. */}
        <div className="qs-info" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
          {rows.map(([k, v]) => (
            <div key={k}>
              <div className="k">{k}</div>
              <div className="v">{v}</div>
            </div>
          ))}
        </div>

        {pa && <PreAlertDetails {...pa} />}

        {handover && (
          <>
            <div className="qs-bar">
              Handed Over To{handoverTo ? ` (${HANDOVER_LABEL[handoverTo.kind]})` : ""}
            </div>
            <div className="qs-info" style={{ gridTemplateColumns: "1fr 1fr" }}>
              <div>
                <div className="k">{handoverTo ? HANDOVER_LABEL[handoverTo.kind] : "Supplier"}</div>
                <div className="v" style={{ whiteSpace: "pre-line" }}>
                  {handoverTo
                    ? partyBlock(
                        handoverTo.partner.company,
                        handoverTo.partner.address,
                        handoverTo.partner.contact,
                        handoverTo.partner.phone,
                      )
                    : "No agent assigned on this shipment's quote"}
                </div>
              </div>
              <div>
                <div className="k">Email</div>
                <div className="v">{handoverTo?.partner.email || "—"}</div>
              </div>
            </div>
          </>
        )}

        {def.showNotes && (
          <>
            <div className="qs-bar">{def.notesLabel ?? def.title}</div>
            <p style={{ fontSize: 11, margin: 0, whiteSpace: "pre-line" }}>
              {job.notes || "—"}
            </p>
          </>
        )}

        <div className="qs-bar">Packing List Information</div>
        {packingRows.length > 0 ? (
          <>
            <table className="qs-pk">
              <colgroup>
                {Array.from({ length: 10 }).map((_, i) => (
                  <col key={i} style={{ width: "9.3%" }} />
                ))}
                <col style={{ width: "7%" }} />
              </colgroup>
              <thead>
                <tr>
                  <th>L<br />(cm)</th>
                  <th>W<br />(cm)</th>
                  <th>H<br />(cm)</th>
                  <th>Act<br />(Kg)</th>
                  <th>Qty<br />(Pcs)</th>
                  <th>Qty<br />({packageTypeOf(quoteQ.data?.package_type).short})</th>
                  <th>CBM<br />({packageTypeOf(quoteQ.data?.package_type).one})</th>
                  <th>Volume<br />(Kg)</th>
                  <th>Ttl<br />(Cbm)</th>
                  <th>Ttl Act<br />(Kg)</th>
                  <th>Ttl Vol<br />(Kg)</th>
                </tr>
              </thead>
              <tbody>
                {packingRows.map((p, i) => {
                  const r = packingRow(p, vFactor);
                  return (
                    <tr key={String(p.id ?? i)}>
                      <td>{n2(p.length_cm)}</td>
                      <td>{n2(p.width_cm)}</td>
                      <td>{n2(p.height_cm)}</td>
                      <td>{n2(p.actual_kg)}</td>
                      <td>{n2(p.qty_pcs)}</td>
                      <td>{n2(p.qty_ctns)}</td>
                      <td>{n2(r.cbm)}</td>
                      <td>{n2(r.volumeKg)}</td>
                      <td>{n2(r.totalCbm)}</td>
                      <td>{n2(r.totalActual)}</td>
                      <td>{n2(r.totalVolume)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4}>Totals</td>
                  <td>{n2(pack.pcs)}</td>
                  <td>{n2(pack.qty)}</td>
                  <td />
                  <td />
                  <td>{n2(pack.totalCbm)}</td>
                  <td>{n2(pack.totalActual)}</td>
                  <td>{n2(pack.totalVolume)}</td>
                </tr>
              </tfoot>
            </table>
            <div className="qs-pksum">
              <div>
                <span className="k">Total Act (KGS)</span> <b>{n2(pack.totalActual)}</b>
              </div>
              <div>
                <span className="k">Volume (KGS)</span> <b>{n2(pack.totalVolume)}</b>
              </div>
              <div>
                <span className="k">Chg Vol (CBM)</span>{" "}
                <b className="hl">{n2(pack.totalCbm)}</b>
              </div>
              <div>
                <span className="k">Chg Weight (KGS)</span>{" "}
                <b className="hl">{n2(pack.chargeable)}</b>
              </div>
            </div>
          </>
        ) : (
          <p className="hint">No packing list on record for this shipment.</p>
        )}

        {pa ? (
          <PreAlertInstructions {...pa} />
        ) : (
          <>
            <div className="qs-bar">Expac Remarks</div>
            <p style={{ fontSize: 11, margin: 0, whiteSpace: "pre-line" }}>
              {remarksText || "—"}
            </p>

            {!handover && (
            <>
            <div className="qs-bar">Received By</div>
            {dro ? (
            <div className="qs-sig">
              {[
                "Receiving Company",
                "Received By (Name & Surname)",
                "Signature",
                "Delivery Date & Time",
                "Quantity Received",
                "Cargo Condition",
              ].map((l) => (
                <div key={l} className="qs-sig-field">
                  <label>{l}</label>
                  <div className="line" />
                </div>
              ))}
              <div className="qs-sig-field wide">
                <label>Transporter Remarks</label>
                <div className="line tall" />
              </div>
            </div>
            ) : (
            <div className="qs-sig">
              <div className="qs-sig-field">
                <label>Received By</label>
                <div className="line" />
              </div>
              <div className="qs-sig-field">
                <label>Name &amp; Last Name</label>
                <div className="line" />
              </div>
              <div className="qs-sig-field">
                <label>Signature</label>
                <div className="line" />
              </div>
              <div className="qs-sig-field">
                <label>Date</label>
                <div className="line" />
              </div>
              <div className="qs-sig-field wide">
                <label>Customer Remarks</label>
                <div className="line tall" />
              </div>
            </div>
            )}
            </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
