-- =====================================================================
-- 0330 Motion WMS: default receiving bays per warehouse
-- =====================================================================
-- Six receiving bays in every warehouse, by mode and commodity:
--   Air / LCL-CFS / FCL-CFS, each General Cargo and Hazardous Cargo.
--   * wms_locations.default_for marks a bay as the default for its kind of
--     cargo, so a bay can be renamed or re-coded and still be picked.
--   * A new warehouse gets the six bays by itself. Inbound / Outbound
--     (in_transit, 0280) are not warehouses and get none.
--   * Automatic book-in puts the goods in the matching bay (was
--     Unassigned) and ticks Hazardous for hazardous cargo.
-- Sensitive Cargo and cargo without a commodity go to General. Courier uses
-- the Air bays. Road Freight has no bay, so it stays Unassigned.
-- Receipts already booked in are not changed.
--
-- Run in the Supabase SQL editor after 0329. Self-contained & idempotent.
-- =====================================================================

alter table public.wms_locations add column if not exists default_for text;
alter table public.wms_locations drop constraint if exists wms_locations_default_for_check;
alter table public.wms_locations add constraint wms_locations_default_for_check
  check (default_for in ('air_general', 'air_hazardous', 'lcl_general', 'lcl_hazardous', 'fcl_general', 'fcl_hazardous'));
create unique index if not exists wms_locations_default_for
  on public.wms_locations (warehouse_id, default_for) where default_for is not null;

create or replace function public.wms_add_receiving_bays(p_warehouse uuid)
returns void language sql security definer set search_path = public as $$
  insert into public.wms_locations (warehouse_id, code, name, kind, default_for)
  select w.id, b.code, b.name, b.kind, b.default_for
    from public.wms_warehouses w
   cross join (values
     ('AIR-GEN', 'Air (General Cargo) Bay', 'bay', 'air_general'),
     ('AIR-HAZ', 'Air (Hazardous Cargo) Bay', 'dg', 'air_hazardous'),
     ('LCL-GEN', 'LCL-CFS (General Cargo) Bay', 'bay', 'lcl_general'),
     ('LCL-HAZ', 'LCL-CFS (Hazardous Cargo) Bay', 'dg', 'lcl_hazardous'),
     ('FCL-GEN', 'FCL-CFS (General Cargo) Bay', 'bay', 'fcl_general'),
     ('FCL-HAZ', 'FCL-CFS (Hazardous Cargo) Bay', 'dg', 'fcl_hazardous')
   ) as b (code, name, kind, default_for)
   where w.id = p_warehouse and not w.in_transit
     and not exists (select 1 from public.wms_locations l
                      where l.warehouse_id = w.id and l.default_for = b.default_for)
  on conflict (warehouse_id, code) do nothing;
$$;
revoke all on function public.wms_add_receiving_bays(uuid) from public, anon, authenticated;

select public.wms_add_receiving_bays(id) from public.wms_warehouses;

create or replace function public.wms_warehouse_bays()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.wms_add_receiving_bays(new.id);
  return null;
end;
$$;
drop trigger if exists trg_wms_warehouse_bays on public.wms_warehouses;
create trigger trg_wms_warehouse_bays
  after insert on public.wms_warehouses
  for each row execute function public.wms_warehouse_bays();

-- "Hazardous Cargo", "dangerous goods" ... but not "Non-hazardous".
create or replace function public.wms_is_hazardous(p_commodity text)
returns boolean language sql immutable as $$
  select coalesce(p_commodity ~* '(hazard|dangerous)' and p_commodity !~* 'non[ -]?(hazard|dangerous)', false);
$$;

-- The default bay for a shipment's mode and commodity; null when none fits.
create or replace function public.wms_default_bay(p_warehouse uuid, p_mode text, p_hazardous boolean)
returns uuid language sql stable security definer set search_path = public as $$
  select l.id
    from public.wms_locations l
   where l.warehouse_id = p_warehouse and l.active
     and l.default_for = case
           when p_mode like 'Air%' or p_mode like 'Courier%' then 'air'
           when p_mode like '%(LCL)%' then 'lcl'
           when p_mode like '%(FCL)%' then 'fcl'
         end || case when p_hazardous then '_hazardous' else '_general' end;
$$;
revoke all on function public.wms_default_bay(uuid, text, boolean) from public, anon, authenticated;

-- Same as 0329, with the location and Hazardous filled in.
create or replace function public.wms_hub_receive(p_hub uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  h public.job_hubs%rowtype;
  j public.jobs%rowtype;
  rid uuid;
  first_rid uuid;
  pkgs jsonb;
  pcs int;
  kg numeric;
  cbm numeric;
  goods text;
  hs record;
  status_note text;
  haz boolean;
  bay uuid;
begin
  if auth.uid() is not null and not public.is_staff() then
    raise exception 'No access';
  end if;
  select * into h from public.job_hubs where id = p_hub;
  if not found then
    raise exception 'Shipment hub not found';
  end if;
  select id into rid from public.wms_receipts where job_hub_id = p_hub;
  if rid is not null then
    return rid;
  end if;
  select * into j from public.jobs where id = h.job_id;

  -- Already booked in by hand for this shipment at this warehouse: adopt it.
  select id into rid from public.wms_receipts
   where job_id = h.job_id and warehouse_id = h.warehouse_id and job_hub_id is null
   order by received_at
   limit 1;
  if rid is not null then
    update public.wms_receipts set job_hub_id = p_hub where id = rid;
    return rid;
  end if;

  select commodity into goods from public.quotes where id = j.quote_id;
  status_note := coalesce(' at status ' || nullif(btrim(j.shipment_status), ''), '');
  haz := public.wms_is_hazardous(goods);
  bay := public.wms_default_bay(h.warehouse_id, j.mode, haz);

  -- A master with houses: one receipt per house, from the house's figures.
  if exists (select 1 from public.job_houses where job_id = j.id) then
    for hs in select * from public.job_houses where job_id = j.id order by position loop
      -- A house marked General Cargo is general, even on a hazardous master.
      haz := public.wms_is_hazardous(hs.commodity)
        or (public.wms_is_hazardous(goods) and lower(btrim(coalesce(hs.commodity, ''))) <> 'general cargo');
      bay := public.wms_default_bay(h.warehouse_id, j.mode, haz);
      insert into public.wms_receipts (
        warehouse_id, client_id, job_id, supplier_id, job_hub_id, house_id, auto_created, received_at,
        inbound_ref, customer_reference, description, package_type,
        pieces, gross_kg, volume_cbm, packages, location_id, hazardous, notes
      ) values (
        h.warehouse_id, j.client_id, j.id, coalesce(hs.supplier_id, j.supplier_id),
        case when first_rid is null then p_hub end, hs.id, true, now(),
        hs.house_no, j.po_no, coalesce(nullif(btrim(hs.commodity), ''), goods),
        case when hs.pieces > 0 then 'Carton' end,
        greatest(coalesce(hs.pieces, 0), 0), coalesce(hs.gross_kg, 0), coalesce(hs.volume_cbm, 0), '[]'::jsonb, bay, haz,
        'Booked in automatically from shipment ' || j.reference || ', house ' || hs.house_no || status_note
          || case when coalesce(hs.pieces, 0) = 0 then '. No pieces on the house: count the goods and enter the pieces.' else '.' end
      ) returning id into rid;
      if coalesce(hs.pieces, 0) > 0 then
        delete from public.wms_stock_moves where receipt_id = rid and kind = 'receipt';
        insert into public.wms_stock_moves (receipt_id, location_id, qty, kind, ref_id, at)
        values (rid, bay, hs.pieces, 'receipt', rid, now());
      end if;
      first_rid := coalesce(first_rid, rid);
    end loop;
    return first_rid;
  end if;

  -- No houses: packages from the quote's packing list (kg and CBM are per carton there).
  select coalesce(jsonb_agg(jsonb_build_object(
           'sku', '',
           'description', coalesce(q.commodity, ''),
           'type', 'Carton',
           'qty', p.qty_ctns,
           'length_cm', p.length_cm,
           'width_cm', p.width_cm,
           'height_cm', p.height_cm,
           'actual_kg', p.actual_kg,
           'cbm_unit', coalesce(p.cbm, p.length_cm * p.width_cm * p.height_cm / 1000000.0)
         ) order by p.position), '[]'::jsonb),
         coalesce(round(sum(p.qty_ctns))::int, 0),
         coalesce(round(sum(p.actual_kg * p.qty_ctns), 2), 0),
         coalesce(round(sum(
           coalesce(p.cbm, p.length_cm * p.width_cm * p.height_cm / 1000000.0) * p.qty_ctns
         ), 3), 0)
    into pkgs, pcs, kg, cbm
    from public.packing_list_items p
    join public.quotes q on q.id = p.quote_id
   where p.quote_id = j.quote_id and p.qty_ctns > 0;

  insert into public.wms_receipts (
    warehouse_id, client_id, job_id, supplier_id, job_hub_id, auto_created, received_at,
    inbound_ref, customer_reference, description, package_type,
    pieces, gross_kg, volume_cbm, packages, location_id, hazardous, notes
  ) values (
    h.warehouse_id, j.client_id, j.id, j.supplier_id, p_hub, true, now(),
    j.reference, j.po_no, goods, case when pcs > 0 then 'Carton' end,
    greatest(pcs, 0), kg, cbm, pkgs, bay, haz,
    'Booked in automatically from shipment ' || j.reference || status_note
      || case when pcs = 0 then '. No packing list on the quote: count the goods and enter the pieces.' else '.' end
  ) returning id into rid;
  if pcs > 0 then
    delete from public.wms_stock_moves where receipt_id = rid and kind = 'receipt';
    insert into public.wms_stock_moves (receipt_id, location_id, qty, kind, ref_id, at)
    values (rid, bay, pcs, 'receipt', rid, now());
  end if;
  return rid;
end;
$$;
grant execute on function public.wms_hub_receive(uuid) to authenticated;
