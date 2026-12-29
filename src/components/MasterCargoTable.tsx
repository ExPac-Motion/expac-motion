// Shipment › Cargo on a master with houses: the master's cargo built from its
// houses, origin warehouse receipts where received and declared figures
// otherwise, next to what the quote still says.
import { Link } from "react-router-dom";
import { volumetricFactor } from "../lib/calc";
import { addCargo, NO_CARGO, type CargoTot, type MasterCargo, type MasterCargoHouse } from "../lib/masterCargo";

const fmt = (v: number, dp: number) => v.toLocaleString("en-ZA", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const differs = (a: CargoTot, b: CargoTot) => a.pieces !== b.pieces || Math.abs(a.kg - b.kg) > 0.005 || Math.abs(a.cbm - b.cbm) > 0.0005;

export default function MasterCargoTable({
  cargo,
  mode,
  commodity,
  incoterms,
  hasQuote,
  parties,
  onMakeDirect,
}: {
  cargo: MasterCargo;
  mode: string;
  commodity: string | null | undefined;
  incoterms: string | null | undefined;
  hasQuote: boolean;
  /** Master shipper to consignee. */
  parties: string;
  /** Takes a house off the master as a direct shipment. */
  onMakeDirect: (h: MasterCargoHouse) => void;
}) {
  const factor = volumetricFactor(mode);
  const total = cargo.houses.reduce((t, h) => addCargo(t, h.counted), NO_CARGO);
  const received = cargo.houses.filter((h) => h.receipts.length > 0).length;
  const off = hasQuote && differs(total, cargo.quoted);
  const row = (t: CargoTot) => (
    <>
      <td className="num">{fmt(t.pieces, 0)}</td>
      <td className="num">{fmt(t.kg, 2)}</td>
      <td className="num">{fmt(t.cbm, 3)}</td>
      <td className="num">{fmt(t.cbm * factor, 2)}</td>
    </>
  );
  return (
    <>
      <div className="ws-facts">
        <div>
          <span className="k">Commodity</span>
          <b>{commodity || "-"}</b>
        </div>
        <div>
          <span className="k">Incoterms</span>
          <b>{incoterms || "-"}</b>
        </div>
        <div>
          <span className="k">Master pieces</span>
          <b>{fmt(total.pieces, 0)} pcs</b>
        </div>
        <div>
          <span className="k">Chargeable</span>
          <b>
            {fmt(Math.max(total.kg, total.cbm * factor), 2)} kg · {fmt(total.cbm, 3)} CBM
          </b>
        </div>
        <div>
          <span className="k">Received at origin</span>
          <b>
            {received} of {cargo.houses.length} houses
          </b>
        </div>
      </div>
      <div className="table-wrap">
        <table className="table--compact master-cargo">
          <thead>
            <tr>
              <th>House No</th>
              <th>Supplier / Shipper</th>
              <th>Figures from</th>
              <th className="num">Pieces</th>
              <th className="num">Kg</th>
              <th className="num">CBM</th>
              <th className="num">Volume (Kg)</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr className="houses-master">
              <td className="nowrap">Master {cargo.reference}</td>
              <td>{parties}</td>
              <td>{received === cargo.houses.length ? "All received at origin" : "Received where checked in, else declared"}</td>
              {row(total)}
              <td />
            </tr>
            {cargo.houses.map((h) => (
              <tr key={h.id}>
                <td className="nowrap houses-child">{h.house_no}</td>
                <td>{h.supplier ?? <span className="hint">Not set</span>}</td>
                <td>
                  {h.receipts.length
                    ? h.receipts.map((r, i) => (
                        <span key={r.id}>
                          {i > 0 && ", "}
                          <Link to={`/wms/receipts/${r.id}`}>{r.receipt_no}</Link>
                        </span>
                      ))
                    : "Declared, not received at origin"}
                </td>
                {row(h.counted)}
                <td className="nowrap">
                  <button
                    type="button"
                    className="btn outline btn-sm"
                    title={`Take ${h.house_no} off this master and make it a direct shipment`}
                    onClick={() => onMakeDirect(h)}
                  >
                    Make direct
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {off && (
        <p className="hint houses-off-note">
          The quote still says {fmt(cargo.quoted.pieces, 0)} pcs, {fmt(cargo.quoted.kg, 2)} kg, {fmt(cargo.quoted.cbm, 3)} CBM. Use Update quote from houses
          below to bring it in line.
        </p>
      )}
      {cargo.loose.length > 0 && (
        <p className="hint houses-off-note">
          Not counted: {cargo.loose.join(", ")} {cargo.loose.length === 1 ? "is" : "are"} on this shipment but not on a house. Add it as a house below.
        </p>
      )}
    </>
  );
}
