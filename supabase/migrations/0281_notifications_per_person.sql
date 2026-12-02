-- =====================================================================
-- 0281 Notifications per person (docs/tasks-notes-notifications-design.md, step 1)
-- =====================================================================
-- Until now the bell worked its list out in each browser from the last 30
-- days of data: everyone saw everything and "read" was shared by the whole
-- team. From now on:
--   motion_events        one row per thing that happened, written by the
--                        database (never the browser); part 2 (customer and
--                        supplier mails) will read the same events
--   notification_rules   who hears about each event type, with what
--                        priority; editable by an Admin, seeded below
--   notifications        one row per PERSON per event, with that person's
--                        own read / archived state; live (Realtime)
--   department_defaults  default person and manager per department, used
--                        when a rule has no specific person
--   jobs.ops_owner_id    the shipment owner: whoever accepts the quote
--                        (else the quote's sales person, else who created
--                        the shipment, else Support's default person)
-- Nobody is notified about their own action. Shipment timeline date
-- changes are recorded but notify nobody (rule switched off), which removes
-- most of the noise.
--
-- Run in the Supabase SQL editor after 0280. Self-contained & idempotent.
-- =====================================================================

begin;

-- ---------- 1. Department defaults ----------
create table if not exists public.department_defaults (
  department      text primary key
                  check (department in ('management', 'support', 'sales', 'accounts', 'bdr', 'warehouse')),
  default_user_id uuid references public.profiles (id) on delete set null,
  manager_user_id uuid references public.profiles (id) on delete set null,
  updated_at      timestamptz not null default now()
);
insert into public.department_defaults (department)
values ('management'), ('support'), ('sales'), ('accounts'), ('bdr'), ('warehouse')
on conflict (department) do nothing;

alter table public.department_defaults enable row level security;
drop policy if exists "staff read" on public.department_defaults;
create policy "staff read" on public.department_defaults
  for select to authenticated using (public.is_staff());
drop policy if exists "admin write" on public.department_defaults;
create policy "admin write" on public.department_defaults
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- A staff login, or null (customers / suppliers never own anything).
create or replace function public.staff_or_null(p uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.profiles where id = p and role in ('admin', 'user');
$$;

-- ---------- 2. Shipment owner ----------
alter table public.jobs add column if not exists ops_owner_id uuid references public.profiles (id) on delete set null;
create index if not exists jobs_ops_owner_idx on public.jobs (ops_owner_id);

create or replace function public.jobs_default_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.staff_or_null(new.ops_owner_id) is null then
    new.ops_owner_id := coalesce(
      public.staff_or_null(auth.uid()),
      (select public.staff_or_null(q.sales_person_id) from public.quotes q where q.id = new.quote_id),
      public.staff_or_null(new.created_by),
      (select d.default_user_id from public.department_defaults d where d.department = 'support'));
  end if;
  return new;
end;
$$;
drop trigger if exists trg_jobs_default_owner on public.jobs;
create trigger trg_jobs_default_owner before insert on public.jobs
  for each row execute function public.jobs_default_owner();

-- Existing shipments: who created them, else the quote's sales person.
update public.jobs j
   set ops_owner_id = coalesce(public.staff_or_null(j.created_by),
                               (select public.staff_or_null(q.sales_person_id) from public.quotes q where q.id = j.quote_id))
 where j.ops_owner_id is null;

-- ---------- 3. Events ----------
create table if not exists public.motion_events (
  id          uuid primary key default gen_random_uuid(),
  type        text not null,
  record_kind text,
  record_id   uuid,
  job_id      uuid references public.jobs (id) on delete set null,
  client_id   uuid references public.clients (id) on delete set null,
  actor_id    uuid default auth.uid(),
  title       text not null,
  link        text,
  data        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists motion_events_created_idx on public.motion_events (created_at desc);
create index if not exists motion_events_job_idx on public.motion_events (job_id);
alter table public.motion_events enable row level security;
drop policy if exists "staff read" on public.motion_events;
create policy "staff read" on public.motion_events
  for select to authenticated using (public.is_staff());

-- ---------- 4. Rules ----------
-- audience tokens: shipment_owner, quote_sales, client_sales, lead_sales,
-- assignee, admins, dept:<department>. fallback is used when the audience
-- finds nobody; Admins are the last resort, so nothing is lost.
create table if not exists public.notification_rules (
  event_type text primary key,
  label      text not null,
  domain     text not null check (domain in ('sales', 'shipments', 'operations', 'mail')),
  audience   text[] not null,
  fallback   text,
  priority   text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  enabled    boolean not null default true,
  sort       int not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.notification_rules enable row level security;
drop policy if exists "staff read" on public.notification_rules;
create policy "staff read" on public.notification_rules
  for select to authenticated using (public.is_staff());
drop policy if exists "admin write" on public.notification_rules;
create policy "admin write" on public.notification_rules
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('lead.created',          'New lead',                               'sales',      '{lead_sales}',                     'dept:sales',   'normal', true,  10),
  ('quote.portal_request',  'Portal quote request',                   'sales',      '{client_sales}',                   'dept:sales',   'high',   true,  20),
  ('quote.portal_declined', 'Quote declined on the portal',           'sales',      '{quote_sales}',                    'dept:sales',   'normal', true,  30),
  ('quote.won',             'Quote won',                              'sales',      '{quote_sales}',                    'dept:sales',   'normal', true,  40),
  ('shipment.created',      'New shipment',                           'shipments',  '{shipment_owner}',                 'dept:support', 'normal', true,  50),
  ('shipment.status',       'Shipment status changed',                'shipments',  '{shipment_owner}',                 null,           'low',    true,  60),
  ('shipment.timeline',     'Timeline / tracking date changed',       'shipments',  '{shipment_owner}',                 null,           'low',    false, 70),
  ('shipment.update',       'Other shipment update (delay, note)',    'shipments',  '{shipment_owner}',                 'dept:support', 'normal', true,  80),
  ('shipment.document',     'Document uploaded by customer / supplier','shipments', '{shipment_owner}',                 'dept:support', 'normal', true,  90),
  ('customer.request',      'Customer request on the portal',         'operations', '{shipment_owner,client_sales}',    'dept:support', 'high',   true, 100),
  ('customer.message',      'Customer portal message',                'mail',       '{client_sales}',                   'dept:sales',   'normal', true, 110),
  ('message.inbound',       'Email reply on a shipment',              'mail',       '{shipment_owner}',                 'dept:support', 'normal', true, 120),
  ('supplier.accepted',     'Supplier accepted a shipment',           'shipments',  '{shipment_owner}',                 null,           'low',    true, 130),
  ('supplier.declined',     'Supplier declined a shipment',           'shipments',  '{shipment_owner,dept:management}', 'dept:support', 'urgent', true, 140),
  ('supplier.message',      'Supplier message',                       'shipments',  '{shipment_owner}',                 'dept:support', 'normal', true, 150),
  ('supplier.invoice',      'Supplier invoice submitted',             'operations', '{dept:accounts}',                  null,           'normal', true, 160),
  ('task.assigned',         'Task assigned to you',                   'operations', '{assignee}',                       null,           'normal', true, 170)
on conflict (event_type) do nothing;

-- ---------- 5. Notifications ----------
create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  event_id    uuid references public.motion_events (id) on delete cascade,
  event_type  text not null,
  domain      text not null,
  priority    text not null default 'normal',
  title       text not null,
  link        text,
  job_id      uuid,
  quote_id    uuid,
  client_id   uuid,
  lead_id     uuid,
  read_at     timestamptz,
  archived_at timestamptz,
  emailed_at  timestamptz,
  pushed_at   timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
create index if not exists notifications_unread_idx on public.notifications (user_id) where read_at is null and archived_at is null;

alter table public.notifications enable row level security;
drop policy if exists "own read" on public.notifications;
create policy "own read" on public.notifications
  for select to authenticated using (user_id = auth.uid());
drop policy if exists "own update" on public.notifications;
create policy "own update" on public.notifications
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "own delete" on public.notifications;
create policy "own delete" on public.notifications
  for delete to authenticated using (user_id = auth.uid());
-- Logins only change their own read / archived state; rows come from motion_emit.
revoke insert, update on public.notifications from authenticated, anon;
grant update (read_at, archived_at) on public.notifications to authenticated;

-- ---------- 6. Routing ----------
create or replace function public.notify_audience(p_token text, p_job uuid, p_client uuid, p_quote uuid, p_lead uuid, p_users uuid[])
returns setof uuid language plpgsql stable security definer set search_path = public as $$
begin
  if p_token = 'shipment_owner' then
    return query select j.ops_owner_id from public.jobs j where j.id = p_job and j.ops_owner_id is not null;
  elsif p_token = 'quote_sales' then
    return query select q.sales_person_id from public.quotes q
                  where q.id = coalesce(p_quote, (select j.quote_id from public.jobs j where j.id = p_job))
                    and q.sales_person_id is not null;
  elsif p_token = 'client_sales' then
    return query select c.sales_person_id from public.clients c
                  where c.id = coalesce(p_client, (select j.client_id from public.jobs j where j.id = p_job))
                    and c.sales_person_id is not null;
  elsif p_token = 'lead_sales' then
    return query select l.sales_person_id from public.leads l where l.id = p_lead and l.sales_person_id is not null;
  elsif p_token = 'assignee' then
    return query select u from unnest(coalesce(p_users, '{}'::uuid[])) u;
  elsif p_token = 'admins' then
    return query select p.id from public.profiles p where p.role = 'admin';
  elsif p_token like 'dept:%' then
    -- The department's default person, else everyone in it.
    return query select d.default_user_id from public.department_defaults d
                  where d.department = substr(p_token, 6) and d.default_user_id is not null;
    if not found then
      return query select p.id from public.profiles p
                    where p.role in ('admin', 'user') and p.department = substr(p_token, 6);
    end if;
  end if;
end;
$$;
revoke execute on function public.notify_audience(text, uuid, uuid, uuid, uuid, uuid[]) from public, anon, authenticated;

-- Record an event and notify whoever its rule names. Never raises: a
-- notification problem must not stop the save that triggered it.
create or replace function public.motion_emit(
  p_type text, p_title text, p_link text,
  p_job uuid default null, p_client uuid default null, p_quote uuid default null, p_lead uuid default null,
  p_users uuid[] default null, p_data jsonb default '{}'::jsonb, p_priority text default null,
  p_record_kind text default null, p_record_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  r public.notification_rules%rowtype;
  eid uuid;
  who uuid[] := '{}';
  t text;
  actor uuid := auth.uid();
begin
  insert into public.motion_events (type, record_kind, record_id, job_id, client_id, actor_id, title, link, data)
  values (p_type, p_record_kind, p_record_id, p_job, p_client, actor, p_title, p_link, coalesce(p_data, '{}'::jsonb))
  returning id into eid;

  select * into r from public.notification_rules where event_type = p_type;
  if not found or not r.enabled then
    return eid;
  end if;

  foreach t in array r.audience loop
    who := who || array(select public.notify_audience(t, p_job, p_client, p_quote, p_lead, p_users));
  end loop;
  if coalesce(array_length(array_remove(who, null), 1), 0) = 0 and r.fallback is not null then
    who := array(select public.notify_audience(r.fallback, p_job, p_client, p_quote, p_lead, p_users));
  end if;
  if coalesce(array_length(array_remove(who, null), 1), 0) = 0 then
    who := array(select public.notify_audience('admins', p_job, p_client, p_quote, p_lead, p_users));
  end if;

  insert into public.notifications (user_id, event_id, event_type, domain, priority, title, link, job_id, quote_id, client_id, lead_id)
  select distinct u, eid, p_type, r.domain, coalesce(p_priority, r.priority), p_title, p_link, p_job, p_quote, p_client, p_lead
    from unnest(who) u
   where u is not null
     and u is distinct from actor
     and public.staff_or_null(u) is not null;
  return eid;
exception when others then
  raise warning 'motion_emit % failed: %', p_type, sqlerrm;
  return null;
end;
$$;
revoke execute on function public.motion_emit(text, text, text, uuid, uuid, uuid, uuid, uuid[], jsonb, text, text, uuid) from public, anon, authenticated;

create or replace function public.supplier_name(p_kind text, p_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(case p_kind
    when 'agent' then (select company from public.agents where id = p_id)
    when 'transporter' then (select company from public.transporters where id = p_id)
    when 'clearing_agent' then (select company from public.clearing_agents where id = p_id)
    when 'destination_agent' then (select company from public.destination_agents where id = p_id)
  end, 'Supplier');
$$;

-- ---------- 7. Where events come from ----------
create or replace function public.ev_leads()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.motion_emit('lead.created', 'New lead, ' || new.company, '/crm/leads/' || new.id,
                             p_lead => new.id, p_record_kind => 'lead', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_leads on public.leads;
create trigger trg_ev_leads after insert on public.leads
  for each row execute function public.ev_leads();

create or replace function public.ev_quotes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  who text := coalesce((select c.company from public.clients c where c.id = new.client_id), 'customer');
  link text := '/quotes/' || new.id || '/view';
begin
  if new.portal_requested_at is not null and (tg_op = 'INSERT' or old.portal_requested_at is null) then
    perform public.motion_emit('quote.portal_request', 'Portal quote request, ' || who || ', ' || new.reference, link,
                               p_client => new.client_id, p_quote => new.id, p_record_kind => 'quote', p_record_id => new.id);
  end if;
  if new.portal_decision = 'declined' and (tg_op = 'INSERT' or old.portal_decision is distinct from 'declined') then
    perform public.motion_emit('quote.portal_declined',
                               'Quote declined on the portal, ' || new.reference
                               || coalesce(': ' || nullif(btrim(new.portal_decline_reason), ''), ''), link,
                               p_client => new.client_id, p_quote => new.id, p_record_kind => 'quote', p_record_id => new.id);
  end if;
  if new.accepted_at is not null and (tg_op = 'INSERT' or old.accepted_at is null) then
    perform public.motion_emit('quote.won', 'Quote won, ' || new.reference || ', ' || who, link,
                               p_client => new.client_id, p_quote => new.id, p_record_kind => 'quote', p_record_id => new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_quotes on public.quotes;
create trigger trg_ev_quotes after insert or update of portal_requested_at, portal_decision, accepted_at on public.quotes
  for each row execute function public.ev_quotes();

create or replace function public.ev_jobs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.motion_emit('shipment.created', 'New shipment, ' || new.reference, '/jobs/' || new.id,
                             p_job => new.id, p_client => new.client_id, p_quote => new.quote_id,
                             p_record_kind => 'job', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_jobs on public.jobs;
create trigger trg_ev_jobs after insert on public.jobs
  for each row execute function public.ev_jobs();

create or replace function public.ev_job_events()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
  n text := btrim(coalesce(new.note, ''));
  kind text;
begin
  select * into j from public.jobs where id = new.job_id;
  if not found or n like 'Job created from accepted quote%' then
    return null;
  end if;
  kind := case
    when n like 'Timeline:%' or n like 'Tracking (%' then 'shipment.timeline'
    when n like 'Shipment Status set%' then 'shipment.status'
    else 'shipment.update'
  end;
  perform public.motion_emit(kind, j.reference || ', ' || coalesce(nullif(n, ''), 'moved to ' || new.milestone),
                             '/jobs/' || j.id || '?tab=activity',
                             p_job => j.id, p_client => j.client_id, p_record_kind => 'job', p_record_id => j.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_job_events on public.job_events;
create trigger trg_ev_job_events after insert on public.job_events
  for each row execute function public.ev_job_events();

create or replace function public.ev_ops_tasks()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  ref text := (select j.reference from public.jobs j where j.id = new.job_id);
begin
  if tg_op = 'INSERT' and coalesce(new.from_portal, false) then
    perform public.motion_emit('customer.request',
                               'Customer ' || case when new.kind = 'note' then 'note' else 'request' end
                               || coalesce(' on ' || ref, '') || ', ' || new.title,
                               '/ops?tab=tasks', p_job => new.job_id, p_client => new.client_id,
                               p_record_kind => 'task', p_record_id => new.id);
  end if;
  if new.kind = 'task' and new.status <> 'done' and new.assigned_to is not null
     and (tg_op = 'INSERT' or old.assigned_to is distinct from new.assigned_to) then
    perform public.motion_emit('task.assigned', 'Task for you: ' || new.title || coalesce(' (' || ref || ')', ''),
                               '/ops?tab=tasks', p_job => new.job_id, p_client => new.client_id, p_quote => new.quote_id,
                               p_lead => new.lead_id, p_users => array[new.assigned_to],
                               p_priority => case when new.priority = 'high' then 'high' end,
                               p_record_kind => 'task', p_record_id => new.id);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_ops_tasks on public.ops_tasks;
create trigger trg_ev_ops_tasks after insert or update of assigned_to on public.ops_tasks
  for each row execute function public.ev_ops_tasks();

create or replace function public.ev_messages()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
begin
  if new.direction <> 'in' then
    return null;
  end if;
  select * into j from public.jobs where id = new.job_id;
  perform public.motion_emit('message.inbound',
                             'New reply, ' || coalesce(j.reference, 'shipment') || coalesce(': ' || nullif(btrim(new.subject), ''), ''),
                             '/jobs/' || new.job_id || '?comms=1', p_job => new.job_id, p_client => j.client_id,
                             p_record_kind => 'message', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_messages on public.messages;
create trigger trg_ev_messages after insert on public.messages
  for each row execute function public.ev_messages();

create or replace function public.ev_client_chat()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.direction <> 'in' then
    return null;
  end if;
  perform public.motion_emit('customer.message',
                             'New portal message, ' || coalesce((select c.company from public.clients c where c.id = new.client_id), 'customer'),
                             '/crm?tab=messages', p_client => new.client_id, p_record_kind => 'client_chat', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_client_chat on public.client_chat;
create trigger trg_ev_client_chat after insert on public.client_chat
  for each row execute function public.ev_client_chat();

-- Uploads by a customer or supplier (not ExPac's own, not generated docs).
create or replace function public.ev_shipment_documents()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
begin
  if new.kind = 'generated' or public.staff_or_null(auth.uid()) is not null then
    return null;
  end if;
  select * into j from public.jobs where id = new.job_id;
  perform public.motion_emit('shipment.document', 'Document uploaded, ' || new.name || ' (' || coalesce(j.reference, 'shipment') || ')',
                             '/jobs/' || new.job_id || '?tab=documents', p_job => new.job_id, p_client => j.client_id,
                             p_record_kind => 'document', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_shipment_documents on public.shipment_documents;
create trigger trg_ev_shipment_documents after insert on public.shipment_documents
  for each row execute function public.ev_shipment_documents();

create or replace function public.ev_partner_messages()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
begin
  if new.direction <> 'in' then
    return null;
  end if;
  select * into j from public.jobs where id = new.job_id;
  perform public.motion_emit('supplier.message',
                             'Message from ' || public.supplier_name(new.partner_kind, new.partner_id) || ' (' || coalesce(j.reference, 'shipment') || ')',
                             '/jobs/' || new.job_id || '?tab=partners', p_job => new.job_id, p_client => j.client_id,
                             p_record_kind => 'supplier_message', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_partner_messages on public.job_partner_messages;
create trigger trg_ev_partner_messages after insert on public.job_partner_messages
  for each row execute function public.ev_partner_messages();

create or replace function public.ev_partner_assignments()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
  who text := public.supplier_name(new.partner_kind, new.partner_id);
begin
  if tg_op = 'UPDATE' and old.status = new.status then
    return null;
  end if;
  -- "Booked by ExPac" acceptances (0274) are ExPac's own doing: no notice.
  if new.status = 'accepted' and coalesce(new.reason, '') = 'Booked by ExPac' then
    return null;
  end if;
  select * into j from public.jobs where id = new.job_id;
  if new.status = 'declined' then
    perform public.motion_emit('supplier.declined',
                               who || ' declined ' || coalesce(j.reference, 'a shipment') || coalesce(': ' || nullif(btrim(new.reason), ''), ''),
                               '/jobs/' || new.job_id || '?tab=partners', p_job => new.job_id, p_client => j.client_id,
                               p_record_kind => 'job', p_record_id => new.job_id);
  else
    perform public.motion_emit('supplier.accepted', who || ' accepted ' || coalesce(j.reference, 'a shipment'),
                               '/jobs/' || new.job_id || '?tab=partners', p_job => new.job_id, p_client => j.client_id,
                               p_record_kind => 'job', p_record_id => new.job_id);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_partner_assignments on public.job_partner_assignments;
create trigger trg_ev_partner_assignments after insert or update of status on public.job_partner_assignments
  for each row execute function public.ev_partner_assignments();

create or replace function public.ev_partner_invoices()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
begin
  select * into j from public.jobs where id = new.job_id;
  perform public.motion_emit('supplier.invoice',
                             'Supplier invoice ' || new.invoice_no || ' from ' || public.supplier_name(new.partner_kind, new.partner_id)
                             || ' (' || coalesce(j.reference, 'shipment') || ')',
                             '/accounting/creditors', p_job => new.job_id, p_client => j.client_id,
                             p_record_kind => 'supplier_invoice', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_partner_invoices on public.partner_invoices;
create trigger trg_ev_partner_invoices after insert on public.partner_invoices
  for each row execute function public.ev_partner_invoices();

commit;

-- ---------- 8. Live ----------
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    execute 'alter publication supabase_realtime add table public.notifications';
  end if;
end;
$$;

notify pgrst, 'reload schema';
