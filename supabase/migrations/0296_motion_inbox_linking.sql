-- =====================================================================
-- 0296 Motion Inbox PR 3: link every email to its records
-- =====================================================================
-- * LINKS. inbox_messages already stored its shipment (job_id). It now
--   also stores its quotation (quote_id), customer (client_id) and
--   supplier / creditor (supplier_kind + supplier_id), each with
--   *_linked_by = 'auto' | 'manual'. A hand-set (or hand-cleared) link is
--   never overwritten by auto-linking.
-- * AUTO-LINKING on arrival (trigger inbox_link_job, extended):
--     shipment  : reply in a linked conversation, else a reference,
--                 container or AWB in the subject / text (unchanged).
--     quotation : reply in a linked conversation, else a quote number in
--                 the subject / text, else the shipment's quotation.
--     customer  : reply in a linked conversation, else the sender's
--                 customer record, else the shipment's / quotation's
--                 customer (not when the sender is a supplier).
--     supplier  : reply in a linked conversation, else the sender's
--                 supplier, agent, transporter, clearing or destination
--                 agent record.
-- * BY HAND. inbox_link(message, kind, id) links (or, with a null id,
--   unlinks) the WHOLE conversation, marked manual.
-- * MAIL ON RECORDS. mail_for_record(emails, kind, id) lists mail matched
--   by address (as 0191) plus every email linked to the record. A
--   shipment also shows its quotation's mail and vice versa.
-- * Existing mail is linked once (quotations, customers, suppliers).
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Columns ----------
alter table public.inbox_messages
  add column if not exists quote_id uuid references public.quotes (id) on delete set null,
  add column if not exists quote_linked_by text,
  add column if not exists client_id uuid references public.clients (id) on delete set null,
  add column if not exists client_linked_by text,
  add column if not exists supplier_kind text,
  add column if not exists supplier_id uuid,
  add column if not exists supplier_linked_by text;

do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_quote_linked_by_chk
    check (quote_linked_by in ('auto', 'manual'));
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_client_linked_by_chk
    check (client_linked_by in ('auto', 'manual'));
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_supplier_linked_by_chk
    check (supplier_linked_by in ('auto', 'manual'));
exception when duplicate_object then null;
end $$;
do $$
begin
  alter table public.inbox_messages add constraint inbox_messages_supplier_kind_chk
    check (supplier_kind in ('supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent'));
exception when duplicate_object then null;
end $$;

create index if not exists inbox_messages_quote on public.inbox_messages (quote_id) where quote_id is not null;
create index if not exists inbox_messages_client on public.inbox_messages (client_id) where client_id is not null;
create index if not exists inbox_messages_supplier on public.inbox_messages (supplier_id) where supplier_id is not null;

-- ---------- 2. Finding a quotation in the text ----------
create or replace function public.inbox_find_quote(p_text text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  refs text[];
  qid uuid;
begin
  refs := array(select (regexp_matches(upper(coalesce(p_text, '')), '\m((?:AIR|SEA|RDX|CX|JOB)\d{6})\M', 'g'))[1]);
  if coalesce(array_length(refs, 1), 0) = 0 then
    return null;
  end if;
  select q.id into qid from public.quotes q where upper(q.reference) = any (refs)
   order by q.created_at desc limit 1;
  return qid;
end;
$$;
revoke execute on function public.inbox_find_quote(text) from public, anon, authenticated;

-- A supplier / creditor's name, whichever table it lives in.
create or replace function public.inbox_supplier_name(p_kind text, p_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select case p_kind
    when 'supplier'          then (select company from public.suppliers where id = p_id)
    when 'agent'             then (select company from public.agents where id = p_id)
    when 'transporter'       then (select company from public.transporters where id = p_id)
    when 'clearing_agent'    then (select company from public.clearing_agents where id = p_id)
    when 'destination_agent' then (select company from public.destination_agents where id = p_id)
  end;
$$;
revoke execute on function public.inbox_supplier_name(text, uuid) from public, anon;
grant execute on function public.inbox_supplier_name(text, uuid) to authenticated;

-- ---------- 3. Auto-linking on arrival ----------
create or replace function public.inbox_link_job()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  txt text := coalesce(new.subject, '') || ' ' || left(coalesce(new.body_text, ''), 4000);
  v uuid;
  vk text;
  s_cat text;
  s_kind text;
  s_id uuid;
begin
  -- Shipment (as 0134).
  if coalesce(new.job_linked_by, '') <> 'manual' and new.job_id is null then
    v := null;
    if new.thread_key is not null then
      select m.job_id into v from public.inbox_messages m
       where m.thread_key = new.thread_key and m.job_id is not null and m.id <> new.id
       order by m.sent_at desc limit 1;
    end if;
    new.job_id := coalesce(v, public.inbox_find_job(txt));
    if new.job_id is not null then
      new.job_linked_by := 'auto';
    end if;
  end if;

  -- Quotation.
  if coalesce(new.quote_linked_by, '') <> 'manual' and new.quote_id is null then
    v := null;
    if new.thread_key is not null then
      select m.quote_id into v from public.inbox_messages m
       where m.thread_key = new.thread_key and m.quote_id is not null and m.id <> new.id
       order by m.sent_at desc limit 1;
    end if;
    v := coalesce(v, public.inbox_find_quote(txt));
    if v is null and new.job_id is not null then
      select j.quote_id into v from public.jobs j where j.id = new.job_id;
    end if;
    if v is not null then
      new.quote_id := v;
      new.quote_linked_by := 'auto';
    end if;
  end if;

  -- Customer and supplier / creditor.
  if (coalesce(new.client_linked_by, '') <> 'manual' and new.client_id is null)
     or (coalesce(new.supplier_linked_by, '') <> 'manual' and new.supplier_id is null) then
    select x.category, x.record_kind, x.record_id into s_cat, s_kind, s_id
      from public.inbox_sender_match(case when new.direction = 'out' then new.to_emails[1] else new.from_email end) x
     limit 1;

    if coalesce(new.client_linked_by, '') <> 'manual' and new.client_id is null then
      v := null;
      if new.thread_key is not null then
        select m.client_id into v from public.inbox_messages m
         where m.thread_key = new.thread_key and m.client_id is not null and m.id <> new.id
         order by m.sent_at desc limit 1;
      end if;
      if v is null and s_cat = 'customer' then
        v := s_id;
      end if;
      if v is null and coalesce(s_cat, '') <> 'partner' then
        if new.job_id is not null then
          select j.client_id into v from public.jobs j where j.id = new.job_id;
        end if;
        if v is null and new.quote_id is not null then
          select q.client_id into v from public.quotes q where q.id = new.quote_id;
        end if;
      end if;
      if v is not null then
        new.client_id := v;
        new.client_linked_by := 'auto';
      end if;
    end if;

    if coalesce(new.supplier_linked_by, '') <> 'manual' and new.supplier_id is null then
      v := null;
      vk := null;
      if new.thread_key is not null then
        select m.supplier_id, m.supplier_kind into v, vk from public.inbox_messages m
         where m.thread_key = new.thread_key and m.supplier_id is not null and m.id <> new.id
         order by m.sent_at desc limit 1;
      end if;
      if v is null and s_cat = 'partner' then
        v := s_id;
        vk := s_kind;
      end if;
      if v is not null then
        new.supplier_id := v;
        new.supplier_kind := vk;
        new.supplier_linked_by := 'auto';
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_inbox_link_job on public.inbox_messages;
create trigger trg_inbox_link_job
  before insert or update of subject, body_text on public.inbox_messages
  for each row execute function public.inbox_link_job();

-- ---------- 4. Linking by hand: the whole conversation ----------
-- p_kind: job | quote | client | supplier | agent | transporter |
-- clearing_agent | destination_agent. A null p_id unlinks (for a
-- supplier kind, clears the supplier whatever its kind).
create or replace function public.inbox_link(p_message uuid, p_kind text, p_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare
  m record;
  n int;
  jq uuid;
  jc uuid;
  found_it boolean;
begin
  if not public.can_use_inbox() then
    raise exception 'Motion Inbox access is needed to link email';
  end if;
  select id, mailbox_id, coalesce(nullif(thread_key, ''), id::text) as tk into m
    from public.inbox_messages where id = p_message;
  if m.id is null or not (m.mailbox_id = any (public.my_mailbox_ids())) then
    raise exception 'No such email in your mailboxes';
  end if;
  if p_kind not in ('job', 'quote', 'client', 'supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent') then
    raise exception 'Unknown record kind %', p_kind;
  end if;
  -- (Worked out first: an IF condition stops at its first THEN.)
  found_it := case p_kind
      when 'job'               then exists (select 1 from public.jobs where id = p_id)
      when 'quote'             then exists (select 1 from public.quotes where id = p_id)
      when 'client'            then exists (select 1 from public.clients where id = p_id)
      when 'supplier'          then exists (select 1 from public.suppliers where id = p_id)
      when 'agent'             then exists (select 1 from public.agents where id = p_id)
      when 'transporter'       then exists (select 1 from public.transporters where id = p_id)
      when 'clearing_agent'    then exists (select 1 from public.clearing_agents where id = p_id)
      when 'destination_agent' then exists (select 1 from public.destination_agents where id = p_id)
    end;
  if p_id is not null and not coalesce(found_it, false) then
    raise exception 'That record no longer exists';
  end if;

  if p_kind = 'job' then
    if p_id is not null then
      select quote_id, client_id into jq, jc from public.jobs where id = p_id;
    end if;
    update public.inbox_messages t
       set job_id = p_id, job_linked_by = 'manual',
           -- The shipment's quotation and customer follow, unless set by hand.
           quote_id = case when p_id is not null and coalesce(t.quote_linked_by, '') <> 'manual' and jq is not null then jq else t.quote_id end,
           quote_linked_by = case when p_id is not null and coalesce(t.quote_linked_by, '') <> 'manual' and jq is not null then 'auto' else t.quote_linked_by end,
           client_id = case when p_id is not null and coalesce(t.client_linked_by, '') <> 'manual' and t.client_id is null and jc is not null then jc else t.client_id end,
           client_linked_by = case when p_id is not null and coalesce(t.client_linked_by, '') <> 'manual' and t.client_id is null and jc is not null then 'auto' else t.client_linked_by end
     where t.mailbox_id = m.mailbox_id and coalesce(nullif(t.thread_key, ''), t.id::text) = m.tk;
  elsif p_kind = 'quote' then
    update public.inbox_messages t set quote_id = p_id, quote_linked_by = 'manual'
     where t.mailbox_id = m.mailbox_id and coalesce(nullif(t.thread_key, ''), t.id::text) = m.tk;
  elsif p_kind = 'client' then
    update public.inbox_messages t set client_id = p_id, client_linked_by = 'manual'
     where t.mailbox_id = m.mailbox_id and coalesce(nullif(t.thread_key, ''), t.id::text) = m.tk;
  else
    update public.inbox_messages t
       set supplier_id = p_id, supplier_kind = case when p_id is null then null else p_kind end, supplier_linked_by = 'manual'
     where t.mailbox_id = m.mailbox_id and coalesce(nullif(t.thread_key, ''), t.id::text) = m.tk;
  end if;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.inbox_link(uuid, text, uuid) from public, anon;
grant execute on function public.inbox_link(uuid, text, uuid) to authenticated;

-- ---------- 5. Views with the new links ----------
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

-- ---------- 6. Mail on a record ----------
-- p_kind: job | quote | client | supplier | agent | transporter |
-- clearing_agent | destination_agent (or null: addresses only, as 0191).
create or replace function public.mail_for_record(p_emails text[], p_kind text, p_id uuid, p_limit int default 200)
returns table (
  id              uuid,
  direction       text,
  from_email      text,
  from_name       text,
  to_emails       text[],
  cc_emails       text[],
  subject         text,
  snippet         text,
  sent_at         timestamptz,
  has_attachments boolean,
  job_id          uuid,
  quote_id        uuid,
  linked          boolean,
  thread_key      text
)
language sql stable security invoker set search_path = public as $$
  with addr as (
    select distinct lower(trim(x)) as a
      from unnest(coalesce(p_emails, '{}')) x
     where trim(coalesce(x, '')) like '%@%'
  ),
  -- A shipment also shows its quotation's mail, and a quotation its shipment's.
  rel as (
    select case when p_kind = 'job' then p_id
                when p_kind = 'quote' then (select j.id from public.jobs j where j.quote_id = p_id order by j.created_at desc limit 1)
           end as job_id,
           case when p_kind = 'quote' then p_id
                when p_kind = 'job' then (select j.quote_id from public.jobs j where j.id = p_id)
           end as quote_id
  ),
  hits as (
    select m.*,
           ((m.job_id is not null and m.job_id = (select job_id from rel))
             or (m.quote_id is not null and m.quote_id = (select quote_id from rel))
             or (p_kind = 'client' and m.client_id = p_id)
             or (p_kind in ('supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent')
                 and m.supplier_id = p_id and m.supplier_kind = p_kind)) as is_linked
      from public.inbox_messages m
     where not coalesce(m.spam, false)
       and m.deleted_at is null
       and (
         (p_id is not null and (
           (m.job_id is not null and m.job_id = (select job_id from rel))
           or (m.quote_id is not null and m.quote_id = (select quote_id from rel))
           or (p_kind = 'client' and m.client_id = p_id)
           or (p_kind in ('supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent')
               and m.supplier_id = p_id and m.supplier_kind = p_kind)
         ))
         or lower(m.from_email) in (select a from addr)
         or exists (
           select 1 from unnest(m.to_emails || m.cc_emails) t
            where lower(trim(t)) in (select a from addr)
         )
       )
  ),
  -- The same email can be held twice (e.g. sent, then its support@ copy).
  uniq as (
    select distinct on (coalesce(h.message_id, h.id::text)) h.*
      from hits h
     order by coalesce(h.message_id, h.id::text), h.direction desc, h.sent_at
  )
  select u.id,
         case when u.direction = 'out' or lower(coalesce(u.from_email, '')) like '%expac.co.za' then 'out' else 'in' end,
         u.from_email, u.from_name, u.to_emails, u.cc_emails, u.subject,
         coalesce(u.snippet, left(btrim(regexp_replace(coalesce(u.body_text, ''), '\s+', ' ', 'g')), 200)),
         u.sent_at, u.has_attachments, u.job_id, u.quote_id, u.is_linked, coalesce(nullif(u.thread_key, ''), u.id::text)
    from uniq u
   order by u.sent_at desc
   limit greatest(1, least(coalesce(p_limit, 200), 500));
$$;
revoke execute on function public.mail_for_record(text[], text, uuid, int) from public, anon;
grant execute on function public.mail_for_record(text[], text, uuid, int) to authenticated;

-- ---------- 7. Link the mail already held (once) ----------
-- Quotation from a quote number in the text.
with f as (
  select m.id, public.inbox_find_quote(coalesce(m.subject, '') || ' ' || left(coalesce(m.body_text, ''), 4000)) as qid
    from public.inbox_messages m
   where m.quote_id is null and m.quote_linked_by is null
     and (coalesce(m.subject, '') || ' ' || left(coalesce(m.body_text, ''), 4000)) ~* '(AIR|SEA|RDX|CX|JOB)\d{6}'
)
update public.inbox_messages t set quote_id = f.qid, quote_linked_by = 'auto'
  from f where f.id = t.id and f.qid is not null;

-- Quotation from the linked shipment.
update public.inbox_messages t set quote_id = j.quote_id, quote_linked_by = 'auto'
  from public.jobs j
 where j.id = t.job_id and j.quote_id is not null and t.quote_id is null and t.quote_linked_by is null;

-- Customer / supplier from the sender (matched once per address).
with addr as (
  select distinct lower(case when direction = 'out' then to_emails[1] else from_email end) as a
    from public.inbox_messages
   where client_id is null or supplier_id is null
),
s as (
  select addr.a, x.category, x.record_kind, x.record_id
    from addr cross join lateral public.inbox_sender_match(addr.a) x
   where addr.a is not null and x.category in ('customer', 'partner')
)
update public.inbox_messages t
   set client_id = case when s.category = 'customer' and t.client_id is null and t.client_linked_by is null then s.record_id else t.client_id end,
       client_linked_by = case when s.category = 'customer' and t.client_id is null and t.client_linked_by is null then 'auto' else t.client_linked_by end,
       supplier_id = case when s.category = 'partner' and t.supplier_id is null and t.supplier_linked_by is null then s.record_id else t.supplier_id end,
       supplier_kind = case when s.category = 'partner' and t.supplier_id is null and t.supplier_linked_by is null then s.record_kind else t.supplier_kind end,
       supplier_linked_by = case when s.category = 'partner' and t.supplier_id is null and t.supplier_linked_by is null then 'auto' else t.supplier_linked_by end
  from s
 where s.a = lower(case when t.direction = 'out' then t.to_emails[1] else t.from_email end)
   and ((s.category = 'customer' and t.client_id is null and t.client_linked_by is null)
     or (s.category = 'partner' and t.supplier_id is null and t.supplier_linked_by is null));

-- Customer from the shipment / quotation (not for supplier mail).
update public.inbox_messages t
   set client_id = coalesce(j.client_id, q.client_id), client_linked_by = 'auto'
  from public.inbox_messages m
  left join public.jobs j on j.id = m.job_id
  left join public.quotes q on q.id = m.quote_id
 where m.id = t.id and t.client_id is null and t.client_linked_by is null and t.supplier_id is null
   and coalesce(j.client_id, q.client_id) is not null;

notify pgrst, 'reload schema';

-- Check: how much mail is linked now.
-- select count(job_id) shipments, count(quote_id) quotes, count(client_id) customers, count(supplier_id) suppliers, count(*) total from public.inbox_messages;
