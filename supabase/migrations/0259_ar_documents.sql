-- =====================================================================
-- 0259 Accounting module, Phase B: customer documents (tax invoices)
-- =====================================================================
-- ar_documents        header of every customer document (tax invoice now;
--                     deposit request and credit note use it in Phase C)
-- ar_document_lines   its lines; amounts are worked out in the database:
--                       line_net = round(quantity x unit_price, 2)
--                       line_vat = round(line_net x vat_rate / 100, 2)
--                     and the header totals are the sum of the lines
-- ar_audit_log        every create / edit / finalise / delete, with the
--                     before and after values
--
-- Rules enforced in the database (not just the app):
--   * a DRAFT can be edited and deleted; it has no number;
--   * finalise_ar_document() gives the next number from document_sequences
--     inside the transaction (row lock, so two people finalising at once
--     never get the same or a skipped number), locks the rate, stores the
--     ZAR total and sets FINAL;
--   * a finalised document and its lines can never be edited or deleted by
--     anyone; only the system functions (finalise, store the PDF once) may
--     touch it;
--   * the stored PDF (private "ar-documents" bucket) is written once.
-- Access: logins with the Accounting permission (has_perm('accounting')).
--
-- Run in the Supabase SQL editor after 0258. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.ar_documents (
  id                  uuid primary key default gen_random_uuid(),
  doc_type            text not null default 'TAX_INVOICE'
                        check (doc_type in ('DEPOSIT_REQUEST', 'TAX_INVOICE', 'CREDIT_NOTE')),
  doc_number          text unique,
  status              text not null default 'DRAFT'
                        check (status in ('DRAFT', 'FINAL', 'PART_CREDITED', 'CREDITED', 'APPLIED')),
  customer_id         uuid not null references public.clients (id) on delete restrict,
  job_id              uuid references public.jobs (id) on delete set null,
  quote_id            uuid references public.quotes (id) on delete set null,
  currency            text not null default 'ZAR',
  exchange_rate       numeric(12, 6) not null default 1 check (exchange_rate > 0),
  rate_date           date,
  issue_date          date not null default current_date,
  due_date            date,
  subtotal            numeric(14, 2) not null default 0,
  vat_total           numeric(14, 2) not null default 0,
  total               numeric(14, 2) not null default 0,
  total_zar           numeric(14, 2) not null default 0,
  deposit_applied     numeric(14, 2) not null default 0,
  balance_due         numeric(14, 2) not null default 0,
  related_doc_id      uuid references public.ar_documents (id) on delete restrict,
  reason              text,
  customer_reference  text,
  notes               text,
  finalised_at        timestamptz,
  finalised_by        uuid references auth.users (id) on delete set null,
  voided_at           timestamptz,
  void_reason         text,
  sage_export_batch_id uuid,
  sage_document_id    text,
  pdf_path            text,
  created_by          uuid references auth.users (id) on delete set null default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists ar_documents_job_idx on public.ar_documents (job_id);
create index if not exists ar_documents_customer_idx on public.ar_documents (customer_id, issue_date desc);

create table if not exists public.ar_document_lines (
  id                    uuid primary key default gen_random_uuid(),
  document_id           uuid not null references public.ar_documents (id) on delete cascade,
  line_no               integer not null default 1,
  charge_code           text,
  description           text not null default '',
  quantity              numeric(14, 4) not null default 1,
  unit_price            numeric(14, 4) not null default 0,
  vat_code              text not null default 'ZERO' references public.vat_codes (code),
  vat_rate              numeric(6, 3) not null default 0,
  line_net              numeric(14, 2) not null default 0,
  line_vat              numeric(14, 2) not null default 0,
  line_total            numeric(14, 2) not null default 0,
  is_disbursement       boolean not null default false,
  source_charge_line_id uuid,
  -- where the amount came from: the quote line's currency and total
  source_currency       text,
  source_amount         numeric(14, 2),
  vat_overridden        boolean not null default false
);
create index if not exists ar_document_lines_doc_idx on public.ar_document_lines (document_id, line_no);

create table if not exists public.ar_audit_log (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid,
  action      text not null,
  actor_id    uuid default auth.uid(),
  at          timestamptz not null default now(),
  before_json jsonb,
  after_json  jsonb
);
create index if not exists ar_audit_log_doc_idx on public.ar_audit_log (document_id, at);

-- ---------- System flag: only the functions below may touch a final document ----------
create or replace function public.ar_system()
returns boolean language sql stable as $$
  select coalesce(current_setting('expac.ar_system', true), '') = 'on';
$$;

-- ---------- Header: drafts only, number / status set by the system ----------
create or replace function public.ar_documents_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if not public.ar_system() then
      new.status := 'DRAFT';
      new.doc_number := null;
      new.finalised_at := null;
      new.finalised_by := null;
      new.pdf_path := null;
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'DRAFT' then
      raise exception 'A finalised document cannot be deleted. Issue a credit note instead.';
    end if;
    return old;
  end if;
  -- UPDATE
  if old.status <> 'DRAFT' and not public.ar_system() then
    raise exception 'Document % is finalised and cannot be changed. Issue a credit note instead.', old.doc_number;
  end if;
  if not public.ar_system() then
    new.status := old.status;
    new.doc_number := old.doc_number;
    new.finalised_at := old.finalised_at;
    new.finalised_by := old.finalised_by;
    new.pdf_path := old.pdf_path;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_ar_documents_guard on public.ar_documents;
create trigger trg_ar_documents_guard before insert or update or delete on public.ar_documents
  for each row execute function public.ar_documents_guard();

-- ---------- Lines: amounts from the database, drafts only ----------
create or replace function public.ar_lines_guard()
returns trigger language plpgsql as $$
declare
  st text;
begin
  select status into st from public.ar_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if st is not null and st <> 'DRAFT' and not public.ar_system() then
    raise exception 'This document is finalised; its lines cannot be changed.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  new.line_net := round(coalesce(new.quantity, 0) * coalesce(new.unit_price, 0), 2);
  new.line_vat := round(new.line_net * coalesce(new.vat_rate, 0) / 100, 2);
  new.line_total := new.line_net + new.line_vat;
  return new;
end;
$$;
drop trigger if exists trg_ar_lines_guard on public.ar_document_lines;
create trigger trg_ar_lines_guard before insert or update or delete on public.ar_document_lines
  for each row execute function public.ar_lines_guard();

-- Header totals = sum of the lines.
create or replace function public.ar_recalc(p_doc uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.ar_documents d
     set subtotal = coalesce(s.net, 0),
         vat_total = coalesce(s.vat, 0),
         total = coalesce(s.net, 0) + coalesce(s.vat, 0),
         total_zar = round((coalesce(s.net, 0) + coalesce(s.vat, 0)) * d.exchange_rate, 2),
         balance_due = coalesce(s.net, 0) + coalesce(s.vat, 0) - d.deposit_applied
    from (select sum(line_net) as net, sum(line_vat) as vat
            from public.ar_document_lines where document_id = p_doc) s
   where d.id = p_doc and d.status = 'DRAFT';
end;
$$;
revoke execute on function public.ar_recalc(uuid) from public, anon, authenticated;

create or replace function public.ar_lines_after()
returns trigger language plpgsql as $$
begin
  perform public.ar_recalc(case when tg_op = 'DELETE' then old.document_id else new.document_id end);
  insert into public.ar_audit_log (document_id, action, before_json, after_json)
  values (case when tg_op = 'DELETE' then old.document_id else new.document_id end,
          'line_' || lower(tg_op),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end;
$$;
drop trigger if exists trg_ar_lines_after on public.ar_document_lines;
create trigger trg_ar_lines_after after insert or update or delete on public.ar_document_lines
  for each row execute function public.ar_lines_after();

-- Rate or deposit changed on a draft: totals follow.
create or replace function public.ar_documents_after()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.status = 'DRAFT'
     and (new.exchange_rate is distinct from old.exchange_rate
          or new.deposit_applied is distinct from old.deposit_applied) then
    perform public.ar_recalc(new.id);
  end if;
  insert into public.ar_audit_log (document_id, action, before_json, after_json)
  values (case when tg_op = 'DELETE' then old.id else new.id end,
          coalesce(nullif(current_setting('expac.ar_action', true), ''), lower(tg_op)),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end;
$$;
drop trigger if exists trg_ar_documents_after on public.ar_documents;
create trigger trg_ar_documents_after after insert or update or delete on public.ar_documents
  for each row execute function public.ar_documents_after();

-- ---------- Row level security ----------
alter table public.ar_documents enable row level security;
alter table public.ar_document_lines enable row level security;
alter table public.ar_audit_log enable row level security;
drop policy if exists "accounting full access" on public.ar_documents;
create policy "accounting full access" on public.ar_documents
  for all to authenticated using (public.can_accounting()) with check (public.can_accounting());
drop policy if exists "accounting full access" on public.ar_document_lines;
create policy "accounting full access" on public.ar_document_lines
  for all to authenticated using (public.can_accounting()) with check (public.can_accounting());
drop policy if exists "accounting reads" on public.ar_audit_log;
create policy "accounting reads" on public.ar_audit_log
  for select to authenticated using (public.can_accounting());

-- ---------- Finalise: number, lock, ZAR total ----------
create or replace function public.finalise_ar_document(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  d public.ar_documents%rowtype;
  seq public.document_sequences%rowtype;
  n_lines integer;
  terms integer;
  num text;
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can finalise documents';
  end if;
  select * into d from public.ar_documents where id = p_id for update;
  if d.id is null then
    raise exception 'Document not found';
  end if;
  if d.status <> 'DRAFT' then
    raise exception 'Document % is already finalised', d.doc_number;
  end if;
  select count(*) into n_lines from public.ar_document_lines where document_id = p_id;
  if n_lines = 0 then
    raise exception 'Add at least one line before finalising';
  end if;
  if d.currency <> 'ZAR' and d.exchange_rate <= 0 then
    raise exception 'Set the exchange rate before finalising';
  end if;

  -- Gap-free: lock the sequence row, take the number, move it on.
  select * into seq from public.document_sequences where doc_type = d.doc_type for update;
  if seq.doc_type is null then
    raise exception 'No numbering set up for %', d.doc_type;
  end if;
  num := seq.prefix || lpad(seq.next_number::text, seq.padding, '0');
  update public.document_sequences set next_number = next_number + 1 where doc_type = d.doc_type;

  select coalesce(
           nullif(regexp_replace(coalesce(c.payment_terms, ''), '\D', '', 'g'), '')::integer,
           (select default_payment_days from public.accounting_settings where id = 1), 30)
    into terms
    from public.clients c where c.id = d.customer_id;

  perform public.ar_recalc(p_id);
  perform set_config('expac.ar_system', 'on', true);
  perform set_config('expac.ar_action', 'finalise', true);
  update public.ar_documents
     set doc_number = num,
         status = 'FINAL',
         rate_date = coalesce(rate_date, issue_date),
         due_date = coalesce(due_date, issue_date + coalesce(terms, 30)),
         total_zar = round(total * exchange_rate, 2),
         finalised_at = now(),
         finalised_by = auth.uid()
   where id = p_id;
  perform set_config('expac.ar_action', '', true);
  perform set_config('expac.ar_system', 'off', true);
  return num;
end;
$$;
revoke execute on function public.finalise_ar_document(uuid) from public, anon;
grant execute on function public.finalise_ar_document(uuid) to authenticated;

-- The PDF made at finalise is stored once and never replaced.
create or replace function public.set_ar_document_pdf(p_id uuid, p_path text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can do this';
  end if;
  perform set_config('expac.ar_system', 'on', true);
  perform set_config('expac.ar_action', 'pdf_stored', true);
  update public.ar_documents set pdf_path = p_path
   where id = p_id and status <> 'DRAFT' and pdf_path is null;
  perform set_config('expac.ar_action', '', true);
  perform set_config('expac.ar_system', 'off', true);
end;
$$;
revoke execute on function public.set_ar_document_pdf(uuid, text) from public, anon;
grant execute on function public.set_ar_document_pdf(uuid, text) to authenticated;

-- ---------- Stored PDFs: private bucket, write once ----------
insert into storage.buckets (id, name, public) values ('ar-documents', 'ar-documents', false)
on conflict (id) do nothing;
drop policy if exists "ar documents read" on storage.objects;
create policy "ar documents read" on storage.objects
  for select to authenticated using (bucket_id = 'ar-documents' and public.can_accounting());
drop policy if exists "ar documents upload" on storage.objects;
create policy "ar documents upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'ar-documents' and public.can_accounting());

-- Uninvoiced work for the Invoicing tab: what has been invoiced per job.
create or replace function public.job_invoiced_total(p_job uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when doc_type = 'CREDIT_NOTE' then -total_zar else total_zar end), 0)
    from public.ar_documents
   where job_id = p_job and status <> 'DRAFT' and doc_type in ('TAX_INVOICE', 'CREDIT_NOTE');
$$;
grant execute on function public.job_invoiced_total(uuid) to authenticated;

notify pgrst, 'reload schema';
