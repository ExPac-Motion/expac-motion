-- =====================================================================
-- 0312 Supplier Portal grids: one layout for every supplier
-- =====================================================================
-- A grid layout (columns, order, widths, show/hide, sort) an Admin saves
-- while in "View portal as" a supplier now becomes the layout for EVERY
-- supplier (ui_default_table_prefs, audience 'partner'), not only the one
-- being previewed. A supplier login that saves its own layout keeps it
-- (ui_table_prefs, per login, as before) and that wins for that login.
--   get_table_layout(table)   supplier: own layout, else the supplier default
--                             customer: unchanged (own, else the account's)
--   save_table_layout(...)    previewing a supplier: the supplier default
--                             previewing a customer: that customer's account
--                             otherwise: your own, as before
-- Seeded from the layouts set on Jetda (Wuhan) in preview (Shipments,
-- Tracking, Quotes). Older per-supplier layouts (0272) are no longer read
-- for suppliers; the rows stay. Motion's own (staff) grids are unaffected.
--
-- Run in the Supabase SQL editor after 0311. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.ui_default_table_prefs (
  audience   text not null check (audience in ('partner')),
  table_key  text not null,
  layout     jsonb not null default '{}'::jsonb,
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (audience, table_key)
);
alter table public.ui_default_table_prefs enable row level security;
-- No direct access: only through the two functions below.

create or replace function public.get_table_layout(p_table text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  a record;
  own jsonb;
begin
  select * into a from public.layout_account();
  if not coalesce(a.previewing, false) then
    select layout into own from public.ui_table_prefs where user_id = auth.uid() and table_key = p_table;
    if own is not null then
      return own;
    end if;
  end if;
  if a.id is null then
    return '{}'::jsonb;
  end if;
  if a.kind = 'client' then
    return coalesce((select layout from public.ui_account_table_prefs
                      where account_kind = a.kind and account_id = a.id and table_key = p_table), '{}'::jsonb);
  end if;
  -- Any supplier: the one layout set for all suppliers.
  return coalesce((select layout from public.ui_default_table_prefs
                    where audience = 'partner' and table_key = p_table), '{}'::jsonb);
end;
$$;
revoke execute on function public.get_table_layout(text) from public, anon;
grant execute on function public.get_table_layout(text) to authenticated;

create or replace function public.save_table_layout(p_table text, p_layout jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  a record;
begin
  select * into a from public.layout_account();
  if coalesce(a.previewing, false) and a.id is not null and a.kind <> 'client' then
    insert into public.ui_default_table_prefs (audience, table_key, layout, updated_by, updated_at)
    values ('partner', p_table, coalesce(p_layout, '{}'::jsonb), auth.uid(), now())
    on conflict (audience, table_key)
      do update set layout = excluded.layout, updated_by = excluded.updated_by, updated_at = now();
  elsif coalesce(a.previewing, false) and a.id is not null then
    insert into public.ui_account_table_prefs (account_kind, account_id, table_key, layout, updated_by, updated_at)
    values (a.kind, a.id, p_table, coalesce(p_layout, '{}'::jsonb), auth.uid(), now())
    on conflict (account_kind, account_id, table_key)
      do update set layout = excluded.layout, updated_by = excluded.updated_by, updated_at = now();
  else
    insert into public.ui_table_prefs (user_id, table_key, layout, updated_at)
    values (auth.uid(), p_table, coalesce(p_layout, '{}'::jsonb), now())
    on conflict (user_id, table_key) do update set layout = excluded.layout, updated_at = now();
  end if;
end;
$$;
revoke execute on function public.save_table_layout(text, jsonb) from public, anon;
grant execute on function public.save_table_layout(text, jsonb) to authenticated;

-- Seed: the layouts set on Jetda (Wuhan) become every supplier's layout.
insert into public.ui_default_table_prefs (audience, table_key, layout, updated_by, updated_at)
select 'partner', p.table_key, p.layout, p.updated_by, p.updated_at
  from public.ui_account_table_prefs p
 where p.account_kind = 'agent' and p.account_id = 'f5354057-cddf-44f7-be68-3096f2b87789'
on conflict (audience, table_key) do nothing;

notify pgrst, 'reload schema';
