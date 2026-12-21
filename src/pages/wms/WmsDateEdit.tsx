import { useState } from "react";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { useToast } from "../../components/Toast";
import { supabase } from "../../lib/supabase";
import { useWmsMutation, wmsDb, type WmsReceipt, type WmsRelease, type WmsReleaseHeader } from "../../lib/wms";
import { LocationOptions, orNull, useWmsLookups } from "./shared";

const pad = (n: number) => String(n).padStart(2, "0");
/** ISO timestamp -> local yyyy-mm-dd and hh:mm. */
function splitLocal(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const d = new Date(iso);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}
/** Local date + time back to an ISO timestamp. */
function joinLocal(date: string, time: string): string {
  return new Date(`${date}T${time || "00:00"}:00`).toISOString();
}

/** Date and time fields, side by side (dd/mm/yyyy date input). */
export function DateTimeFields({
  label,
  date,
  time,
  onDate,
  onTime,
}: {
  label: string;
  date: string;
  time: string;
  onDate: (v: string) => void;
  onTime: (v: string) => void;
}) {
  return (
    <>
      <div className="field">
        <label>{label} date</label>
        <DateInput value={date} onChange={(v) => v && onDate(v)} />
      </div>
      <div className="field">
        <label>{label} time</label>
        <input type="time" value={time} onChange={(e) => onTime(e.target.value)} />
      </div>
    </>
  );
}

/** Correct when and where goods were received, also after they were released.
 *  The stock history follows: the receipt line takes the new date, and a new
 *  location moves the receipt with its release lines (0328). */
export function ReceivedAtModal({ receipt, onClose }: { receipt: WmsReceipt; onClose: () => void }) {
  const { toast, error } = useToast();
  const lk = useWmsLookups();
  const init = splitLocal(receipt.received_at);
  const [date, setDate] = useState(init.date);
  const [time, setTime] = useState(init.time);
  const [loc, setLoc] = useState(receipt.location_id ?? "");
  const save = useWmsMutation(async (v: { iso: string; loc: string | null }) => {
    if (v.loc !== receipt.location_id) {
      const { error: e } = await supabase.rpc("wms_set_receipt_location", { p_receipt: receipt.id, p_location: v.loc });
      if (e) throw new Error(e.message);
    }
    if (v.iso !== receipt.received_at) {
      const { error: e } = await supabase.from("wms_receipts").update({ received_at: v.iso }).eq("id", receipt.id);
      if (e) throw new Error(e.message);
    }
  });
  return (
    <Modal title={`Received date and location, ${receipt.receipt_no}`} onClose={onClose}>
      <div className="grid3">
        <DateTimeFields label="Received" date={date} time={time} onDate={setDate} onTime={setTime} />
        <div className="field">
          <label>Location</label>
          <select value={loc} onChange={(e) => setLoc(e.target.value)}>
            <option value="">Unassigned</option>
            <LocationOptions locations={lk.locations} warehouseId={receipt.warehouse_id} />
          </select>
        </div>
      </div>
      <p className="hint">If the goods were already released, the release moves to this location with them.</p>
      <div className="modal-foot-row">
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn"
          disabled={!date || save.isPending}
          onClick={() =>
            save.mutate({ iso: joinLocal(date, time), loc: loc || null }, {
              onSuccess: () => {
                toast("Receipt saved");
                onClose();
              },
              onError: (e) => error(e.message),
            })
          }
        >
          {save.isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}

/** Edit a release after it was booked: date and time, collection and delivery
 *  details. The goods and pieces stay as released (undo the release to change
 *  those). The stock history follows the new date (trg_wms_release_date_sync). */
export function EditReleaseModal({ release: r, onClose }: { release: WmsRelease; onClose: () => void }) {
  const { toast, error } = useToast();
  const init = splitLocal(r.released_at);
  const [date, setDate] = useState(init.date);
  const [time, setTime] = useState(init.time);
  const [h, setH] = useState<WmsReleaseHeader>({
    collected_by: r.collected_by,
    vehicle_reg: r.vehicle_reg,
    driver_id_no: r.driver_id_no,
    outbound_ref: r.outbound_ref,
    deliver_to: r.deliver_to,
    notes: r.notes,
  });
  const setHf = (k: keyof WmsReleaseHeader, v: string) => setH((p) => ({ ...p, [k]: orNull(v) }));
  const save = useWmsMutation((patch: Partial<WmsReleaseHeader>) => wmsDb.updateRelease(r.id, patch));

  return (
    <Modal title={`Edit ${r.release_no}`} onClose={onClose} wide>
      <div className="grid4">
        <DateTimeFields label="Released" date={date} time={time} onDate={setDate} onTime={setTime} />
        <div className="field">
          <label>Collected by</label>
          <input value={h.collected_by ?? ""} onChange={(e) => setHf("collected_by", e.target.value)} />
        </div>
        <div className="field">
          <label>Vehicle reg</label>
          <input value={h.vehicle_reg ?? ""} onChange={(e) => setHf("vehicle_reg", e.target.value)} />
        </div>
      </div>
      <div className="grid4">
        <div className="field">
          <label>Driver ID no</label>
          <input value={h.driver_id_no ?? ""} onChange={(e) => setHf("driver_id_no", e.target.value)} />
        </div>
        <div className="field">
          <label>Outbound ref</label>
          <input value={h.outbound_ref ?? ""} onChange={(e) => setHf("outbound_ref", e.target.value)} placeholder="Waybill / DN" />
        </div>
      </div>
      <div className="grid2">
        <div className="field">
          <label>Deliver to</label>
          <textarea rows={2} value={h.deliver_to ?? ""} onChange={(e) => setHf("deliver_to", e.target.value)} />
        </div>
        <div className="field">
          <label>Notes</label>
          <textarea rows={2} value={h.notes ?? ""} onChange={(e) => setHf("notes", e.target.value)} />
        </div>
      </div>
      <p className="hint">The goods and pieces stay as released. To change those, undo the release and book it again.</p>
      <div className="modal-foot-row">
        <button type="button" className="btn outline" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn"
          disabled={!date || save.isPending}
          onClick={() =>
            save.mutate(
              { ...h, released_at: joinLocal(date, time) },
              {
                onSuccess: () => {
                  toast(`${r.release_no} saved`);
                  onClose();
                },
                onError: (e) => error(e.message),
              },
            )
          }
        >
          {save.isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}
