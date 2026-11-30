-- =====================================================================
-- 0256 Partner rate sheets: airline, routing and frequency
-- =====================================================================
-- Air rate sheets now carry the airline (CA, SQ, TK, KM ...), the routing
-- (CAN-SIN-JNB) and the flight frequency (DAILY, D13456). One sheet per
-- airline + route. Rates by GW/VOL ratio live inside the sheet's lines
-- (the AF-01 line's "density" bands, jsonb), so no column is needed.
--
-- Run in the Supabase SQL editor after 0255. Self-contained & idempotent.
-- =====================================================================
alter table public.partner_rate_sheets add column if not exists carrier text;
alter table public.partner_rate_sheets add column if not exists routing text;
alter table public.partner_rate_sheets add column if not exists frequency text;

notify pgrst, 'reload schema';
