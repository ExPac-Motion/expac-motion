-- =====================================================================
-- 0289 Accounts mails and the website acknowledgement (part 2 step 4)
-- =====================================================================
-- Customer workflows (defaults agreed 02/12/2026):
--   Invoice issued        a tax invoice is finalised; the stored PDF is
--                         attached (Draft; invoices are always checked,
--                         the PDF is made in the browser)
--   Payment overdue       an invoice still unpaid / part paid 7 days after
--                         its due date (Draft)
--   Quote expiring        a sent quotation expires in 3 days, PDF attached
--                         (Draft)
--   Enquiry received      a website form / quote request comes in: a thank
--                         you to the sender (Auto, straight away)
-- Accounts mails go to the customer's billing / main email plus contacts
-- ticked "Accounts". mail_outbox.doc_id / lead_id link the invoice / lead.
-- private.mail_scan_accounts() runs hourly for overdue and expiring.
--
-- Run in the Supabase SQL editor after 0288. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.mail_workflows drop constraint if exists mail_workflows_template_check;
alter table public.mail_workflows add constraint mail_workflows_template_check
  check (template in ('shipment', 'quote', 'supplier', 'invoice', 'ack'));

alter table public.mail_outbox add column if not exists doc_id uuid references public.ar_documents (id) on delete cascade;
alter table public.mail_outbox add column if not exists lead_id uuid references public.leads (id) on delete cascade;
create index if not exists mail_outbox_doc_idx on public.mail_outbox (doc_id);

insert into public.mail_workflows (key, label, audience, event_type, statuses, mode, delay_minutes, message, template, sort, repeat) values
  ('customer.invoice_issued', 'Invoice issued', 'customer', 'invoice.issued', '{}', 'draft', 10,
   'Please find your tax invoice attached.', 'invoice', 50, false),
  ('customer.payment_overdue', 'Payment overdue', 'customer', 'invoice.overdue', '{}', 'draft', 10,
   'A friendly reminder that this invoice is now overdue. If you have already paid, thank you, and please ignore this email.', 'invoice', 55, false),
  ('customer.quote_expiring', 'Quotation expiring', 'customer', 'quote.expiring', '{}', 'draft', 10,
   'A reminder that your quotation expires in 3 days. Accept it in the portal or reply to this email to secure these rates.', 'quote', 45, false),
  ('customer.enquiry_ack', 'Enquiry received', 'customer', 'lead.created', '{}', 'auto', 0,
   'Thank you for your enquiry. We have received it and a member of our team will be in touch shortly.', 'ack', 1, false)
on conflict (key) do nothing;

-- ---------- Events ----------
create or replace function public.ev_invoice_issued()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.doc_type <> 'TAX_INVOICE' or new.status <> 'FINAL' or old.status <> 'DRAFT' then
    return null;
  end if;
  perform public.motion_emit('invoice.issued', 'Tax invoice ' || coalesce(new.doc_number, '') || ' issued',
                             '/accounting/invoices/' || new.id, p_job => new.job_id, p_client => new.customer_id,
                             p_data => jsonb_build_object('doc_id', new.id),
                             p_record_kind => 'ar_document', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_invoice_issued on public.ar_documents;
create trigger trg_ev_invoice_issued after update of status on public.ar_documents
  for each row execute function public.ev_invoice_issued();

create or replace function private.mail_scan_accounts()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Africa/Johannesburg')::date;
  r record;
begin
  if exists (select 1 from public.mail_workflows where key = 'customer.payment_overdue' and mode <> 'off') then
    for r in select o.id, o.doc_number, o.job_id, o.customer_id from public.ar_open_items o
              where o.payment_status in ('UNPAID', 'PART_PAID') and o.due_date = v_today - 7
                and not exists (select 1 from public.mail_outbox m
                                 where m.workflow_key = 'customer.payment_overdue' and m.doc_id = o.id)
    loop
      perform public.motion_emit('invoice.overdue', 'Invoice ' || coalesce(r.doc_number, '') || ' overdue',
                                 '/accounting/invoices/' || r.id, p_job => r.job_id, p_client => r.customer_id,
                                 p_data => jsonb_build_object('doc_id', r.id),
                                 p_record_kind => 'ar_document', p_record_id => r.id);
    end loop;
  end if;
  if exists (select 1 from public.mail_workflows where key = 'customer.quote_expiring' and mode <> 'off') then
    for r in select q.id, q.reference, q.client_id from public.quotes q
              where q.status = 'sent' and q.valid_until = v_today + 3
                and not exists (select 1 from public.mail_outbox m
                                 where m.workflow_key = 'customer.quote_expiring' and m.quote_id = q.id)
    loop
      perform public.motion_emit('quote.expiring', 'Quotation ' || r.reference || ' expires in 3 days',
                                 '/quotes/' || r.id || '/view', p_client => r.client_id, p_quote => r.id,
                                 p_record_kind => 'quote', p_record_id => r.id);
    end loop;
  end if;
exception when others then
  raise warning 'mail_scan_accounts failed: %', sqlerrm;
end;
$$;
revoke execute on function private.mail_scan_accounts() from public, anon, authenticated;

-- ---------- Matching, re-emitted from 0288 + invoices / acknowledgement ----------
create or replace function public.mail_match()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  w public.mail_workflows%rowtype;
  v_job public.jobs%rowtype;
  v_quote uuid := case when new.record_kind = 'quote' then new.record_id end;
  v_client uuid := new.client_id;
  v_ref text;
  v_pending uuid;
  v_remarks text;
  t record;
  v_to text[];
  v_ctx jsonb;
  v_doc uuid;
  v_lead record;
begin
  if new.type not in (select distinct event_type from public.mail_workflows where mode <> 'off') then
    return null;
  end if;
  if new.job_id is not null then
    select * into v_job from public.jobs where id = new.job_id;
    v_client := coalesce(v_client, v_job.client_id);
  end if;
  for w in select * from public.mail_workflows
            where mode <> 'off' and event_type = new.type
              and (cardinality(statuses) = 0 or btrim(coalesce(new.data ->> 'to', '')) = any (statuses))
            order by sort
  loop
    if cardinality(w.modes) > 0 and new.job_id is not null
       and not exists (select 1 from unnest(w.modes) m where coalesce(v_job.mode, '') ilike m || '%') then
      continue;
    end if;

    -- ----- Invoices and the website acknowledgement (0289) -----
    if w.template = 'invoice' then
      v_doc := nullif(new.data ->> 'doc_id', '')::uuid;
      continue when v_doc is null;
      continue when exists (select 1 from public.mail_outbox
                             where workflow_key = w.key and doc_id = v_doc and status in ('waiting', 'scheduled', 'sent'));
      -- Always checked first: the invoice PDF is made in the browser.
      insert into public.mail_outbox (workflow_key, event_id, job_id, client_id, doc_id, status, send_at, remarks)
      values (w.key, new.id, new.job_id, v_client, v_doc, 'waiting', now(), w.message);
      perform public.motion_emit('outbox.waiting', 'Email to approve: ' || w.label || coalesce(' (' || v_job.reference || ')', ''),
                                 '/ops?tab=outbox', p_job => new.job_id, p_client => v_client,
                                 p_record_kind => 'outbox', p_record_id => null);
      continue;
    end if;
    if w.template = 'ack' then
      continue when new.record_kind <> 'lead' or new.record_id is null;
      select l.email, l.company, l.contact, l.source into v_lead from public.leads l where l.id = new.record_id;
      continue when not found or coalesce(btrim(v_lead.email), '') = '' or coalesce(v_lead.source, '') not ilike 'web%';
      continue when exists (select 1 from public.mail_outbox where workflow_key = w.key and lead_id = new.record_id);
      insert into public.mail_outbox (workflow_key, event_id, lead_id, status, send_at, remarks, to_emails, context)
      values (w.key, new.id, new.record_id,
              case when w.mode = 'auto' then 'scheduled' else 'waiting' end,
              now() + make_interval(mins => w.delay_minutes), w.message,
              array[lower(btrim(v_lead.email))],
              jsonb_build_object('company', v_lead.company, 'contact', v_lead.contact));
      continue;
    end if;

    -- ----- Suppliers -----
    if w.template = 'supplier' then
      for t in
        select (new.data ->> 'partner_kind') as kind, (new.data ->> 'partner_id')::uuid as id
         where new.data ? 'partner_kind'
        union all
        select s.kind, s.id from public.job_suppliers(new.job_id) s
         where not (new.data ? 'partner_kind') and new.job_id is not null
      loop
        continue when w.audience <> 'supplier' and w.audience <> t.kind;
        v_to := case when new.data ? 'email' and coalesce(new.data ->> 'email', '') <> ''
                     then array[lower(btrim(new.data ->> 'email'))] || public.supplier_emails(t.kind, t.id)
                     else public.supplier_emails(t.kind, t.id) end;
        v_to := array(select distinct x from unnest(v_to) x where coalesce(x, '') <> '');
        continue when coalesce(array_length(v_to, 1), 0) = 0;

        v_remarks := w.message;
        if new.data ? 'missing' then
          v_remarks := v_remarks || E'\n\nStill needed: '
            || (select string_agg(x, ', ') from jsonb_array_elements_text(new.data -> 'missing') x) || '.';
        end if;
        if new.data ? 'changes' then
          v_remarks := v_remarks || E'\n\n'
            || (select string_agg((c ->> 'label') || ': ' || coalesce(c ->> 'from', 'not set') || ' to ' || coalesce(c ->> 'to', 'not set'), E'\n')
                  from jsonb_array_elements(new.data -> 'changes') c);
        end if;
        if new.type = 'supplier.invoice_status' then
          v_remarks := 'Your invoice ' || coalesce(new.data ->> 'invoice_no', '') || ' has been '
            || case new.data ->> 'status' when 'approved' then 'approved for payment.'
                                          when 'paid' then 'paid. Thank you.'
                                          else 'queried. Please reply in the Supplier Portal (Invoices).' end
            || case when new.data ->> 'status' = 'queried' and coalesce(new.data ->> 'query_note', '') <> ''
                    then E'\n\nQuery: ' || (new.data ->> 'query_note') else '' end;
        end if;
        v_ctx := jsonb_build_object('company', coalesce(new.data ->> 'company', public.supplier_name(t.kind, t.id)))
                 || case when new.data ? 'token' then jsonb_build_object('token', new.data ->> 'token',
                                                                         'rfq_recipient_id', new.data ->> 'rfq_recipient_id')
                         else '{}'::jsonb end;

        if w.repeat then
          select id into v_pending from public.mail_outbox
           where workflow_key = w.key and status in ('waiting', 'scheduled')
             and job_id is not distinct from new.job_id and partner_kind = t.kind and partner_id is not distinct from t.id
           limit 1;
          if v_pending is not null then
            update public.mail_outbox
               set event_id = new.id, updated_at = now(), remarks = v_remarks, to_emails = v_to,
                   send_at = case when status = 'scheduled' then now() + make_interval(mins => w.delay_minutes) else send_at end
             where id = v_pending;
            continue;
          end if;
        elsif exists (select 1 from public.mail_outbox
                       where workflow_key = w.key and status in ('waiting', 'scheduled', 'sent')
                         and job_id is not distinct from new.job_id and quote_id is not distinct from v_quote
                         and partner_kind = t.kind and partner_id is not distinct from t.id
                         and (not (v_ctx ? 'rfq_recipient_id') or context ->> 'rfq_recipient_id' = v_ctx ->> 'rfq_recipient_id')) then
          continue;
        end if;

        insert into public.mail_outbox (workflow_key, event_id, job_id, quote_id, client_id, partner_kind, partner_id,
                                        status, send_at, remarks, to_emails, context)
        values (w.key, new.id, new.job_id, v_quote, v_client, t.kind, t.id,
                case when w.mode = 'auto' then 'scheduled' else 'waiting' end,
                now() + make_interval(mins => w.delay_minutes), v_remarks, v_to, v_ctx);
        if w.mode = 'draft' then
          perform public.motion_emit('outbox.waiting',
                                     'Email to approve: ' || w.label || ' to ' || (v_ctx ->> 'company')
                                     || coalesce(' (' || v_job.reference || ')', ''),
                                     '/ops?tab=outbox', p_job => new.job_id, p_client => v_client, p_quote => v_quote,
                                     p_record_kind => 'outbox', p_record_id => null);
        end if;
      end loop;
      continue;
    end if;

    -- ----- Customers (as 0287) -----
    if w.audience = 'customer' and v_client is not null
       and exists (select 1 from public.clients c where c.id = v_client and not c.mail_updates) then
      continue;
    end if;
    if w.template = 'quote' and v_quote is null then
      continue;
    end if;
    if w.template = 'shipment' and new.job_id is null then
      continue;
    end if;

    v_remarks := w.message;
    if new.data ? 'missing' then
      v_remarks := v_remarks || E'\n\nStill needed: '
        || (select string_agg(x, ', ') from jsonb_array_elements_text(new.data -> 'missing') x) || '.';
    end if;

    if w.repeat then
      select id into v_pending from public.mail_outbox
       where workflow_key = w.key and status in ('waiting', 'scheduled')
         and (case when w.template = 'quote' then quote_id = v_quote else job_id = new.job_id end)
       limit 1;
      if v_pending is not null then
        update public.mail_outbox
           set event_id = new.id, updated_at = now(), remarks = v_remarks,
               send_at = case when status = 'scheduled' then now() + make_interval(mins => w.delay_minutes) else send_at end
         where id = v_pending;
        continue;
      end if;
    elsif exists (select 1 from public.mail_outbox
                   where workflow_key = w.key and status in ('waiting', 'scheduled', 'sent')
                     and (case when w.template = 'quote' then quote_id = v_quote else job_id = new.job_id end)) then
      continue;
    end if;

    v_ref := case when w.template = 'quote' then (select reference from public.quotes where id = v_quote) else v_job.reference end;
    insert into public.mail_outbox (workflow_key, event_id, job_id, quote_id, client_id, status, send_at, remarks)
    values (w.key, new.id, new.job_id, v_quote, v_client,
            case when w.mode = 'auto' and w.template <> 'quote' then 'scheduled' else 'waiting' end,
            now() + make_interval(mins => w.delay_minutes), v_remarks);

    if w.mode = 'draft' or w.template = 'quote' then
      perform public.motion_emit('outbox.waiting', 'Email to approve: ' || w.label || ' (' || coalesce(v_ref, '') || ')',
                                 '/ops?tab=outbox', p_job => new.job_id, p_client => v_client, p_quote => v_quote,
                                 p_record_kind => 'outbox', p_record_id => null);
    end if;
  end loop;
  return null;
exception when others then
  raise warning 'mail_match failed for %: %', new.type, sqlerrm;
  return null;
end;
$$;

commit;

do $$
begin
  perform 1 from pg_extension where extname = 'pg_cron';
  if not found then
    raise notice 'pg_cron not enabled, no overdue / expiry reminders';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'mail-scan-accounts';
  perform cron.schedule('mail-scan-accounts', '17 * * * *', 'select private.mail_scan_accounts()');
end $$;

notify pgrst, 'reload schema';
