-- 0338: emails and private notes on a customer's pre-advice
-- (Motion WMS > Warehouse Receipt > Expected > envelope), like the message
-- thread on a shipment. Staff only; the customer never reads this table.
--
-- Run in the Supabase SQL editor after 0337. Idempotent.

begin;

create table if not exists public.wms_preadvice_messages (
  id           uuid primary key default gen_random_uuid(),
  preadvice_id uuid not null references public.wms_preadvices (id) on delete cascade,
  kind         text not null default 'email' check (kind in ('email', 'note')),
  to_emails    text[] not null default '{}',
  cc_emails    text[] not null default '{}',
  subject      text,
  body         text not null default '',
  remarks      text,
  status       text not null default 'sent',
  provider_id  text,
  error        text,
  created_by   uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists wms_preadvice_messages_pa
  on public.wms_preadvice_messages (preadvice_id, created_at desc);

alter table public.wms_preadvice_messages enable row level security;
revoke all on public.wms_preadvice_messages from anon;
grant select, insert, update, delete on public.wms_preadvice_messages to authenticated;
drop policy if exists "wms users" on public.wms_preadvice_messages;
create policy "wms users" on public.wms_preadvice_messages for all to authenticated
  using (public.can_use_wms()) with check (public.can_use_wms());
drop policy if exists "delete needs permission" on public.wms_preadvice_messages;
create policy "delete needs permission" on public.wms_preadvice_messages as restrictive
  for delete to authenticated
  using (public.has_perm('delete'));

commit;

notify pgrst, 'reload schema';

select count(*) as messages from public.wms_preadvice_messages;
