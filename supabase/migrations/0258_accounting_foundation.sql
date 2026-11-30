-- =====================================================================
-- 0258 Accounting module, Phase A: foundation (docs/accounting-phase1-plan.md)
-- =====================================================================
-- Motion becomes the customer (and later supplier) book and issues every
-- customer document; copies go to Sage for the accountant. This migration
-- adds the settings and reference data the invoicing builds on:
--   vat_codes            VAT treatments (STD 15%, ZERO, EXEMPT, ADJ = VAT adjustment)
--   charge_codes         ExPac's charge codes (same as Sage) with default
--                        VAT code, disbursement flag and Sage accounts,
--                        seeded from today's 30 codes
--   exchange_rates       daily rates to ZAR (live / bank / SARB / manual)
--   document_sequences   gap-free numbering per document type
--   accounting_settings  rate buffer, payment terms, bank details, footer
--   clients.billing_email / sage_customer_code  on the customer record
--
-- Access: the new "accounting" permission (has_perm('accounting')) is off
-- for every role by default; Admin always has it. Staff can READ charge
-- codes, VAT codes, rates and the general settings (the Quote Builder uses
-- them); only Accounting logins change them.
--
-- VAT codes (confirmed 30 Nov 2026): Standard 15%, Zero, Exempt, and VAT
-- adjustment for CU-02 Customs VAT; CU-03 Customs Duty is zero rated. Both
-- are disbursements (not revenue). The other codes follow today's quote
-- defaults; check them in Settings > Accounting > Charge codes.
--
-- Run in the Supabase SQL editor after 0257. Self-contained & idempotent.
-- =====================================================================

create or replace function public.can_accounting()
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_perm('accounting');
$$;
grant execute on function public.can_accounting() to authenticated;

-- ---------- VAT codes ----------
create table if not exists public.vat_codes (
  code             text primary key,
  label            text not null,
  rate             numeric(6, 3) not null default 0,
  sage_tax_type_id text,
  active           boolean not null default true,
  sort             integer not null default 0
);
insert into public.vat_codes (code, label, rate, sort) values
  ('STD', 'Standard rated (15%)', 15, 1),
  ('ZERO', 'Zero rated (international)', 0, 2),
  ('EXEMPT', 'Exempt', 0, 3),
  ('ADJ', 'VAT adjustment (customs VAT)', 0, 4)
on conflict (code) do nothing;

-- ---------- Charge codes ----------
create table if not exists public.charge_codes (
  code                text primary key,
  name                text not null,
  category            text,
  default_currency    text not null default 'ZAR',
  unit                text,
  default_vat_code    text not null default 'ZERO' references public.vat_codes (code),
  is_disbursement     boolean not null default false,
  sage_income_account text,
  sage_item_code      text,
  active              boolean not null default true,
  sort                integer not null default 0,
  updated_at          timestamptz not null default now()
);
insert into public.charge_codes (code, name, category, default_currency, unit, default_vat_code, is_disbursement, sage_item_code, sort) values
  ('AF-01', 'Air Freight Fee', 'International Freight Charges', 'USD', 'KGS', 'ZERO', false, 'AF-01', 10),
  ('AF-02', 'Terminal Handling Fee', 'International Freight Charges', 'USD', 'KGS', 'ZERO', false, 'AF-02', 20),
  ('FW-01', 'Forwarding Fee', 'International Freight Charges', 'USD', 'B/L', 'ZERO', false, 'FW-01', 30),
  ('OF-01', 'Ocean Freight', 'International Freight Charges', 'USD', null, 'ZERO', false, 'OF-01', 40),
  ('OF-02', 'Release Fee', 'International Freight Charges', 'USD', null, 'ZERO', false, 'OF-02', 50),
  ('OF-06', 'Ocean Freight (LCL-DDP)', 'International Freight Charges', 'USD', 'W/M', 'ZERO', false, 'OF-06', 60),
  ('IN-01', 'Cargo Insurance', 'International Freight Charges', 'USD', 'INV', 'ZERO', false, 'IN-01', 70),
  ('OR-01', 'Pick Up Fee', 'Ex-Works Charges', 'USD', 'AWB', 'ZERO', false, 'OR-01', 80),
  ('OR-02', 'Customs and Documentation Fee', 'Ex-Works Charges', 'USD', 'AWB', 'ZERO', false, 'OR-02', 90),
  ('OR-03', 'Battery Check Fee', 'Ex-Works Charges', 'USD', 'AWB', 'ZERO', false, 'OR-03', 100),
  ('OR-04', 'Safety Test Report', 'Ex-Works Charges', 'USD', 'AWB', 'ZERO', false, 'OR-04', 110),
  ('OR-05', 'CFS, AMS, VGM and Handling Charges', 'Ex-Works Charges', 'USD', null, 'ZERO', false, 'OR-05', 120),
  ('OR-06', 'Hazardous Surcharge', 'Ex-Works Charges', 'USD', null, 'ZERO', false, 'OR-06', 130),
  ('OR-07', 'Packaging & Labelling Fee', 'Ex-Works Charges', 'USD', null, 'ZERO', false, 'OR-07', 140),
  ('WH-01', 'Warehousing and Storage', 'Ex-Works Charges', 'USD', null, 'ZERO', false, 'WH-01', 150),
  ('WH-02', 'Handling In/Out', 'Ex-Works Charges', 'USD', null, 'ZERO', false, 'WH-02', 160),
  ('WH-03', 'Packaging and Palletizing', 'Ex-Works Charges', 'USD', null, 'ZERO', false, 'WH-03', 170),
  ('FB-01', 'Release Fee', 'FOB Charges', 'USD', 'B/L', 'ZERO', false, 'FB-01', 180),
  ('FB-02', 'Bill of Lading Fee', 'FOB Charges', 'USD', 'B/L', 'ZERO', false, 'FB-02', 190),
  ('AF-03', 'Destination Airline Handling', 'Destination Handling and Delivery Charges', 'ZAR', 'AWB', 'ZERO', false, 'AF-03', 200),
  ('OF-03', 'Dest. De-Grouping Fee', 'Destination Handling and Delivery Charges', 'ZAR', null, 'ZERO', false, 'OF-03', 210),
  ('OF-04', 'LCL Loading (In/Out) Fee', 'Destination Handling and Delivery Charges', 'ZAR', null, 'ZERO', false, 'OF-04', 220),
  ('OF-05', 'Container Import Charges', 'Destination Handling and Delivery Charges', 'ZAR', null, 'ZERO', false, 'OF-05', 230),
  ('OF-07', 'Cargo Dues', 'Destination Handling and Delivery Charges', 'ZAR', 'P/CTNR', 'STD', false, 'OF-07', 240),
  ('TR-01', 'Transfer & Cartage Fee', 'Destination Handling and Delivery Charges', 'ZAR', 'AWB', 'ZERO', false, 'TR-01', 250),
  ('TR-02', 'Fuel Surcharge', 'Destination Handling and Delivery Charges', 'ZAR', 'AWB', 'ZERO', false, 'TR-02', 260),
  ('CU-02', 'Customs VAT', 'Customs Clearance, VAT and Duty Charges', 'ZAR', 'AWB', 'ADJ', true, 'CU-02', 270),
  ('CU-03', 'Customs Duty', 'Customs Clearance, VAT and Duty Charges', 'ZAR', 'AWB', 'ZERO', true, 'CU-03', 280),
  ('DIS-01', 'Disbursement Fee', 'Customs Clearance, VAT and Duty Charges', 'ZAR', 'DIS', 'STD', false, 'DIS-01', 290),
  ('CU-05', 'Customs Clearance Fee', 'Customs Clearance, VAT and Duty Charges', 'ZAR', 'DOC', 'STD', false, 'CU-05', 300)
on conflict (code) do nothing;

-- ---------- Exchange rates ----------
create table if not exists public.exchange_rates (
  id          uuid primary key default gen_random_uuid(),
  currency    text not null,
  rate_date   date not null,
  rate_to_zar numeric(12, 6) not null check (rate_to_zar > 0),
  source      text not null default 'manual' check (source in ('live', 'bank', 'sarb', 'manual')),
  captured_by uuid references auth.users (id) on delete set null default auth.uid(),
  captured_at timestamptz not null default now(),
  unique (currency, rate_date)
);

-- ---------- Numbering ----------
create table if not exists public.document_sequences (
  doc_type    text primary key check (doc_type in ('DEPOSIT_REQUEST', 'TAX_INVOICE', 'CREDIT_NOTE')),
  prefix      text not null,
  next_number bigint not null default 1 check (next_number >= 1),
  padding     integer not null default 6 check (padding between 1 and 12)
);
insert into public.document_sequences (doc_type, prefix) values
  ('DEPOSIT_REQUEST', 'DEP-'),
  ('TAX_INVOICE', 'INV-'),
  ('CREDIT_NOTE', 'CN-')
on conflict (doc_type) do nothing;

-- ---------- General settings (one row) ----------
create table if not exists public.accounting_settings (
  id                    integer primary key default 1 check (id = 1),
  rate_source           text not null default 'live' check (rate_source in ('live', 'bank', 'sarb', 'manual')),
  -- Added to the live market rate (the buying rate), as on quotes.
  rate_buffer_zar       numeric(8, 4) not null default 0.30,
  default_payment_days  integer not null default 30,
  default_currency      text not null default 'ZAR',
  usd_enabled           boolean not null default true,
  eur_enabled           boolean not null default false,
  bank_details          text,
  invoice_footer        text,
  email_subject         text default '{{doc_type}} {{doc_number}} from ExPac Forwarding',
  email_body            text,
  updated_at            timestamptz not null default now()
);
insert into public.accounting_settings (id) values (1) on conflict (id) do nothing;

-- ---------- Customer billing (on the customer record) ----------
-- The customer record already holds payment terms, credit limit, billing
-- currency, VAT no, address and bill-to name; invoicing reuses them and adds
-- the billing email and the customer's ONE Sage account code (no separate
-- ZAR / USD accounts). clients.sage_customer_id (0156) stays the Sage id.
alter table public.clients add column if not exists billing_email text;
alter table public.clients add column if not exists sage_customer_code text;

-- ---------- Row level security ----------
-- Read: staff (the Quote Builder and shipments read codes and rates);
-- write: Accounting logins only.
do $$
declare t text;
begin
  foreach t in array array['vat_codes', 'charge_codes', 'exchange_rates', 'document_sequences', 'accounting_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (public.is_staff())', t);
    execute format('drop policy if exists "accounting write" on public.%I', t);
    execute format('create policy "accounting write" on public.%I for all to authenticated using (public.can_accounting()) with check (public.can_accounting())', t);
  end loop;
end $$;

-- Numbers are only ever allocated by the finalise function (Phase B);
-- nobody deletes a sequence or moves it backwards.
create or replace function public.document_sequences_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Document sequences cannot be deleted';
  end if;
  if new.next_number < old.next_number then
    raise exception 'The next number can only move forward (it is % now)', old.next_number;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_document_sequences_guard on public.document_sequences;
create trigger trg_document_sequences_guard before update or delete on public.document_sequences
  for each row execute function public.document_sequences_guard();

-- The rate to use on a date: that day's, else the latest earlier one.
create or replace function public.rate_on(p_currency text, p_date date)
returns numeric language sql stable security definer set search_path = public as $$
  select case when upper(p_currency) = 'ZAR' then 1::numeric else (
    select rate_to_zar from public.exchange_rates
     where currency = upper(p_currency) and rate_date <= p_date
     order by rate_date desc limit 1) end;
$$;
grant execute on function public.rate_on(text, date) to authenticated;

notify pgrst, 'reload schema';
