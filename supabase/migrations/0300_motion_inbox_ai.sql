-- =====================================================================
-- 0300 Motion Inbox PR 6: Motion AI reads every email on arrival
-- =====================================================================
-- * Every new email from outside (not bulk, spam or ExPac addresses) is
--   queued for Motion AI, which records:
--     ai_category    quote_request | booking | shipment_update | invoice |
--                    rate_sheet | query | complaint | marketing | other
--     ai_priority    high | normal | low
--     ai_summary     one line
--     ai_ask         what the sender wants from us, if anything
--     ai_needs_reply does it need an answer from ExPac
-- * The motion-inbox-ai Edge Function does the reading (cheap model from
--   Settings > Motion AI, "trigger"), called every minute by pg_cron only
--   when something is waiting. It respects the Motion AI on/off switch and
--   the monthly spend cap, and email text is passed to it as data only.
-- * inbox_outstanding_v: the newest unanswered ask per conversation (last
--   30 days), for the Inbox "Outstanding" view and the daily briefing.
-- * Emails from the last 14 days are queued once so the view starts full.
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Columns ----------
alter table public.inbox_messages
  add column if not exists ai_status      text,
  add column if not exists ai_attempts    int not null default 0,
  add column if not exists ai_at          timestamptz,
  add column if not exists ai_category    text,
  add column if not exists ai_priority    text,
  add column if not exists ai_summary     text,
  add column if not exists ai_ask         text,
  add column if not exists ai_needs_reply boolean,
  add column if not exists ai_error       text;

do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_ai_status_chk
    check (ai_status in ('queued', 'working', 'done', 'skipped', 'failed'));
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_ai_category_chk
    check (ai_category in ('quote_request', 'booking', 'shipment_update', 'invoice', 'rate_sheet',
                           'query', 'complaint', 'marketing', 'other'));
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_ai_priority_chk
    check (ai_priority in ('high', 'normal', 'low'));
exception when duplicate_object then null;
end $$;

create index if not exists inbox_messages_ai_queue on public.inbox_messages (sent_at desc)
  where ai_status in ('queued', 'working');
create index if not exists inbox_messages_ai_open on public.inbox_messages (mailbox_id, thread_key, sent_at desc)
  where ai_needs_reply and direction = 'in';

-- Views pick up the new columns.
drop view if exists public.inbox_mine_v;
drop view if exists public.inbox_messages_v;
create view public.inbox_messages_v with (security_invoker = true) as
  select m.*, s.category, s.record_kind, s.record_id, s.record_name,
         j.reference as job_reference,
         public.inbox_folder_role(m.mailbox_id, m.folder) as folder_role,
         q.reference as quote_reference,
         c.company as client_name,
         public.inbox_supplier_name(m.supplier_kind, m.supplier_id) as supplier_name
    from public.inbox_messages m
    left join lateral public.inbox_sender_match(
      case when m.direction = 'out' then m.to_emails[1] else m.from_email end
    ) s on true
    left join public.jobs j on j.id = m.job_id
    left join public.quotes q on q.id = m.quote_id
    left join public.clients c on c.id = m.client_id;
grant select on public.inbox_messages_v to authenticated;

create view public.inbox_mine_v with (security_invoker = true) as
  select * from public.inbox_messages_v
   where mailbox_id in (select unnest(public.my_mailbox_ids())) and gone_at is null;
grant select on public.inbox_mine_v to authenticated;

drop view if exists public.inbox_mine;
create view public.inbox_mine with (security_invoker = true) as
  select * from public.inbox_messages
   where mailbox_id in (select unnest(public.my_mailbox_ids())) and gone_at is null;
grant select on public.inbox_mine to authenticated;

-- ---------- 2. Queue on arrival ----------
create or replace function public.inbox_ai_wants(
  p_direction text, p_bulk boolean, p_spam boolean, p_from text
) returns boolean language sql immutable set search_path = public as $$
  select coalesce(p_direction, '') = 'in'
     and not coalesce(p_bulk, false)
     and not coalesce(p_spam, false)
     and coalesce(p_from, '') <> ''
     and coalesce(p_from, '') !~* '(@|\.)expac\.co\.za$'
     and coalesce(p_from, '') !~* '^(no-?reply|do-?not-?reply|mailer-daemon|postmaster)@';
$$;

create or replace function public.inbox_ai_queue()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.ai_status is null
     and public.inbox_ai_wants(new.direction, new.is_bulk, new.spam, new.from_email)
     and coalesce(new.sent_at, now()) > now() - interval '3 days'
     and new.deleted_at is null then
    new.ai_status := 'queued';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_inbox_ai_queue on public.inbox_messages;
create trigger trg_inbox_ai_queue before insert on public.inbox_messages
  for each row execute function public.inbox_ai_queue();

-- ---------- 3. Claim (Edge Function only) ----------
-- Hands out up to p_limit waiting emails, newest first. A claim older than
-- 10 minutes (the function died) is handed out again, 3 tries at most.
create or replace function public.inbox_ai_claim(p_limit int default 20)
returns table (
  id uuid, from_email text, from_name text, to_emails text[], cc_emails text[],
  subject text, body text, has_attachments boolean, sent_at timestamptz,
  sender_type text, sender_name text, job_reference text, quote_reference text
)
language plpgsql security definer set search_path = public as $$
begin
  update public.inbox_messages m
     set ai_status = 'failed', ai_error = coalesce(m.ai_error, 'Gave up after 3 tries')
   where m.ai_status = 'working' and m.ai_at < now() - interval '10 minutes' and m.ai_attempts >= 3;

  return query
  with picked as (
    select x.id from public.inbox_messages x
     where x.ai_status = 'queued'
        or (x.ai_status = 'working' and x.ai_at < now() - interval '10 minutes' and x.ai_attempts < 3)
     order by x.sent_at desc
     limit greatest(1, least(coalesce(p_limit, 20), 50))
     for update skip locked
  ), upd as (
    update public.inbox_messages m
       set ai_status = 'working', ai_attempts = m.ai_attempts + 1, ai_at = now()
      from picked where m.id = picked.id
    returning m.*
  )
  select u.id, u.from_email, u.from_name, u.to_emails, u.cc_emails, u.subject,
         left(coalesce(nullif(u.body_text, ''), u.snippet, ''), 6000),
         u.has_attachments, u.sent_at,
         s.category, s.record_name, j.reference, q.reference
    from upd u
    left join lateral public.inbox_sender_match(u.from_email) s on true
    left join public.jobs j on j.id = u.job_id
    left join public.quotes q on q.id = u.quote_id;
end;
$$;
revoke all on function public.inbox_ai_claim(int) from public, anon, authenticated;
grant execute on function public.inbox_ai_claim(int) to service_role;

-- ---------- 4. Outstanding requests ----------
-- The newest message per conversation that Motion AI says needs a reply,
-- with no reply sent after it and the conversation not Done. Your mailboxes
-- only (the service key, used by the daily briefing, sees all).
create or replace view public.inbox_outstanding_v with (security_invoker = true) as
  select distinct on (m.mailbox_id, coalesce(m.thread_key, m.id::text))
         m.id, m.mailbox_id, m.thread_key, m.from_name, m.from_email, m.subject, m.sent_at,
         m.ai_category, m.ai_priority, m.ai_summary, m.ai_ask,
         m.job_id, j.reference as job_reference,
         m.quote_id, q.reference as quote_reference,
         c.company as client_name,
         t.assigned_to, p.full_name as assigned_name,
         coalesce(t.status, 'open') as thread_status,
         b.email as mailbox_address
    from public.inbox_messages m
    left join public.inbox_threads t on t.mailbox_id = m.mailbox_id and t.thread_key = m.thread_key
    left join public.profiles p on p.id = t.assigned_to
    left join public.jobs j on j.id = m.job_id
    left join public.quotes q on q.id = m.quote_id
    left join public.clients c on c.id = m.client_id
    left join public.mailboxes b on b.id = m.mailbox_id
   where m.direction = 'in'
     and m.ai_needs_reply
     and coalesce(m.ai_category, '') <> 'marketing'
     and m.gone_at is null and m.deleted_at is null and m.archived_at is null
     and not coalesce(m.spam, false) and not coalesce(m.is_bulk, false)
     and m.done_at is null and m.replied_at is null and not coalesce(m.answered, false)
     and coalesce(t.status, 'open') <> 'done'
     and m.sent_at > now() - interval '30 days'
     and (auth.role() = 'service_role' or m.mailbox_id in (select unnest(public.my_mailbox_ids())))
     and not exists (
       select 1 from public.inbox_messages o
        where o.mailbox_id = m.mailbox_id and o.thread_key = m.thread_key
          and o.direction = 'out' and o.sent_at > m.sent_at and o.gone_at is null
     )
   order by m.mailbox_id, coalesce(m.thread_key, m.id::text), m.sent_at desc;
grant select on public.inbox_outstanding_v to authenticated;

-- ---------- 5. Cron ----------
create or replace function private.call_inbox_ai()
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare
  c   private.follow_up_config%rowtype;
  req bigint;
begin
  if not exists (select 1 from public.ai_settings where id = 1 and enabled) then
    return null;
  end if;
  if not exists (
    select 1 from public.inbox_messages
     where ai_status = 'queued'
        or (ai_status = 'working' and ai_at < now() - interval '10 minutes')
  ) then
    return null;
  end if;
  select * into c from private.follow_up_config where id = 1;
  if coalesce(c.cron_secret, '') = '' then
    return null;
  end if;
  req := net.http_post(
    url := 'https://fdzwnvinqiqrexhzgqkp.supabase.co/functions/v1/motion-inbox-ai',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', c.cron_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
  insert into private.job_calls (request_id, job) values (req, 'motion-inbox-ai') on conflict do nothing;
  return req;
end;
$$;
revoke all on function private.call_inbox_ai() from public;

do $$
begin
  perform cron.unschedule('motion-inbox-ai');
exception when others then null;
end $$;
select cron.schedule('motion-inbox-ai', '* * * * *', 'select private.call_inbox_ai()');

-- ---------- 6. Queue the last 14 days once ----------
update public.inbox_messages m
   set ai_status = 'queued'
 where m.ai_status is null
   and public.inbox_ai_wants(m.direction, m.is_bulk, m.spam, m.from_email)
   and m.sent_at > now() - interval '14 days'
   and m.gone_at is null and m.deleted_at is null;

notify pgrst, 'reload schema';
