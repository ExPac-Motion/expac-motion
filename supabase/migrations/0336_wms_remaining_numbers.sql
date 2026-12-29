-- 0336: new warehouse movements (MV), consolidations (CN), cycle counts (CC)
-- and storage billing runs (SB) get six random digits like every other
-- number (MV482915), not a running count. Numbers already issued stay.
--
-- Run in the Supabase SQL editor after 0335. Self-contained & idempotent.

begin;

-- 0335's function, now checking every Motion WMS number.
create or replace function public.wms_portal_ref(p_prefix text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  ref text;
begin
  loop
    ref := p_prefix || (100000 + floor(random() * 900000))::int::text;
    exit when not exists (select 1 from public.wms_receipts where receipt_no = ref)
          and not exists (select 1 from public.wms_releases where release_no = ref)
          and not exists (select 1 from public.wms_movements where movement_no = ref)
          and not exists (select 1 from public.wms_consols where consol_no = ref)
          and not exists (select 1 from public.wms_counts where count_no = ref)
          and not exists (select 1 from public.wms_billing_runs where run_no = ref)
          and not exists (select 1 from public.wms_preadvices where preadvice_no = ref)
          and not exists (select 1 from public.wms_release_requests where request_no = ref)
          and not exists (select 1 from public.wms_service_requests where service_no = ref);
  end loop;
  return ref;
end;
$$;
revoke execute on function public.wms_portal_ref(text) from public, anon;
grant execute on function public.wms_portal_ref(text) to authenticated;

alter table public.wms_movements alter column movement_no set default public.wms_portal_ref('MV');
alter table public.wms_consols alter column consol_no set default public.wms_portal_ref('CN');
alter table public.wms_counts alter column count_no set default public.wms_portal_ref('CC');
alter table public.wms_billing_runs alter column run_no set default public.wms_portal_ref('SB');

commit;

notify pgrst, 'reload schema';

select table_name, column_default from information_schema.columns
 where table_schema = 'public'
   and (table_name, column_name) in (('wms_movements', 'movement_no'), ('wms_consols', 'consol_no'),
                                     ('wms_counts', 'count_no'), ('wms_billing_runs', 'run_no'));
