-- =====================================================================
-- 0261 Accounting module, Phase D: receipts, balances, statements,
--      customer portal, Control Tower alerts
-- =====================================================================
-- Sage doesn't feed Motion, so payments received are captured here:
--   ar_receipts               money received from a customer
--   ar_receipt_allocations    which tax invoices it pays (same currency)
-- ar_open_items (view)        every finalised tax invoice with what was
--                             credited, paid and is still outstanding, and
--                             its payment status (UNPAID / PART_PAID / PAID),
--                             kept apart from the document status
-- customer_statement()        a customer's statement per currency: invoices
--                             (debit), credit notes, deposits and receipts
--                             (credit), running balance
-- Customer portal: a customer reads its own finalised documents, lines,
-- PDFs, open items and statement (my_invoices_client_id(), so the portal
-- "Invoices" switch still applies and the admin preview works).
-- accounting_alerts(): daily Control Tower tasks for delivered shipments
-- not invoiced, drafts older than 3 days.
--
-- Run in the Supabase SQL editor after 0260. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.ar_receipts (
  id             uuid primary key default gen_random_uuid(),
  customer_id    uuid not null references public.clients (id) on delete restrict,
  currency       text not null default 'ZAR',
  amount         numeric(14, 2) not null check (amount > 0),
  received_date  date not null default current_date,
  bank_reference text,
  method         text default 'EFT',
  notes          text,
  created_by     uuid references auth.users (id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now()
);
create index if not exists ar_receipts_customer_idx on public.ar_receipts (customer_id, received_date);

create table if not exists public.ar_receipt_allocations (
  id          uuid primary key default gen_random_uuid(),
  receipt_id  uuid not null references public.ar_receipts (id) on delete cascade,
  document_id uuid not null references public.ar_documents (id) on delete restrict,
  amount      numeric(14, 2) not null check (amount > 0),
  created_at  timestamptz not null default now(),
  unique (receipt_id, document_id)
);
create index if not exists ar_receipt_allocations_doc_idx on public.ar_receipt_allocations (document_id);

alter table public.ar_receipts enable row level security;
alter table public.ar_receipt_allocations enable row level security;
drop policy if exists "accounting full access" on public.ar_receipts;
create policy "accounting full access" on public.ar_receipts
  for all to authenticated using (public.can_accounting()) with check (public.can_accounting());
drop policy if exists "accounting reads" on public.ar_receipt_allocations;
create policy "accounting reads" on public.ar_receipt_allocations
  for select to authenticated using (public.can_accounting());

-- ---------- Open items ----------
create or replace view public.ar_open_items with (security_invoker = true) as
select d.id, d.doc_number, d.customer_id, d.job_id, d.currency, d.issue_date, d.due_date,
       d.total, d.deposit_applied,
       coalesce(cn.credited, 0) as credited,
       coalesce(pa.paid, 0) as paid,
       d.total - d.deposit_applied - coalesce(cn.credited, 0) - coalesce(pa.paid, 0) as outstanding,
       case
         when d.total - d.deposit_applied - coalesce(cn.credited, 0) - coalesce(pa.paid, 0) <= 0 then 'PAID'
         when coalesce(pa.paid, 0) + d.deposit_applied > 0 then 'PART_PAID'
         else 'UNPAID'
       end as payment_status
  from public.ar_documents d
  left join (select related_doc_id, sum(total) as credited from public.ar_documents
              where doc_type = 'CREDIT_NOTE' and status <> 'DRAFT' group by related_doc_id) cn
         on cn.related_doc_id = d.id
  left join (select document_id, sum(amount) as paid from public.ar_receipt_allocations group by document_id) pa
         on pa.document_id = d.id
 where d.doc_type = 'TAX_INVOICE' and d.status <> 'DRAFT';
grant select on public.ar_open_items to authenticated;

-- ---------- Record a receipt and allocate it ----------
-- p: {customer_id, currency, amount, received_date, bank_reference, method, notes,
--     allocations: [{document_id, amount}]}
create or replace function public.record_receipt(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  rid uuid;
  a jsonb;
  amt numeric;
  doc public.ar_documents%rowtype;
  open_amt numeric;
  alloc_total numeric := 0;
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can record payments';
  end if;
  insert into public.ar_receipts (customer_id, currency, amount, received_date, bank_reference, method, notes)
  values ((p ->> 'customer_id')::uuid, coalesce(p ->> 'currency', 'ZAR'), round((p ->> 'amount')::numeric, 2),
          coalesce((p ->> 'received_date')::date, current_date), nullif(btrim(p ->> 'bank_reference'), ''),
          coalesce(nullif(p ->> 'method', ''), 'EFT'), nullif(btrim(p ->> 'notes'), ''))
  returning id into rid;
  for a in select * from jsonb_array_elements(coalesce(p -> 'allocations', '[]'::jsonb)) loop
    amt := round(coalesce((a ->> 'amount')::numeric, 0), 2);
    continue when amt <= 0;
    select * into doc from public.ar_documents where id = (a ->> 'document_id')::uuid for update;
    if doc.id is null or doc.doc_type <> 'TAX_INVOICE' or doc.status = 'DRAFT'
       or doc.customer_id <> (p ->> 'customer_id')::uuid then
      raise exception 'Invoice not found for this customer';
    end if;
    if doc.currency <> coalesce(p ->> 'currency', 'ZAR') then
      raise exception 'Invoice % is in %, the payment in %', doc.doc_number, doc.currency, p ->> 'currency';
    end if;
    select outstanding into open_amt from public.ar_open_items where id = doc.id;
    if amt > open_amt then
      raise exception 'Only % % is outstanding on %', doc.currency, open_amt, doc.doc_number;
    end if;
    insert into public.ar_receipt_allocations (receipt_id, document_id, amount) values (rid, doc.id, amt);
    alloc_total := alloc_total + amt;
    insert into public.ar_audit_log (document_id, action, after_json)
    values (doc.id, 'payment', jsonb_build_object('receipt_id', rid, 'amount', amt));
  end loop;
  if alloc_total > round((p ->> 'amount')::numeric, 2) then
    raise exception 'More is allocated (%) than was received (%)', alloc_total, p ->> 'amount';
  end if;
  return rid;
end;
$$;
revoke execute on function public.record_receipt(jsonb) from public, anon;
grant execute on function public.record_receipt(jsonb) to authenticated;

-- Allocate (more of) an existing receipt's unallocated amount.
create or replace function public.allocate_receipt(p_receipt uuid, p_document uuid, p_amount numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  r public.ar_receipts%rowtype;
  doc public.ar_documents%rowtype;
  open_amt numeric;
  used numeric;
  amt numeric := round(p_amount, 2);
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can allocate payments';
  end if;
  select * into r from public.ar_receipts where id = p_receipt for update;
  select * into doc from public.ar_documents where id = p_document for update;
  if r.id is null or doc.id is null or doc.customer_id <> r.customer_id or doc.currency <> r.currency
     or doc.doc_type <> 'TAX_INVOICE' or doc.status = 'DRAFT' then
    raise exception 'That payment and invoice don''t match (customer / currency)';
  end if;
  select coalesce(sum(amount), 0) into used from public.ar_receipt_allocations where receipt_id = r.id;
  select outstanding into open_amt from public.ar_open_items where id = doc.id;
  if amt <= 0 or amt > r.amount - used or amt > open_amt then
    raise exception 'Allocate at most % (unallocated) and % (outstanding)', r.amount - used, open_amt;
  end if;
  insert into public.ar_receipt_allocations (receipt_id, document_id, amount) values (r.id, doc.id, amt)
  on conflict (receipt_id, document_id) do update set amount = public.ar_receipt_allocations.amount + excluded.amount;
  insert into public.ar_audit_log (document_id, action, after_json)
  values (doc.id, 'payment', jsonb_build_object('receipt_id', r.id, 'amount', amt));
end;
$$;
revoke execute on function public.allocate_receipt(uuid, uuid, numeric) from public, anon;
grant execute on function public.allocate_receipt(uuid, uuid, numeric) to authenticated;

-- ---------- Statement ----------
-- Lines for one customer + currency up to p_to: tax invoices (debit), credit
-- notes, deposits received and payments (credit). Opening balance = all
-- before p_from.
create or replace function public.statement_lines(p_customer uuid, p_currency text)
returns table (tx_date date, kind text, reference text, description text, debit numeric, credit numeric, doc_id uuid, due_date date)
language sql stable security definer set search_path = public as $$
  select d.issue_date, 'invoice', d.doc_number, coalesce('Shipment ' || j.reference, 'Tax invoice'), d.total, 0::numeric, d.id, d.due_date
    from public.ar_documents d left join public.jobs j on j.id = d.job_id
   where d.customer_id = p_customer and d.currency = p_currency and d.doc_type = 'TAX_INVOICE' and d.status <> 'DRAFT'
  union all
  select d.issue_date, 'credit_note', d.doc_number, coalesce(d.reason, 'Credit note'), 0, d.total, d.id, null
    from public.ar_documents d
   where d.customer_id = p_customer and d.currency = p_currency and d.doc_type = 'CREDIT_NOTE' and d.status <> 'DRAFT'
  union all
  select cd.received_date, 'deposit', coalesce(cd.bank_reference, 'Deposit'), 'Deposit received', 0, cd.amount, null, null
    from public.customer_deposits cd
   where cd.customer_id = p_customer and cd.currency = p_currency and cd.status <> 'REFUNDED'
  union all
  select r.received_date, 'payment', coalesce(r.bank_reference, 'Payment'), 'Payment received, thank you', 0, r.amount, null, null
    from public.ar_receipts r
   where r.customer_id = p_customer and r.currency = p_currency;
$$;
revoke execute on function public.statement_lines(uuid, text) from public, anon, authenticated;

create or replace function public.customer_statement(p_customer uuid, p_currency text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.can_accounting() or public.my_invoices_client_id() = p_customer) then
    raise exception 'Not allowed';
  end if;
  return jsonb_build_object(
    'lines', coalesce((select jsonb_agg(to_jsonb(s) order by s.tx_date, s.kind)
                         from public.statement_lines(p_customer, p_currency) s), '[]'::jsonb),
    'open_items', coalesce((select jsonb_agg(to_jsonb(o) order by o.issue_date)
                              from public.ar_open_items o
                             where o.customer_id = p_customer and o.currency = p_currency and o.outstanding > 0), '[]'::jsonb),
    'unallocated', coalesce((select sum(r.amount) - coalesce(sum(a.amt), 0) from public.ar_receipts r
                              left join (select receipt_id, sum(amount) as amt from public.ar_receipt_allocations group by receipt_id) a
                                     on a.receipt_id = r.id
                             where r.customer_id = p_customer and r.currency = p_currency), 0)
                 + coalesce((select sum(amount - applied_amount) from public.customer_deposits
                              where customer_id = p_customer and currency = p_currency and status in ('HELD', 'PARTLY_APPLIED')), 0));
end;
$$;
revoke execute on function public.customer_statement(uuid, text) from public, anon;
grant execute on function public.customer_statement(uuid, text) to authenticated;

-- ---------- Customer portal ----------
drop policy if exists "customer reads own documents" on public.ar_documents;
create policy "customer reads own documents" on public.ar_documents
  for select to authenticated
  using (customer_id = public.my_invoices_client_id() and status <> 'DRAFT');
drop policy if exists "customer reads own document lines" on public.ar_document_lines;
create policy "customer reads own document lines" on public.ar_document_lines
  for select to authenticated
  using (exists (select 1 from public.ar_documents d
                  where d.id = document_id and d.customer_id = public.my_invoices_client_id() and d.status <> 'DRAFT'));
drop policy if exists "customer reads own receipt allocations" on public.ar_receipt_allocations;
create policy "customer reads own receipt allocations" on public.ar_receipt_allocations
  for select to authenticated
  using (exists (select 1 from public.ar_documents d
                  where d.id = document_id and d.customer_id = public.my_invoices_client_id()));
drop policy if exists "ar documents customer read" on storage.objects;
create policy "ar documents customer read" on storage.objects
  for select to authenticated
  using (bucket_id = 'ar-documents' and exists (
    select 1 from public.ar_documents d
     where d.pdf_path = storage.objects.name and d.customer_id = public.my_invoices_client_id() and d.status <> 'DRAFT'));

-- The customer's currencies with documents (for the portal statement tabs).
create or replace function public.my_statement_currencies()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct currency order by currency), array[]::text[])
    from public.ar_documents
   where customer_id = public.my_invoices_client_id() and status <> 'DRAFT';
$$;
grant execute on function public.my_statement_currencies() to authenticated;

-- ---------- Control Tower alerts (daily) ----------
create or replace function public.accounting_alerts()
returns integer language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  r record;
begin
  -- Delivered shipments with no finalised tax invoice.
  for r in
    select j.id, j.reference, j.client_id from public.jobs j
     where j.shipment_status = 'Delivered' and j.client_id is not null
       and not exists (select 1 from public.ar_documents d where d.job_id = j.id and d.doc_type = 'TAX_INVOICE'
                          and d.status in ('FINAL', 'PART_CREDITED'))
       and not exists (select 1 from public.ops_tasks t where t.job_id = j.id and t.title like 'Invoice due:%'
                          and t.status <> 'done')
       and coalesce(j.pod_delivered_at, j.created_at) > now() - interval '90 days'
  loop
    insert into public.ops_tasks (kind, title, body, status, priority, job_id, client_id)
    values ('task', 'Invoice due: ' || r.reference, 'The shipment is delivered and has no finalised tax invoice yet. Open its Invoicing tab.',
            'open', 'high', r.id, r.client_id);
    n := n + 1;
  end loop;
  -- Drafts older than 3 days.
  for r in
    select d.id, d.job_id, d.customer_id, j.reference from public.ar_documents d
      left join public.jobs j on j.id = d.job_id
     where d.status = 'DRAFT' and d.created_at < now() - interval '3 days'
       and not exists (select 1 from public.ops_tasks t where t.job_id is not distinct from d.job_id
                          and t.title like 'Draft invoice waiting:%' and t.status <> 'done')
  loop
    insert into public.ops_tasks (kind, title, body, status, priority, job_id, client_id)
    values ('task', 'Draft invoice waiting: ' || coalesce(r.reference, 'no shipment'),
            'A draft customer document is older than 3 days. Finalise or delete it (Accounting > Invoices).',
            'open', 'normal', r.job_id, r.customer_id);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.accounting_alerts() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule('accounting-alerts') where exists (select 1 from cron.job where jobname = 'accounting-alerts');
    perform cron.schedule('accounting-alerts', '0 5 * * *', 'select public.accounting_alerts()');
  end if;
end $$;

notify pgrst, 'reload schema';
