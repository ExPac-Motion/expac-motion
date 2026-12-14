-- 0324 · Customs duty and customs VAT on supplier invoices
--
-- A clearing agent's invoice can carry the customs duty and customs VAT it
-- paid to SARS for the customer (a disbursement, recharged as CU-03 Customs
-- Duty and CU-02 Customs VAT on the tax invoice). These two amounts say how
-- much of the invoice's amount excl. VAT is duty and how much is customs VAT,
-- so the VAT report can check per shipment that what was billed to the
-- customer and what the agent charged cancel out to zero.
--
-- Both are parts of amount_excl (not extra), in the invoice's currency, and
-- default to 0 (nothing marked).

alter table public.partner_invoices
  add column if not exists customs_duty numeric(14, 2) not null default 0,
  add column if not exists customs_vat  numeric(14, 2) not null default 0;
