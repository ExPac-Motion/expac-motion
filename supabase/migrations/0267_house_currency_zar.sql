-- =====================================================================
-- 0267 House currency ZAR: what actually lands in / leaves the bank
-- =====================================================================
-- ExPac banks and keeps its books in ZAR. A USD customer payment arrives in
-- the ZAR account already converted; USD supplier invoices are paid from
-- the ZAR account (USD bought from the bank on the day). So:
--   * ar_receipts.amount_zar / fx_rate         the ZAR the bank received
--   * customer_deposits.amount_zar / fx_rate   same for deposits
--   * partner_invoices.paid_amount_zar / paid_fx_rate   the ZAR that left
-- bank_account_for(currency) now falls back to the ZAR account when there
-- is no account in that currency, and bank_movements() shows foreign
-- payments in the account's currency: the ZAR amount when captured, else
-- the amount at that day's rate (exchange_rates), with the foreign amount
-- in the description.
--
-- Run in the Supabase SQL editor after 0266. Self-contained & idempotent.
-- =====================================================================

alter table public.ar_receipts add column if not exists amount_zar numeric(14, 2);
alter table public.ar_receipts add column if not exists fx_rate numeric(12, 6);
alter table public.customer_deposits add column if not exists amount_zar numeric(14, 2);
alter table public.customer_deposits add column if not exists fx_rate numeric(12, 6);
alter table public.partner_invoices add column if not exists paid_amount_zar numeric(14, 2);
alter table public.partner_invoices add column if not exists paid_fx_rate numeric(12, 6);

-- The account money in a currency goes to: that currency's first active
-- account, else the house (ZAR) account.
create or replace function public.bank_account_for(p_currency text)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select id from public.bank_accounts where active and currency = upper(coalesce(p_currency, 'ZAR'))
      order by sort, created_at limit 1),
    (select id from public.bank_accounts where active and currency = 'ZAR' order by sort, created_at limit 1));
$$;

-- An amount in another currency, in the account's currency.
create or replace function public.bank_amount(p_amount numeric, p_currency text, p_account_currency text,
                                              p_captured numeric, p_rate numeric, p_date date)
returns numeric language sql stable security definer set search_path = public as $$
  select case
    when upper(p_currency) = upper(p_account_currency) then p_amount
    when upper(p_account_currency) = 'ZAR' then
      coalesce(p_captured, round(p_amount * coalesce(p_rate, public.rate_on(p_currency, p_date), 0), 2))
    else round(p_amount * coalesce(public.rate_on(p_currency, p_date), 0)
               / nullif(public.rate_on(p_account_currency, p_date), 0), 2)
  end;
$$;

create or replace function public.bank_movements(p_account uuid)
returns table (tx_date date, source text, reference text, description text, money_in numeric, money_out numeric, link_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare
  a public.bank_accounts%rowtype;
begin
  if not public.can_accounting() then
    raise exception 'Not allowed';
  end if;
  select * into a from public.bank_accounts where id = p_account;
  if a.id is null then
    return;
  end if;
  return query
    select r.received_date, 'customer_payment'::text, r.bank_reference,
           coalesce(c.company, 'Customer') || ' payment'
             || case when r.currency <> a.currency then ' (' || r.currency || ' ' || to_char(r.amount, 'FM999G999G990D00') || ')' else '' end,
           public.bank_amount(r.amount, r.currency, a.currency, r.amount_zar, r.fx_rate, r.received_date), 0::numeric, r.id
      from public.ar_receipts r left join public.clients c on c.id = r.customer_id
     where r.received_date >= a.opening_date
       and coalesce(r.bank_account_id, public.bank_account_for(r.currency)) = a.id
    union all
    select d.received_date, 'deposit', d.bank_reference,
           coalesce(c.company, 'Customer') || ' deposit'
             || case when d.currency <> a.currency then ' (' || d.currency || ' ' || to_char(d.amount, 'FM999G999G990D00') || ')' else '' end,
           public.bank_amount(d.amount, d.currency, a.currency, d.amount_zar, d.fx_rate, d.received_date), 0, d.id
      from public.customer_deposits d left join public.clients c on c.id = d.customer_id
     where d.received_date >= a.opening_date and d.status <> 'REFUNDED'
       and coalesce(d.bank_account_id, public.bank_account_for(d.currency)) = a.id
    union all
    select i.paid_at, 'supplier_payment', coalesce(i.payment_ref, i.invoice_no),
           coalesce(public.partner_company(i.partner_kind, i.partner_id), 'Supplier') || ' · ' || i.invoice_no
             || case when i.currency <> a.currency then ' (' || i.currency || ' ' || to_char(coalesce(i.paid_amount, i.total), 'FM999G999G990D00') || ')' else '' end,
           0, public.bank_amount(coalesce(i.paid_amount, i.total), i.currency, a.currency, i.paid_amount_zar, i.paid_fx_rate, i.paid_at), i.id
      from public.partner_invoices i
     where i.status = 'paid' and i.paid_at is not null and i.paid_at >= a.opening_date
       and coalesce(i.bank_account_id, public.bank_account_for(i.currency)) = a.id
    union all
    select b.occurred_on, 'business_expense', null, coalesce(b.category, 'Business expense'), 0, b.amount_paid::numeric(14, 2), b.id
      from public.acc_budget_entries b
     where a.currency = 'ZAR' and public.bank_account_for('ZAR') = a.id and b.scope = 'business' and b.kind = 'expense'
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
