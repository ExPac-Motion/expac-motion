/**
 * Accounting module, Phase A (0258): VAT codes, charge codes (same as
 * Sage), exchange rates, numbering and general settings. Billing
 * details live on the customer record (billing_email, sage_customer_code). See docs/accounting-phase1-plan.md.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export interface VatCode {
  code: string;
  label: string;
  rate: number;
  sage_tax_type_id: string | null;
  active: boolean;
  sort: number;
}

export interface ChargeCode {
  code: string;
  name: string;
  category: string | null;
  default_currency: string;
  unit: string | null;
  default_vat_code: string;
  is_disbursement: boolean;
  sage_income_account: string | null;
  sage_item_code: string | null;
  active: boolean;
  sort: number;
}

export interface ExchangeRate {
  id: string;
  currency: string;
  rate_date: string;
  rate_to_zar: number;
  source: "live" | "bank" | "sarb" | "manual";
  captured_at: string;
}

export interface DocumentSequence {
  doc_type: "DEPOSIT_REQUEST" | "TAX_INVOICE" | "CREDIT_NOTE";
  prefix: string;
  next_number: number;
  padding: number;
}

export interface AccountingSettings {
  id: 1;
  rate_source: "live" | "bank" | "sarb" | "manual";
  rate_buffer_zar: number;
  default_payment_days: number;
  default_currency: string;
  usd_enabled: boolean;
  eur_enabled: boolean;
  bank_details: string | null;
  invoice_footer: string | null;
  email_subject: string | null;
  email_body: string | null;
  /** Accountant's Area (0271). */
  accountant_name?: string | null;
  accountant_firm?: string | null;
  accountant_email?: string | null;
  vat_period_months?: number;
}

export const DOC_TYPE_LABEL: Record<DocumentSequence["doc_type"], string> = {
  DEPOSIT_REQUEST: "Deposit request (pro forma)",
  TAX_INVOICE: "Tax invoice",
  CREDIT_NOTE: "Credit note",
};

/** "INV-" + 6 digits -> "INV-000042". */
export const formatDocNumber = (s: Pick<DocumentSequence, "prefix" | "padding">, n: number) =>
  `${s.prefix}${String(n).padStart(s.padding, "0")}`;

/** The rate used when the user hasn't saved a different buffer. */
export const DEFAULT_RATE_BUFFER = 0.3;

function fail(error: unknown): never {
  const e = error as { message?: string };
  throw new Error(e?.message || "Something went wrong");
}

const SETTINGS_KEYS = [
  "vat_codes",
  "charge_codes",
  "exchange_rates",
  "document_sequences",
  "accounting_settings",
] as const;

function useTable<T>(key: (typeof SETTINGS_KEYS)[number], order: string, ascending = true) {
  return useQuery({
    queryKey: [key],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from(key).select("*").order(order, { ascending });
      if (error) fail(error);
      return (data ?? []) as T[];
    },
  });
}

export const useVatCodes = () => useTable<VatCode>("vat_codes", "sort");
export const useChargeCodes = () => useTable<ChargeCode>("charge_codes", "sort");
export const useExchangeRates = () => useTable<ExchangeRate>("exchange_rates", "rate_date", false);
export const useDocumentSequences = () => useTable<DocumentSequence>("document_sequences", "doc_type");

export function useAccountingSettings() {
  return useQuery({
    queryKey: ["accounting_settings"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("accounting_settings").select("*").eq("id", 1).maybeSingle();
      if (error) fail(error);
      return data as AccountingSettings | null;
    },
  });
}

/** Upsert rows into one of the settings tables (keyed by its primary key). */
export function useSaveRows<T extends object>(table: string, conflict: string, invalidate: string = table) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (rows: T | T[]) => {
      const { error } = await supabase.from(table).upsert(rows as object, { onConflict: conflict });
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [invalidate] }),
  });
}

export function useDeleteRow(table: string, key: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (value: string) => {
      const { error } = await supabase.from(table).delete().eq(key, value);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [table] }),
  });
}

