-- =====================================================================
-- 0272 Portal grids: layouts set from "View portal as …" stick
-- =====================================================================
-- A grid layout (columns, order, widths, sort) saved while an Admin is
-- previewing a customer's or supplier's portal is saved for THAT account
-- (ui_account_table_prefs), not for the Admin. Every login of that customer
-- / supplier then sees it, until they save their own layout, which wins
-- for them from then on (ui_table_prefs, per login, as before).
--   get_table_layout(table)        own layout, else the account's, else {}
--                                  (in a preview: the previewed account's)
--   save_table_layout(table, json) in a preview: the account's layout;
--                                  otherwise: your own, as before
-- Motion's own (staff) grids are unaffected.
--
-- Run in the Supabase SQL editor after 0271. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.ui_account_table_prefs (
  account_kind text not null check (account_kind in ('client', 'agent', 'transporter', 'clearing_agent', 'destination_agent')),
  account_id   uuid not null,
  table_key    text not null,
  layout       jsonb not null default '{}'::jsonb,
  updated_by   uuid references auth.users (id) on delete set null default auth.uid(),
  updated_at   timestamptz not null default now(),
  primary key (account_kind, account_id, table_key)
);
alter table public.ui_account_table_prefs enable row level security;
-- No direct access: only through the two functions below.

-- The account this login works as: the previewed one for an Admin in a
-- preview, else the customer / supplier the login belongs to.
create or replace function public.layout_account()
returns table (kind text, id uuid, previewing boolean)
language sql stable security definer set search_path = public as $$
  select case when p.preview_client_id is not null then 'client' else p.preview_partner_kind end,
         coalesce(p.preview_client_id, p.preview_partner_id), true
    from public.profiles p
   where p.id = auth.uid() and p.role = 'admin' and p.preview_until > now()
     and (p.preview_client_id is not null or p.preview_partner_id is not null)
  union all
  select case when p.role = 'client' then 'client' else p.partner_kind end,
         case when p.role = 'client' then p.client_id else p.partner_id end, false
    from public.profiles p
   where p.id = auth.uid() and p.role in ('client', 'partner')
     and (p.client_id is not null or p.partner_id is not null)
  limit 1;
$$;
revoke execute on function public.layout_account() from public, anon, authenticated;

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
  if a.id is not null then
    return coalesce((select layout from public.ui_account_table_prefs
                      where account_kind = a.kind and account_id = a.id and table_key = p_table), '{}'::jsonb);
  end if;
  return '{}'::jsonb;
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
  if coalesce(a.previewing, false) and a.id is not null then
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

notify pgrst, 'reload schema';
