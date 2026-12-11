// Settings › Accounting (0258): the accounting module's settings, for the
// logins with the Accounting permission. Charge codes (the same codes as in
// Sage) with their default VAT code and Sage accounts, VAT codes, exchange
// rates (live rate + buffer, as on quotes), document numbering and the
// general invoice settings (payment terms, bank details, footer, email).
import { useEffect, useState } from "react";
import DateInput from "../components/DateInput";
import { ErrorNote, Loading } from "../components/common";
import { useToast } from "../components/Toast";
import { fetchZarRates } from "../lib/fx";
import { formatDate } from "../lib/format";
import {
  DEFAULT_RATE_BUFFER,
  DOC_TYPE_LABEL,
  formatDocNumber,
  useAccountingSettings,
  useChargeCodes,
  useDeleteRow,
  useDocumentSequences,
  useExchangeRates,
  useSaveRows,
  useVatCodes,
  type AccountingSettings,
  type ChargeCode,
  type DocumentSequence,
  type ExchangeRate,
  type VatCode,
} from "../lib/accounting";

type Section = "general" | "codes" | "vat" | "rates" | "numbering";
const SECTIONS: { key: Section; label: string }[] = [
  { key: "general", label: "General" },
  { key: "codes", label: "Charge codes" },
  { key: "vat", label: "VAT codes" },
  { key: "rates", label: "Exchange rates" },
  { key: "numbering", label: "Numbering" },
];

const today = () => new Date().toISOString().slice(0, 10);
const errMsg = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/* ---------------- General ---------------- */

function GeneralSection() {
  const q = useAccountingSettings();
  const save = useSaveRows<AccountingSettings>("accounting_settings", "id");
  const { toast, error } = useToast();
  const [s, setS] = useState<AccountingSettings | null>(null);
  useEffect(() => {
    if (q.data) setS(q.data);
  }, [q.data]);
  if (q.isLoading || !s) return q.error ? <ErrorNote error={q.error} /> : <Loading />;
  const set = <K extends keyof AccountingSettings>(k: K, v: AccountingSettings[K]) => setS({ ...s, [k]: v });

  return (
    <div className="acc-form">
      <div className="pb-grid">
        <div className="field">
          <label>Exchange rate source</label>
          <select value={s.rate_source} onChange={(e) => set("rate_source", e.target.value as AccountingSettings["rate_source"])}>
            <option value="live">Live market rate + buffer (as on quotes)</option>
            <option value="bank">Bank daily rate (captured)</option>
            <option value="sarb">SARB rate (captured)</option>
            <option value="manual">Manual rate (captured)</option>
          </select>
        </div>
        <div className="field">
          <label>Buffer added to the live rate (R)</label>
          <input
            type="number"
            step="0.01"
            value={s.rate_buffer_zar ?? DEFAULT_RATE_BUFFER}
            onChange={(e) => set("rate_buffer_zar", Number(e.target.value))}
          />
        </div>
        <div className="field">
          <label>Default payment terms (days)</label>
          <input
            type="number"
            min={0}
            value={s.default_payment_days}
            onChange={(e) => set("default_payment_days", Number(e.target.value))}
          />
        </div>
        <div className="field">
          <label>Default invoice currency</label>
          <select value={s.default_currency} onChange={(e) => set("default_currency", e.target.value)}>
            <option>ZAR</option>
            <option>USD</option>
          </select>
        </div>
      </div>
      <div className="acc-checks">
        <label className="pc-agree">
          <input type="checkbox" checked={s.usd_enabled} onChange={(e) => set("usd_enabled", e.target.checked)} />
          <span>Invoices in USD</span>
        </label>
        <label className="pc-agree">
          <input type="checkbox" checked={s.eur_enabled} onChange={(e) => set("eur_enabled", e.target.checked)} />
          <span>Invoices in EUR</span>
        </label>
      </div>
      <div className="field">
        <label>Bank details shown on invoices</label>
        <textarea
          rows={4}
          value={s.bank_details ?? ""}
          placeholder={"Bank: …\nAccount name: ExPac Forwarding CC\nAccount no: …\nBranch code: …\nSWIFT: …"}
          onChange={(e) => set("bank_details", e.target.value || null)}
        />
      </div>
      <div className="field">
        <label>Invoice footer text</label>
        <textarea
          rows={2}
          value={s.invoice_footer ?? ""}
          placeholder="e.g. All business is conducted under our standard trading conditions."
          onChange={(e) => set("invoice_footer", e.target.value || null)}
        />
      </div>
      <div className="pb-grid">
        <div className="field wide">
          <label>Invoice email subject</label>
          <input value={s.email_subject ?? ""} onChange={(e) => set("email_subject", e.target.value || null)} />
        </div>
        <div className="field wide">
          <label>Invoice email message</label>
          <textarea
            rows={4}
            value={s.email_body ?? ""}
            placeholder={"Dear {{contact}},\n\nPlease find attached {{doc_type}} {{doc_number}} for shipment {{job}}.\n\nKind regards,\nExPac Forwarding"}
            onChange={(e) => set("email_body", e.target.value || null)}
          />
        </div>
      </div>
      <p className="hint">
        Merge codes for the email: {"{{doc_type}} {{doc_number}} {{job}} {{contact}} {{customer}} {{total}} {{due_date}}"}.
      </p>
      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button
          type="button"
          className="btn"
          disabled={save.isPending}
          onClick={async () => {
            try {
              await save.mutateAsync({ ...s, updated_at: new Date().toISOString() } as AccountingSettings);
              toast("Accounting settings saved");
            } catch (e) {
              error(errMsg(e, "Could not save"));
            }
          }}
        >
          {save.isPending ? "Saving…" : "Save settings"}
        </button>
      </div>
    </div>
  );
}

/* ---------------- Charge codes ---------------- */

function ChargeCodesSection() {
  const q = useChargeCodes();
  const vat = useVatCodes();
  const save = useSaveRows<ChargeCode>("charge_codes", "code");
  const { toast, error } = useToast();
  const [rows, setRows] = useState<ChargeCode[]>([]);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (q.data) {
      setRows(q.data);
      setDirty(false);
    }
  }, [q.data]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorNote error={q.error} />;

  const set = (i: number, p: Partial<ChargeCode>) => {
    setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
    setDirty(true);
  };
  const vatCodes = vat.data ?? [];

  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        ExPac's charge codes, the same codes as in Sage. Each line on an invoice takes its code's default VAT code (it can
        be changed per line). Disbursements (customs duty and VAT paid to SARS for the customer) are not
        revenue: CU-02 Customs VAT goes under VAT adjustment, CU-03 Customs Duty is zero rated.
      </p>
      <div className="table-wrap">
        <table className="charge-table acc-table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Description</th>
              <th>Cur</th>
              <th>Unit</th>
              <th>VAT code</th>
              <th>Disbursement</th>
              <th>Sage income account</th>
              <th>Sage item code</th>
              <th>Active</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.code} className={r.active ? undefined : "acc-inactive"}>
                <td>
                  <b>{r.code}</b>
                </td>
                <td>
                  <input value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
                </td>
                <td>
                  <select value={r.default_currency} onChange={(e) => set(i, { default_currency: e.target.value })}>
                    <option>ZAR</option>
                    <option>USD</option>
                    <option>EUR</option>
                    <option>CNY</option>
                    <option>GBP</option>
                  </select>
                </td>
                <td>
                  <input value={r.unit ?? ""} onChange={(e) => set(i, { unit: e.target.value || null })} />
                </td>
                <td>
                  <select value={r.default_vat_code} onChange={(e) => set(i, { default_vat_code: e.target.value })}>
                    {vatCodes.map((v) => (
                      <option key={v.code} value={v.code}>
                        {v.code} ({Number(v.rate)}%)
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={r.is_disbursement}
                    onChange={(e) =>
                      set(i, { is_disbursement: e.target.checked })
                    }
                  />
                </td>
                <td>
                  <input
                    value={r.sage_income_account ?? ""}
                    placeholder="e.g. 1000/000"
                    onChange={(e) => set(i, { sage_income_account: e.target.value || null })}
                  />
                </td>
                <td>
                  <input value={r.sage_item_code ?? ""} onChange={(e) => set(i, { sage_item_code: e.target.value || null })} />
                </td>
                <td>
                  <input type="checkbox" checked={r.active} onChange={(e) => set(i, { active: e.target.checked })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <NewChargeCode
        existing={rows.map((r) => r.code)}
        nextSort={(rows[rows.length - 1]?.sort ?? 0) + 10}
        onAdd={async (row) => {
          try {
            await save.mutateAsync(row);
            toast(`${row.code} added`);
          } catch (e) {
            error(errMsg(e, "Could not add"));
          }
        }}
      />
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
        <button
          type="button"
          className="btn"
          disabled={!dirty || save.isPending}
          onClick={async () => {
            try {
              await save.mutateAsync(rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })));
              toast("Charge codes saved");
            } catch (e) {
              error(errMsg(e, "Could not save"));
            }
          }}
        >
          {save.isPending ? "Saving…" : dirty ? "Save charge codes" : "Saved"}
        </button>
      </div>
    </>
  );
}

function NewChargeCode({
  existing,
  nextSort,
  onAdd,
}: {
  existing: string[];
  nextSort: number;
  onAdd: (row: ChargeCode) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  if (!open)
    return (
      <button type="button" className="btn small outline" style={{ marginTop: 8 }} onClick={() => setOpen(true)}>
        + Add charge code
      </button>
    );
  const clean = code.trim().toUpperCase();
  const taken = existing.includes(clean);
  return (
    <div className="acc-new">
      <input placeholder="Code, e.g. TR-03" value={code} onChange={(e) => setCode(e.target.value)} />
      <input placeholder="Description" value={name} onChange={(e) => setName(e.target.value)} />
      <button
        type="button"
        className="btn small"
        disabled={!clean || !name.trim() || taken}
        title={taken ? "That code exists already" : undefined}
        onClick={async () => {
          await onAdd({
            code: clean,
            name: name.trim(),
            category: null,
            default_currency: "ZAR",
            unit: null,
            default_vat_code: "STD",
            is_disbursement: false,
            sage_income_account: null,
            sage_item_code: clean,
            active: true,
            sort: nextSort,
          });
          setCode("");
          setName("");
          setOpen(false);
        }}
      >
        Add
      </button>
      <button type="button" className="btn small ghost" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </div>
  );
}

/* ---------------- VAT codes ---------------- */

function VatSection() {
  const q = useVatCodes();
  const save = useSaveRows<VatCode>("vat_codes", "code");
  const { toast, error } = useToast();
  const [rows, setRows] = useState<VatCode[]>([]);
  useEffect(() => {
    if (q.data) setRows(q.data);
  }, [q.data]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorNote error={q.error} />;
  const set = (i: number, p: Partial<VatCode>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        The VAT treatments an invoice line can carry. The Sage tax type is what the Sage export sends for each.
      </p>
      <table className="charge-table acc-table">
        <thead>
          <tr>
            <th>Code</th>
            <th>Label</th>
            <th>Rate %</th>
            <th>Sage tax type</th>
            <th>Active</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.code}>
              <td>
                <b>{r.code}</b>
              </td>
              <td>
                <input value={r.label} onChange={(e) => set(i, { label: e.target.value })} />
              </td>
              <td>
                <input type="number" step="0.01" value={r.rate} onChange={(e) => set(i, { rate: Number(e.target.value) })} />
              </td>
              <td>
                <input
                  value={r.sage_tax_type_id ?? ""}
                  placeholder="from Sage"
                  onChange={(e) => set(i, { sage_tax_type_id: e.target.value || null })}
                />
              </td>
              <td>
                <input type="checkbox" checked={r.active} onChange={(e) => set(i, { active: e.target.checked })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
        <button
          type="button"
          className="btn"
          disabled={save.isPending}
          onClick={async () => {
            try {
              await save.mutateAsync(rows);
              toast("VAT codes saved");
            } catch (e) {
              error(errMsg(e, "Could not save"));
            }
          }}
        >
          Save VAT codes
        </button>
      </div>
    </>
  );
}

/* ---------------- Exchange rates ---------------- */

function RatesSection() {
  const q = useExchangeRates();
  const settings = useAccountingSettings();
  const save = useSaveRows<Partial<ExchangeRate>>("exchange_rates", "currency,rate_date");
  const del = useDeleteRow("exchange_rates", "id");
  const { toast, error } = useToast();
  const [cur, setCur] = useState("USD");
  const [date, setDate] = useState<string | null>(today());
  const [rate, setRate] = useState("");
  const [source, setSource] = useState<ExchangeRate["source"]>("manual");
  const [busy, setBusy] = useState(false);
  const buffer = Number(settings.data?.rate_buffer_zar ?? DEFAULT_RATE_BUFFER);

  async function liveToday() {
    setBusy(true);
    try {
      const r = await fetchZarRates();
      const rows = ["USD", "EUR"].map((c) => ({
        currency: c,
        rate_date: today(),
        rate_to_zar: Number((r.rate(c) + buffer).toFixed(4)),
        source: "live" as const,
      }));
      await save.mutateAsync(rows);
      toast(`Today's live rates saved (+R${buffer.toFixed(2)} buffer)`);
    } catch (e) {
      error(errMsg(e, "Could not fetch the live rates"));
    } finally {
      setBusy(false);
    }
  }

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorNote error={q.error} />;
  const rows = q.data ?? [];
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        The rate a new invoice uses: the day's rate, else the latest earlier one. It can be changed on the draft and is
        locked when the invoice is finalised. Live rates include the buffer (R{buffer.toFixed(2)}), as on quotes.
      </p>
      <div className="acc-rate-add">
        <button type="button" className="btn outline" disabled={busy} onClick={liveToday}>
          {busy ? "Fetching…" : "Save today's live rates (USD, EUR)"}
        </button>
        <span className="hint">or capture one:</span>
        <select value={cur} onChange={(e) => setCur(e.target.value)}>
          <option>USD</option>
          <option>EUR</option>
          <option>CNY</option>
          <option>GBP</option>
        </select>
        <DateInput value={date} onChange={(v) => setDate(v || null)} />
        <input type="number" step="0.0001" placeholder="ZAR per 1" value={rate} onChange={(e) => setRate(e.target.value)} />
        <select value={source} onChange={(e) => setSource(e.target.value as ExchangeRate["source"])}>
          <option value="manual">Manual</option>
          <option value="bank">Bank</option>
          <option value="sarb">SARB</option>
        </select>
        <button
          type="button"
          className="btn"
          disabled={!date || !(Number(rate) > 0) || save.isPending}
          onClick={async () => {
            try {
              await save.mutateAsync({ currency: cur, rate_date: date as string, rate_to_zar: Number(rate), source });
              setRate("");
              toast("Rate saved");
            } catch (e) {
              error(errMsg(e, "Could not save the rate"));
            }
          }}
        >
          Save rate
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="hint">No rates captured yet.</p>
      ) : (
        <table className="charge-table acc-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Currency</th>
              <th>ZAR per 1</th>
              <th>Source</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 60).map((r) => (
              <tr key={r.id}>
                <td>{formatDate(r.rate_date)}</td>
                <td>{r.currency}</td>
                <td>{Number(r.rate_to_zar).toFixed(4)}</td>
                <td>{r.source}</td>
                <td style={{ textAlign: "right" }}>
                  <button
                    type="button"
                    className="row-icon-btn"
                    title="Delete this rate"
                    onClick={async () => {
                      if (!window.confirm(`Delete the ${r.currency} rate for ${formatDate(r.rate_date)}?`)) return;
                      try {
                        await del.mutateAsync(r.id);
                      } catch (e) {
                        error(errMsg(e, "Could not delete"));
                      }
                    }}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/* ---------------- Numbering ---------------- */

function NumberingSection() {
  const q = useDocumentSequences();
  const save = useSaveRows<DocumentSequence>("document_sequences", "doc_type");
  const { toast, error } = useToast();
  const [rows, setRows] = useState<DocumentSequence[]>([]);
  useEffect(() => {
    if (q.data) setRows(q.data);
  }, [q.data]);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorNote error={q.error} />;
  const set = (i: number, p: Partial<DocumentSequence>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        Numbers are given only when a document is finalised, one after the other with no gaps. The next number can be set
        forward (e.g. to continue from your last Sage invoice number) but never back.
      </p>
      <p className="hint">
        A tax invoice on a shipment takes the shipment number instead: SEA160984 becomes INV-160984 (a second invoice on
        the same shipment is INV-160984-2). The running number below is used only for invoices with no shipment.
      </p>
      <table className="charge-table acc-table">
        <thead>
          <tr>
            <th>Document</th>
            <th>Prefix</th>
            <th>Digits</th>
            <th>Next number</th>
            <th>Next document</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.doc_type}>
              <td>{DOC_TYPE_LABEL[r.doc_type]}</td>
              <td>
                <input value={r.prefix} onChange={(e) => set(i, { prefix: e.target.value })} />
              </td>
              <td>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={r.padding}
                  onChange={(e) => set(i, { padding: Number(e.target.value) })}
                />
              </td>
              <td>
                <input
                  type="number"
                  min={1}
                  value={r.next_number}
                  onChange={(e) => set(i, { next_number: Number(e.target.value) })}
                />
              </td>
              <td>
                <b>{formatDocNumber(r, r.next_number)}</b>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
        <button
          type="button"
          className="btn"
          disabled={save.isPending}
          onClick={async () => {
            try {
              await save.mutateAsync(rows);
              toast("Numbering saved");
            } catch (e) {
              error(errMsg(e, "Could not save"));
            }
          }}
        >
          Save numbering
        </button>
      </div>
    </>
  );
}

export default function AccountingSettingsTab() {
  const [section, setSection] = useState<Section>("general");
  const probe = useAccountingSettings();
  return (
    <div className="panel">
      <h3 style={{ marginTop: 0 }}>Accounting</h3>
      {probe.error ? (
        <>
          <ErrorNote error={probe.error} />
          <p className="hint">The accounting settings need migration 0258 in Supabase.</p>
        </>
      ) : (
        <>
          <div className="rs-tabs" role="tablist">
            {SECTIONS.map((s) => (
              <button
                key={s.key}
                type="button"
                className={`rs-tab${section === s.key ? " on" : ""}`}
                onClick={() => setSection(s.key)}
              >
                {s.label}
              </button>
            ))}
          </div>
          {section === "general" && <GeneralSection />}
          {section === "codes" && <ChargeCodesSection />}
          {section === "vat" && <VatSection />}
          {section === "rates" && <RatesSection />}
          {section === "numbering" && <NumberingSection />}
        </>
      )}
    </div>
  );
}
