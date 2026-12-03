-- =====================================================================
-- 0297 Motion Inbox PR 4: follow-up reminders and scheduled send
-- =====================================================================
-- * FOLLOW-UPS. inbox_followups: "remind me on <date>" for a conversation,
--   usually "if nobody replies". Set when sending (Compose) or on any
--   conversation (reader). Every 5 minutes private.inbox_followups_tick():
--     - a reply from outside since it was set closes an "if no reply" one
--       (status replied; also done at once by a trigger on new mail),
--     - one past its date becomes due and notifies its owner
--       (inbox.followup), and shows in the Follow-up due view.
--   Set / clear / done through inbox_followup_set() and
--   inbox_followup_done() only.
-- * SCHEDULED SEND. inbox_scheduled: an email written in Compose and
--   queued for a date and time. The Outbox job (/api/outbox-send, every
--   minute) claims due ones with inbox_scheduled_claim(), sends them from
--   the mailbox, files them in the conversation and records the result.
--   Before then the writer can cancel it (it goes back to Drafts). A
--   failure notifies the writer (inbox.schedule_failed).
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Follow-ups ----------
create table if not exists public.inbox_followups (
  id          uuid primary key default gen_random_uuid(),
  mailbox_id  uuid not null references public.mailboxes (id) on delete cascade,
  thread_key  text not null,
  subject     text,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  due_at      timestamptz not null,
  if_no_reply boolean not null default true,
  status      text not null default 'open' check (status in ('open', 'due', 'done', 'replied', 'cancelled')),
  notified_at timestamptz,
  created_at  timestamptz not null default now(),
  closed_at   timestamptz
);
create index if not exists inbox_followups_open on public.inbox_followups (status, due_at) where status in ('open', 'due');
create index if not exists inbox_followups_thread on public.inbox_followups (thread_key) where status in ('open', 'due');

alter table public.inbox_followups enable row level security;
drop policy if exists "own followups" on public.inbox_followups;
create policy "own followups" on public.inbox_followups for select to authenticated
  using (public.can_use_inbox() and user_id = auth.uid() and mailbox_id in (select unnest(public.my_mailbox_ids())));
revoke insert, update, delete on public.inbox_followups from anon, authenticated;
grant select on public.inbox_followups to authenticated;

-- Set (or, with a null date, clear) your follow-up on a conversation.
create or replace function public.inbox_followup_set(p_message uuid, p_due timestamptz, p_if_no_reply boolean default true)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  m record;
  new_id uuid;
begin
  if not public.can_use_inbox() then
    raise exception 'Motion Inbox access is needed';
  end if;
  select id, mailbox_id, coalesce(nullif(thread_key, ''), id::text) as tk, subject into m
    from public.inbox_messages where id = p_message;
  if m.id is null or not (m.mailbox_id = any (public.my_mailbox_ids())) then
    raise exception 'No such email in your mailboxes';
  end if;
  update public.inbox_followups
     set status = 'cancelled', closed_at = now()
   where user_id = auth.uid() and mailbox_id = m.mailbox_id and thread_key = m.tk and status in ('open', 'due');
  if p_due is null then
    return null;
  end if;
  if p_due < now() - interval '5 minutes' then
    raise exception 'Pick a date and time in the future';
  end if;
  insert into public.inbox_followups (mailbox_id, thread_key, subject, user_id, due_at, if_no_reply)
  values (m.mailbox_id, m.tk, m.subject, auth.uid(), p_due, coalesce(p_if_no_reply, true))
  returning id into new_id;
  return new_id;
end;
$$;
revoke execute on function public.inbox_followup_set(uuid, timestamptz, boolean) from public, anon;
grant execute on function public.inbox_followup_set(uuid, timestamptz, boolean) to authenticated;

create or replace function public.inbox_followup_done(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.inbox_followups set status = 'done', closed_at = now()
   where id = p_id and user_id = auth.uid() and status in ('open', 'due');
end;
$$;
revoke execute on function public.inbox_followup_done(uuid) from public, anon;
grant execute on function public.inbox_followup_done(uuid) to authenticated;

-- A reply from outside closes "if no reply" follow-ups on that conversation.
create or replace function public.inbox_followup_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.direction = 'in' and coalesce(new.thread_key, '') <> ''
     and not coalesce(new.from_email, '') ~* '(@|\.)expac\.co\.za$' then
    update public.inbox_followups f
       set status = 'replied', closed_at = now()
     where f.thread_key = new.thread_key and f.if_no_reply and f.status in ('open', 'due')
       and new.sent_at > f.created_at;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_inbox_followup_reply on public.inbox_messages;
create trigger trg_inbox_followup_reply after insert on public.inbox_messages
  for each row execute function public.inbox_followup_reply();

-- Every 5 minutes: close answered ones, make due ones due and tell their owner.
create or replace function private.inbox_followups_tick()
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  update public.inbox_followups f
     set status = 'replied', closed_at = now()
   where f.if_no_reply and f.status in ('open', 'due')
     and exists (
       select 1 from public.inbox_messages m
        where m.thread_key = f.thread_key and m.direction = 'in' and m.sent_at > f.created_at
          and not coalesce(m.from_email, '') ~* '(@|\.)expac\.co\.za$'
     );
  for r in
    update public.inbox_followups
       set status = 'due', notified_at = now()
     where status = 'open' and due_at <= now()
    returning id, user_id, thread_key, subject, mailbox_id, if_no_reply
  loop
    perform public.motion_emit('inbox.followup',
                               case when r.if_no_reply then 'No reply yet: ' else 'Follow up: ' end
                                 || coalesce(nullif(r.subject, ''), '(no subject)'),
                               '/inbox?thread=' || r.thread_key,
                               p_users => array[r.user_id],
                               p_record_kind => 'inbox_followup', p_record_id => r.id,
                               p_data => jsonb_build_object('mailbox_id', r.mailbox_id, 'thread_key', r.thread_key));
  end loop;
end;
$$;
revoke execute on function private.inbox_followups_tick() from public, anon, authenticated;

-- ---------- 2. Scheduled send ----------
create table if not exists public.inbox_scheduled (
  id             uuid primary key default gen_random_uuid(),
  mailbox_id     uuid references public.mailboxes (id) on delete cascade,
  created_by     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  send_at        timestamptz not null,
  status         text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'failed', 'cancelled')),
  to_emails      text[] not null,
  cc_emails      text[] not null default '{}',
  bcc_emails     text[] not null default '{}',
  subject        text,
  body_html      text not null,
  body_text      text,
  draft_html     text,
  from_name      text,
  reply_to       text,
  in_reply_to    text,
  refs           text,
  reply_to_id    uuid references public.inbox_messages (id) on delete set null,
  forward_id     uuid references public.inbox_messages (id) on delete set null,
  thread_key     text,
  job_id         uuid references public.jobs (id) on delete set null,
  job_linked_by  text,
  attachments    jsonb not null default '[]'::jsonb,
  followup_days  int check (followup_days between 1 and 60),
  error          text,
  sent_message_id uuid,
  sent_at        timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists inbox_scheduled_due on public.inbox_scheduled (send_at) where status = 'scheduled';
create index if not exists inbox_scheduled_owner on public.inbox_scheduled (created_by, send_at desc);

alter table public.inbox_scheduled enable row level security;
drop policy if exists "own scheduled read" on public.inbox_scheduled;
create policy "own scheduled read" on public.inbox_scheduled for select to authenticated
  using (public.can_use_inbox() and created_by = auth.uid());
drop policy if exists "own scheduled add" on public.inbox_scheduled;
create policy "own scheduled add" on public.inbox_scheduled for insert to authenticated
  with check (public.can_use_inbox() and created_by = auth.uid() and status = 'scheduled'
              and send_at > now() and cardinality(to_emails) > 0
              and (mailbox_id is null or mailbox_id in (select unnest(public.my_mailbox_ids()))));
-- Before it goes: change the time, or cancel (back to Drafts).
drop policy if exists "own scheduled change" on public.inbox_scheduled;
create policy "own scheduled change" on public.inbox_scheduled for update to authenticated
  using (public.can_use_inbox() and created_by = auth.uid() and status = 'scheduled')
  with check (created_by = auth.uid() and status in ('scheduled', 'cancelled'));
drop policy if exists "own scheduled delete" on public.inbox_scheduled;
create policy "own scheduled delete" on public.inbox_scheduled for delete to authenticated
  using (public.can_use_inbox() and created_by = auth.uid() and status in ('scheduled', 'cancelled', 'failed'));
grant select, insert, update, delete on public.inbox_scheduled to authenticated;

create or replace function public.inbox_scheduled_stamp()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_inbox_scheduled_stamp on public.inbox_scheduled;
create trigger trg_inbox_scheduled_stamp before update on public.inbox_scheduled
  for each row execute function public.inbox_scheduled_stamp();

-- The Outbox job takes due emails (each once). Also frees ones stuck in
-- "sending" for over 15 minutes (a run that died) back to failed.
create or replace function public.inbox_scheduled_claim(p_limit int default 10)
returns setof public.inbox_scheduled language plpgsql security definer set search_path = public as $$
begin
  update public.inbox_scheduled
     set status = 'failed', error = 'Sending was interrupted; check Sent before sending again'
   where status = 'sending' and updated_at < now() - interval '15 minutes';
  return query
    update public.inbox_scheduled s
       set status = 'sending'
     where s.id in (
       select id from public.inbox_scheduled
        where status = 'scheduled' and send_at <= now()
        order by send_at
        limit greatest(1, least(coalesce(p_limit, 10), 50))
        for update skip locked
     )
    returning s.*;
end;
$$;
revoke execute on function public.inbox_scheduled_claim(int) from public, anon, authenticated;
grant execute on function public.inbox_scheduled_claim(int) to service_role;

-- A scheduled email that failed tells its writer.
create or replace function public.ev_inbox_scheduled()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'failed' and old.status is distinct from 'failed' then
    perform public.motion_emit('inbox.schedule_failed',
                               'Scheduled email not sent: ' || coalesce(nullif(new.subject, ''), '(no subject)'),
                               '/inbox?folder=scheduled',
                               p_users => array[new.created_by],
                               p_priority => 'high',
                               p_record_kind => 'inbox_scheduled', p_record_id => new.id,
                               p_data => jsonb_build_object('error', new.error));
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_inbox_scheduled on public.inbox_scheduled;
create trigger trg_ev_inbox_scheduled after update of status on public.inbox_scheduled
  for each row execute function public.ev_inbox_scheduled();

-- ---------- 3. Notification rules ----------
insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('inbox.followup',        'Email follow-up due',          'mail', '{assignee}', null, 'normal', true, 127),
  ('inbox.schedule_failed', 'Scheduled email not sent',     'mail', '{assignee}', null, 'high',   true, 128)
on conflict (event_type) do nothing;

-- ---------- 4. Live updates ----------
do $$
begin
  begin
    alter publication supabase_realtime add table public.inbox_followups;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.inbox_scheduled;
  exception when duplicate_object then null;
  end;
end;
$$;

-- ---------- 5. The 5-minute follow-up check ----------
do $$
begin
  perform 1 from pg_extension where extname = 'pg_cron';
  if not found then
    raise notice 'pg_cron not enabled, no follow-up reminders';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'inbox-followups';
  perform cron.schedule('inbox-followups', '*/5 * * * *', 'select private.inbox_followups_tick()');
end;
$$;

notify pgrst, 'reload schema';
