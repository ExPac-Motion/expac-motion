-- =====================================================================
-- 0313 Supplier Documents (Supplier Portal, below Compliance)
-- =====================================================================
-- A two-way document shelf per supplier, separate from shipments:
--   * from ExPac:    files ExPac puts there for the supplier, e.g. their own
--                    agency agreement signed by ExPac;
--   * from supplier: anything the supplier wants to give ExPac (company
--                    documents, certificates, their terms, ...).
-- Staff see and manage everything (supplier record > Supplier Documents).
-- A supplier login sees its own supplier's files and can add (and remove
-- its own) uploads; in "View portal as" it is read-only, as elsewhere.
-- Files: private bucket `supplier-documents`, <partner_kind>/<partner_id>/...
-- An upload from a supplier notifies the team (rule supplier.document_added).
-- Not behind the compliance gate.
--
-- Run in the Supabase SQL editor after 0312. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.supplier_documents (
  id           uuid primary key default gen_random_uuid(),
  partner_kind text not null check (partner_kind in ('agent', 'transporter', 'clearing_agent', 'destination_agent')),
  partner_id   uuid not null,
  direction    text not null check (direction in ('from_expac', 'from_supplier')),
  title        text not null check (length(btrim(title)) between 1 and 200),
  notes        text,
  storage_path text not null,
  file_name    text not null,
  size_bytes   bigint,
  mime         text,
  created_by   uuid references auth.users (id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists supplier_documents_partner_idx
  on public.supplier_documents (partner_kind, partner_id, created_at desc);
alter table public.supplier_documents enable row level security;

drop policy if exists "staff manage" on public.supplier_documents;
create policy "staff manage" on public.supplier_documents
  for all to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists "supplier reads own" on public.supplier_documents;
create policy "supplier reads own" on public.supplier_documents
  for select to authenticated
  using (partner_kind = public.my_partner_kind() and partner_id = public.my_partner_id());

drop policy if exists "supplier adds" on public.supplier_documents;
create policy "supplier adds" on public.supplier_documents
  for insert to authenticated
  with check (direction = 'from_supplier'
              and partner_kind = public.my_partner_kind() and partner_id = public.my_partner_id()
              and storage_path like partner_kind || '/' || partner_id::text || '/%');

drop policy if exists "supplier removes own uploads" on public.supplier_documents;
create policy "supplier removes own uploads" on public.supplier_documents
  for delete to authenticated
  using (direction = 'from_supplier'
         and partner_kind = public.my_partner_kind() and partner_id = public.my_partner_id());

-- ---------- Files ----------
insert into storage.buckets (id, name, public)
values ('supplier-documents', 'supplier-documents', false)
on conflict (id) do nothing;

drop policy if exists "supplier-documents staff" on storage.objects;
create policy "supplier-documents staff" on storage.objects
  for all to authenticated
  using (bucket_id = 'supplier-documents' and public.is_staff())
  with check (bucket_id = 'supplier-documents' and public.is_staff());

drop policy if exists "supplier-documents supplier read" on storage.objects;
create policy "supplier-documents supplier read" on storage.objects
  for select to authenticated
  using (bucket_id = 'supplier-documents'
         and (storage.foldername(name))[1] = public.my_partner_kind()
         and (storage.foldername(name))[2] = public.my_partner_id()::text);

drop policy if exists "supplier-documents supplier upload" on storage.objects;
create policy "supplier-documents supplier upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'supplier-documents'
              and (storage.foldername(name))[1] = public.my_partner_kind()
              and (storage.foldername(name))[2] = public.my_partner_id()::text);

drop policy if exists "supplier-documents supplier delete" on storage.objects;
create policy "supplier-documents supplier delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'supplier-documents'
         and (storage.foldername(name))[1] = public.my_partner_kind()
         and (storage.foldername(name))[2] = public.my_partner_id()::text
         and exists (select 1 from public.supplier_documents d
                      where d.storage_path = name and d.direction = 'from_supplier'));

-- ---------- Tell the team when a supplier adds something ----------
insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('supplier.document_added', 'A supplier added a document (Supplier Documents)', 'operations', '{dept:management}', null, 'normal', true, 260)
on conflict (event_type) do nothing;

create or replace function public.ev_supplier_documents()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.direction = 'from_supplier' then
    perform public.motion_emit('supplier.document_added',
      public.supplier_name(new.partner_kind, new.partner_id) || ' added ' || new.title,
      case new.partner_kind
        when 'agent' then '/agents/'
        when 'transporter' then '/transporters/'
        when 'clearing_agent' then '/clearing-agents/'
        else '/destination-agents/' end || new.partner_id || '?tab=documents',
      p_data => jsonb_build_object('partner_kind', new.partner_kind, 'partner_id', new.partner_id, 'document_id', new.id),
      p_record_kind => new.partner_kind, p_record_id => new.partner_id);
  end if;
  return null;
end;
$$;
drop trigger if exists trg_ev_supplier_documents on public.supplier_documents;
create trigger trg_ev_supplier_documents after insert on public.supplier_documents
  for each row execute function public.ev_supplier_documents();

notify pgrst, 'reload schema';
