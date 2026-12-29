-- 0335: new warehouse receipts (WR) and releases (RL) get six random digits
-- like shipments, quotations and pre-advices (WR482915), not a running count.
-- Receipts and releases already issued keep their numbers: they are on
-- printed documents and customer emails.
--
-- Run in the Supabase SQL editor after 0334. Self-contained & idempotent.

begin;

-- 0334's function, now also checking receipts and releases.
create or replace function public.wms_portal_ref(p_prefix text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  ref text;
begin
  loop
    ref := p_prefix || (100000 + floor(random() * 900000))::int::text;
    exit when not exists (select 1 from public.wms_receipts where receipt_no = ref)
          and not exists (select 1 from public.wms_releases where release_no = ref)
          and not exists (select 1 from public.wms_preadvices where preadvice_no = ref)
          and not exists (select 1 from public.wms_release_requests where request_no = ref)
          and not exists (select 1 from public.wms_service_requests where service_no = ref);
  end loop;
  return ref;
end;
$$;
revoke execute on function public.wms_portal_ref(text) from public, anon;
grant execute on function public.wms_portal_ref(text) to authenticated;

alter table public.wms_receipts alter column receipt_no set default public.wms_portal_ref('WR');
alter table public.wms_releases alter column release_no set default public.wms_portal_ref('RL');

commit;

notify pgrst, 'reload schema';

select table_name, column_default from information_schema.columns
 where table_schema = 'public'
   and (table_name, column_name) in (('wms_receipts', 'receipt_no'), ('wms_releases', 'release_no'));
