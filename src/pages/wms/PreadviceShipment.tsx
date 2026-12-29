// The shipment a pre-advice becomes (0339): the mode / route fields shared by
// Book (before the goods arrive) and Receive, and the Book dialog.
import { useState } from "react";
import Modal from "../../components/Modal";
import PortCodeInput, { PortCodeList } from "../../components/PortCodeInput";
import { useToast } from "../../components/Toast";
import { useSuppliers } from "../../lib/hooks";
import { shipmentNoFor, useBookPreadvice } from "../../lib/preadviceShipment";
import { QUOTE_MODES, type QuoteMode, type Supplier } from "../../lib/types";
import type { WmsPreadvice } from "../../lib/wms";

export interface ShipmentRoute {
  mode: QuoteMode | "";
  origin: string;
  destination: string;
}
export const routeOf = (p: WmsPreadvice | undefined): ShipmentRoute => ({ mode: (p?.planned_mode as QuoteMode | null | undefined) ?? "", origin: "", destination: "" });

/** The supplier record the customer's typed name belongs to, if any. */
export function matchSupplier(name: string | null, suppliers: Pick<Supplier, "id" | "company">[]): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return (name && suppliers.find((s) => key(s.company ?? "") === key(name))?.id) || null;
}

export function ShipmentRouteFields({ value, onChange }: { value: ShipmentRoute; onChange: (v: ShipmentRoute) => void }) {
  return (
    <div className="grid3">
      <PortCodeList />
      <div className="field">
        <label>Freight mode</label>
        <select value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as QuoteMode | "" })}>
          <option value="">Pick a mode</option>
          {QUOTE_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label>Origin/Port of Load</label>
        <PortCodeInput
          value={value.origin}
          onChange={(origin) => onChange({ ...value, origin })}
          mode={value.mode || "Air Freight (AIR)"}
          placeholder="CNSHA, Shanghai, China"
        />
      </div>
      <div className="field">
        <label>Destination/Port of Discharge</label>
        <PortCodeInput
          value={value.destination}
          onChange={(destination) => onChange({ ...value, destination })}
          mode={value.mode || "Air Freight (AIR)"}
          placeholder="ZADUR, Durban, South Africa"
        />
      </div>
    </div>
  );
}

export function BookPreadviceModal({ preadvice: p, customer, onClose }: { preadvice: WmsPreadvice; customer: string; onClose: () => void }) {
  const { toast, error } = useToast();
  const suppliersQ = useSuppliers();
  const book = useBookPreadvice();
  const [route, setRoute] = useState<ShipmentRoute>(() => routeOf(p));
  const supplierId = matchSupplier(p.supplier, suppliersQ.data ?? []);

  function submit() {
    if (!route.mode) return error("Pick the freight mode");
    book.mutate(
      { preadvice: p, shipment: { ...route, mode: route.mode, supplierId } },
      {
        onSuccess: (r) => {
          toast(`Shipment ${r.reference} created`);
          onClose();
        },
        onError: (e) => error(e.message),
      },
    );
  }

  return (
    <Modal wide title={`Book ${p.preadvice_no} as shipment ${shipmentNoFor(p, route.mode)}`} onClose={book.isPending ? () => undefined : onClose}>
      <p>
        <b>{customer}</b>
        {p.supplier ? `, from ${p.supplier}` : ""}
        {p.description ? `, ${p.description}` : ""}
      </p>
      <ShipmentRouteFields value={route} onChange={setRoute} />
      <p className="hint">
        Creates the shipment and its quotation with the packages from the pre-advice. Charges start empty, add them on the quotation.
        {p.supplier && !suppliersQ.isLoading && !supplierId ? ` ${p.supplier} is not on Suppliers yet, so the shipper stays blank.` : ""}
      </p>
      <div className="modal-foot-row">
        <button type="button" className="btn outline" onClick={onClose} disabled={book.isPending}>
          Cancel
        </button>
        <button type="button" className="btn" onClick={submit} disabled={book.isPending || suppliersQ.isLoading}>
          {book.isPending ? "Creating…" : "Create shipment"}
        </button>
      </div>
    </Modal>
  );
}
