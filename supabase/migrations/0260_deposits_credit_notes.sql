-- =====================================================================
-- 0260 Accounting module, Phase C: deposits and credit notes
-- =====================================================================
-- Deposits
--   * A deposit request is a pro forma (ar_documents DEPOSIT_REQUEST): it
--     carries no VAT (VAT is charged on the final tax invoice only, as
--     decided 30 Nov 2026) and never goes to Sage.
--   * customer_deposits: money received and held on account (HELD), with
--     the amount used so far (PARTLY_APPLIED / APPLIED).
--   * On a draft tax invoice, set_draft_deposits() picks the held deposits
--     to use (same currency only); finalise_ar_document() then applies them
--     (deposit_applications), reduces their balance, marks the deposit
--     request APPLIED and the invoice shows "Less: deposit received".
-- Credit notes
--   * A credit note is linked to its tax invoice (related_doc_id), always
--     in the invoice's currency and rate, with a reason.
--   * Finalising it checks it doesn't exceed the invoice's uncredited
--     balance and sets the invoice to PART_CREDITED or CREDITED.
--
-- Run in the Supabase SQL editor after 0259. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.customer_deposits (
  id                 uuid primary key default gen_random_uuid(),
  customer_id        uuid not null references public.clients (id) on delete restrict,
  job_id             uuid references public.jobs (id) on delete set null,
  deposit_request_id uuid references public.ar_documents (id) on delete set null,
  currency           text not null default 'ZAR',
  amount             numeric(14, 2) not null check (amount > 0),
  received_date      date not null default current_date,
  bank_reference     text,
  notes              text,
  applied_amount     numeric(14, 2) not null default 0,
  status             text not null default 'HELD'
                       check (status in ('HELD', 'PARTLY_APPLIED', 'APPLIED', 'REFUNDED')),
  created_by         uuid references auth.users (id) on delete set null default auth.uid(),
  created_at         timestamptz not null default now()
);
create index if not exists customer_deposits_job_idx on public.customer_deposits (job_id);
create index if not exists customer_deposits_customer_idx on public.customer_deposits (customer_id);

create table if not exists public.deposit_applications (
  id             uuid primary key default gen_random_uuid(),
  deposit_id     uuid not null references public.customer_deposits (id) on delete restrict,
  tax_invoice_id uuid not null references public.ar_documents (id) on delete cascade,
  amount         numeric(14, 2) not null check (amount > 0),
  -- false while the invoice is a draft; true once it is finalised
  applied        boolean not null default false,
  applied_at     timestamptz,
  applied_by     uuid references auth.users (id) on delete set null,
  unique (deposit_id, tax_invoice_id)
);

alter table public.customer_deposits enable row level security;
alter table public.deposit_applications enable row level security;
drop policy if exists "accounting full access" on public.customer_deposits;
create policy "accounting full access" on public.customer_deposits
  for all to authenticated using (public.can_accounting()) with check (public.can_accounting());
drop policy if exists "accounting reads" on public.deposit_applications;
create policy "accounting reads" on public.deposit_applications
  for select to authenticated using (public.can_accounting());

-- A deposit that has been used keeps its amount and can't be deleted.
create or replace function public.customer_deposits_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.applied_amount > 0 or exists (select 1 from public.deposit_applications where deposit_id = old.id) then
      raise exception 'This deposit is used on an invoice and cannot be deleted';
    end if;
    return old;
  end if;
  if coalesce(current_setting('expac.ar_system', true), '') <> 'on' then
    new.applied_amount := coalesce(old.applied_amount, 0);
    new.status := case when tg_op = 'INSERT' then 'HELD' else old.status end;
    if tg_op = 'UPDATE' and old.applied_amount > 0
       and (new.amount < old.applied_amount or new.currency <> old.currency) then
      raise exception 'This deposit is already used: its amount can''t go below what was applied, and its currency can''t change';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_customer_deposits_guard on public.customer_deposits;
create trigger trg_customer_deposits_guard before insert or update or delete on public.customer_deposits
  for each row execute function public.customer_deposits_guard();

-- Pick the deposits a DRAFT tax invoice uses: [{deposit_id, amount}].
create or replace function public.set_draft_deposits(p_doc uuid, p_apps jsonb)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  d public.ar_documents%rowtype;
  a jsonb;
  dep public.customer_deposits%rowtype;
  amt numeric;
  other numeric;
  total_applied numeric := 0;
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can do this';
  end if;
  select * into d from public.ar_documents where id = p_doc for update;
  if d.id is null or d.status <> 'DRAFT' or d.doc_type <> 'TAX_INVOICE' then
    raise exception 'Deposits can only be applied to a draft tax invoice';
  end if;
  delete from public.deposit_applications where tax_invoice_id = p_doc and not applied;
  for a in select * from jsonb_array_elements(coalesce(p_apps, '[]'::jsonb)) loop
    amt := round(coalesce((a ->> 'amount')::numeric, 0), 2);
    continue when amt <= 0;
    select * into dep from public.customer_deposits where id = (a ->> 'deposit_id')::uuid;
    if dep.id is null or dep.customer_id <> d.customer_id then
      raise exception 'Deposit not found for this customer';
    end if;
    if dep.currency <> d.currency then
      raise exception 'A % deposit can''t be applied to a % invoice', dep.currency, d.currency;
    end if;
    -- held on other drafts too
    select coalesce(sum(amount), 0) into other from public.deposit_applications
     where deposit_id = dep.id and not applied and tax_invoice_id <> p_doc;
    if amt > dep.amount - dep.applied_amount - other then
      raise exception 'Only % % of this deposit is still available', dep.currency, dep.amount - dep.applied_amount - other;
    end if;
    insert into public.deposit_applications (deposit_id, tax_invoice_id, amount) values (dep.id, p_doc, amt);
    total_applied := total_applied + amt;
  end loop;
  update public.ar_documents set deposit_applied = total_applied where id = p_doc;
  return total_applied;
end;
$$;
revoke execute on function public.set_draft_deposits(uuid, jsonb) from public, anon;
grant execute on function public.set_draft_deposits(uuid, jsonb) to authenticated;

-- Invoice total still open to credit.
create or replace function public.ar_uncredited(p_invoice uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select i.total - coalesce((select sum(c.total) from public.ar_documents c
                              where c.related_doc_id = i.id and c.doc_type = 'CREDIT_NOTE'
                                and c.status <> 'DRAFT'), 0)
    from public.ar_documents i where i.id = p_invoice;
$$;
grant execute on function public.ar_uncredited(uuid) to authenticated;

-- Re-emitted from 0259 with deposits (tax invoice) and credit notes.
create or replace function public.finalise_ar_document(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  d public.ar_documents%rowtype;
  inv public.ar_documents%rowtype;
  seq public.document_sequences%rowtype;
  n_lines integer;
  terms integer;
  num text;
  open_amt numeric;
  app record;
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
  perform public.ar_recalc(p_id);
  select * into d from public.ar_documents where id = p_id;

  if d.doc_type = 'CREDIT_NOTE' then
    if d.related_doc_id is null or coalesce(btrim(d.reason), '') = '' then
      raise exception 'A credit note needs its tax invoice and a reason';
    end if;
    select * into inv from public.ar_documents where id = d.related_doc_id for update;
    if inv.id is null or inv.doc_type <> 'TAX_INVOICE' or inv.status not in ('FINAL', 'PART_CREDITED') then
      raise exception 'The credited invoice must be a finalised tax invoice that is not fully credited';
    end if;
    if d.currency <> inv.currency or d.exchange_rate <> inv.exchange_rate then
      raise exception 'A credit note uses its invoice''s currency (%) and rate (%)', inv.currency, inv.exchange_rate;
    end if;
    open_amt := public.ar_uncredited(inv.id);
    if d.total > open_amt then
      raise exception 'The credit note (% %) is more than the invoice''s uncredited balance (% %)',
        d.currency, d.total, inv.currency, open_amt;
    end if;
  end if;

  if d.doc_type = 'TAX_INVOICE' and d.deposit_applied > d.total then
    raise exception 'The deposits applied (% %) are more than the invoice total', d.currency, d.deposit_applied;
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

  perform set_config('expac.ar_system', 'on', true);
  perform set_config('expac.ar_action', 'finalise', true);
  update public.ar_documents
     set doc_number = num,
         status = 'FINAL',
         rate_date = coalesce(rate_date, issue_date),
         due_date = case when doc_type = 'CREDIT_NOTE' then due_date
                         else coalesce(due_date, issue_date + coalesce(terms, 30)) end,
         total_zar = round(total * exchange_rate, 2),
         balance_due = case when doc_type = 'CREDIT_NOTE' then total else total - deposit_applied end,
         finalised_at = now(),
         finalised_by = auth.uid()
   where id = p_id;

  -- Tax invoice: use its deposits.
  if d.doc_type = 'TAX_INVOICE' then
    for app in select * from public.deposit_applications where tax_invoice_id = p_id and not applied loop
      update public.customer_deposits
         set applied_amount = applied_amount + app.amount,
             status = case when applied_amount + app.amount >= amount then 'APPLIED' else 'PARTLY_APPLIED' end
       where id = app.deposit_id;
      update public.deposit_applications
         set applied = true, applied_at = now(), applied_by = auth.uid()
       where id = app.id;
      perform set_config('expac.ar_action', 'deposit_applied', true);
      update public.ar_documents r
         set status = 'APPLIED'
        from public.customer_deposits cd
       where cd.id = app.deposit_id and r.id = cd.deposit_request_id and r.status = 'FINAL';
    end loop;
  end if;

  -- Credit note: the invoice becomes part / fully credited.
  if d.doc_type = 'CREDIT_NOTE' then
    perform set_config('expac.ar_action', 'credited', true);
    update public.ar_documents
       set status = case when public.ar_uncredited(id) <= 0 then 'CREDITED' else 'PART_CREDITED' end
     where id = d.related_doc_id;
  end if;

  perform set_config('expac.ar_action', '', true);
  perform set_config('expac.ar_system', 'off', true);
  return num;
end;
$$;
revoke execute on function public.finalise_ar_document(uuid) from public, anon;
grant execute on function public.finalise_ar_document(uuid) to authenticated;

notify pgrst, 'reload schema';
