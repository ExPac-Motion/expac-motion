-- =====================================================================
-- 0268 Suppliers: credit limit and payment terms
-- =====================================================================
-- The credit a supplier (agent, transporter, clearing agent, destination
-- agent) gives ExPac, and its payment terms. Shown on the supplier record
-- (Credit limit tile, Account card) next to what ExPac owes them.
--
-- Run in the Supabase SQL editor after 0267. Self-contained & idempotent.
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array['agents', 'transporters', 'clearing_agents', 'destination_agents'] loop
    execute format('alter table public.%I add column if not exists credit_limit numeric(14, 2)', t);
    execute format('alter table public.%I add column if not exists credit_currency text default ''ZAR''', t);
    execute format('alter table public.%I add column if not exists payment_terms_days integer', t);
  end loop;
end $$;

notify pgrst, 'reload schema';
