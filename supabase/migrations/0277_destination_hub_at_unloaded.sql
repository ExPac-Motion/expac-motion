-- =====================================================================
-- 0277 Motion WMS: destination hub books in at Unloaded, not Arrived
-- =====================================================================
-- "Arrived" means the vessel / flight is at the port of discharge: the
-- goods are not in the destination warehouse yet. 0213 booked the
-- destination hub in at Arrived, so shipments still at the port showed
-- "In warehouse". From now on:
--   destination hub  receipt at Unloaded,  release at On-Delivery / Delivered
--   origin hub       unchanged (receipt at Collected, release at Departed)
-- Automatic receipts already booked for shipments below Unloaded are
-- removed when nothing has happened to them (no move, check, consol,
-- billing); anything touched stays and the sync check flags it.
--
-- Run in the Supabase SQL editor after 0276. Self-contained & idempotent.
-- =====================================================================

-- Re-emitted from 0213 with the destination receipt at Unloaded.
create or replace function public.job_hub_expect(p_hub uuid, out want_in boolean, out want_out boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  hub_role text;
  rk int;
begin
  select h.role, public.shipment_status_rank(j.shipment_status) into hub_role, rk
    from public.job_hubs h join public.jobs j on j.id = h.job_id
   where h.id = p_hub;
  rk := coalesce(rk, 0);
  if hub_role = 'origin' then
    want_in := rk >= public.shipment_status_rank('Collected');
    want_out := rk >= public.shipment_status_rank('Departed');
  elsif hub_role = 'destination' then
    want_in := rk >= public.shipment_status_rank('Unloaded');
    want_out := rk >= public.shipment_status_rank('On-Delivery');
  else
    want_in := false;
    want_out := false;
  end if;
end;
$$;

-- Undo the destination receipts booked too early.
do $$
declare
  h record;
begin
  for h in
    select dh.id
      from public.job_hubs dh
      join public.jobs j on j.id = dh.job_id
     where dh.role = 'destination'
       and public.shipment_status_rank(j.shipment_status) < public.shipment_status_rank('Unloaded')
  loop
    perform public.wms_hub_undo(h.id, true);
  end loop;
end $$;

notify pgrst, 'reload schema';
