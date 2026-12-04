-- 0316: Supplier record › Logins, sign-in history and activity per login.
--
-- 1. portal_visits: one row per portal visit (a sign-in, or coming back to a
--    signed-in tab after 30+ minutes away). The portal pings
--    log_portal_visit() on load and every few minutes while open, so each row
--    also has a last-seen time. Seeded from the sign-in sessions Supabase
--    still holds.
-- 2. job_partner_messages.created_by now defaults to the signed-in user, so
--    supplier messages show who sent them.
-- 3. partner_login_activity(kind, partner_id): admin only. Visits plus what
--    that supplier's logins did: shipment milestones / accept / decline /
--    documents, messages, rate sheet changes, invoices, documents shared,
--    agreements signed. Newest first, last 300.
--
-- Run in the Supabase SQL editor after 0315. Self-contained & idempotent.

create table if not exists public.portal_visits (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  partner_kind  text,
  partner_id    uuid,
  client_id     uuid,
  started_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  user_agent    text
);
create index if not exists portal_visits_user_idx on public.portal_visits (user_id, last_seen_at desc);
create index if not exists portal_visits_partner_idx on public.portal_visits (partner_id, started_at desc);

alter table public.portal_visits enable row level security;
-- No policies: written by log_portal_visit(), read by partner_login_activity().
revoke all on public.portal_visits from anon, authenticated;

create or replace function public.log_portal_visit(p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid  uuid := auth.uid();
  v_prof record;
  v_last uuid;
begin
  if v_uid is null then return; end if;
  select partner_kind, partner_id, client_id, preview_partner_id
    into v_prof from public.profiles where id = v_uid;
  if not found then return; end if;
  -- Staff previewing a supplier's portal are not that supplier's visit.
  if v_prof.preview_partner_id is not null then return; end if;
  if v_prof.partner_id is null and v_prof.client_id is null then return; end if;

  select id into v_last from public.portal_visits
   where user_id = v_uid and last_seen_at > now() - interval '30 minutes'
   order by last_seen_at desc limit 1;
  if v_last is not null then
    update public.portal_visits set last_seen_at = now() where id = v_last;
  else
    insert into public.portal_visits (user_id, partner_kind, partner_id, client_id, user_agent)
    values (v_uid, v_prof.partner_kind, v_prof.partner_id, v_prof.client_id, left(p_user_agent, 300));
  end if;
end;
$$;
revoke all on function public.log_portal_visit(text) from public, anon;
grant execute on function public.log_portal_visit(text) to authenticated;

-- Seed: the sign-in sessions Supabase still holds for supplier logins.
insert into public.portal_visits (user_id, partner_kind, partner_id, client_id, started_at, last_seen_at, user_agent)
select s.user_id, p.partner_kind, p.partner_id, p.client_id, s.created_at,
       greatest(s.created_at, coalesce(s.refreshed_at::timestamptz, s.updated_at, s.created_at)), left(s.user_agent, 300)
  from auth.sessions s
  join public.profiles p on p.id = s.user_id
 where p.partner_id is not null
   and not exists (select 1 from public.portal_visits v where v.user_id = s.user_id and v.started_at = s.created_at);

alter table public.job_partner_messages alter column created_by set default auth.uid();

create or replace function public.partner_login_activity(p_kind text, p_partner_id uuid)
returns table (at timestamptz, user_id uuid, email text, full_name text, action text, detail text, until timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Not authorised';
  end if;
  return query
  with u as (
    select p.id, p.email, p.full_name from public.profiles p
     where p.partner_kind = p_kind and p.partner_id = p_partner_id
  )
  select * from (
    select v.started_at, u.id, u.email, u.full_name, 'Signed in'::text, v.user_agent, v.last_seen_at
      from public.portal_visits v join u on u.id = v.user_id
    union all
    select e.created_at, u.id, u.email, u.full_name,
           case when e.note ilike 'accepted%' then 'Accepted shipment'
                when e.note ilike 'declined%' then 'Declined shipment'
                else 'Updated shipment' end,
           j.reference || coalesce(': ' || coalesce(nullif(left(e.note, 120), ''), nullif(e.milestone, '')), ''),
           null::timestamptz
      from public.job_events e join u on u.id = e.created_by
      left join public.jobs j on j.id = e.job_id
    union all
    select m.created_at, u.id, u.email, u.full_name, 'Sent a message', j.reference || ': ' || left(m.body, 120), null
      from public.job_partner_messages m join u on u.id = m.created_by
      left join public.jobs j on j.id = m.job_id
     where m.direction = 'in'
    union all
    -- One line per sheet per hour (a sheet saves in steps).
    select max(h.changed_at), u.id, u.email, u.full_name,
           case when bool_or(h.action = 'insert') then 'Added a rate sheet'
                when bool_and(h.action = 'delete') then 'Deleted a rate sheet'
                else 'Updated a rate sheet' end,
           max(coalesce(h.new_row, h.old_row) ->> 'mode') || coalesce(' · ' || max(coalesce(h.new_row, h.old_row) ->> 'route'), ''),
           null
      from public.partner_rate_sheet_history h join u on u.id = h.changed_by
     group by u.id, u.email, u.full_name, h.sheet_id, date_trunc('hour', h.changed_at)
    union all
    select i.created_at, u.id, u.email, u.full_name, 'Uploaded an invoice',
           coalesce(i.invoice_no, '') || coalesce(' · ' || j.reference, ''), null
      from public.partner_invoices i join u on u.id = i.created_by
      left join public.jobs j on j.id = i.job_id
    union all
    select d.created_at, u.id, u.email, u.full_name, 'Shared a document', d.title, null
      from public.supplier_documents d join u on u.id = d.created_by
    union all
    select a.accepted_at, u.id, u.email, u.full_name, 'Signed an agreement', cd.title, null
      from public.partner_compliance_acceptances a join u on u.id = a.accepted_by
      left join public.compliance_documents cd on cd.id = a.document_id
  ) x
  order by 1 desc
  limit 300;
end;
$$;
revoke all on function public.partner_login_activity(text, uuid) from public, anon;
grant execute on function public.partner_login_activity(text, uuid) to authenticated;

notify pgrst, 'reload schema';
