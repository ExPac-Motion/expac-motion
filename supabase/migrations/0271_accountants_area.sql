-- =====================================================================
-- 0271 Accounting: Accountant's Area
-- =====================================================================
-- * accounting_settings: the accountant's name, firm and email.
-- * acc_accountant_notes: every note sent to the accountant from Motion
--   (subject, message, who sent it, attachments listed), kept as a record.
-- Reports (Profit and Loss, Budget report, Profit per shipment, VAT report,
-- audit trail) are worked out from Motion's own data; Sage still keeps the
-- books (journals, balance sheet, trial balance).
--
-- Run in the Supabase SQL editor after 0270. Self-contained & idempotent.
-- =====================================================================

alter table public.accounting_settings add column if not exists accountant_name text;
alter table public.accounting_settings add column if not exists accountant_firm text;
alter table public.accounting_settings add column if not exists accountant_email text;
alter table public.accounting_settings add column if not exists vat_period_months integer not null default 2;

create table if not exists public.acc_accountant_notes (
  id          uuid primary key default gen_random_uuid(),
  subject     text not null,
  body        text not null default '',
  sent_to     text not null,
  attachments text[] not null default '{}',
  sent_by     uuid references auth.users (id) on delete set null default auth.uid(),
  sent_at     timestamptz not null default now()
);

alter table public.acc_accountant_notes enable row level security;
drop policy if exists "accounting full access" on public.acc_accountant_notes;
create policy "accounting full access" on public.acc_accountant_notes
  for all to authenticated using (public.can_accounting()) with check (public.can_accounting());

notify pgrst, 'reload schema';
