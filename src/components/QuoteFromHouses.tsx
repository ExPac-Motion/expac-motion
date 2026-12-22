// "Update quote from houses" on a master: its quoted cargo next to the houses'
// cargo, origin warehouse figures where checked in. Accepting opens the quote
// with one packing list line per house; nothing changes until it is saved there.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import Modal from "./Modal";
import { ErrorNote, Loading } from "./common";
import { useCan } from "../lib/hooks";
import { addCargo, loadMasterCargo, NO_CARGO, packingFromHouses, type CargoTot } from "../lib/masterCargo";

const fmt = (v: number, dp: number) => (Number(v.toFixed(dp)) || 0).toLocaleString("en-ZA", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const Figures = ({ t }: { t: CargoTot }) => (
  <>
    <td className="num">{fmt(t.pieces, 0)}</td>
    <td className="num">{fmt(t.kg, 2)}</td>
    <td className="num">{fmt(t.cbm, 3)}</td>
  </>
);

export default function QuoteFromHouses({ jobId, quoteId, disabled }: { jobId: string; quoteId: string | null | undefined; disabled?: boolean }) {
  const can = useCan();
  const [open, setOpen] = useState(false);
  if (!quoteId || !can("quotes")) return null;
  return (
    <>
      <button
        type="button"
        className="btn outline btn-sm"
        disabled={disabled}
        title={disabled ? "Save houses first" : "Compare the quoted cargo with the houses, then put the houses' cargo in the quote"}
        onClick={() => setOpen(true)}
      >
        Update quote from houses
      </button>
      {open && <CompareModal jobId={jobId} quoteId={quoteId} onClose={() => setOpen(false)} />}
    </>
  );
}

function CompareModal({ jobId, quoteId, onClose }: { jobId: string; quoteId: string; onClose: () => void }) {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["job_houses", "master-cargo", jobId], queryFn: () => loadMasterCargo(jobId), staleTime: 0 });
  const d = q.data;
  const total = (d?.houses ?? []).reduce((t, h) => addCargo(t, h.counted), NO_CARGO);
  const diff = { pieces: total.pieces - (d?.quoted.pieces ?? 0), kg: total.kg - (d?.quoted.kg ?? 0), cbm: total.cbm - (d?.quoted.cbm ?? 0) };
  const waiting = (d?.houses ?? []).filter((h) => h.receiptNos.length === 0);
  return (
    <Modal
      title={`Update quote from houses${d ? `, ${d.reference}` : ""}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={!d || q.isFetching || packingFromHouses(d.houses).length === 0}
            onClick={() => navigate(`/quotes/${quoteId}?fromHouses=${jobId}`)}
          >
            Open the quote with these figures
          </button>
        </>
      }
    >
      {q.isLoading && <Loading />}
      {q.error && <ErrorNote error={q.error} />}
      {d && (
        <>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>House</th>
                  <th>Supplier</th>
                  <th>Figures from</th>
                  <th className="num">Pieces</th>
                  <th className="num">Kg</th>
                  <th className="num">CBM</th>
                </tr>
              </thead>
              <tbody>
                {d.houses.map((h) => (
                  <tr key={h.id}>
                    <td className="nowrap">
                      <b>{h.house_no}</b>
                    </td>
                    <td>{h.supplier ?? <span className="hint">Not set</span>}</td>
                    <td>{h.receiptNos.length ? `Origin warehouse, ${h.receiptNos.join(", ")}` : "Declared, not received at origin"}</td>
                    <Figures t={h.counted} />
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>
                    <b>Houses total</b>
                  </td>
                  <Figures t={total} />
                </tr>
                <tr>
                  <td colSpan={3}>Quoted now</td>
                  <Figures t={d.quoted} />
                </tr>
                <tr>
                  <td colSpan={3}>Difference</td>
                  <Figures t={diff} />
                </tr>
              </tfoot>
            </table>
          </div>
          {waiting.length > 0 && (
            <p className="hint">
              {waiting.map((h) => h.house_no).join(", ")} {waiting.length === 1 ? "isn't" : "aren't"} received at the origin warehouse yet, so the declared
              figures are used.
            </p>
          )}
          {d.loose.length > 0 && (
            <p className="hint houses-off-note">
              Not counted: {d.loose.join(", ")} {d.loose.length === 1 ? "is" : "are"} on this shipment but not on a house.
            </p>
          )}
          {d.invoiced && <p className="hint houses-off-note">This shipment is already invoiced. Changing the quote doesn't change the invoice.</p>}
          <p className="hint">
            The quote opens with one packing list line per house, replacing its current lines and their sizes. Nothing changes until you check the charges
            and save the quote.
          </p>
        </>
      )}
    </Modal>
  );
}
