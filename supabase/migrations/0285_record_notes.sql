-- =====================================================================
-- 0285 Notes on every record (docs/tasks-notes-notifications-design.md, step 5)
-- =====================================================================
-- record_notes: one notes timeline per shipment, quotation, lead, customer
-- and supplier (all supplier types). A note can:
--   * mention colleagues (mentions): each one gets a notification
--     ("note.mention"), and an email / desktop alert per their settings;
--   * be pinned to the top;
--   * become a task (task_id records which).
-- Staff only. The author (or an Admin) edits or deletes a note.
-- Existing Tasks & Notes notes linked to a record are shown alongside by
-- the app; nothing is moved.
--
-- Run in the Supabase SQL editor after 0284. Self-contained & idempotent.
-- =====================================================================

begin;

create table if not exists public.record_notes (
  id          uuid primary key default gen_random_uuid(),
  record_kind text not null check (record_kind in
                ('job', 'quote', 'lead', 'client', 'supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent')),
  record_id   uuid not null,
  body        text not null check (length(btrim(body)) between 1 and 8000),
  mentions    uuid[] not null default '{}',
  pinned      boolean not null default false,
  task_id     uuid references public.ops_tasks (id) on delete set null,
  author_id   uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  edited_at   timestamptz
);
create index if not exists record_notes_record_idx on public.record_notes (record_kind, record_id, created_at desc);

alter table public.record_notes enable row level security;
drop policy if exists "staff read" on public.record_notes;
create policy "staff read" on public.record_notes
  for select to authenticated using (public.is_staff());
drop policy if exists "staff add" on public.record_notes;
create policy "staff add" on public.record_notes
  for insert to authenticated with check (public.is_staff() and author_id = auth.uid());
drop policy if exists "author edit" on public.record_notes;
create policy "author edit" on public.record_notes
  for update to authenticated using (public.is_staff() and (author_id = auth.uid() or public.is_admin()))
  with check (public.is_staff());
drop policy if exists "author delete" on public.record_notes;
create policy "author delete" on public.record_notes
  for delete to authenticated using (public.is_staff() and (author_id = auth.uid() or public.is_admin()));

insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('note.mention', 'You were mentioned in a note', 'operations', '{assignee}', null, 'normal', true, 210)
on conflict (event_type) do nothing;

-- Where a record's Notes tab lives.
create or replace function public.record_notes_link(p_kind text, p_id uuid)
returns text language sql immutable as $$
  select case p_kind
    when 'job' then '/jobs/' || p_id || '?tab=notes'
    when 'quote' then '/quotes/' || p_id || '/view?tab=notes'
    when 'lead' then '/crm/leads/' || p_id || '?tab=notes'
    when 'client' then '/clients/' || p_id || '?tab=notes'
    when 'supplier' then '/suppliers/' || p_id || '?tab=notes'
    when 'agent' then '/agents/' || p_id || '?tab=notes'
    when 'transporter' then '/transporters/' || p_id || '?tab=notes'
    when 'clearing_agent' then '/clearing-agents/' || p_id || '?tab=notes'
    when 'destination_agent' then '/destination-agents/' || p_id || '?tab=notes'
  end;
$$;

-- A record's name for the notification ("SEA160984", "The Carbon Hub").
create or replace function public.record_label(p_kind text, p_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(case p_kind
    when 'job' then (select reference from public.jobs where id = p_id)
    when 'quote' then (select reference from public.quotes where id = p_id)
    when 'lead' then (select company from public.leads where id = p_id)
    when 'client' then (select company from public.clients where id = p_id)
    when 'supplier' then (select company from public.suppliers where id = p_id)
    else public.supplier_name(p_kind, p_id)
  end, 'a record');
$$;

-- Newly mentioned colleagues are notified (not the author).
create or replace function public.ev_record_notes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  fresh uuid[];
  who text;
begin
  fresh := array(select m from unnest(new.mentions) m
                  where tg_op = 'INSERT' or not (m = any (coalesce(old.mentions, '{}'::uuid[]))));
  if coalesce(array_length(fresh, 1), 0) = 0 then
    return null;
  end if;
  who := coalesce((select nullif(btrim(full_name), '') from public.profiles where id = new.author_id), 'A colleague');
  perform public.motion_emit('note.mention',
                             who || ' mentioned you on ' || public.record_label(new.record_kind, new.record_id) || ': '
                             || left(regexp_replace(btrim(new.body), '\s+', ' ', 'g'), 140),
                             public.record_notes_link(new.record_kind, new.record_id),
                             p_job => case when new.record_kind = 'job' then new.record_id end,
                             p_quote => case when new.record_kind = 'quote' then new.record_id end,
                             p_lead => case when new.record_kind = 'lead' then new.record_id end,
                             p_client => case when new.record_kind = 'client' then new.record_id end,
                             p_users => fresh, p_record_kind => 'note', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_record_notes on public.record_notes;
create trigger trg_ev_record_notes after insert or update of mentions on public.record_notes
  for each row execute function public.ev_record_notes();

commit;

-- Live: a note added on one screen shows on every open one.
do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'record_notes') then
    execute 'alter publication supabase_realtime add table public.record_notes';
  end if;
end;
$$;

notify pgrst, 'reload schema';
