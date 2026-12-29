// Shipment › Cargo on a master › Make direct: a house leaves the master and
// becomes a direct shipment. A supplier house gets a new shipment (a copy of
// the master's quote with the house's cargo); a house shipment already is one
// and only comes off the master.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import Modal from "../../components/Modal";
import { useToast } from "../../components/Toast";
import { useJobHouses } from "../../lib/houses";
import type { MasterCargoHouse } from "../../lib/masterCargo";
import { useHouseToDirect, useSetMaster } from "../../lib/masters";
import type { Job } from "../../lib/types";

const fmt = (v: number, dp: number) => v.toLocaleString("en-ZA", { maximumFractionDigits: dp });

export default function MakeDirectModal({
  job,
  house,
  invoiced,
  onClose,
}: {
  job: Job;
  house: MasterCargoHouse;
  invoiced: boolean;
  onClose: () => void;
}) {
  const { toast, error } = useToast();
  const navigate = useNavigate();
  const housesQ = useJobHouses(job.id);
  const make = useHouseToDirect();
  const takeOff = useSetMaster();
  const [withCharges, setWithCharges] = useState(false);
  const done = make.data;
  const supplier = house.kind === "supplier";
  const busy = make.isPending || takeOff.isPending;
  const c = house.counted;

  function submit() {
    if (!supplier) {
      takeOff.mutate(
        { jobIds: [house.id], masterId: null },
        { onSuccess: () => (toast(`${house.house_no} is a direct shipment now`), onClose()), onError: (e) => error(e.message) },
      );
      return;
    }
    const row = housesQ.data?.find((h) => h.id === house.id);
    if (!row) return error("House not found, refresh the page");
    // The received figures where checked in, as the master counts them.
    make.mutate(
      { house: { ...row, pieces: c.pieces, gross_kg: c.kg, volume_cbm: c.cbm }, master: { quote_id: job.quote_id }, withCharges },
      { onError: (e) => error(e.message) },
    );
  }

  if (done)
    return (
      <Modal title={`${done.reference} created`} onClose={onClose}>
        <p>
          {house.house_no} is off {job.reference} and is now direct shipment <b>{done.reference}</b>.
        </p>
        <p className="hint">
          {withCharges ? "Check the charges on its quotation" : "Its quotation has no charges yet, add them"}, then use Update quote from houses on{" "}
          {job.reference} so the master is no longer quoted for this cargo.
        </p>
        <div className="modal-foot-row">
          <button type="button" className="btn outline" onClick={onClose}>
            Stay on {job.reference}
          </button>
          <button type="button" className="btn outline" onClick={() => navigate(`/quotes/${done.quoteId}`)}>
            Open quotation
          </button>
          <button type="button" className="btn" onClick={() => (onClose(), navigate(`/jobs/${done.jobId}`))}>
            Open shipment
          </button>
        </div>
      </Modal>
    );

  return (
    <Modal title={`Make ${house.house_no} a direct shipment`} onClose={busy ? () => undefined : onClose}>
      <p>
        <b>{house.supplier ?? "Supplier not set"}</b>, {fmt(c.pieces, 0)} pcs, {fmt(c.kg, 2)} kg, {fmt(c.cbm, 3)} CBM
        {house.receipts.length > 0 && `, ${house.receipts.map((r) => r.receipt_no).join(", ")}`}
      </p>
      {supplier ? (
        <>
          <p className="hint">
            It comes off {job.reference} and gets its own shipment number and quotation, with its warehouse receipts and documents. The vessel, container
            and dates start empty, as it no longer travels with the master.
          </p>
          <label className="check">
            <input type="checkbox" checked={withCharges} onChange={(e) => setWithCharges(e.target.checked)} /> Copy the master's charges to its quotation
          </label>
        </>
      ) : (
        <p className="hint">It keeps its own shipment number and quotation, and comes off {job.reference}. Check its vessel, container and dates afterwards.</p>
      )}
      {invoiced && <p className="ms-note warn">{job.reference} is already invoiced, with this cargo on it.</p>}
      <div className="modal-foot-row">
        <button type="button" className="btn outline" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn" onClick={submit} disabled={busy || (supplier && !housesQ.data)}>
          {busy ? "Working…" : "Make direct shipment"}
        </button>
      </div>
    </Modal>
  );
}
