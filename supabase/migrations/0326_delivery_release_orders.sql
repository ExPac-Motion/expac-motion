-- Delivery Release Orders (0326).
--
-- A shipment can have several DROs, one per transport leg. Each names its
-- nominated transporter (from the transporters list), where the cargo is
-- collected (a WMS warehouse, the shipper, or typed in) and where it is
-- delivered, plus its own references and dates.
--
--   * A DRO is saved as a DRAFT and can be edited freely.
--   * issue_delivery_release_order() needs a nominated transporter, gives it
--     its number (DRO + the shipment's digits: SEA937405 -> DRO937405, then
--     DRO937405-2 for the next leg), marks it ISSUED and writes a line on
--     the shipment's history (job_events).
--   * An issued DRO's details can no longer change. Its PDF copy (stored as a
--     shipment document) and its emailed date are recorded by the functions
--     below; it can be cancelled.
--
-- Staff only (is_staff()). Run in the Supabase SQL editor after 0325.
-- Self-contained & idempotent.

create table if not exists public.delivery_release_orders (
  id                     uuid primary key default gen_random_uuid(),
  job_id                 uuid not null references public.jobs (id) on delete cascade,
  dro_no                 text unique,
  status                 text not null default 'DRAFT'
                         check (status in ('DRAFT', 'ISSUED', 'CANCELLED')),
  leg                    text,
  -- Issued to: the nominated transporter (details copied, then editable).
  transporter_id         uuid references public.transporters (id) on delete set null,
  transporter_company    text,
  transporter_address    text,
  transporter_contact    text,
  transporter_phone      text,
  transporter_email      text,
  transporter_reference  text,
  -- Collection warehouse.
  collection_warehouse_id uuid references public.wms_warehouses (id) on delete set null,
  collection_company     text,
  collection_address     text,
  collection_contact     text,
  collection_phone       text,
  collection_reference   text,
  collection_date        date,
  -- Delivery company / consignee.
  delivery_company       text,
  delivery_address       text,
  delivery_contact       text,
  delivery_phone         text,
  delivery_reference     text,
  delivery_date          date,
  release_status         text
                         check (release_status is null
                                or release_status in ('Released', 'Partially Released', 'On Hold')),
  issued_at              timestamptz,
  issued_by              uuid references auth.users (id) on delete set null,
  document_id            uuid references public.shipment_documents (id) on delete set null,
  emailed_at             timestamptz,
  emailed_to             text,
  created_by             uuid default auth.uid() references auth.users (id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists delivery_release_orders_job_idx
  on public.delivery_release_orders (job_id, created_at);

-- ---------- Guard: numbers / status by the functions only; issued = locked ----------
create or replace function public.dro_system()
returns boolean language sql stable as $$
  select coalesce(current_setting('expac.dro_system', true), '') = 'on';
$$;

create or replace function public.delivery_release_orders_guard()
returns trigger language plpgsql as $$
declare
  keep constant text[] := array['document_id', 'emailed_at', 'emailed_to', 'status', 'updated_at'];
begin
  if tg_op = 'INSERT' then
    if not public.dro_system() then
      new.status := 'DRAFT';
      new.dro_no := null;
      new.issued_at := null;
      new.issued_by := null;
      new.document_id := null;
      new.emailed_at := null;
      new.emailed_to := null;
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'DRAFT' then
      raise exception 'Delivery Release Order % has been issued and cannot be deleted. Cancel it instead.', old.dro_no;
    end if;
    return old;
  end if;
  -- UPDATE
  if not public.dro_system() then
    new.dro_no := old.dro_no;
    new.issued_at := old.issued_at;
    new.issued_by := old.issued_by;
    new.document_id := old.document_id;
    new.emailed_at := old.emailed_at;
    new.emailed_to := old.emailed_to;
    -- Only an issued DRO can be cancelled; nothing else changes status by hand.
    if not (old.status = 'ISSUED' and new.status = 'CANCELLED') then
      new.status := old.status;
    end if;
  end if;
  if old.status <> 'DRAFT'
     and (to_jsonb(new) - keep) is distinct from (to_jsonb(old) - keep) then
    raise exception 'Delivery Release Order % has been issued; its details cannot change. Cancel it and issue a new one.', old.dro_no;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_delivery_release_orders_guard on public.delivery_release_orders;
create trigger trg_delivery_release_orders_guard
  before insert or update or delete on public.delivery_release_orders
  for each row execute function public.delivery_release_orders_guard();

alter table public.delivery_release_orders enable row level security;
drop policy if exists "staff full access" on public.delivery_release_orders;
create policy "staff full access" on public.delivery_release_orders
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- ---------- Issue: transporter required, number, history line ----------
create or replace function public.issue_delivery_release_order(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  d public.delivery_release_orders%rowtype;
  j public.jobs%rowtype;
  digits text;
  base text;
  num text;
  n integer := 1;
begin
  if not public.is_staff() then
    raise exception 'Only ExPac staff can issue a Delivery Release Order';
  end if;
  select * into d from public.delivery_release_orders where id = p_id for update;
  if d.id is null then
    raise exception 'Delivery Release Order not found';
  end if;
  if d.status <> 'DRAFT' then
    raise exception 'Delivery Release Order % is already %', d.dro_no, lower(d.status);
  end if;
  if d.transporter_id is null or coalesce(btrim(d.transporter_company), '') = '' then
    raise exception 'Nominate a transporter before issuing the Delivery Release Order';
  end if;
  select * into j from public.jobs where id = d.job_id;

  -- One number at a time per shipment.
  perform pg_advisory_xact_lock(hashtext('dro:' || d.job_id::text));
  digits := regexp_replace(coalesce(j.reference, ''), '\D', '', 'g');
  base := 'DRO' || case when digits <> '' then digits else upper(left(replace(d.job_id::text, '-', ''), 8)) end;
  num := base;
  while exists (select 1 from public.delivery_release_orders where dro_no = num) loop
    n := n + 1;
    num := base || '-' || n;
  end loop;

  perform set_config('expac.dro_system', 'on', true);
  update public.delivery_release_orders
     set dro_no = num, status = 'ISSUED', issued_at = now(), issued_by = auth.uid()
   where id = p_id;
  perform set_config('expac.dro_system', 'off', true);

  insert into public.job_events (job_id, milestone, note, created_by)
  values (d.job_id, j.milestone,
          'Delivery Release Order ' || num || ' issued to ' || d.transporter_company
            || coalesce(' (' || nullif(btrim(d.leg), '') || ')', ''),
          auth.uid());
  return num;
end;
$$;
revoke execute on function public.issue_delivery_release_order(uuid) from public, anon;
grant execute on function public.issue_delivery_release_order(uuid) to authenticated;

-- The issued copy (a shipment document), recorded once.
create or replace function public.set_delivery_release_order_document(p_id uuid, p_document uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Only ExPac staff can do this';
  end if;
  perform set_config('expac.dro_system', 'on', true);
  update public.delivery_release_orders set document_id = p_document
   where id = p_id and status = 'ISSUED' and document_id is null;
  perform set_config('expac.dro_system', 'off', true);
end;
$$;
revoke execute on function public.set_delivery_release_order_document(uuid, uuid) from public, anon;
grant execute on function public.set_delivery_release_order_document(uuid, uuid) to authenticated;

-- Emailed to the transporter: date, address and a history line.
create or replace function public.mark_delivery_release_order_emailed(p_id uuid, p_to text)
returns void language plpgsql security definer set search_path = public as $$
declare
  d public.delivery_release_orders%rowtype;
  ms text;
begin
  if not public.is_staff() then
    raise exception 'Only ExPac staff can do this';
  end if;
  select * into d from public.delivery_release_orders where id = p_id;
  if d.id is null or d.status <> 'ISSUED' then
    raise exception 'Only an issued Delivery Release Order can be emailed';
  end if;
  perform set_config('expac.dro_system', 'on', true);
  update public.delivery_release_orders set emailed_at = now(), emailed_to = p_to where id = p_id;
  perform set_config('expac.dro_system', 'off', true);
  select milestone into ms from public.jobs where id = d.job_id;
  insert into public.job_events (job_id, milestone, note, created_by)
  values (d.job_id, ms, 'Delivery Release Order ' || d.dro_no || ' emailed to ' || p_to, auth.uid());
end;
$$;
revoke execute on function public.mark_delivery_release_order_emailed(uuid, text) from public, anon;
grant execute on function public.mark_delivery_release_order_emailed(uuid, text) to authenticated;

notify pgrst, 'reload schema';
