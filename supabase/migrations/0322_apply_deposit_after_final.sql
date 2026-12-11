-- 0322 · Apply a held deposit to a finalised tax invoice
--
-- A deposit could only be used while the tax invoice was a draft (deposit
-- applications, 0260). Once the invoice was finalised without it, the money
-- stayed "received, not yet allocated": the statement's balance netted it,
-- but the invoice still showed nothing paid, full outstanding and full
-- ageing.
--
-- allocate_deposit() applies (part of) a held deposit to a finalised tax
-- invoice of the same customer and currency, like allocate_receipt() does
-- for a payment: the invoice document is not changed (it stays as issued);
-- the application counts as paid on the invoice in ar_open_items, and the
-- deposit's applied amount / status move on (so it is no longer unallocated
-- on the statement).

alter table public.deposit_applications
  add column if not exists after_final boolean not null default false;

-- Re-emitted from 0261: paid now includes deposits applied after finalise.
create or replace view public.ar_open_items with (security_invoker = true) as
select d.id, d.doc_number, d.customer_id, d.job_id, d.currency, d.issue_date, d.due_date,
       d.total, d.deposit_applied,
       coalesce(cn.credited, 0) as credited,
       coalesce(pa.paid, 0) + coalesce(dl.applied, 0) as paid,
       d.total - d.deposit_applied - coalesce(cn.credited, 0) - coalesce(pa.paid, 0) - coalesce(dl.applied, 0) as outstanding,
       case
         when d.total - d.deposit_applied - coalesce(cn.credited, 0) - coalesce(pa.paid, 0) - coalesce(dl.applied, 0) <= 0 then 'PAID'
         when coalesce(pa.paid, 0) + coalesce(dl.applied, 0) + d.deposit_applied > 0 then 'PART_PAID'
         else 'UNPAID'
       end as payment_status
  from public.ar_documents d
  left join (select related_doc_id, sum(total) as credited from public.ar_documents
              where doc_type = 'CREDIT_NOTE' and status <> 'DRAFT' group by related_doc_id) cn
         on cn.related_doc_id = d.id
  left join (select document_id, sum(amount) as paid from public.ar_receipt_allocations group by document_id) pa
         on pa.document_id = d.id
  left join (select tax_invoice_id, sum(amount) as applied from public.deposit_applications
              where applied and after_final group by tax_invoice_id) dl
         on dl.tax_invoice_id = d.id
 where d.doc_type = 'TAX_INVOICE' and d.status <> 'DRAFT';
grant select on public.ar_open_items to authenticated;

-- The customer (and an Admin previewing them) reads the deposit applications
-- on its own finalised invoices, so the portal's open items count them.
drop policy if exists "customer reads own deposit applications" on public.deposit_applications;
create policy "customer reads own deposit applications" on public.deposit_applications
  for select to authenticated
  using (exists (select 1 from public.ar_documents d
                  where d.id = tax_invoice_id and d.customer_id = public.my_invoices_client_id() and d.status <> 'DRAFT'));

create or replace function public.allocate_deposit(p_deposit uuid, p_document uuid, p_amount numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  dep public.customer_deposits%rowtype;
  doc public.ar_documents%rowtype;
  open_amt numeric;
  amt numeric := round(p_amount, 2);
begin
  if not public.can_accounting() then
    raise exception 'Only an Accounting login can apply deposits';
  end if;
  select * into dep from public.customer_deposits where id = p_deposit for update;
  select * into doc from public.ar_documents where id = p_document for update;
  if dep.id is null or doc.id is null or doc.customer_id <> dep.customer_id or doc.currency <> dep.currency
     or doc.doc_type <> 'TAX_INVOICE' or doc.status = 'DRAFT' then
    raise exception 'That deposit and invoice don''t match (customer / currency / finalised tax invoice)';
  end if;
  if dep.status = 'REFUNDED' then
    raise exception 'That deposit was refunded';
  end if;
  if exists (select 1 from public.deposit_applications
              where deposit_id = dep.id and tax_invoice_id = doc.id and not after_final) then
    raise exception 'This deposit was already applied when the invoice was finalised';
  end if;
  select outstanding into open_amt from public.ar_open_items where id = doc.id;
  if amt <= 0 or amt > dep.amount - dep.applied_amount or amt > open_amt then
    raise exception 'Apply at most % (left on the deposit) and % (outstanding)', dep.amount - dep.applied_amount, open_amt;
  end if;

  -- System writes (the deposits guard keeps applied_amount / status otherwise).
  perform set_config('expac.ar_system', 'on', true);
  insert into public.deposit_applications (deposit_id, tax_invoice_id, amount, applied, applied_at, applied_by, after_final)
  values (dep.id, doc.id, amt, true, now(), auth.uid(), true)
  on conflict (deposit_id, tax_invoice_id)
  do update set amount = public.deposit_applications.amount + excluded.amount, applied_at = now(), applied_by = auth.uid();

  update public.customer_deposits
     set applied_amount = applied_amount + amt,
         status = case when applied_amount + amt >= amount then 'APPLIED' else 'PARTLY_APPLIED' end
   where id = dep.id;

  -- Fully used: its deposit request (pro forma) is done, as at finalise.
  if dep.applied_amount + amt >= dep.amount and dep.deposit_request_id is not null then
    perform set_config('expac.ar_action', 'deposit_applied', true);
    update public.ar_documents set status = 'APPLIED' where id = dep.deposit_request_id and status = 'FINAL';
    perform set_config('expac.ar_action', '', true);
  end if;
  perform set_config('expac.ar_system', 'off', true);

  insert into public.ar_audit_log (document_id, action, after_json)
  values (doc.id, 'deposit_allocated', jsonb_build_object('deposit_id', dep.id, 'amount', amt));
end;
$$;
revoke execute on function public.allocate_deposit(uuid, uuid, numeric) from public, anon;
grant execute on function public.allocate_deposit(uuid, uuid, numeric) to authenticated;

notify pgrst, 'reload schema';
