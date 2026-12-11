/**
 * Accounting Phase D (0261): payments received and their allocation,
 * open items (what each tax invoice still owes), customer statements with
 * ageing, and the creditors view of partner invoices.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "./supabase";

export interface OpenItem {
  id: string;
  doc_number: string;
  customer_id: string;
  job_id: string | null;
  currency: string;
  issue_date: string;
  due_date: string | null;
  total: number;
  deposit_applied: number;
  credited: number;
  paid: number;
  outstanding: number;
  payment_status: "UNPAID" | "PART_PAID" | "PAID";
}

export interface Receipt {
  id: string;
  customer_id: string;
  currency: string;
  amount: number;
  received_date: string;
  bank_reference: string | null;
  method: string | null;
  notes: string | null;
  created_at: string;
  customer?: { company: string } | null;
  allocations?: { id: string; document_id: string; amount: number }[];
  /** ZAR that reached the bank for a foreign payment (0267). */
  amount_zar?: number | null;
}

export interface StatementLine {
  tx_date: string;
  kind: "invoice" | "credit_note" | "deposit" | "payment";
  reference: string | null;
  description: string;
  debit: number;
  credit: number;
  doc_id: string | null;
  due_date: string | null;
}

export interface Statement {
  lines: StatementLine[];
  open_items: OpenItem[];
  unallocated: number;
}

export const PAYMENT_STATUS_LABEL: Record<OpenItem["payment_status"], string> = {
  UNPAID: "Unpaid",
  PART_PAID: "Part paid",
  PAID: "Paid",
};

export const AGE_BUCKETS = ["Current", "1-30 days", "31-60 days", "61-90 days", "90+ days"];

/** Days past the due date (0 when not yet due). */
export function daysPastDue(due: string | null, asOf = new Date()): number {
  if (!due) return 0;
  const d = Math.floor((asOf.getTime() - new Date(due + "T00:00:00").getTime()) / 86400000);
  return Math.max(0, d);
}
export function ageBucket(days: number): number {
  if (days <= 0) return 0;
  if (days <= 30) return 1;
  if (days <= 60) return 2;
  if (days <= 90) return 3;
  return 4;
}
export function ageing(items: OpenItem[]): number[] {
  const b = [0, 0, 0, 0, 0];
  for (const i of items) b[ageBucket(daysPastDue(i.due_date))] += Number(i.outstanding);
  return b;
}

function fail(error: unknown): never {
  const e = error as { message?: string };
  throw new Error(e?.message || "Something went wrong");
}

export function useOpenItems(customerId?: string) {
  return useQuery({
    queryKey: ["ar_open_items", customerId ?? "all"],
    retry: false,
    queryFn: async () => {
      let q = supabase.from("ar_open_items").select("*").order("issue_date");
      if (customerId) q = q.eq("customer_id", customerId);
      const { data, error } = await q;
      if (error) fail(error);
      return (data ?? []) as OpenItem[];
    },
  });
}

export function useReceipts() {
  return useQuery({
    queryKey: ["ar_receipts"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("ar_receipts")
        .select("*, customer:clients(company), allocations:ar_receipt_allocations(id, document_id, amount)")
        .order("received_date", { ascending: false })
        .limit(500);
      if (error) fail(error);
      return (data ?? []) as Receipt[];
    },
  });
}

export function useRecordReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: {
      customer_id: string;
      currency: string;
      amount: number;
      received_date: string;
      bank_reference: string;
      method: string;
      notes: string;
      allocations: { document_id: string; amount: number }[];
    }) => {
      const { data, error } = await supabase.rpc("record_receipt", { p });
      if (error) fail(error);
      return data as string;
    },
    onSuccess: () => {
      for (const k of ["ar_receipts", "ar_open_items", "customer_statement", "ar_documents", "ar_document"])
        qc.invalidateQueries({ queryKey: [k] });
    },
  });
}

export function useAllocateReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { receiptId: string; documentId: string; amount: number }) => {
      const { error } = await supabase.rpc("allocate_receipt", {
        p_receipt: v.receiptId,
        p_document: v.documentId,
        p_amount: v.amount,
      });
      if (error) fail(error);
    },
    onSuccess: () => {
      for (const k of ["ar_receipts", "ar_open_items", "customer_statement"]) qc.invalidateQueries({ queryKey: [k] });
    },
  });
}

/** Apply (part of) a held deposit to a finalised tax invoice (0322). */
export function useAllocateDeposit() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { depositId: string; documentId: string; amount: number }) => {
      const { error } = await supabase.rpc("allocate_deposit", {
        p_deposit: v.depositId,
        p_document: v.documentId,
        p_amount: v.amount,
      });
      if (error) fail(error);
    },
    onSuccess: () => {
      for (const k of ["ar_open_items", "customer_statement", "customer_deposits", "ar_documents", "ar_document"])
        qc.invalidateQueries({ queryKey: [k] });
    },
  });
}

export function useCustomerStatement(customerId: string | undefined, currency: string) {
  return useQuery({
    queryKey: ["customer_statement", customerId, currency],
    enabled: !!customerId,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("customer_statement", { p_customer: customerId, p_currency: currency });
      if (error) fail(error);
      return data as Statement;
    },
  });
}

/** Statement lines with a running balance. */
export function withBalance(lines: StatementLine[]) {
  let bal = 0;
  return lines.map((l) => {
    bal = Math.round((bal + Number(l.debit) - Number(l.credit)) * 100) / 100;
    return { ...l, balance: bal };
  });
}

/* ---------- Creditors (partner invoices across all jobs) ---------- */

export interface CreditorInvoice {
  id: string;
  partner_kind: "agent" | "transporter" | "clearing_agent" | "destination_agent";
  partner_id: string;
  job_id: string;
  invoice_no: string;
  invoice_date: string;
  due_date: string | null;
  currency: string;
  total: number;
  status: "submitted" | "approved" | "queried" | "paid";
  paid_amount: number | null;
  job?: { reference: string } | null;
}

export function useCreditorInvoices() {
  return useQuery({
    queryKey: ["creditor_invoices"],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("partner_invoices")
        .select("id, partner_kind, partner_id, job_id, invoice_no, invoice_date, due_date, currency, total, status, paid_amount, job:jobs(reference)")
        .order("invoice_date");
      if (error) fail(error);
      return (data ?? []) as unknown as CreditorInvoice[];
    },
  });
}
