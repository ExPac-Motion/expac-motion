-- Packing list package type (0320): what the packing list's quantity counts,
-- one per quote: CTNS (cartons, the default and what every existing quote
-- counted), PLTS (pallets) or PKGS (packages, e.g. mixed cartons and pallets).
-- Shown on the packing list headings (Qty (Ctns) / Qty (Plts) / Qty (Pkgs))
-- and as the unit of Total Packages on tax invoices. Saved by the app with a
-- separate update after save_quote (like voyage_no), so save_quote is
-- unchanged.

alter table public.quotes
  add column if not exists package_type text not null default 'CTNS';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'quotes_package_type_check') then
    alter table public.quotes
      add constraint quotes_package_type_check check (package_type in ('CTNS', 'PLTS', 'PKGS'));
  end if;
end $$;

notify pgrst, 'reload schema';
