-- 0339: a pre-allocated shipment number on every pre-advice.
--
-- The planned freight mode gives the prefix (AIR / SEA / CX / RDX), the six
-- digits are reserved when the pre-advice is made and never change; changing
-- the planned mode only changes the prefix. The shipment takes the number on
-- whichever comes first: staff booking it or receiving the goods (the app
-- creates the shipment), or the customer requesting a quote for the received
-- goods on the portal (trigger below). quote_id is the quotation, and so the
-- shipment, that uses it.
--
-- Mode not given: the customer's latest shipment's, else Sea Freight (LCL).
--
-- Run in the Supabase SQL editor after 0338. Idempotent.

begin;

alter table public.wms_preadvices
  add column if not exists planned_mode text,
  add column if not exists shipment_no text,
  add column if not exists quote_id uuid references public.quotes (id) on delete set null;

create or replace function public.preadvice_allocate_no()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d text := right(new.shipment_no, 6);
begin
  if new.planned_mode is null then
    new.planned_mode := coalesce(
      (select mode from public.jobs where client_id = new.client_id and mode is not null order by created_at desc limit 1),
      'Sea Freight (LCL)');
  end if;
  while d is null loop
    d := (100000 + floor(random() * 900000))::int::text;
    if exists (select 1 from public.quotes where reference in ('AIR' || d, 'SEA' || d, 'CX' || d, 'RDX' || d, 'JOB' || d))
       or exists (select 1 from public.jobs where reference in ('AIR' || d, 'SEA' || d, 'CX' || d, 'RDX' || d, 'JOB' || d))
       or exists (select 1 from public.wms_preadvices where right(shipment_no, 6) = d) then
      d := null;
    end if;
  end loop;
  new.shipment_no := case
    when new.planned_mode ilike 'sea%' then 'SEA'
    when new.planned_mode ilike 'road%' then 'RDX'
    when new.planned_mode ilike 'courier%' then 'CX'
    else 'AIR'
  end || d;
  return new;
end;
$$;
revoke execute on function public.preadvice_allocate_no() from public, anon, authenticated;
drop trigger if exists trg_preadvice_allocate_no on public.wms_preadvices;
create trigger trg_preadvice_allocate_no before insert or update of planned_mode on public.wms_preadvices
  for each row execute function public.preadvice_allocate_no();

-- The pre-advices already there.
update public.wms_preadvices set planned_mode = planned_mode where shipment_no is null;

alter table public.wms_preadvices drop constraint if exists wms_preadvices_planned_mode_check;
alter table public.wms_preadvices add constraint wms_preadvices_planned_mode_check
  check (planned_mode in ('Air Freight (AIR)', 'Air Freight (Consol)', 'Courier Express (CX)', 'Sea Freight (FCL)', 'Sea Freight (LCL)', 'Road Freight (RDX)'));
create unique index if not exists wms_preadvices_shipment_digits on public.wms_preadvices (right(shipment_no, 6));

-- 0149 + the freight mode the customer plans.
create or replace function public.portal_create_preadvice(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  cid uuid := public.my_client_id();
  pid uuid;
  pno text;
  tid uuid;
begin
  if cid is null then
    raise exception 'Only a customer portal login can pre-advise goods';
  end if;
  if coalesce(trim(p ->> 'supplier'), '') = '' and coalesce(trim(p ->> 'description'), '') = '' then
    raise exception 'Who is it from, or what is it? (supplier or description)';
  end if;
  insert into public.wms_preadvices (client_id, supplier, eta, inbound_ref, carrier, description, notes, packages, planned_mode)
  values (
    cid,
    nullif(trim(p ->> 'supplier'), ''),
    nullif(p ->> 'eta', '')::date,
    nullif(trim(p ->> 'inbound_ref'), ''),
    nullif(trim(p ->> 'carrier'), ''),
    nullif(trim(p ->> 'description'), ''),
    nullif(trim(p ->> 'notes'), ''),
    coalesce(p -> 'packages', '[]'::jsonb),
    nullif(p ->> 'mode', '')
  ) returning id, preadvice_no into pid, pno;

  insert into public.ops_tasks (kind, title, body, status, priority, due_date, client_id,
                                from_portal, portal_visible, created_by)
  values ('task', 'Pre-advice ' || pno || ', goods on the way to the warehouse',
          'Receive against it in Motion WMS > Warehouse Receipt > Expected.',
          'open', 'normal', nullif(p ->> 'eta', '')::date, cid, true, false, auth.uid())
  returning id into tid;
  update public.wms_preadvices set task_id = tid where id = pid;
  return pid;
end;
$$;
grant execute on function public.portal_create_preadvice(jsonb) to authenticated;

-- A portal quote request for received goods takes their pre-advice's number.
create or replace function public.preadvice_no_to_quote()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  p public.wms_preadvices%rowtype;
begin
  if coalesce(array_length(new.wms_receipt_ids, 1), 0) = 0 or new.reference !~ '^(AIR|SEA|CX|RDX)\d{6}$' then
    return new;
  end if;
  select * into p from public.wms_preadvices
   where receipt_id = any (new.wms_receipt_ids) and client_id = new.client_id
     and quote_id is null and shipment_no is not null
   order by created_at limit 1;
  if not found then
    return new;
  end if;
  if tg_when = 'BEFORE' then
    new.reference := left(new.reference, -6) || right(p.shipment_no, 6);
  elsif right(new.reference, 6) = right(p.shipment_no, 6) then
    update public.wms_preadvices set quote_id = new.id where id = p.id;
  end if;
  return new;
end;
$$;
revoke execute on function public.preadvice_no_to_quote() from public, anon, authenticated;
drop trigger if exists trg_preadvice_no_to_quote on public.quotes;
create trigger trg_preadvice_no_to_quote before insert on public.quotes
  for each row execute function public.preadvice_no_to_quote();
drop trigger if exists trg_preadvice_quote_link on public.quotes;
create trigger trg_preadvice_quote_link after insert on public.quotes
  for each row execute function public.preadvice_no_to_quote();

commit;

notify pgrst, 'reload schema';

select preadvice_no, planned_mode, shipment_no as pre_allocated_shipment_no, status
  from public.wms_preadvices order by created_at desc;
