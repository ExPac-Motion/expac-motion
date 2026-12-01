// "In the bank (ZAR)" for a foreign-currency payment (0267): ExPac banks in
// ZAR, so a USD payment received or made shows here as the ZAR amount the
// bank statement shows. Suggests amount x the day's rate; editable.
import { useEffect, useState } from "react";
import { rateOn } from "../../lib/arDocuments";
import { fetchZarRates } from "../../lib/fx";

/** ZAR per 1 of `currency` on `date`: captured rate, else the live market rate (no buffer). */
export async function zarRate(currency: string, date: string): Promise<number> {
  if (currency === "ZAR") return 1;
  const r = await rateOn(currency, date);
  if (r) return r;
  try {
    const live = await fetchZarRates();
    return Number(live.rate(currency).toFixed(4));
  } catch {
    return 0;
  }
}

export default function ZarField({
  currency,
  amount,
  date,
  value,
  onChange,
  label = "Amount in the bank (ZAR)",
}: {
  currency: string;
  amount: number;
  date: string | null;
  /** ZAR amount as typed ("" = not set). */
  value: string;
  onChange: (zar: string) => void;
  label?: string;
}) {
  const [rate, setRate] = useState(0);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (currency === "ZAR" || !date) return;
    void zarRate(currency, date).then(setRate);
  }, [currency, date]);
  useEffect(() => {
    if (!touched && rate && amount > 0) onChange((amount * rate).toFixed(2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rate, amount, touched]);
  if (currency === "ZAR") return null;
  const eff = Number(value) && amount ? Number(value) / amount : 0;
  return (
    <div className="field">
      <label>{label}</label>
      <input
        type="number"
        step="0.01"
        value={value}
        onChange={(e) => {
          setTouched(true);
          onChange(e.target.value);
        }}
      />
      <span className="hint">
        {eff ? `Rate R${eff.toFixed(4)} per ${currency}` : rate ? `Day's rate R${rate.toFixed(4)}` : "Enter the ZAR on the bank statement"}
      </span>
    </div>
  );
}
