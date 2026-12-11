-- Tax invoice numbers follow the shipment number (0319).
--
-- A tax invoice raised on a shipment takes the shipment reference's digits:
-- SEA160984 -> INV-160984 (prefix from document_sequences, 'INV-' by default).
-- A second invoice on the same shipment gets INV-160984-2, then -3, and so on.
-- A tax invoice with no shipment, or a shipment reference with no digits,
-- keeps the running sequence as before. Deposit requests and credit notes are
-- unchanged.
--
-- finalise_ar_document() is re-emitted from 0260 with only the numbering step
-- changed (now in ar_next_doc_number()).

create or replace function public.ar_next_doc_number(p_doc_type text, p_job_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  seq public.document_sequences%rowtype;
  digits text;
  base text;
  num text;
  n integer := 1;
begin
  -- Lock the sequence row either way, so two finalises can't race to one number.
  select * into seq from public.document_sequences where doc_type = p_doc_type for update;
  if seq.doc_type is null then
    raise exception 'No numbering set up for %', p_doc_type;
  end if;

  if p_doc_type = 'TAX_INVOICE' and p_job_id is not null then
    select regexp_replace(coalesce(j.reference, ''), '\D', '', 'g') into digits
      from public.jobs j where j.id = p_job_id;
    if coalesce(digits, '') <> '' then
      base := seq.prefix || digits;
      num := base;
      while exists (select 1 from public.ar_documents where doc_number = num) loop
        n := n + 1;
        num := base || '-' || n;
      end loop;
      return num;
    end if;
  end if;

  -- Gap-free running number: take it, move the sequence on.
  num := seq.prefix || lpad(seq.next_number::text, seq.padding, '0');
  update public.document_sequences set next_number = next_number + 1 where doc_type = p_doc_type;
  return num;
end;
$$;
revoke execute on function public.ar_next_doc_number(text, uuid) from public, anon, authenticated;

-- Re-emitted from 0260; only the numbering step changed.
create or replace function public.finalise_ar_document(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  d public.ar_documents%rowtype;
  inv public.ar_documents%rowtype;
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

  -- Shipment-based for tax invoices on a shipment, else the running sequence.
  num := public.ar_next_doc_number(d.doc_type, d.job_id);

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
