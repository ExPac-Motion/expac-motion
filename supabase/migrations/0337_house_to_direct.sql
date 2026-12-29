-- 0337: take a supplier house off its master and make it a direct shipment
-- (shipment page > Cargo > Make direct).
--
-- The app copies the master's quotation into a new shipment first; this
-- function then moves the house to it in one go: warehouse hubs, receipts,
-- documents and notes, and removes the house from the master. Called without
-- p_job it only checks that the house can leave, so nothing is created for a
-- house that can't.
--
-- Refused when the house's goods are released or on a warehouse
-- consolidation (they travel with the master), or when it is the master's
-- only cargo.
--
-- Run in the Supabase SQL editor after 0336. Self-contained & idempotent.

begin;

create or replace function public.house_to_direct(p_house uuid, p_job uuid default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  h public.job_houses%rowtype;
  m public.jobs%rowtype;
  j public.jobs%rowtype;
  t text;
  rids uuid[];
  origin_in boolean;
begin
  if not public.can_see_accounts() then
    raise exception 'No access';
  end if;
  select * into h from public.job_houses where id = p_house for update;
  if not found then
    raise exception 'House not found, it may already be off the master';
  end if;
  select * into m from public.jobs where id = h.job_id;
  select coalesce(array_agg(id), '{}') into rids from public.wms_receipts where house_id = h.id;

  select string_agg(distinct r.receipt_no, ', ') into t
    from public.wms_release_lines l join public.wms_receipts r on r.id = l.receipt_id
   where l.receipt_id = any (rids);
  if t is not null then
    raise exception 'The goods of % (%) have already been released from the warehouse. Undo that release first if they did not travel with the master.', h.house_no, t;
  end if;
  select string_agg(distinct c.consol_no, ', ') into t
    from public.wms_consol_houses ch join public.wms_consols c on c.id = ch.consol_id
   where ch.receipt_ids && rids;
  if t is not null then
    raise exception 'The goods of % are on warehouse consolidation %. Take them off it first.', h.house_no, t;
  end if;
  if not exists (select 1 from public.job_houses where job_id = m.id and id <> h.id)
     and not exists (select 1 from public.jobs where master_job_id = m.id)
     and not exists (select 1 from public.wms_receipts where job_id = m.id and house_id is null) then
    raise exception '% is the only cargo on %, so the shipment can simply be used as a direct shipment.', h.house_no, m.reference;
  end if;
  if p_job is null then
    return null;
  end if;

  select * into j from public.jobs where id = p_job;
  if not found or j.id = m.id or j.client_id is distinct from m.client_id
     or j.master_job_id is not null or j.shipment_kind = 'master' then
    raise exception 'The new shipment must be a direct shipment of the same customer';
  end if;

  -- The same warehouses as the master, so its receipts are recognised there.
  delete from public.job_hubs x
   where x.job_id = j.id and x.auto
     and not exists (select 1 from public.job_hubs y where y.job_id = m.id and y.warehouse_id = x.warehouse_id and y.role = x.role)
     and not exists (select 1 from public.wms_receipts r where r.job_hub_id = x.id);
  insert into public.job_hubs (job_id, warehouse_id, role, position, auto)
  select j.id, y.warehouse_id, y.role, y.position, y.auto from public.job_hubs y where y.job_id = m.id
  on conflict (job_id, warehouse_id) do nothing;

  update public.wms_receipts set job_id = j.id, house_id = null, job_hub_id = null where house_id = h.id;
  update public.shipment_documents set job_id = j.id, house_id = null where house_id = h.id;
  -- The receipt that stood for the master's hub may just have left: the next one does.
  update public.wms_receipts r set job_hub_id = x.id
    from public.job_hubs x
   where x.job_id = m.id
     and not exists (select 1 from public.wms_receipts o where o.job_hub_id = x.id)
     and r.id = (select o.id from public.wms_receipts o
                  where o.job_id = m.id and o.warehouse_id = x.warehouse_id and o.job_hub_id is null
                  order by o.received_at limit 1);

  update public.jobs
     set notes = concat_ws(E'\n', nullif(btrim(coalesce(notes, '')), ''),
                           'Was house ' || h.house_no || ' on master ' || m.reference || '.'
                           || coalesce(' Carrier house bill: ' || nullif(btrim(h.carrier_house_no), '') || '.', '')
                           || coalesce(' ' || nullif(btrim(h.notes), ''), ''))
   where id = j.id;

  delete from public.job_houses where id = h.id;

  -- Cargo already in the origin warehouse: the new shipment is Received too.
  -- (Receipts booked by hand do this themselves, automatic ones don't.)
  select exists (select 1 from public.wms_receipts r join public.job_hubs x
                    on x.job_id = j.id and x.warehouse_id = r.warehouse_id and x.role = 'origin'
                  where r.id = any (rids)) into origin_in;
  if origin_in then
    perform public.wms_advance_job_status(j.id, 'Received', h.house_no);
  end if;

  insert into public.job_events (job_id, milestone, note)
  values (m.id, m.milestone, 'House ' || h.house_no || ' taken off, now direct shipment ' || j.reference);
  return j.reference;
end;
$$;
revoke execute on function public.house_to_direct(uuid, uuid) from public, anon;
grant execute on function public.house_to_direct(uuid, uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
