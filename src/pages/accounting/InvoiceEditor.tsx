import { currencySymbol } from "../../lib/format";
// Create / edit a draft tax invoice (0259): lines prefilled from the job's
// quote charges, exactly as quoted (ZAR), or in USD at the live rate + buffer.
// Save draft keeps it editable; Finalise numbers and locks it in the
// database, then the PDF is made once and stored.
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import Modal from "../../components/Modal";
import DateInput from "../../components/DateInput";
import Decimal2Input from "../../components/Decimal2Input";
import { useToast } from "../../components/Toast";
import { fetchZarRates } from "../../lib/fx";
import { lineTotal } from "../../lib/calc";
import { DEFAULT_RATE_BUFFER, useAccountingSettings, useChargeCodes, useVatCodes } from "../../lib/accounting";
import {
  docTotals,
  lineAmounts,
  linesFromQuote,
  money,
  rateOn,
  setDraftDeposits,
  useDocApplications,
  useJobDeposits,
  useSaveDraft,
  type ArDocument,
  type ArLine,
  type DraftHeader,
} from "../../lib/arDocuments";
import { finaliseAndStore } from "./finalise";
import { CHARGE_CATEGORIES, type Job, type Quote } from "../../lib/types";

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};
const termsDays = (terms: string | null | undefined, fallback: number) => {
  const n = Number(String(terms ?? "").replace(/\D/g, ""));
  return n > 0 ? n : fallback;
};

export default function InvoiceEditor({
  job,
  quote,
  customer,
  existing,
  onClose,
}: {
  job: Pick<Job, "id" | "reference" | "client_id" | "quote_id" | "po_no">;
  quote: Quote | null;
  customer: { id: string; company: string; billing_currency?: string | null; payment_terms?: string | null } | null;
  existing?: { doc: ArDocument; lines: ArLine[] };
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { toast, error } = useToast();
  const settingsQ = useAccountingSettings();
  const codesQ = useChargeCodes();
  const vatQ = useVatCodes();
  const save = useSaveDraft();
  const settings = settingsQ.data;
  const buffer = Number(settings?.rate_buffer_zar ?? DEFAULT_RATE_BUFFER);
  const currencies = ["ZAR", ...(settings?.usd_enabled !== false ? ["USD"] : []), ...(settings?.eur_enabled ? ["EUR"] : [])];

  const [currency, setCurrency] = useState(
    existing?.doc.currency ??
      (customer?.billing_currency === "USD" && settings?.usd_enabled !== false ? "USD" : settings?.default_currency ?? "ZAR"),
  );
  const [rate, setRate] = useState<number>(Number(existing?.doc.exchange_rate ?? 0));
  const [usdRate, setUsdRate] = useState<number>(0);
  const [rateNote, setRateNote] = useState<string>("");
  const [issueDate, setIssueDate] = useState<string>(existing?.doc.issue_date ?? today());
  const [dueDate, setDueDate] = useState<string | null>(existing?.doc.due_date ?? null);
  const [customerRef, setCustomerRef] = useState(existing?.doc.customer_reference ?? job.po_no ?? quote?.customer_reference ?? "");
  const [notes, setNotes] = useState(existing?.doc.notes ?? "");
  const [lines, setLines] = useState<ArLine[]>(existing?.lines ?? []);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState<Set<string> | null>(null);
  // Held deposits for this job (same currency) to deduct (0260).
  const depositsQ = useJobDeposits(job.id);
  const appsQ = useDocApplications(existing?.doc.id);
  const [useDeps, setUseDeps] = useState<Record<string, string>>({});
  useEffect(() => {
    if (appsQ.data?.length)
      setUseDeps(Object.fromEntries(appsQ.data.filter((a) => !a.applied).map((a) => [a.deposit_id, String(a.amount)])));
  }, [appsQ.data]);

  // The USD rate drives every conversion: captured rate for the day, else live + buffer.
  async function loadUsdRate(date: string) {
    const captured = await rateOn("USD", date);
    if (captured) {
      setUsdRate(captured);
      setRateNote(`Captured rate for ${date}`);
      return captured;
    }
    try {
      const r = await fetchZarRates();
      const v = Number((r.rate("USD") + buffer).toFixed(4));
      setUsdRate(v);
      setRateNote(`Live rate + R${buffer.toFixed(2)} buffer`);
      return v;
    } catch {
      const v = Number(quote?.fx_usd_zar) || 0;
      setUsdRate(v);
      setRateNote("Quote rate (live rate unavailable)");
      return v;
    }
  }

  useEffect(() => {
    if (existing) {
      setUsdRate(existing.doc.currency === "USD" ? Number(existing.doc.exchange_rate) : Number(quote?.fx_usd_zar) || 0);
      return;
    }
    void loadUsdRate(issueDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Document rate: ZAR = 1, USD = the USD rate.
  useEffect(() => {
    if (currency === "ZAR") setRate(1);
    else if (currency === "USD" && usdRate) setRate(usdRate);
  }, [currency, usdRate]);

  // Prefill from the quote once the rate and codes are known (new drafts).
  const ready = !!usdRate && !!codesQ.data && !!vatQ.data;
  useEffect(() => {
    if (!existing && ready && quote && lines.length === 0)
      setLines(linesFromQuote(quote, currency, usdRate, codesQ.data ?? [], vatQ.data ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (!dueDate && customer && settings) setDueDate(addDays(issueDate, termsDays(customer.payment_terms, settings.default_payment_days)));
  }, [customer, settings, issueDate, dueDate]);

  const available = (depositsQ.data ?? []).filter(
    (d) => d.currency === currency && (d.status === "HELD" || d.status === "PARTLY_APPLIED"),
  );
  const depositTotal = available.reduce((s, d) => s + (Number(useDeps[d.id]) || 0), 0);
  const totals = useMemo(() => docTotals(lines, rate || 1, depositTotal), [lines, rate, depositTotal]);
  const set = (i: number, p: Partial<ArLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const vatCodes = vatQ.data ?? [];
  const codes = codesQ.data ?? [];

  function reprice(pick?: Set<string>) {
    if (!quote) return;
    setLines(linesFromQuote(quote, currency, usdRate, codes, vatCodes, pick));
  }

  function header(): DraftHeader {
    return {
      doc_type: "TAX_INVOICE",
      customer_id: customer?.id as string,
      job_id: job.id,
      quote_id: job.quote_id,
      currency,
      exchange_rate: rate || 1,
      rate_date: issueDate,
      issue_date: issueDate,
      due_date: dueDate,
      customer_reference: customerRef.trim() || null,
      notes: notes.trim() || null,
    };
  }

  async function saveDraft(): Promise<string | null> {
    if (!customer) {
      error("This shipment has no customer to invoice");
      return null;
    }
    try {
      const id = await save.mutateAsync({ id: existing?.doc.id, header: header(), lines });
      const apps = available
        .map((d) => ({ deposit_id: d.id, amount: Number(useDeps[d.id]) || 0 }))
        .filter((a) => a.amount > 0);
      if (apps.length || appsQ.data?.length) await setDraftDeposits(id, apps);
      return id;
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not save the draft");
      return null;
    }
  }

  async function onFinalise() {
    if (!lines.length) return error("Add at least one line");
    if (
      !window.confirm(
        `Finalise this tax invoice for ${money(currency, totals.total)}? It gets the next invoice number and can't be changed afterwards (corrections are credit notes).`,
      )
    )
      return;
    setBusy(true);
    try {
      const id = await saveDraft();
      if (!id) return;
      const num = await finaliseAndStore(id, error);
      toast(`${num} finalised`);
      onClose();
      navigate(`/accounting/invoices/${id}`);
    } catch (e) {
      error(e instanceof Error ? e.message : "Could not finalise");
    } finally {
      setBusy(false);
    }
  }

  const quoteLines = quote?.quote_lines ?? [];

  // Lines shown in the quotation's sections, as the quote displays them: the
  // source quote line's section, else the charge code's, else Other Charges
  // (the same rule the printed invoice uses). Original indexes are kept so
  // edits still land on the right line.
  const groups = useMemo(() => {
    const src = new Map(quoteLines.map((q) => [q.id as string, q.category as string | null]));
    const codeCat = new Map(codes.map((c) => [c.code, c.category]));
    const sectionOf = (l: ArLine) =>
      (l.source_charge_line_id && src.get(l.source_charge_line_id)) ||
      (l.charge_code && codeCat.get(l.charge_code)) ||
      "Other Charges";
    const all = lines.map((line, index) => ({ line, index, section: sectionOf(line) }));
    const order: string[] = [...CHARGE_CATEGORIES];
    all.forEach((x) => {
      if (!order.includes(x.section)) order.push(x.section);
    });
    return order
      .map((section) => {
        const ls = all.filter((x) => x.section === section);
        const t = docTotals(
          ls.map((x) => x.line),
          1,
        );
        return { section, lines: ls, net: t.net, vat: t.vat, total: t.total };
      })
      .filter((g) => g.lines.length > 0);
  }, [lines, quoteLines, codes]);

  return (
    <Modal
      wide
      stickyHeader
      title={`${existing ? "Edit" : "New"} tax invoice, ${job.reference}`}
      onClose={onClose}
      footer={
        <>
          <span className="hint" style={{ marginRight: "auto" }}>
            {currency !== "ZAR" && `${money("ZAR", totals.totalZar)} at ${rate.toFixed(4)}`}
          </span>
          <button type="button" className="btn outline" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn outline"
            disabled={save.isPending || busy}
            onClick={async () => {
              const id = await saveDraft();
              if (id) {
                toast("Draft saved");
                onClose();
              }
            }}
          >
            Save draft
          </button>
          <button type="button" className="btn" disabled={save.isPending || busy || !lines.length} onClick={onFinalise}>
            {busy ? "Finalising…" : "Finalise"}
          </button>
        </>
      }
    >
      <div className="pb-grid">
        <div className="field">
          <label>Customer</label>
          <input value={customer?.company ?? "No customer on this shipment"} readOnly />
        </div>
        <div className="field">
          <label>Currency</label>
          <select
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              if (quote) setLines(linesFromQuote(quote, e.target.value, usdRate, codes, vatCodes));
            }}
          >
            {currencies.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>USD rate (ZAR per 1)</label>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              type="number"
              step="0.0001"
              value={usdRate || ""}
              onChange={(e) => {
                setUsdRate(Number(e.target.value));
                setRateNote("Entered by hand");
              }}
            />
            <button type="button" className="btn small outline" title="Fetch the live rate again" onClick={() => void loadUsdRate(issueDate)}>
              ↻
            </button>
          </div>
          <span className="hint">
            {rateNote}
            {quote?.fx_usd_zar ? ` · quote ${Number(quote.fx_usd_zar).toFixed(4)}` : ""}
          </span>
        </div>
        <div className="field">
          <label>Invoice date</label>
          <DateInput value={issueDate} onChange={(v) => v && setIssueDate(v)} />
        </div>
        <div className="field">
          <label>Due date</label>
          <DateInput value={dueDate} onChange={(v) => setDueDate(v || null)} />
        </div>
        <div className="field">
          <label>Customer reference / PO</label>
          <input value={customerRef} onChange={(e) => setCustomerRef(e.target.value)} />
        </div>
        <div className="field wide">
          <label>Note on the invoice</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>

      <div className="inv-lines-head">
        <b>Lines</b>
        {quote && (
          <>
            <button type="button" className="btn small outline" onClick={() => reprice()}>
              Reload all charges from the quote
            </button>
            <button
              type="button"
              className="btn small outline"
              onClick={() => setPicking(new Set(quoteLines.map((l) => l.id as string)))}
            >
              Pick charges…
            </button>
          </>
        )}
      </div>

      {picking && (
        <div className="inv-pick">
          {quoteLines
            .filter((l) => lineTotal(l) !== 0)
            .map((l) => (
              <label key={l.id} className="pc-agree">
                <input
                  type="checkbox"
                  checked={picking.has(l.id as string)}
                  onChange={(e) => {
                    const next = new Set(picking);
                    if (e.target.checked) next.add(l.id as string);
                    else next.delete(l.id as string);
                    setPicking(next);
                  }}
                />
                <span>
                  <b>{l.code}</b> {l.description} <span className="hint">({money("ZAR", lineTotal(l))})</span>
                </span>
              </label>
            ))}
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                reprice(picking);
                setPicking(null);
              }}
            >
              Use these charges
            </button>
            <button type="button" className="btn small ghost" onClick={() => setPicking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="table-wrap">
        <table className="charge-table inv-table">
          {/* Code / Qty / VAT one width, the amounts another, Description the rest. */}
          <colgroup>
            <col className="inv-col-s" />
            <col />
            <col className="inv-col-s" />
            <col className="inv-col-m" />
            <col className="inv-col-m" />
            <col className="inv-col-s" />
            <col className="inv-col-m" />
            <col className="inv-col-m" />
            <col className="inv-col-x" />
          </colgroup>
          <thead>
            <tr>
              <th>Code</th>
              <th>Description</th>
              <th>Qty</th>
              <th>Unit price ({currencySymbol(currency)})</th>
              <th>Net</th>
              <th>VAT</th>
              <th>VAT amt</th>
              <th>Total</th>
              <th />
            </tr>
          </thead>
          {groups.map((g) => (
          <tbody key={g.section} className="inv-group">
            <tr className="inv-group-head">
              <td colSpan={9}>{g.section.toUpperCase()}</td>
            </tr>
            {g.lines.map(({ line: l, index: i }) => {
              const a = lineAmounts(l);
              return (
                <tr key={i} className={l.is_disbursement ? "inv-disb" : undefined}>
                  <td>
                    <select
                      value={l.charge_code ?? ""}
                      onChange={(e) => {
                        const c = codes.find((x) => x.code === e.target.value);
                        const v = vatCodes.find((x) => x.code === c?.default_vat_code);
                        set(i, {
                          charge_code: e.target.value || null,
                          description: l.description || c?.name || "",
                          vat_code: c?.default_vat_code ?? l.vat_code,
                          vat_rate: Number(v?.rate ?? l.vat_rate),
                          is_disbursement: c?.is_disbursement ?? false,
                          vat_overridden: false,
                        });
                      }}
                    >
                      <option value="">—</option>
                      {codes
                        .filter((c) => c.active || c.code === l.charge_code)
                        .map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code}
                          </option>
                        ))}
                    </select>
                  </td>
                  <td>
                    <input value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
                  </td>
                  <td>
                    <Decimal2Input value={l.quantity} onValue={(v) => set(i, { quantity: v })} />
                  </td>
                  <td>
                    <Decimal2Input value={l.unit_price} onValue={(v) => set(i, { unit_price: v })} />
                  </td>
                  <td>{a.net.toFixed(2)}</td>
                  <td className="inv-vat">
                    {/* The box shows only the VAT %; the open list names each code,
                        since Zero rated, Exempt and VAT adjustment are all 0%. */}
                    <span className="inv-vat-pct" aria-hidden>
                      {Number(l.vat_rate) || 0}%
                    </span>
                    <select
                      value={l.vat_code}
                      title={
                        (vatCodes.find((v) => v.code === l.vat_code)?.label ?? l.vat_code) +
                        (l.vat_overridden ? " (changed from the charge code's default)" : "")
                      }
                      onChange={(e) => {
                        const v = vatCodes.find((x) => x.code === e.target.value);
                        const def = codes.find((c) => c.code === l.charge_code)?.default_vat_code;
                        set(i, { vat_code: e.target.value, vat_rate: Number(v?.rate ?? 0), vat_overridden: e.target.value !== def });
                      }}
                    >
                      {vatCodes
                        .filter((v) => v.active || v.code === l.vat_code)
                        .map((v) => (
                          <option key={v.code} value={v.code}>
                            {Number(v.rate)}% {v.label.replace(/\s*\(\d+(\.\d+)?%\)\s*$/, "")}
                          </option>
                        ))}
                    </select>
                  </td>
                  <td>{a.vat.toFixed(2)}</td>
                  <td>
                    <b>{a.total.toFixed(2)}</b>
                  </td>
                  <td>
                    <button type="button" className="row-icon-btn" title="Remove line" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
                      ✕
                    </button>
                  </td>
                </tr>
              );
            })}
            <tr className="inv-group-sub">
              <td colSpan={4}>Section subtotal</td>
              <td>{g.net.toFixed(2)}</td>
              <td />
              <td>{g.vat.toFixed(2)}</td>
              <td>
                <b>{g.total.toFixed(2)}</b>
              </td>
              <td />
            </tr>
          </tbody>
          ))}
        </table>
      </div>
      <button
        type="button"
        className="btn small ghost"
        onClick={() =>
          setLines([
            ...lines,
            { line_no: lines.length + 1, charge_code: null, description: "", quantity: 1, unit_price: 0, vat_code: "STD", vat_rate: 15, is_disbursement: false },
          ])
        }
      >
        + Add line
      </button>

      {available.length > 0 && (
        <div className="inv-deposits">
          <b>Deposits received ({currencySymbol(currency)})</b>
          {available.map((d) => {
            const left = Number(d.amount) - Number(d.applied_amount);
            return (
              <div key={d.id} className="inv-dep-row">
                <span>
                  {money(d.currency, left)} available · received {d.received_date}
                  {d.bank_reference ? ` · ${d.bank_reference}` : ""}
                </span>
                <input
                  type="number"
                  step="0.01"
                  placeholder="0.00"
                  value={useDeps[d.id] ?? ""}
                  onChange={(e) => setUseDeps({ ...useDeps, [d.id]: e.target.value })}
                />
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => setUseDeps({ ...useDeps, [d.id]: String(Math.min(left, docTotals(lines, 1).total).toFixed(2)) })}
                >
                  Use
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="inv-totals">
        <div>
          <span>Subtotal</span>
          <b>{money(currency, totals.net)}</b>
        </div>
        <div>
          <span>VAT</span>
          <b>{money(currency, totals.vat)}</b>
        </div>
        <div className="grand">
          <span>Total</span>
          <b>{money(currency, totals.total)}</b>
        </div>
        {depositTotal > 0 && (
          <>
            <div>
              <span>Less: deposit received</span>
              <b>-{money(currency, depositTotal)}</b>
            </div>
            <div className="grand">
              <span>Balance due</span>
              <b>{money(currency, totals.balance)}</b>
            </div>
          </>
        )}
        {currency !== "ZAR" && (
          <div className="hint">
            <span>ZAR equivalent at {rate.toFixed(4)}</span>
            <b>{money("ZAR", totals.totalZar)}</b>
          </div>
        )}
      </div>
    </Modal>
  );
}
