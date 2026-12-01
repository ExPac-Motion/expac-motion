/**
 * Banking (0266): ExPac's bank accounts, what should be in each (opening
 * balance + every movement Motion knows about + manual bank entries), the
 * cash movement list and monthly cash flow with a forecast.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export interface BankAccount {
  id: string;
  name: string;
  bank: string | null;
  account_no: string | null;
  currency: string;
  opening_balance: number;
  opening_date: string;
  statement_balance: number | null;
  statement_date: string | null;
  active: boolean;
  sort: number;
}

export interface BankMovement {
  tx_date: string;
  source: "customer_payment" | "deposit" | "supplier_payment" | "business_expense" | "bank_entry";
  reference: string | null;
  description: string;
  money_in: number;
  money_out: number;
  link_id: string;
}

export const SOURCE_LABEL: Record<BankMovement["source"], string> = {
  customer_payment: "Customer payment",
  deposit: "Customer deposit",
  supplier_payment: "Supplier payment",
  business_expense: "Business expense",
  bank_entry: "Bank entry",
};

export const BANK_CATEGORIES_IN = ["Interest", "Transfer in", "Refund", "Loan / capital", "Other income"];
export const BANK_CATEGORIES_OUT = ["Bank charges", "Salaries & wages", "SARS (VAT / PAYE / tax)", "Rent", "Transfer out", "Owner drawings", "Insurance", "Other expense"];

function fail(error: unknown): never {
  const e = error as { message?: string };
  throw new Error(e?.message || "Something went wrong");
}

export function useBankAccounts() {
  return useQuery({
    queryKey: ["bank_accounts"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("bank_accounts").select("*").order("sort").order("created_at");
      if (error) fail(error);
      return (data ?? []) as BankAccount[];
    },
  });
}

export function useSaveBankAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (a: Partial<BankAccount> & { name: string }) => {
      const row = {
        name: a.name.trim(),
        bank: a.bank?.trim() || null,
        account_no: a.account_no?.trim() || null,
        currency: a.currency ?? "ZAR",
        opening_balance: Number(a.opening_balance) || 0,
        opening_date: a.opening_date,
        statement_balance: a.statement_balance == null || (a.statement_balance as unknown) === "" ? null : Number(a.statement_balance),
        statement_date: a.statement_date || null,
        active: a.active ?? true,
      };
      const { error } = a.id
        ? await supabase.from("bank_accounts").update(row).eq("id", a.id)
        : await supabase.from("bank_accounts").insert(row);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bank_accounts"] }),
  });
}

/** Every account's movements (one call per account). */
export function useBankMovements(accounts: BankAccount[]) {
  return useQuery({
    queryKey: ["bank_movements", accounts.map((a) => a.id).join(",")],
    enabled: accounts.length > 0,
    retry: false,
    queryFn: async () => {
      const out: Record<string, BankMovement[]> = {};
      await Promise.all(
        accounts.map(async (a) => {
          const { data, error } = await supabase.rpc("bank_movements", { p_account: a.id });
          if (error) fail(error);
          out[a.id] = ((data ?? []) as BankMovement[]).sort(
            (x, y) => x.tx_date.localeCompare(y.tx_date) || Number(y.money_in) - Number(x.money_in),
          );
        }),
      );
      return out;
    },
  });
}

export function useAddBankEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (e: {
      bank_account_id: string;
      tx_date: string;
      direction: "in" | "out";
      amount: number;
      category: string;
      description: string;
      reference: string;
    }) => {
      const { error } = await supabase.from("bank_transactions").insert({
        ...e,
        description: e.description.trim() || null,
        reference: e.reference.trim() || null,
      });
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bank_movements"] }),
  });
}

export function useDeleteBankEntry() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("bank_transactions").delete().eq("id", id);
      if (error) fail(error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["bank_movements"] }),
  });
}

/** Opening balance + movements = what should be in the account. */
export function shouldHave(a: BankAccount, moves: BankMovement[] = []): number {
  return Math.round((Number(a.opening_balance) + moves.reduce((s, m) => s + Number(m.money_in) - Number(m.money_out), 0)) * 100) / 100;
}
