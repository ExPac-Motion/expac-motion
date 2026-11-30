-- =====================================================================
-- 0257 Admin "View portal as partner" (read-only preview)
-- =====================================================================
-- Same as the customer preview (0167 / 0169 / 0170): an Admin opens the
-- Partner Portal exactly as one partner sees it, without the partner's
-- password and without changing anyone's login.
--   * set_partner_preview(kind, id) (Admin only) stores which partner is
--     being previewed, for 2 hours; set_portal_preview(null) or
--     set_partner_preview(null, null) stops it (either stops both).
--   * my_partner_kind() / my_partner_id() return that partner for the
--     admin, but ONLY on read requests: a GET, or an RPC PostgREST runs
--     read-only (STABLE functions such as partner_shipments). Every write
--     (accept, update a milestone, upload, message, invoice, sign) runs
--     read-write, finds no partner and is refused, so the preview is
--     read-only in the database itself.
--   * While previewing, the admin has no staff / admin access (is_staff,
--     is_admin, has_perm off), so only the partner's own data shows.
-- Partner logins are unaffected (their own partner link comes first).
--
-- Run in the Supabase SQL editor after 0256. Self-contained & idempotent.
-- =====================================================================

alter table public.profiles
  add column if not exists preview_partner_kind text,
  add column if not exists preview_partner_id uuid;

-- Read requests: GET, or a read-only transaction (PostgREST runs STABLE /
-- IMMUTABLE RPCs read-only). Writes never get a preview identity.
create or replace function public.is_read_request()
returns boolean language sql stable as $$
  select coalesce(current_setting('request.method', true), '') = 'GET'
      or (coalesce(current_setting('request.method', true), '') <> ''
          and current_setting('transaction_read_only', true) = 'on');
$$;

-- The partner an Admin is previewing right now (null if none / expired).
create or replace function public.portal_preview_partner_kind()
returns text language sql stable security definer set search_path = public as $$
  select p.preview_partner_kind from public.profiles p
   where p.id = auth.uid() and p.role = 'admin'
     and p.preview_partner_id is not null and p.preview_until > now();
$$;
create or replace function public.portal_preview_partner_id()
returns uuid language sql stable security definer set search_path = public as $$
  select p.preview_partner_id from public.profiles p
   where p.id = auth.uid() and p.role = 'admin'
     and p.preview_partner_id is not null and p.preview_until > now();
$$;
grant execute on function public.portal_preview_partner_kind() to authenticated;
grant execute on function public.portal_preview_partner_id() to authenticated;

-- Re-emitted from 0121 with the preview.
create or replace function public.my_partner_kind()
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select partner_kind from public.profiles
      where id = auth.uid() and role = 'partner' and partner_id is not null),
    case when public.is_read_request() then public.portal_preview_partner_kind() end
  );
$$;
create or replace function public.my_partner_id()
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select partner_id from public.profiles
      where id = auth.uid() and role = 'partner' and partner_kind is not null),
    case when public.is_read_request() then public.portal_preview_partner_id() end
  );
$$;

-- Re-emitted from 0169: a partner preview also switches staff access off.
create or replace function public.in_portal_preview()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
     where p.id = auth.uid() and p.role = 'admin'
       and (p.preview_client_id is not null or p.preview_partner_id is not null)
       and p.preview_until > now()
  );
$$;
grant execute on function public.in_portal_preview() to authenticated;

-- Re-emitted from 0169 with the partner preview.
create or replace function public.has_perm(p_key text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  me public.profiles%rowtype;
  role_key text;
  defaults jsonb := '{
    "user": {
      "ops": true, "shipments": true, "quotes": true, "warehouse": true, "customs": true,
      "customers": true, "suppliers": true, "leads": true, "inbox": false,
      "rates": false, "settings": true, "crm": true, "delete": false
    },
    "partner": {"delete_sheets": false, "edit_coverage": false, "see_history": false}
  }'::jsonb;
  v text;
begin
  select * into me from public.profiles where id = auth.uid();
  if not found then
    return false;
  end if;
  if me.role = 'admin' then
    -- No staff permissions while previewing a customer or partner portal (0169 / 0257).
    return not ((me.preview_client_id is not null or me.preview_partner_id is not null) and me.preview_until > now());
  end if;
  role_key := case
    when me.role = 'user' then 'user'
    when me.role = 'partner' and me.partner_id is not null then 'partner'
  end;
  if role_key is null then
    return false;
  end if;
  v := me.permissions ->> p_key;
  if v is null then
    select role_permissions -> role_key ->> p_key into v from public.company_settings where id = 1;
  end if;
  if v is null then
    v := defaults -> role_key ->> p_key;
  end if;
  return coalesce(v::boolean, false);
end;
$$;

-- Start previewing a partner (kind + id), or stop (nulls). Admin only.
create or replace function public.set_partner_preview(p_kind text, p_partner uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_company text;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Only an ExPac admin can preview the portal';
  end if;
  if p_partner is not null then
    if p_kind not in ('agent', 'transporter', 'clearing_agent', 'destination_agent') then
      raise exception 'Unknown partner type';
    end if;
    v_company := public.partner_company(p_kind, p_partner);
    if v_company is null then
      raise exception 'Partner not found';
    end if;
  end if;
  perform set_config('expac.trusted_profile_update', 'on', true);
  update public.profiles
     set preview_client_id = null,
         preview_partner_kind = case when p_partner is null then null else p_kind end,
         preview_partner_id = p_partner,
         preview_until = case when p_partner is null then null else now() + interval '2 hours' end
   where id = auth.uid();
  perform set_config('expac.trusted_profile_update', 'off', true);
  return v_company;
end;
$$;
grant execute on function public.set_partner_preview(text, uuid) to authenticated;

-- Re-emitted from 0170: starting / stopping a customer preview also ends a
-- partner preview (so "Exit preview" anywhere stops both).
create or replace function public.set_portal_preview(p_client uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_company text;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Only an ExPac admin can preview the portal';
  end if;
  if p_client is not null then
    select company into v_company from public.clients where id = p_client;
    if v_company is null then
      raise exception 'Customer not found';
    end if;
  end if;
  perform set_config('expac.trusted_profile_update', 'on', true);
  update public.profiles
     set preview_client_id = p_client,
         preview_partner_kind = null,
         preview_partner_id = null,
         preview_until = case when p_client is null then null else now() + interval '2 hours' end
   where id = auth.uid();
  perform set_config('expac.trusted_profile_update', 'off', true);
  return v_company;
end;
$$;
grant execute on function public.set_portal_preview(uuid) to authenticated;

notify pgrst, 'reload schema';
