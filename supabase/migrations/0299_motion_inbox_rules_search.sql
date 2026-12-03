-- =====================================================================
-- 0299 Motion Inbox PR 5: search, filters, labels and rules
-- =====================================================================
-- * SEARCH. inbox_messages.search_tsv: a full-text index of subject,
--   sender and text (word forms match: "quotation" finds "quotations").
--   inbox_search() searches your mailboxes with filters: words, from, to,
--   dates, attachments, linked record, label.
-- * LABELS. inbox_messages.labels: free labels set by rules or by hand.
-- * RULES. inbox_rules, run in order on every new email from outside
--   (when the sender, subject or To address contains any of the words, the
--   sender type and attachments match), then: assign, set the status,
--   label, link a record, archive, mark "no reply needed", and/or send an
--   automatic acknowledgement. The mailbox owner or an admin manages them.
-- * ACKNOWLEDGEMENTS. inbox_acks queues them; the Outbox job sends them
--   from the mailbox (marked Auto-Submitted so auto-replies don't loop).
--   Never to bulk mail, ExPac addresses, suppliers, auto-replies, mail older
--   than a day, the same conversation twice or the same sender twice in 24h.
-- * A "Quote requests: send an acknowledgement" rule is added SWITCHED OFF
--   for support@, with the wording asked for; switch it on in Rules.
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Labels and the search index ----------
alter table public.inbox_messages add column if not exists labels text[] not null default '{}';

do $$
begin
  alter table public.inbox_messages add column search_tsv tsvector
    generated always as (
      setweight(to_tsvector('english', coalesce(subject, '')), 'A')
      || setweight(to_tsvector('simple', coalesce(from_name, '') || ' ' || coalesce(from_email, '')), 'B')
      || setweight(to_tsvector('english', left(coalesce(body_text, coalesce(snippet, '')), 20000)), 'C')
    ) stored;
exception when duplicate_column then null;
end $$;
create index if not exists inbox_messages_search on public.inbox_messages using gin (search_tsv);
create index if not exists inbox_messages_labels on public.inbox_messages using gin (labels);

-- Views pick up the new labels column.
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

-- ---------- 2. Search with filters ----------
-- p_linked: any | none | job | quote | client | supplier. Your mailboxes
-- only (security invoker: the Inbox policies apply). Returns the ids,
-- newest first (the app then reads those rows), so the views can change
-- without this function in the way.
drop function if exists public.inbox_search(text, text, text, date, date, boolean, text, text, uuid, int);
create or replace function public.inbox_search(
  p_term     text default null,
  p_from     text default null,
  p_to       text default null,
  p_after    date default null,
  p_before   date default null,
  p_attach   boolean default null,
  p_linked   text default null,
  p_label    text default null,
  p_mailbox  uuid default null,
  p_limit    int default 200
)
returns setof uuid
language sql stable security invoker set search_path = public as $$
     select m.id from public.inbox_messages m
      where m.mailbox_id in (select unnest(public.my_mailbox_ids()))
        and m.gone_at is null
        and (p_mailbox is null or m.mailbox_id = p_mailbox)
        and (coalesce(btrim(p_term), '') = ''
             or m.search_tsv @@ websearch_to_tsquery('english', p_term)
             or m.subject ilike '%' || btrim(p_term) || '%'
             or m.from_email ilike '%' || btrim(p_term) || '%'
             or m.from_name ilike '%' || btrim(p_term) || '%')
        and (coalesce(btrim(p_from), '') = ''
             or m.from_email ilike '%' || btrim(p_from) || '%'
             or m.from_name ilike '%' || btrim(p_from) || '%')
        and (coalesce(btrim(p_to), '') = ''
             or exists (select 1 from unnest(m.to_emails || m.cc_emails) t where t ilike '%' || btrim(p_to) || '%'))
        and (p_after is null or m.sent_at >= p_after::timestamptz)
        and (p_before is null or m.sent_at < (p_before + 1)::timestamptz)
        and (p_attach is null or m.has_attachments = p_attach)
        and (coalesce(p_linked, '') = ''
             or (p_linked = 'any' and (m.job_id is not null or m.quote_id is not null or m.client_id is not null or m.supplier_id is not null))
             or (p_linked = 'none' and m.job_id is null and m.quote_id is null and m.client_id is null and m.supplier_id is null)
             or (p_linked = 'job' and m.job_id is not null)
             or (p_linked = 'quote' and m.quote_id is not null)
             or (p_linked = 'client' and m.client_id is not null)
             or (p_linked = 'supplier' and m.supplier_id is not null))
        and (coalesce(btrim(p_label), '') = '' or lower(btrim(p_label)) = any (select lower(x) from unnest(m.labels) x))
      order by m.sent_at desc
      limit greatest(1, least(coalesce(p_limit, 200), 500));
$$;
revoke execute on function public.inbox_search(text, text, text, date, date, boolean, text, text, uuid, int) from public, anon;
grant execute on function public.inbox_search(text, text, text, date, date, boolean, text, text, uuid, int) to authenticated;

-- ---------- 3. Rules ----------
create table if not exists public.inbox_rules (
  id              uuid primary key default gen_random_uuid(),
  mailbox_id      uuid not null references public.mailboxes (id) on delete cascade,
  name            text not null check (length(btrim(name)) between 1 and 120),
  enabled         boolean not null default true,
  sort            int not null default 100,
  -- When (all that are set must match; each word list matches on ANY word).
  cond_from       text,
  cond_subject    text,
  cond_to         text,
  cond_category   text check (cond_category in ('customer', 'lead', 'partner', 'unknown')),
  cond_attachments boolean,
  -- Then.
  act_assign      uuid references public.profiles (id) on delete set null,
  act_status      text check (act_status in ('waiting', 'done')),
  act_label       text check (length(act_label) <= 40),
  act_link_kind   text check (act_link_kind in ('job', 'quote', 'client', 'supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent')),
  act_link_id     uuid,
  act_archive     boolean not null default false,
  act_no_reply    boolean not null default false,
  act_ack         boolean not null default false,
  ack_subject     text,
  ack_body        text,
  stop_after      boolean not null default false,
  match_count     int not null default 0,
  last_matched_at timestamptz,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists inbox_rules_mailbox on public.inbox_rules (mailbox_id, sort);

alter table public.inbox_rules enable row level security;
drop policy if exists "inbox rules read" on public.inbox_rules;
create policy "inbox rules read" on public.inbox_rules for select to authenticated
  using (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())));
drop policy if exists "inbox rules manage" on public.inbox_rules;
create policy "inbox rules manage" on public.inbox_rules for all to authenticated
  using (public.can_use_inbox() and (public.is_admin() or mailbox_id in (select unnest(public.my_owned_mailbox_ids()))))
  with check (public.can_use_inbox() and (public.is_admin() or mailbox_id in (select unnest(public.my_owned_mailbox_ids()))));
grant select, insert, update, delete on public.inbox_rules to authenticated;

create or replace function public.inbox_rules_stamp()
returns trigger language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  if new.act_assign is not null and public.staff_or_null(new.act_assign) is null then
    raise exception 'Only an ExPac staff login can be assigned';
  end if;
  if new.act_ack and (coalesce(btrim(new.ack_subject), '') = '' or coalesce(btrim(new.ack_body), '') = '') then
    raise exception 'An acknowledgement needs a subject and a message';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_inbox_rules_stamp on public.inbox_rules;
create trigger trg_inbox_rules_stamp before insert or update on public.inbox_rules
  for each row execute function public.inbox_rules_stamp();

-- Any of the comma-separated words in the text (case-insensitive).
create or replace function public.inbox_words_match(p_words text, p_text text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(btrim(p_words), '') = ''
      or exists (
        select 1 from unnest(string_to_array(p_words, ',')) w
         where btrim(w) <> '' and position(lower(btrim(w)) in lower(coalesce(p_text, ''))) > 0
      );
$$;

-- ---------- 4. Acknowledgements queue ----------
create table if not exists public.inbox_acks (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references public.inbox_messages (id) on delete cascade,
  mailbox_id  uuid not null references public.mailboxes (id) on delete cascade,
  thread_key  text not null,
  rule_id     uuid references public.inbox_rules (id) on delete set null,
  to_email    text not null,
  subject     text not null,
  body        text not null,
  in_reply_to text,
  refs        text,
  status      text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  error       text,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);
create index if not exists inbox_acks_thread on public.inbox_acks (mailbox_id, thread_key);
create index if not exists inbox_acks_to on public.inbox_acks (lower(to_email), created_at desc);
create index if not exists inbox_acks_queued on public.inbox_acks (created_at) where status = 'queued';

alter table public.inbox_acks enable row level security;
drop policy if exists "inbox acks read" on public.inbox_acks;
create policy "inbox acks read" on public.inbox_acks for select to authenticated
  using (public.can_use_inbox() and mailbox_id in (select unnest(public.my_mailbox_ids())));
revoke insert, update, delete on public.inbox_acks from anon, authenticated;
grant select on public.inbox_acks to authenticated;

create or replace function public.inbox_acks_claim(p_limit int default 10)
returns setof public.inbox_acks language plpgsql security definer set search_path = public as $$
begin
  update public.inbox_acks set status = 'failed', error = 'Sending was interrupted'
   where status = 'sending' and created_at < now() - interval '15 minutes';
  return query
    update public.inbox_acks a set status = 'sending'
     where a.id in (
       select id from public.inbox_acks where status = 'queued'
        order by created_at limit greatest(1, least(coalesce(p_limit, 10), 50))
        for update skip locked
     )
    returning a.*;
end;
$$;
revoke execute on function public.inbox_acks_claim(int) from public, anon, authenticated;
grant execute on function public.inbox_acks_claim(int) to service_role;

-- ---------- 5. Running the rules on new mail ----------
create or replace function public.inbox_apply_rules()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  rl record;
  s_cat text;
  tk text := coalesce(nullif(new.thread_key, ''), new.id::text);
  hit boolean;
  set_labels text[] := '{}';
  do_archive boolean := false;
  do_no_reply boolean := false;
begin
  if new.direction <> 'in' or new.mailbox_id is null or coalesce(new.spam, false) or new.deleted_at is not null
     or coalesce(new.from_email, '') ~* '(@|\.)expac\.co\.za$' then
    return null;
  end if;
  -- Mail being caught up from long ago (first sync) gets no rules.
  if new.sent_at < now() - interval '3 days' then
    return null;
  end if;
  perform 1 from public.inbox_rules where mailbox_id = new.mailbox_id and enabled;
  if not found then
    return null;
  end if;
  select x.category into s_cat from public.inbox_sender_match(new.from_email) x limit 1;

  for rl in
    select * from public.inbox_rules where mailbox_id = new.mailbox_id and enabled order by sort, created_at
  loop
    hit := public.inbox_words_match(rl.cond_from, coalesce(new.from_email, '') || ' ' || coalesce(new.from_name, ''))
       and public.inbox_words_match(rl.cond_subject, new.subject)
       and public.inbox_words_match(rl.cond_to, array_to_string(new.to_emails || new.cc_emails, ' '))
       and (rl.cond_category is null or rl.cond_category = coalesce(s_cat, 'unknown'))
       and (rl.cond_attachments is null or rl.cond_attachments = coalesce(new.has_attachments, false))
       -- A rule with no conditions at all never runs.
       and (coalesce(btrim(rl.cond_from), '') <> '' or coalesce(btrim(rl.cond_subject), '') <> ''
            or coalesce(btrim(rl.cond_to), '') <> '' or rl.cond_category is not null or rl.cond_attachments is not null);
    if not hit then
      continue;
    end if;
    update public.inbox_rules set match_count = match_count + 1, last_matched_at = now() where id = rl.id;

    if coalesce(btrim(rl.act_label), '') <> '' then
      set_labels := array_append(set_labels, btrim(rl.act_label));
    end if;
    do_archive := do_archive or rl.act_archive;
    do_no_reply := do_no_reply or rl.act_no_reply;

    if rl.act_assign is not null or rl.act_status is not null then
      insert into public.inbox_threads (mailbox_id, thread_key, assigned_to, status, subject)
      values (new.mailbox_id, tk, rl.act_assign, coalesce(rl.act_status, 'open'), new.subject)
      on conflict (mailbox_id, thread_key) do update
         set assigned_to = coalesce(public.inbox_threads.assigned_to, excluded.assigned_to),
             status = case when rl.act_status is not null then excluded.status else public.inbox_threads.status end;
    end if;

    if rl.act_link_kind is not null and rl.act_link_id is not null then
      if rl.act_link_kind = 'job' then
        update public.inbox_messages set job_id = rl.act_link_id, job_linked_by = 'manual' where id = new.id;
      elsif rl.act_link_kind = 'quote' then
        update public.inbox_messages set quote_id = rl.act_link_id, quote_linked_by = 'manual' where id = new.id;
      elsif rl.act_link_kind = 'client' then
        update public.inbox_messages set client_id = rl.act_link_id, client_linked_by = 'manual' where id = new.id;
      else
        update public.inbox_messages set supplier_kind = rl.act_link_kind, supplier_id = rl.act_link_id, supplier_linked_by = 'manual'
         where id = new.id;
      end if;
    end if;

    if rl.act_ack
       and not coalesce(new.is_bulk, false)
       and coalesce(s_cat, 'unknown') not in ('partner', 'internal')
       and new.sent_at > now() - interval '1 day'
       and coalesce(new.from_email, '') like '%@%'
       and not coalesce(new.subject, '') ~* '^(auto(matic)?[ -]?(reply|response)|out of (the )?office|autoreply|undeliver|delivery status|returned mail|read:|accepted:|declined:)'
       and not exists (select 1 from public.inbox_acks a where a.mailbox_id = new.mailbox_id and a.thread_key = tk)
       and not exists (select 1 from public.inbox_acks a where lower(a.to_email) = lower(new.from_email) and a.created_at > now() - interval '24 hours')
    then
      insert into public.inbox_acks (message_id, mailbox_id, thread_key, rule_id, to_email, subject, body, in_reply_to, refs)
      values (new.id, new.mailbox_id, tk, rl.id, new.from_email, rl.ack_subject, rl.ack_body, new.message_id,
              btrim(coalesce(new.refs, '') || ' ' || coalesce(new.message_id, '')));
    end if;

    exit when rl.stop_after;
  end loop;

  if array_length(set_labels, 1) > 0 or do_archive or do_no_reply then
    update public.inbox_messages
       set labels = (select coalesce(array_agg(distinct l), '{}') from unnest(labels || set_labels) l),
           archived_at = case when do_archive then coalesce(archived_at, now()) else archived_at end,
           done_at = case when do_no_reply then coalesce(done_at, now()) else done_at end
     where id = new.id;
  end if;
  return null;
exception when others then
  -- A rule problem never stops mail arriving.
  raise warning 'inbox rules: %', sqlerrm;
  return null;
end;
$$;
drop trigger if exists trg_inbox_apply_rules on public.inbox_messages;
create trigger trg_inbox_apply_rules after insert on public.inbox_messages
  for each row execute function public.inbox_apply_rules();

-- ---------- 6. The quote-request acknowledgement (switched off) ----------
insert into public.inbox_rules (mailbox_id, name, enabled, sort, cond_subject, act_label, act_ack, ack_subject, ack_body, created_by)
select b.id, 'Quote requests: send an acknowledgement', false, 10,
       'quote, quotation, rfq, rate request, request for rates, freight rates, pricing request',
       'Quote request', true,
       'Your request is being processed',
       'Please note that your valued enquiry has been logged and passed to the support team for prompt attention. We won''t be long.' || chr(10) || chr(10) ||
       'There are several sets of eyes on this group, and each division has team members who will respond timeously.' || chr(10) || chr(10) ||
       'Thank you for your patience.' || chr(10) || chr(10) ||
       'ExPac Forwarding',
       b.owner_id
  from public.mailboxes b
 where lower(b.email) = 'support@expac.co.za'
   and not exists (select 1 from public.inbox_rules r where r.mailbox_id = b.id and r.name = 'Quote requests: send an acknowledgement');

-- ---------- 7. Live updates ----------
do $$
begin
  begin
    alter publication supabase_realtime add table public.inbox_rules;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.inbox_acks;
  exception when duplicate_object then null;
  end;
end;
$$;

notify pgrst, 'reload schema';
