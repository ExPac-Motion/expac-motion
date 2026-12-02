-- =====================================================================
-- 0295 Motion Inbox PR 2: shared mailboxes and team work
-- =====================================================================
-- * SHARED MAILBOXES. A mailbox can have members (mailbox_members) as
--   well as its owner. Members see and work its mail exactly like the
--   owner (my_mailbox_ids() now includes them, so every Inbox policy and
--   view follows). Only the owner (or an admin for a mailbox nobody owns)
--   changes its settings; admins choose the members. support@ is marked
--   shared.
-- * CONVERSATIONS. inbox_threads holds one row per conversation
--   (mailbox + thread_key): who owns it (assigned_to) and its status
--   (open / waiting / done). A new email from outside reopens a waiting
--   or done conversation. Assigning someone notifies them (inbox.assigned).
-- * INTERNAL NOTES. inbox_notes: team notes on a conversation, never
--   sent. @mentions notify the people named (inbox.mention).
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Shared mailboxes ----------
alter table public.mailboxes add column if not exists shared boolean not null default false;

create table if not exists public.mailbox_members (
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  added_by   uuid default auth.uid(),
  added_at   timestamptz not null default now(),
  primary key (mailbox_id, user_id)
);
create index if not exists mailbox_members_user on public.mailbox_members (user_id);

-- My mailboxes: the one I own, the shared ones I'm a member of, plus
-- (admins) any nobody owns yet.
create or replace function public.my_mailbox_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(b.id), '{}')
    from public.mailboxes b
   where b.owner_id = auth.uid()
      or (b.owner_id is null and public.is_admin())
      or exists (select 1 from public.mailbox_members mm where mm.mailbox_id = b.id and mm.user_id = auth.uid());
$$;
grant execute on function public.my_mailbox_ids() to authenticated;

-- Mailboxes whose settings I may change: owned, or unowned for admins.
create or replace function public.my_owned_mailbox_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(b.id), '{}')
    from public.mailboxes b
   where b.owner_id = auth.uid() or (b.owner_id is null and public.is_admin());
$$;
grant execute on function public.my_owned_mailbox_ids() to authenticated;

drop policy if exists "own mailbox settings" on public.mailboxes;
create policy "own mailbox settings" on public.mailboxes for update to authenticated
  using (id in (select unnest(public.my_owned_mailbox_ids())))
  with check (id in (select unnest(public.my_owned_mailbox_ids())));

alter table public.mailbox_members enable row level security;
drop policy if exists "members read" on public.mailbox_members;
create policy "members read" on public.mailbox_members for select to authenticated
  using (public.is_admin() or mailbox_id in (select unnest(public.my_mailbox_ids())));
revoke insert, update, delete on public.mailbox_members from anon, authenticated;
grant select on public.mailbox_members to authenticated;

-- Admins set a mailbox's members (replaces the list). Any members make it shared.
create or replace function public.mailbox_set_members(p_mailbox uuid, p_users uuid[])
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can choose who shares a mailbox';
  end if;
  if not exists (select 1 from public.mailboxes where id = p_mailbox) then
    raise exception 'No such mailbox';
  end if;
  delete from public.mailbox_members
   where mailbox_id = p_mailbox and not (user_id = any (coalesce(p_users, '{}')));
  insert into public.mailbox_members (mailbox_id, user_id)
  select p_mailbox, u
    from unnest(coalesce(p_users, '{}')) u
    join public.profiles p on p.id = u and p.role in ('admin', 'user')
   where u is distinct from (select owner_id from public.mailboxes where id = p_mailbox)
  on conflict do nothing;
  update public.mailboxes
     set shared = exists (select 1 from public.mailbox_members where mailbox_id = p_mailbox)
                  or lower(email) = 'support@expac.co.za'
   where id = p_mailbox;
end;
$$;
revoke execute on function public.mailbox_set_members(uuid, uuid[]) from public, anon;
grant execute on function public.mailbox_set_members(uuid, uuid[]) to authenticated;

update public.mailboxes set shared = true where lower(email) = 'support@expac.co.za';

-- ---------- 2. Conversations: owner and status ----------
create table if not exists public.inbox_threads (
  mailbox_id  uuid not null references public.mailboxes (id) on delete cascade,
  thread_key  text not null,
  assigned_to uuid references public.profiles (id) on delete set null,
  assigned_by uuid,
  assigned_at timestamptz,
  status      text not null default 'open' check (status in ('open', 'waiting', 'done')),
  status_by   uuid,
  status_at   timestamptz not null default now(),
  subject     text,
  updated_at  timestamptz not null default now(),
  primary key (mailbox_id, thread_key)
);
create index if not exists inbox_threads_assigned on public.inbox_threads (assigned_to) where status <> 'done';

alter table public.inbox_threads enable row level security;
drop policy if exists "inbox threads read" on public.inbox_threads;
create policy "inbox threads read" on public.inbox_threads for select to authenticated
  using (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())));
drop policy if exists "inbox threads add" on public.inbox_threads;
create policy "inbox threads add" on public.inbox_threads for insert to authenticated
  with check (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())));
drop policy if exists "inbox threads change" on public.inbox_threads;
create policy "inbox threads change" on public.inbox_threads for update to authenticated
  using (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())))
  with check (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())));
revoke delete on public.inbox_threads from anon, authenticated;
grant select, insert, update on public.inbox_threads to authenticated;

-- Who / when on every change; the assignee must be staff.
create or replace function public.inbox_threads_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  if tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to then
    if new.assigned_to is not null and public.staff_or_null(new.assigned_to) is null then
      raise exception 'Only an ExPac staff login can own a conversation';
    end if;
    new.assigned_by := auth.uid();
    new.assigned_at := case when new.assigned_to is null then null else now() end;
  end if;
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    new.status_by := auth.uid();
    new.status_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists trg_inbox_threads_stamp on public.inbox_threads;
create trigger trg_inbox_threads_stamp before insert or update on public.inbox_threads
  for each row execute function public.inbox_threads_stamp();

-- Assigning someone tells them (not when you take it yourself).
create or replace function public.ev_inbox_threads()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid()
     and (tg_op = 'INSERT' or old.assigned_to is distinct from new.assigned_to) then
    perform public.motion_emit('inbox.assigned',
                               'Email for you: ' || coalesce(nullif(new.subject, ''), '(no subject)'),
                               '/inbox?thread=' || new.thread_key,
                               p_users => array[new.assigned_to],
                               p_record_kind => 'inbox_thread', p_data => jsonb_build_object('mailbox_id', new.mailbox_id, 'thread_key', new.thread_key));
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_inbox_threads on public.inbox_threads;
create trigger trg_ev_inbox_threads after insert or update of assigned_to on public.inbox_threads
  for each row execute function public.ev_inbox_threads();

-- A new email from outside reopens a waiting or done conversation.
create or replace function public.inbox_thread_reopen()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.direction = 'in' and new.mailbox_id is not null and coalesce(new.thread_key, '') <> ''
     and not coalesce(new.from_email, '') ~* '(@|\.)expac\.co\.za$' then
    update public.inbox_threads t
       set status = 'open'
     where t.mailbox_id = new.mailbox_id and t.thread_key = new.thread_key and t.status <> 'open';
  end if;
  return null;
end;
$$;
drop trigger if exists trg_inbox_thread_reopen on public.inbox_messages;
create trigger trg_inbox_thread_reopen after insert on public.inbox_messages
  for each row execute function public.inbox_thread_reopen();

-- ---------- 3. Internal notes ----------
create table if not exists public.inbox_notes (
  id         uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  thread_key text not null,
  author_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body       text not null check (length(btrim(body)) > 0 and length(body) <= 5000),
  mentions   uuid[] not null default '{}',
  subject    text,
  created_at timestamptz not null default now()
);
create index if not exists inbox_notes_thread on public.inbox_notes (mailbox_id, thread_key, created_at);

alter table public.inbox_notes enable row level security;
drop policy if exists "inbox notes read" on public.inbox_notes;
create policy "inbox notes read" on public.inbox_notes for select to authenticated
  using (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())));
drop policy if exists "inbox notes add" on public.inbox_notes;
create policy "inbox notes add" on public.inbox_notes for insert to authenticated
  with check (public.can_use_inbox() and author_id = auth.uid() and mailbox_id in (select unnest(public.my_mailbox_ids())));
drop policy if exists "inbox notes delete own" on public.inbox_notes;
create policy "inbox notes delete own" on public.inbox_notes for delete to authenticated
  using (author_id = auth.uid());
revoke update on public.inbox_notes from anon, authenticated;
grant select, insert, delete on public.inbox_notes to authenticated;

create or replace function public.ev_inbox_notes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  who text := coalesce((select nullif(p.full_name, '') from public.profiles p where p.id = new.author_id), 'Someone');
begin
  if coalesce(array_length(new.mentions, 1), 0) > 0 then
    perform public.motion_emit('inbox.mention',
                               who || ' mentioned you on an email: ' || coalesce(nullif(new.subject, ''), '(no subject)'),
                               '/inbox?thread=' || new.thread_key,
                               p_users => new.mentions,
                               p_record_kind => 'inbox_note', p_record_id => new.id,
                               p_data => jsonb_build_object('mailbox_id', new.mailbox_id, 'thread_key', new.thread_key));
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_inbox_notes on public.inbox_notes;
create trigger trg_ev_inbox_notes after insert on public.inbox_notes
  for each row execute function public.ev_inbox_notes();

-- ---------- 4. Notification rules ----------
insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('inbox.assigned', 'Email conversation assigned to you', 'mail', '{assignee}', null, 'normal', true, 125),
  ('inbox.mention',  'Mentioned in an email note',          'mail', '{assignee}', null, 'normal', true, 126)
on conflict (event_type) do nothing;

-- ---------- 5. Live updates ----------
do $$
begin
  begin
    alter publication supabase_realtime add table public.inbox_threads;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.inbox_notes;
  exception when duplicate_object then null;
  end;
end;
$$;

notify pgrst, 'reload schema';
