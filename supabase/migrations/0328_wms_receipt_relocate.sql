-- 0328: correct a receipt's location (bay) after its goods were released.
-- The ledger trigger locks the bay once stock has left (0146). When the only
-- history is "received" and "released" (no bay-to-bay moves, no count
-- adjustments), the bay can be corrected safely: the receipt, its release
-- lines and their stock history all move to the new bay together.

create or replace function public.wms_receipt_ledger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and coalesce(current_setting('expac.wms_relocate', true), '') <> '1'
     and (new.pieces is distinct from old.pieces or new.location_id is distinct from old.location_id)
     and exists (select 1 from public.wms_stock_moves where receipt_id = new.id and kind <> 'receipt') then
    raise exception 'Stock on % has already moved or been released, pieces and bay can''t change now (use a movement or cycle count).', new.receipt_no;
  end if;
  delete from public.wms_stock_moves where receipt_id = new.id and kind = 'receipt';
  if new.pieces > 0 then
    insert into public.wms_stock_moves (receipt_id, location_id, qty, kind, ref_id, at)
    values (new.id, new.location_id, new.pieces, 'receipt', new.id, new.received_at);
  end if;
  return new;
end;
$$;

create or replace function public.wms_set_receipt_location(p_receipt uuid, p_location uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  rec public.wms_receipts%rowtype;
begin
  if not public.can_use_wms() then
    raise exception 'Not allowed';
  end if;
  select * into rec from public.wms_receipts where id = p_receipt for update;
  if not found then
    raise exception 'Receipt not found';
  end if;
  if p_location is not null and not exists (
    select 1 from public.wms_locations where id = p_location and warehouse_id = rec.warehouse_id
  ) then
    raise exception 'That location is not in this receipt''s warehouse.';
  end if;
  if exists (
    select 1 from public.wms_stock_moves where receipt_id = p_receipt and kind in ('move', 'adjust')
  ) then
    raise exception 'Stock on % was moved or counted, use Warehouse Movements to change its bay.', rec.receipt_no;
  end if;

  perform set_config('expac.wms_relocate', '1', true);
  update public.wms_release_lines set location_id = p_location where receipt_id = p_receipt;
  update public.wms_stock_moves set location_id = p_location
    where receipt_id = p_receipt and kind = 'release';
  update public.wms_receipts set location_id = p_location where id = p_receipt;
  perform set_config('expac.wms_relocate', '', true);
end;
$$;
grant execute on function public.wms_set_receipt_location(uuid, uuid) to authenticated;
