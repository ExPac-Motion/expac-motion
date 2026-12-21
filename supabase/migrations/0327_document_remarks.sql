-- Expac Remarks per document (0327).
--
-- Each Document Vault document (Delivery Note, Booking Confirmation, ...)
-- has its own Expac Remarks for a shipment, edited on that document. A
-- document with none of its own still prints the shipment's Remarks
-- (jobs.ops_remarks), now the default for every document.
--
-- A Delivery Release Order keeps its remarks on the DRO itself (one per
-- transport leg), so they are locked with it once it is issued.
--
-- Staff only (is_staff()). Run in the Supabase SQL editor after 0326.
-- Self-contained & idempotent.

create table if not exists public.shipment_document_remarks (
  job_id      uuid not null references public.jobs (id) on delete cascade,
  doc_slug    text not null,
  remarks     text,
  updated_by  uuid default auth.uid() references auth.users (id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (job_id, doc_slug)
);

alter table public.shipment_document_remarks enable row level security;
drop policy if exists "staff full access" on public.shipment_document_remarks;
create policy "staff full access" on public.shipment_document_remarks
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

alter table public.delivery_release_orders add column if not exists remarks text;

notify pgrst, 'reload schema';
