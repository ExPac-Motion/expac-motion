-- 0329: automatic book-in carries each packing list line's CBM onto the
-- receipt's package item (cbm_unit), so items without L x W x H still add up.
-- Same function as 0222, only 'cbm_unit' is added to the package items.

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

  -- A master with houses: one receipt per house, from the house's figures.
  if exists (select 1 from public.job_houses where job_id = j.id) then
    for hs in select * from public.job_houses where job_id = j.id order by position loop
      insert into public.wms_receipts (
        warehouse_id, client_id, job_id, supplier_id, job_hub_id, house_id, auto_created, received_at,
        inbound_ref, customer_reference, description, package_type,
        pieces, gross_kg, volume_cbm, packages, notes
      ) values (
        h.warehouse_id, j.client_id, j.id, coalesce(hs.supplier_id, j.supplier_id),
        case when first_rid is null then p_hub end, hs.id, true, now(),
        hs.house_no, j.po_no, coalesce(nullif(btrim(hs.commodity), ''), goods),
        case when hs.pieces > 0 then 'Carton' end,
        greatest(coalesce(hs.pieces, 0), 0), coalesce(hs.gross_kg, 0), coalesce(hs.volume_cbm, 0), '[]'::jsonb,
        'Booked in automatically from shipment ' || j.reference || ', house ' || hs.house_no || status_note
          || case when coalesce(hs.pieces, 0) = 0 then '. No pieces on the house: count the goods and enter the pieces.' else '.' end
      ) returning id into rid;
      if coalesce(hs.pieces, 0) > 0 then
        delete from public.wms_stock_moves where receipt_id = rid and kind = 'receipt';
        insert into public.wms_stock_moves (receipt_id, location_id, qty, kind, ref_id, at)
        values (rid, null, hs.pieces, 'receipt', rid, now());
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
    pieces, gross_kg, volume_cbm, packages, notes
  ) values (
    h.warehouse_id, j.client_id, j.id, j.supplier_id, p_hub, true, now(),
    j.reference, j.po_no, goods, case when pcs > 0 then 'Carton' end,
    greatest(pcs, 0), kg, cbm, pkgs,
    'Booked in automatically from shipment ' || j.reference || status_note
      || case when pcs = 0 then '. No packing list on the quote: count the goods and enter the pieces.' else '.' end
  ) returning id into rid;
  if pcs > 0 then
    delete from public.wms_stock_moves where receipt_id = rid and kind = 'receipt';
    insert into public.wms_stock_moves (receipt_id, location_id, qty, kind, ref_id, at)
    values (rid, null, pcs, 'receipt', rid, now());
  end if;
  return rid;
end;
$$;
grant execute on function public.wms_hub_receive(uuid) to authenticated;
