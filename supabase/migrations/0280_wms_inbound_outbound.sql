-- =====================================================================
-- 0280 Motion WMS: "Inbound" and "Outbound" locations
-- =====================================================================
-- Two locations in the Warehouse list for goods that are NOT in a
-- warehouse: Inbound (on the way in) and Outbound (on the way out).
--   * wms_warehouses.in_transit marks them; no storage or handling
--     charges, never matched as a shipment hub.
--   * A receipt booked at Inbound / Outbound doesn't add a hub to the
--     shipment or move its status on (wms_receipt_to_job, re-emitted
--     from 0278, skips them).
--
-- Run in the Supabase SQL editor after 0279. Self-contained & idempotent.
-- =====================================================================

alter table public.wms_warehouses add column if not exists in_transit boolean not null default false;

insert into public.wms_warehouses (code, name, active, storage_rate, free_days, min_charge, handling_in_rate, handling_out_rate, notes, in_transit)
values
  ('INBOUND', 'Inbound', true, 0, 0, 0, 0, 0, 'Goods on the way in, not yet in a warehouse.', true),
  ('OUTBOUND', 'Outbound', true, 0, 0, 0, 0, 0, 'Goods on the way out, no longer in a warehouse.', true)
on conflict (code) do update set in_transit = true, active = true;

-- One bay each, so receipts there have a location.
insert into public.wms_locations (warehouse_id, code, name)
select w.id, w.code, w.name
  from public.wms_warehouses w
 where w.in_transit
   and not exists (select 1 from public.wms_locations l where l.warehouse_id = w.id);

-- Re-emitted from 0278: Inbound / Outbound receipts leave the shipment alone.
create or replace function public.wms_receipt_to_job()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  hid uuid;
  hub_role text;
begin
  if pg_trigger_depth() > 1 or new.job_id is null or new.auto_created
     or exists (select 1 from public.wms_warehouses w where w.id = new.warehouse_id and w.in_transit) then
    return null;
  end if;
  select id, role into hid, hub_role from public.job_hubs
   where job_id = new.job_id and warehouse_id = new.warehouse_id;
  if hid is null then
    select case
             when not exists (select 1 from public.job_hubs where job_id = new.job_id and role = 'origin') then 'origin'
             else 'transit'
           end into hub_role;
    insert into public.job_hubs (job_id, warehouse_id, role, position, auto)
    values (new.job_id, new.warehouse_id, hub_role, case hub_role when 'origin' then 0 else 50 end, false)
    returning id into hid;
  end if;
  if new.job_hub_id is null
     and not exists (select 1 from public.wms_receipts where job_hub_id = hid) then
    update public.wms_receipts set job_hub_id = hid where id = new.id;
  end if;
  if hub_role = 'origin' then
    perform public.wms_advance_job_status(new.job_id, 'Received', new.receipt_no);
  elsif hub_role = 'destination' then
    perform public.wms_advance_job_status(new.job_id, 'Destination Received', new.receipt_no);
  end if;
  return null;
end;
$$;

notify pgrst, 'reload schema';
