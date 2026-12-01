-- =====================================================================
-- 0266 Accounting: Banking (what should be in the bank, cash movement,
--      cash flow)
-- =====================================================================
-- bank_accounts      ExPac's bank accounts (ZAR, USD ...): opening balance
--                    on a date, and the last bank statement balance to
--                    compare with what Motion says should be there
-- bank_transactions  money in / out Motion doesn't otherwise know about:
--                    bank charges, salaries, SARS, rent, transfers, owner
--                    drawings, interest ...
-- Money already in Motion is picked up automatically:
--   in : customer payments (ar_receipts), deposits received (customer_deposits)
--   out: supplier invoices marked paid (partner_invoices), business budget
--        expenses paid (acc_budget_entries, ZAR)
-- Each of those can name its bank account (bank_account_id); when it
-- doesn't, it goes to the first active account in its currency.
-- bank_movements(account) lists every movement for one account.
--
-- Run in the Supabase SQL editor after 0265. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.bank_accounts (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  bank              text,
  account_no        text,
  currency          text not null default 'ZAR',
  opening_balance   numeric(14, 2) not null default 0,
  opening_date      date not null default current_date,
  statement_balance numeric(14, 2),
  statement_date    date,
  active            boolean not null default true,
  sort              integer not null default 0,
  created_at        timestamptz not null default now()
);

create table if not exists public.bank_transactions (
  id              uuid primary key default gen_random_uuid(),
  bank_account_id uuid not null references public.bank_accounts (id) on delete cascade,
  tx_date         date not null default current_date,
  direction       text not null check (direction in ('in', 'out')),
  amount          numeric(14, 2) not null check (amount > 0),
  category        text,
  description     text,
  reference       text,
  created_by      uuid references auth.users (id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now()
);
create index if not exists bank_transactions_acc_idx on public.bank_transactions (bank_account_id, tx_date);

do $$
declare t text;
begin
  foreach t in array array['bank_accounts', 'bank_transactions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "accounting full access" on public.%I', t);
    execute format('create policy "accounting full access" on public.%I for all to authenticated using (public.can_accounting()) with check (public.can_accounting())', t);
  end loop;
end $$;

alter table public.ar_receipts add column if not exists bank_account_id uuid references public.bank_accounts (id) on delete set null;
alter table public.customer_deposits add column if not exists bank_account_id uuid references public.bank_accounts (id) on delete set null;
alter table public.partner_invoices add column if not exists bank_account_id uuid references public.bank_accounts (id) on delete set null;

-- The account money in a currency goes to when nothing else is said.
create or replace function public.bank_account_for(p_currency text)
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.bank_accounts
   where active and currency = upper(coalesce(p_currency, 'ZAR'))
   order by sort, created_at limit 1;
$$;
revoke execute on function public.bank_account_for(text) from public, anon;
grant execute on function public.bank_account_for(text) to authenticated;

-- Every movement on one account, from its opening date.
create or replace function public.bank_movements(p_account uuid)
returns table (tx_date date, source text, reference text, description text, money_in numeric, money_out numeric, link_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare
  a public.bank_accounts%rowtype;
  is_default boolean;
begin
  if not public.can_accounting() then
    raise exception 'Not allowed';
  end if;
  select * into a from public.bank_accounts where id = p_account;
  if a.id is null then
    return;
  end if;
  is_default := public.bank_account_for(a.currency) = a.id;
  return query
    select r.received_date, 'customer_payment'::text, r.bank_reference, coalesce(c.company, 'Customer') || ' payment', r.amount, 0::numeric, r.id
      from public.ar_receipts r left join public.clients c on c.id = r.customer_id
     where r.received_date >= a.opening_date and r.currency = a.currency
       and (r.bank_account_id = a.id or (r.bank_account_id is null and is_default))
    union all
    select d.received_date, 'deposit', d.bank_reference, coalesce(c.company, 'Customer') || ' deposit', d.amount, 0, d.id
      from public.customer_deposits d left join public.clients c on c.id = d.customer_id
     where d.received_date >= a.opening_date and d.currency = a.currency and d.status <> 'REFUNDED'
       and (d.bank_account_id = a.id or (d.bank_account_id is null and is_default))
    union all
    select i.paid_at, 'supplier_payment', coalesce(i.payment_ref, i.invoice_no),
           coalesce(public.partner_company(i.partner_kind, i.partner_id), 'Supplier') || ' · ' || i.invoice_no,
           0, coalesce(i.paid_amount, i.total), i.id
      from public.partner_invoices i
     where i.status = 'paid' and i.paid_at is not null and i.paid_at >= a.opening_date and i.currency = a.currency
       and (i.bank_account_id = a.id or (i.bank_account_id is null and is_default))
    union all
    select b.occurred_on, 'business_expense', null, coalesce(b.category, 'Business expense'), 0, b.amount_paid::numeric(14, 2), b.id
      from public.acc_budget_entries b
     where a.currency = 'ZAR' and is_default and b.scope = 'business' and b.kind = 'expense'
       and b.amount_paid > 0 and b.occurred_on >= a.opening_date
    union all
    select t.tx_date, 'bank_entry', t.reference, coalesce(t.category || ': ', '') || coalesce(t.description, ''),
           case when t.direction = 'in' then t.amount else 0 end,
           case when t.direction = 'out' then t.amount else 0 end, t.id
      from public.bank_transactions t
     where t.bank_account_id = a.id;
end;
$$;
revoke execute on function public.bank_movements(uuid) from public, anon;
grant execute on function public.bank_movements(uuid) to authenticated;

notify pgrst, 'reload schema';
