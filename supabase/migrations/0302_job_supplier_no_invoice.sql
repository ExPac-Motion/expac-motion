-- =====================================================================
-- 0302 Shipment › Invoicing: "No invoice required" per supplier
-- =====================================================================
-- When a supplier's charges are included in another supplier's invoice
-- (for example a full service DDP agent invoice that covers clearing),
-- staff mark that supplier "No invoice required" on the shipment, so it
-- stops showing as awaiting an invoice.
--
-- jobs.supplier_no_invoice holds 'kind:partner_id' entries, for example
-- 'clearing_agent:3f2a...'. Staff edit it like any other shipment field
-- (the existing jobs policies apply).
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

alter table public.jobs
  add column if not exists supplier_no_invoice text[] not null default '{}';

comment on column public.jobs.supplier_no_invoice is
  'Suppliers (kind:partner_id) whose charges are covered by another supplier''s invoice, so no invoice is expected from them.';

notify pgrst, 'reload schema';
