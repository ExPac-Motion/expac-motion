// A number field that always shows 2 decimals after the dot (chargeable
// weight, charges). The value underneath keeps its full precision until
// someone types in the field, so totals made from it stay exact.
import { useState, type InputHTMLAttributes } from "react";

export const dp2 = (v: number | string | null | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : "";
};

export default function Decimal2Input({
  value,
  onValue,
  ...rest
}: {
  value: number | string | null | undefined;
  onValue: (v: number) => void;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type">) {
  // While someone is typing, show exactly what they typed.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      {...rest}
      type="number"
      step="0.01"
      value={typed ?? dp2(value)}
      onChange={(e) => {
        setTyped(e.target.value);
        onValue(Number(e.target.value));
      }}
      onBlur={(e) => {
        setTyped(null);
        rest.onBlur?.(e);
      }}
    />
  );
}
