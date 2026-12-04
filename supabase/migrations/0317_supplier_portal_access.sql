-- 0317: Suppliers › Portal Access, every supplier portal login in one list.
-- list_supplier_logins(): admin only. Each login with its supplier, status,
-- own permission settings, last sign-in, last seen on the portal and visits
-- in the last 30 days (portal_visits, 0316).
--
-- Run in the Supabase SQL editor after 0316. Self-contained & idempotent.

create or replace function public.list_supplier_logins()
returns table (id uuid, full_name text, email text, role text, partner_kind text, partner_id uuid,
               company text, permissions jsonb, created_at timestamptz, last_sign_in_at timestamptz,
               last_seen_at timestamptz, visits_30d bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Not authorised';
  end if;
  return query
    select p.id, p.full_name, p.email, p.role::text, p.partner_kind, p.partner_id,
           public.partner_company(p.partner_kind, p.partner_id),
           to_jsonb(p.permissions), p.created_at, u.last_sign_in_at,
           (select max(v.last_seen_at) from public.portal_visits v where v.user_id = p.id),
           (select count(*) from public.portal_visits v where v.user_id = p.id and v.started_at > now() - interval '30 days')
      from public.profiles p
      left join auth.users u on u.id = p.id
     where p.partner_id is not null
     order by 7, p.email;
end;
$$;
revoke all on function public.list_supplier_logins() from public, anon;
grant execute on function public.list_supplier_logins() to authenticated;

notify pgrst, 'reload schema';
