-- =====================================================================
-- 0265 Accounting: "Printed" (emailed) flag and document attachments
-- =====================================================================
-- * ar_documents.emailed_at / emailed_to: set when the document is emailed
--   to the customer from Motion (the Invoices grid's "Printed" tick).
--   Finalised documents are locked, so mark_ar_document_emailed() writes it
--   through the system flag, and logs it in the audit trail.
-- * ar_document_attachments: files attached to a customer document (proof
--   of payment, the supplier's invoice, correspondence ...), stored in the
--   private ar-documents bucket under attachments/<document id>/.
--
-- Run in the Supabase SQL editor after 0264. Self-contained & idempotent.
-- =====================================================================

alter table public.ar_documents add column if not exists emailed_at timestamptz;
alter table public.ar_documents add column if not exists emailed_to text;

create or replace function public.mark_ar_document_emailed(p_id uuid, p_to text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can do this';
  end if;
  perform set_config('expac.ar_system', 'on', true);
  perform set_config('expac.ar_action', 'emailed', true);
  update public.ar_documents set emailed_at = now(), emailed_to = left(p_to, 500)
   where id = p_id and status <> 'DRAFT';
  perform set_config('expac.ar_action', '', true);
  perform set_config('expac.ar_system', 'off', true);
end;
$$;
revoke execute on function public.mark_ar_document_emailed(uuid, text) from public, anon;
grant execute on function public.mark_ar_document_emailed(uuid, text) to authenticated;

create table if not exists public.ar_document_attachments (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.ar_documents (id) on delete cascade,
  kind         text not null default 'other' check (kind in ('proof_of_payment', 'supplier_invoice', 'correspondence', 'other')),
  file_name    text not null,
  storage_path text not null,
  size_bytes   bigint,
  note         text,
  uploaded_by  uuid references auth.users (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists ar_document_attachments_doc_idx on public.ar_document_attachments (document_id);

alter table public.ar_document_attachments enable row level security;
drop policy if exists "accounting full access" on public.ar_document_attachments;
create policy "accounting full access" on public.ar_document_attachments
  for all to authenticated using (public.can_accounting()) with check (public.can_accounting());

-- Attachments (not the locked document PDFs) can be removed by Accounting.
drop policy if exists "ar attachments delete" on storage.objects;
create policy "ar attachments delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'ar-documents' and name like 'attachments/%' and public.can_accounting());

notify pgrst, 'reload schema';
