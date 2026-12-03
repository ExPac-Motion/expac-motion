-- =====================================================================
-- 0301 Motion Inbox PR 7: Motion AI reads attachments into approval cards
-- =====================================================================
-- * When Motion AI has sorted an email from outside (the reader checks
--   for real PDF / photo attachments itself),
--   a read is queued (inbox_extractions), at most one per email and kind:
--     quote request / booking, or any email on a linked shipment
--                                  -> shipping_docs (lead + quote, packing)
--     invoice from a Supplier/Creditor -> supplier_invoice
--     rate sheet from an agent         -> rate_sheet (air rates)
-- * /api/inbox-extract (Cloudflare, every minute when something waits)
--   reads the PDFs and photos with the document engine and saves the
--   result. Nothing else changes: each card is approved in the Inbox, in
--   the normal screens.
-- * inbox_extraction_mark(id, 'used' | 'dismissed', note) records what
--   was done with a card (members of the mailbox only).
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

-- ---------- 1. Table ----------
create table if not exists public.inbox_extractions (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid not null references public.inbox_messages (id) on delete cascade,
  kind        text not null check (kind in ('shipping_docs', 'supplier_invoice', 'rate_sheet')),
  status      text not null default 'queued'
              check (status in ('queued', 'working', 'done', 'skipped', 'failed', 'used', 'dismissed')),
  attempts    int not null default 0,
  files       jsonb not null default '[]'::jsonb,
  result      jsonb,
  error       text,
  cost_usd    numeric,
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz,
  used_at     timestamptz,
  used_by     uuid references public.profiles (id) on delete set null,
  used_note   text,
  unique (message_id, kind)
);
create index if not exists inbox_extractions_queue on public.inbox_extractions (created_at)
  where status in ('queued', 'working');
create index if not exists inbox_extractions_message on public.inbox_extractions (message_id);

alter table public.inbox_extractions enable row level security;
drop policy if exists "inbox extractions read" on public.inbox_extractions;
create policy "inbox extractions read" on public.inbox_extractions for select to authenticated
  using (
    public.can_use_inbox()
    and exists (
      select 1 from public.inbox_messages m
       where m.id = inbox_extractions.message_id
         and m.mailbox_id in (select unnest(public.my_mailbox_ids()))
    )
  );
-- No insert / update / delete for logins: the server queues and fills
-- them, people mark them through inbox_extraction_mark().
revoke insert, update, delete on public.inbox_extractions from anon, authenticated;
grant select on public.inbox_extractions to authenticated;

-- ---------- 2. Queue when Motion AI has sorted an email ----------
create or replace function public.inbox_extract_queue()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  k text;
begin
  if new.ai_status is distinct from 'done' or old.ai_status is not distinct from 'done' then
    return new;
  end if;
  if new.direction <> 'in' or new.raw_path is null
     or new.gone_at is not null or new.deleted_at is not null
     or coalesce(new.sent_at, now()) < now() - interval '14 days' then
    return new;
  end if;
  k := case
         when new.ai_category in ('quote_request', 'booking') then 'shipping_docs'
         when new.ai_category = 'invoice' and new.supplier_id is not null then 'supplier_invoice'
         when new.ai_category = 'rate_sheet' and new.supplier_kind = 'agent' then 'rate_sheet'
         when new.job_id is not null and new.ai_category in ('shipment_update', 'query', 'other') then 'shipping_docs'
       end;
  if k is not null then
    insert into public.inbox_extractions (message_id, kind) values (new.id, k)
      on conflict (message_id, kind) do nothing;
  end if;
  return new;
exception when others then
  -- Never stop Motion AI saving its reading.
  raise warning 'inbox_extract_queue: %', sqlerrm;
  return new;
end;
$$;
drop trigger if exists trg_inbox_extract_queue on public.inbox_messages;
create trigger trg_inbox_extract_queue after update of ai_status on public.inbox_messages
  for each row execute function public.inbox_extract_queue();

-- ---------- 3. Claim (the Cloudflare function only) ----------
create or replace function public.inbox_extract_claim(p_limit int default 3)
returns table (id uuid, message_id uuid, kind text, attempts int, raw_path text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with picked as (
    select x.id from public.inbox_extractions x
     where x.status = 'queued'
        or (x.status = 'working' and x.started_at < now() - interval '10 minutes' and x.attempts < 3)
     order by x.created_at
     limit greatest(1, least(coalesce(p_limit, 3), 10))
     for update skip locked
  ), upd as (
    update public.inbox_extractions e
       set status = 'working', attempts = e.attempts + 1, started_at = now()
      from picked where e.id = picked.id
    returning e.id, e.message_id, e.kind, e.attempts
  )
  select u.id, u.message_id, u.kind, u.attempts, m.raw_path
    from upd u join public.inbox_messages m on m.id = u.message_id;
end;
$$;
revoke all on function public.inbox_extract_claim(int) from public, anon, authenticated;
grant execute on function public.inbox_extract_claim(int) to service_role;

-- ---------- 4. What was done with a card ----------
create or replace function public.inbox_extraction_mark(p_id uuid, p_status text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  ok boolean;
begin
  if p_status not in ('used', 'dismissed', 'done') then
    raise exception 'Unknown status %', p_status;
  end if;
  ok := public.can_use_inbox() and exists (
    select 1 from public.inbox_extractions e
      join public.inbox_messages m on m.id = e.message_id
     where e.id = p_id and m.mailbox_id in (select unnest(public.my_mailbox_ids()))
  );
  if not coalesce(ok, false) then
    raise exception 'Not allowed';
  end if;
  update public.inbox_extractions
     set status = p_status,
         used_at = case when p_status = 'done' then null else now() end,
         used_by = case when p_status = 'done' then null else auth.uid() end,
         used_note = case when p_status = 'done' then null else left(p_note, 300) end
   where id = p_id and status in ('done', 'used', 'dismissed');
end;
$$;
revoke all on function public.inbox_extraction_mark(uuid, text, text) from public, anon;
grant execute on function public.inbox_extraction_mark(uuid, text, text) to authenticated;

-- ---------- 5. Cron ----------
create or replace function private.call_inbox_extract()
returns bigint language plpgsql security definer set search_path = public, extensions as $$
begin
  if not exists (select 1 from public.ai_settings where id = 1 and enabled) then
    return null;
  end if;
  if not exists (
    select 1 from public.inbox_extractions
     where status = 'queued' or (status = 'working' and started_at < now() - interval '10 minutes' and attempts < 3)
  ) then
    return null;
  end if;
  return private.call_job('inbox-extract', '/api/inbox-extract', 150000);
end;
$$;
revoke all on function private.call_inbox_extract() from public;

do $$
begin
  perform cron.unschedule('inbox-extract');
exception when others then null;
end $$;
select cron.schedule('inbox-extract', '* * * * *', 'select private.call_inbox_extract()');

-- ---------- 6. Live updates in the app ----------
do $$
begin
  alter publication supabase_realtime add table public.inbox_extractions;
exception when duplicate_object then null;
end $$;

-- ---------- 7. Read the last week's sorted emails once ----------
insert into public.inbox_extractions (message_id, kind)
select m.id,
       case
         when m.ai_category in ('quote_request', 'booking') then 'shipping_docs'
         when m.ai_category = 'invoice' and m.supplier_id is not null then 'supplier_invoice'
         when m.ai_category = 'rate_sheet' and m.supplier_kind = 'agent' then 'rate_sheet'
         else 'shipping_docs'
       end
  from public.inbox_messages m
 where m.ai_status = 'done' and m.direction = 'in' and m.raw_path is not null
   and m.gone_at is null and m.deleted_at is null
   and m.sent_at > now() - interval '7 days'
   and (m.ai_category in ('quote_request', 'booking')
        or (m.ai_category = 'invoice' and m.supplier_id is not null)
        or (m.ai_category = 'rate_sheet' and m.supplier_kind = 'agent')
        or (m.job_id is not null and m.ai_category in ('shipment_update', 'query', 'other')))
on conflict (message_id, kind) do nothing;

notify pgrst, 'reload schema';
