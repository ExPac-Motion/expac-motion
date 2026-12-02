import { currencySymbol } from "../../lib/format";
// Deposits (0260): a deposit request (pro forma, no VAT: VAT is charged on
// the final tax invoice) and recording the deposit when it is received
// (held on account until a tax invoice uses it).
import { useEffect, useState } from "react";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import { useToast } from "../../components/Toast";
import { fetchZarRates } from "../../lib/fx";
import { DEFAULT_RATE_BUFFER, useAccountingSettings } from "../../lib/accounting";
import {
  money,
  rateOn,
  useRecordDeposit,
  useSaveDraft,
  type ArDocument,
  type ArLine,
} from "../../lib/arDocuments";
import { finaliseAndStore } from "./finalise";
import ZarField from "./ZarField";
import type { Job } from "../../lib/types";

const today = () => new Date().toISOString().slice(0, 10);

/** USD rate for a date: captured rate, else live + buffer. */
async function usdRateFor(date: string, buffer: number): Promise<number> {
  const captured = await rateOn("USD", date);
  if (captured) return captured;
  try {
    const r = await fetchZarRates();
    return Number((r.rate("USD") + buffer).toFixed(4));
  } catch {
    return 0;
  }
}

export function DepositRequestModal({
  job,
  customerId,
  quotedZar,
  existing,
  onClose,
}: {
  job: Pick<Job, "id" | "reference" | "quote_id" | "po_no">;
  customerId: string;
  /** The quote's total incl. VAT in ZAR, for the % shortcuts. */
  quotedZar: number;
  existing?: { doc: ArDocument; lines: ArLine[] };
  onClose: () => void;
}) {
  const settings = useAccountingSettings().data;
  const save = useSaveDraft();
  const { toast, error } = useToast();
  const [currency, setCurrency] = useState(existing?.doc.currency ?? "ZAR");
  const [rate, setRate] = useState<number>(Number(existing?.doc.exchange_rate ?? 1));
  const [issueDate, setIssueDate] = useState(existing?.doc.issue_date ?? today());
  const [amount, setAmount] = useState<string>(existing ? String(existing.lines[0]?.unit_price ?? "") : "");
  const [desc, setDesc] = useState(existing?.lines[0]?.description ?? `Deposit for shipment ${job.reference}`);
  const [busy, setBusy] = useState(false);
  const buffer = Number(settings?.rate_buffer_zar ?? DEFAULT_RATE_BUFFER);

  useEffect(() => {
    if (currency === "ZAR") setRate(1);
    else if (!existing || existing.doc.currency !== currency) void usdRateFor(issueDate, buffer).then(setRate);
  }, [currency, issueDate, buffer, existing]);

  const quotedInCur = currency === "ZAR" ? quotedZar : rate ? quotedZar / rate : 0;

  async function persist(): Promise<string | null> {
    const amt = Number(amount);
    if (!(amt > 0)) {
      error("Enter the deposit amount");
      return null;
    }
    try {
      return await save.mutateAsync({
        id: existing?.doc.id,
        header: {
          doc_type: "DEPOSIT_REQUEST",
          customer_id: customerId,
          job_id: job.id,
          quote_id: job.quote_id,
          currency,
          exchange_rate: rate || 1,
          rate_date: issueDate,
          issue_date: issueDate,
          due_date: issueDate,
          customer_reference: job.po_no ?? null,
          notes: "Pro forma. VAT is charged on the final tax invoice.",
        },
        lines: [
          { line_no: 1, charge_code: null, description: desc, quantity: 1, unit_price: amt, vat_code: "ZERO", vat_rate: 0, is_disbursement: false },
        ],
      });
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save");
      return null;
    }
  }

  return (
    <Modal
      title={`${existing ? "Edit" : "New"} deposit request, ${job.reference}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn outline"
            disabled={save.isPending || busy}
            onClick={async () => {
              if (await persist()) {
                toast("Draft saved");
                onClose();
              }
            }}
          >
            Save draft
          </button>
          <button
            type="button"
            className="btn"
            disabled={save.isPending || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const id = await persist();
                if (!id) return;
                const num = await finaliseAndStore(id);
                toast(`${num} issued`);
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not finalise");
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "Issuing…" : "Issue deposit request"}
          </button>
        </>
      }
    >
      <p className="hint" style={{ marginTop: 0 }}>
        A pro forma, not a tax invoice: no VAT and it never goes to Sage. Record the deposit when it's paid; the tax
        invoice then deducts it.
      </p>
      <div className="pb-grid">
        <div className="field">
          <label>Currency</label>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option>ZAR</option>
            {settings?.usd_enabled !== false && <option>USD</option>}
          </select>
        </div>
        {currency !== "ZAR" && (
          <div className="field">
            <label>Rate (ZAR per 1)</label>
            <input type="number" step="0.0001" value={rate || ""} onChange={(e) => setRate(Number(e.target.value))} />
          </div>
        )}
        <div className="field">
          <label>Date</label>
          <DateInput value={issueDate} onChange={(v) => v && setIssueDate(v)} />
        </div>
        <div className="field">
          <label>Amount ({currencySymbol(currency)})</label>
          <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          {quotedInCur > 0 && (
            <span className="inv-pcts">
              {[25, 50, 100].map((p) => (
                <button key={p} type="button" className="btn small ghost" onClick={() => setAmount((quotedInCur * p / 100).toFixed(2))}>
                  {p}%
                </button>
              ))}
              <span className="hint">of quote {money(currency, quotedInCur)}</span>
            </span>
          )}
        </div>
        <div className="field wide">
          <label>Description</label>
          <input value={desc} onChange={(e) => setDesc(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

export function RecordDepositModal({
  job,
  customerId,
  requests,
  onClose,
}: {
  job: Pick<Job, "id" | "reference">;
  customerId: string;
  /** The job's issued deposit requests, to link the payment to. */
  requests: ArDocument[];
  onClose: () => void;
}) {
  const record = useRecordDeposit();
  const { toast, error } = useToast();
  const open = requests.filter((r) => r.doc_type === "DEPOSIT_REQUEST" && r.status === "FINAL");
  const [requestId, setRequestId] = useState<string>(open[0]?.id ?? "");
  const picked = open.find((r) => r.id === requestId);
  const [currency, setCurrency] = useState(picked?.currency ?? "ZAR");
  const [amount, setAmount] = useState(picked ? String(picked.total) : "");
  const [date, setDate] = useState<string | null>(today());
  const [ref, setRef] = useState("");
  const [notes, setNotes] = useState("");
  const [zar, setZar] = useState("");

  return (
    <Modal
      title={`Record deposit received, ${job.reference}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={record.isPending || !(Number(amount) > 0) || !date}
            onClick={async () => {
              try {
                await record.mutateAsync({
                  customer_id: customerId,
                  job_id: job.id,
                  deposit_request_id: requestId || null,
                  currency,
                  amount: Number(amount),
                  received_date: date as string,
                  bank_reference: ref.trim() || null,
                  notes: notes.trim() || null,
                  ...(currency !== "ZAR" && Number(zar) > 0
                    ? { amount_zar: Number(zar), fx_rate: Number((Number(zar) / Number(amount)).toFixed(6)) }
                    : {}),
                });
                toast("Deposit recorded, held on account");
                onClose();
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not record the deposit");
              }
            }}
          >
            Record deposit
          </button>
        </>
      }
    >
      <div className="pb-grid">
        <div className="field wide">
          <label>For deposit request</label>
          <select
            value={requestId}
            onChange={(e) => {
              setRequestId(e.target.value);
              const r = open.find((x) => x.id === e.target.value);
              if (r) {
                setCurrency(r.currency);
                setAmount(String(r.total));
              }
            }}
          >
            <option value="">No deposit request</option>
            {open.map((r) => (
              <option key={r.id} value={r.id}>
                {r.doc_number} · {money(r.currency, Number(r.total))}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Currency</label>
          <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
            <option>ZAR</option>
            <option>USD</option>
          </select>
        </div>
        <div className="field">
          <label>Amount received</label>
          <input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="field">
          <label>Date received</label>
          <DateInput value={date} onChange={(v) => setDate(v || null)} />
        </div>
        <ZarField currency={currency} amount={Number(amount) || 0} date={date} value={zar} onChange={setZar} />
        <div className="field">
          <label>Bank reference</label>
          <input value={ref} onChange={(e) => setRef(e.target.value)} />
        </div>
        <div className="field wide">
          <label>Notes</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}
