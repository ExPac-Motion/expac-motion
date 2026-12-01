// Shipment workspace › Motion WMS tab: everything Motion WMS holds for this
// shipment (hubs, receipts, stock on hand, releases). Receipts are created
// and edited with Motion WMS's own receipt form, so whatever is entered here
// is the WMS record itself: one set of data, always in sync both ways.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatDate, formatDateTime } from "../../lib/format";
import { useCan } from "../../lib/hooks";
import { packingTotals, volumetricFactor } from "../../lib/calc";
import { qty, useWmsReceipts, useWmsReleases, type WmsPackage, type WmsReceipt } from "../../lib/wms";
import { useJobHubs, wmsLeg, WMS_LEG_TONE } from "../../lib/wmsSync";
import type { Job } from "../../lib/types";
import { Loading } from "../../components/common";
import { HubsSection } from "./ShipmentHubs";
import { ReceiptEditModal } from "./WmsReceipts";
import { ReceiptStatusBadge, useWmsLookups } from "./shared";

type PackingLine = NonNullable<Parameters<typeof packingTotals>[0]>[number];

export default function ShipmentWms({
  job,
  commodity,
  packing,
}: {
  job: Job;
  commodity: string | null;
  packing: PackingLine[];
}) {
  const can = useCan();
  const lk = useWmsLookups();
  const receiptsQ = useWmsReceipts();
  const releasesQ = useWmsReleases();
  const hubsQ = useJobHubs(job.id);
  const [editing, setEditing] = useState<WmsReceipt | "new" | null>(null);

  const receipts = useMemo(() => (receiptsQ.data ?? []).filter((r) => r.job_id === job.id), [receiptsQ.data, job.id]);
  const receiptIds = useMemo(() => new Set(receipts.map((r) => r.id)), [receipts]);
  const releases = useMemo(
    () =>
      (releasesQ.data ?? []).filter((rl) => rl.job_id === job.id || rl.lines.some((l) => receiptIds.has(l.receipt_id))),
    [releasesQ.data, job.id, receiptIds],
  );

  if (!can("warehouse")) {
    return (
      <div className="panel ws-panel">
        <p className="muted">Your login doesn't have access to Motion WMS.</p>
      </div>
    );
  }
  if (receiptsQ.isLoading || releasesQ.isLoading) return <Loading />;

  // Shipment cargo (quotation packing list) next to what the warehouse measured.
  const pack = packingTotals(packing, volumetricFactor(job.mode));
  const got = receipts.reduce(
    (a, r) => ({
      pieces: a.pieces + Number(r.pieces || 0),
      kg: a.kg + Number(r.gross_kg || 0),
      cbm: a.cbm + Number(r.volume_cbm || 0),
      onHand: a.onHand + Number(r.on_hand || 0),
      onKg: a.onKg + Number(r.on_hand_kg || 0),
      onCbm: a.onCbm + Number(r.on_hand_cbm || 0),
    }),
    { pieces: 0, kg: 0, cbm: 0, onHand: 0, onKg: 0, onCbm: 0 },
  );
  const leg = wmsLeg(job.shipment_status, hubsQ.data ?? []);
  const differs = (a: number, b: number, tol: number) => receipts.length > 0 && Math.abs(a - b) > tol;

  // A new receipt starts from the shipment: customer, first hub, commodity
  // and the packing list as package lines.
  const firstHub = (hubsQ.data ?? []).find((h) => !h.receipt_id) ?? (hubsQ.data ?? [])[0];
  const packages: WmsPackage[] = packing.map((p) => ({
    description: commodity ?? "",
    type: "Cartons",
    qty: Number(p.qty_ctns) || 0,
    length_cm: Number(p.length_cm) || 0,
    width_cm: Number(p.width_cm) || 0,
    height_cm: Number(p.height_cm) || 0,
    actual_kg: Number(p.actual_kg) || 0,
  }));
  const defaults = {
    job_id: job.id,
    client_id: job.client_id,
    ...(firstHub ? { warehouse_id: firstHub.warehouse_id } : {}),
    description: commodity,
    customer_reference: job.reference,
    packages,
    pieces: Math.round(pack.qty),
    gross_kg: Math.round(pack.totalActual * 100) / 100,
    volume_cbm: Math.round(pack.totalCbm * 1000) / 1000,
  };

  return (
    <>
      <div className="panel ws-panel">
        <div className="ws-sec-head">
          <h3>Motion WMS</h3>
          <div style={{ display: "flex", gap: 8 }}>
            <Link className="btn outline" to="/wms?tab=receipts">
              Open Motion WMS
            </Link>
            <button type="button" className="btn" onClick={() => setEditing("new")}>
              + New receipt
            </button>
          </div>
        </div>
        <div className="ws-facts">
          <div>
            <span className="k">WMS status</span>
            <b>
              {leg ? (
                <span className={`badge ${WMS_LEG_TONE[leg.label]}`}>
                  {leg.label}
                  {leg.hub ? `, ${leg.hub}` : ""}
                </span>
              ) : (
                "No hub"
              )}
            </b>
          </div>
          <div>
            <span className="k">Shipment cargo</span>
            <b>
              {qty(pack.qty, 0)} pcs · {qty(pack.totalActual)} kg · {qty(pack.totalCbm, 3)} CBM
            </b>
          </div>
          <div>
            <span className="k">Received in Motion WMS</span>
            <b style={differs(got.pieces, pack.qty, 0) || differs(got.kg, pack.totalActual, 1) ? { color: "var(--orange)" } : undefined}>
              {receipts.length === 0 ? "Not received yet" : `${qty(got.pieces, 0)} pcs · ${qty(got.kg)} kg · ${qty(got.cbm, 3)} CBM`}
            </b>
          </div>
          <div>
            <span className="k">On hand now</span>
            <b>{receipts.length === 0 ? "-" : `${qty(got.onHand, 0)} pcs · ${qty(got.onKg)} kg · ${qty(got.onCbm, 3)} CBM`}</b>
          </div>
          <div>
            <span className="k">Releases</span>
            <b>{releases.length}</b>
          </div>
        </div>
        {differs(got.pieces, pack.qty, 0) && (
          <p className="hint">
            The warehouse counted {qty(got.pieces, 0)} pieces against {qty(pack.qty, 0)} on the shipment. Edit the receipt if the count is wrong.
          </p>
        )}
      </div>

      <div className="panel ws-panel jv-extras">
        <HubsSection job={job} />
      </div>

      <div className="panel ws-panel">
        <div className="ws-sec-head">
          <h3>Warehouse receipts</h3>
        </div>
        {receipts.length === 0 ? (
          <p className="muted">No goods received for this shipment yet. Use + New receipt, or they book in automatically at the hub.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Warehouse</th>
                  <th>Bay</th>
                  <th>Received</th>
                  <th>Pieces</th>
                  <th>Kg</th>
                  <th>CBM</th>
                  <th>On hand</th>
                  <th>Condition</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {receipts.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/wms/receipts/${r.id}`}>{r.receipt_no}</Link>
                      {r.checked_at && <span className="hint"> checked</span>}
                    </td>
                    <td>{lk.whCode(r.warehouse_id)}</td>
                    <td>{lk.locName(r.location_id)}</td>
                    <td>{formatDateTime(r.received_at)}</td>
                    <td>{qty(r.pieces, 0)}</td>
                    <td>{qty(r.gross_kg)}</td>
                    <td>{qty(r.volume_cbm, 3)}</td>
                    <td>{qty(r.on_hand, 0)}</td>
                    <td style={{ textTransform: "capitalize" }}>{r.condition}</td>
                    <td>
                      <ReceiptStatusBadge status={r.status} warehouse={lk.whCode(r.warehouse_id)} />
                    </td>
                    <td>
                      <button type="button" className="btn ghost small" onClick={() => setEditing(r)}>
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="panel ws-panel">
        <div className="ws-sec-head">
          <h3>Warehouse releases</h3>
          <Link className="btn ghost small" to="/wms?tab=release">
            Release in Motion WMS →
          </Link>
        </div>
        {releases.length === 0 ? (
          <p className="muted">Nothing released yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Release</th>
                  <th>Warehouse</th>
                  <th>Released</th>
                  <th>Pieces</th>
                  <th>Collected by</th>
                  <th>Deliver to</th>
                  <th>POD</th>
                </tr>
              </thead>
              <tbody>
                {releases.map((rl) => (
                  <tr key={rl.id}>
                    <td>{rl.release_no}</td>
                    <td>{lk.whCode(rl.warehouse_id)}</td>
                    <td>{formatDate(rl.released_at)}</td>
                    <td>{qty(rl.lines.filter((l) => receiptIds.has(l.receipt_id)).reduce((a, l) => a + Number(l.pieces || 0), 0), 0)}</td>
                    <td>{rl.collected_by || "-"}</td>
                    <td>{rl.deliver_to || "-"}</td>
                    <td>{rl.pod_signed_by ? `${rl.pod_signed_by}${rl.pod_delivered_at ? `, ${formatDate(rl.pod_delivered_at)}` : ""}` : "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editing && (
        <ReceiptEditModal
          receipt={editing === "new" ? null : editing}
          defaults={editing === "new" ? defaults : undefined}
          onClose={() => setEditing(null)}
          onSaved={() => setEditing(null)}
        />
      )}
    </>
  );
}
