-- =====================================================================
-- 0288 Supplier mail workflows (docs/customer-supplier-mail-design.md, step 3)
-- =====================================================================
-- Emails to agents, transporters, clearing and destination agents, through
-- the same Outbox (draft / automatic) as the customer mails. Recipients:
-- the supplier's email plus every Supplier Portal login of that supplier,
-- worked out here and kept on the Outbox row (to_emails). Suppliers never
-- see the customer's name or PO.
--   Reminder to accept       still not accepted / declined 24 h after the
--                            shipment was created                   Auto
--   Booking details missing  agent accepted 2+ days ago, no MBL / AWB
--                            or ETD yet                             Draft
--   Dates changed            ExPac changes ETD / ETA / delivery date
--                            (repeats, newest replaces a waiting one) Draft
--   Documents needed         agent: HBL / HAWB or packing list missing
--                            2 days before ETD                      Draft
--   POD needed               transporter / destination agent: delivered
--                            24 h ago, no proof of delivery         Auto
--   Invoice update           supplier invoice approved / queried / paid  Auto
--   RFQ reply reminder       agent hasn't replied, reply-by is tomorrow  Auto
-- The "new shipment for you to accept" email (0250) carries on as it is.
-- Reminders only look at the last 14 days, so nothing goes out about old
-- shipments when this is switched on.
--
-- Run in the Supabase SQL editor after 0287. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.mail_workflows drop constraint if exists mail_workflows_audience_check;
alter table public.mail_workflows add constraint mail_workflows_audience_check
  check (audience in ('customer', 'supplier', 'agent', 'transporter', 'clearing_agent', 'destination_agent'));
alter table public.mail_workflows drop constraint if exists mail_workflows_template_check;
alter table public.mail_workflows add constraint mail_workflows_template_check
  check (template in ('shipment', 'quote', 'supplier'));

alter table public.mail_outbox add column if not exists to_emails text[];
alter table public.mail_outbox add column if not exists context jsonb not null default '{}'::jsonb;
create index if not exists mail_outbox_partner_idx on public.mail_outbox (partner_kind, partner_id);

insert into public.mail_workflows (key, label, audience, event_type, statuses, mode, delay_minutes, message, template, sort, repeat) values
  ('supplier.accept_reminder', 'Reminder to accept', 'supplier', 'supplier.accept_pending', '{}', 'auto', 0,
   'ExPac handed you this shipment and it is still waiting for you to accept or decline it. Please respond in the Supplier Portal.', 'supplier', 110, false),
  ('supplier.booking_missing', 'Booking details missing', 'agent', 'supplier.booking_missing', '{}', 'draft', 10,
   'Please send us the booking details for this shipment (MBL / AWB number and ETD) in the Supplier Portal.', 'supplier', 120, false),
  ('supplier.dates_changed', 'Dates changed', 'supplier', 'shipment.dates_changed', '{}', 'draft', 10,
   'ExPac has updated the dates on this shipment.', 'supplier', 130, true),
  ('supplier.docs_needed', 'Documents needed', 'agent', 'supplier.docs_missing', '{}', 'draft', 10,
   'Please upload these documents for this shipment in the Supplier Portal.', 'supplier', 140, false),
  ('supplier.pod_needed', 'Proof of delivery needed', 'supplier', 'supplier.pod_missing', '{}', 'auto', 0,
   'This shipment is marked delivered. Please upload the signed proof of delivery (POD) in the Supplier Portal.', 'supplier', 150, false),
  ('supplier.invoice_status', 'Invoice update', 'supplier', 'supplier.invoice_status', '{}', 'auto', 0,
   'There is an update on your invoice.', 'supplier', 160, true),
  ('supplier.rfq_reminder', 'Rates request reminder', 'agent', 'supplier.rfq_reminder', '{}', 'auto', 0,
   'A reminder that our request for rates is due tomorrow. You can reply with your rates using the button below, no login needed.', 'supplier', 170, false)
on conflict (key) do nothing;

-- The supplier's email + every Supplier Portal login, lower-case, once each.
create or replace function public.supplier_emails(p_kind text, p_id uuid)
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct e), '{}')
    from (
      select lower(btrim(case p_kind
        when 'agent' then (select email from public.agents where id = p_id)
        when 'transporter' then (select email from public.transporters where id = p_id)
        when 'clearing_agent' then (select email from public.clearing_agents where id = p_id)
        when 'destination_agent' then (select email from public.destination_agents where id = p_id)
      end)) as e
      union
      select lower(btrim(p.email)) from public.profiles p
       where p.role = 'partner' and p.partner_kind = p_kind and p.partner_id = p_id
    ) x
   where coalesce(e, '') <> '';
$$;

-- The suppliers on a shipment (quote partners + the customs file's clearing agent).
create or replace function public.job_suppliers(p_job uuid)
returns table (kind text, id uuid) language sql stable security definer set search_path = public as $$
  select x.kind, x.id
    from public.jobs j
    join public.quotes q on q.id = j.quote_id
    cross join lateral (values
      ('agent', q.agent_id),
      ('transporter', q.transporter_id),
      ('clearing_agent', coalesce((select cf.clearing_agent_id from public.customs_files cf where cf.job_id = j.id), q.clearing_agent_id)),
      ('destination_agent', q.destination_agent_id)) as x(kind, id)
   where j.id = p_job and x.id is not null;
$$;

-- ---------- Events ----------
-- Dates ExPac changes (not the supplier, not tracking).
create or replace function public.ev_job_dates_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  ch jsonb := '[]'::jsonb;
begin
  if public.staff_or_null(auth.uid()) is null then
    return null;
  end if;
  if new.etd is distinct from old.etd then
    ch := ch || jsonb_build_object('label', 'ETD', 'from', to_char(old.etd, 'DD/MM/YYYY'), 'to', to_char(new.etd, 'DD/MM/YYYY'));
  end if;
  if new.eta is distinct from old.eta then
    ch := ch || jsonb_build_object('label', 'ETA', 'from', to_char(old.eta, 'DD/MM/YYYY'), 'to', to_char(new.eta, 'DD/MM/YYYY'));
  end if;
  if new.provisional_delivery_date is distinct from old.provisional_delivery_date then
    ch := ch || jsonb_build_object('label', 'Delivery date', 'from', to_char(old.provisional_delivery_date, 'DD/MM/YYYY'),
                                   'to', to_char(new.provisional_delivery_date, 'DD/MM/YYYY'));
  end if;
  if jsonb_array_length(ch) = 0 then
    return null;
  end if;
  perform public.motion_emit('shipment.dates_changed', new.reference || ', dates changed', '/jobs/' || new.id,
                             p_job => new.id, p_client => new.client_id, p_data => jsonb_build_object('changes', ch),
                             p_record_kind => 'job', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_job_dates_changed on public.jobs;
create trigger trg_ev_job_dates_changed after update of etd, eta, provisional_delivery_date on public.jobs
  for each row execute function public.ev_job_dates_changed();

create or replace function public.ev_partner_invoice_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = old.status or new.status not in ('approved', 'queried', 'paid') then
    return null;
  end if;
  perform public.motion_emit('supplier.invoice_status', 'Supplier invoice ' || new.invoice_no || ' ' || new.status,
                             '/accounting/creditors', p_job => new.job_id,
                             p_data => jsonb_build_object('partner_kind', new.partner_kind, 'partner_id', new.partner_id,
                                                          'status', new.status, 'invoice_no', new.invoice_no,
                                                          'query_note', new.query_note, 'invoice_id', new.id),
                             p_record_kind => 'supplier_invoice', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_partner_invoice_status on public.partner_invoices;
create trigger trg_ev_partner_invoice_status after update of status on public.partner_invoices
  for each row execute function public.ev_partner_invoice_status();

-- ---------- Scans (hourly), re-emitted from 0287 + supplier checks ----------
create or replace function private.mail_scan()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Africa/Johannesburg')::date;
  j record;
  s record;
  r record;
  v_missing text[];
begin
  -- Customer: documents needed 3 days before ETD (0287).
  if exists (select 1 from public.mail_workflows where key = 'customer.docs_needed' and mode <> 'off') then
    for j in select id, reference, client_id from public.jobs
              where ops_completed_at is null
                and etd between v_today and v_today + 3
                and public.shipment_status_rank(shipment_status) < public.shipment_status_rank('Departed')
                and not exists (select 1 from public.mail_outbox o
                                 where o.workflow_key = 'customer.docs_needed' and o.job_id = jobs.id)
    loop
      v_missing := array(
        select label from (values ('Commercial Invoice', 'Commercial invoice'), ('Packing List', 'Packing list')) d(doc_type, label)
         where not exists (select 1 from public.shipment_documents x where x.job_id = j.id and x.doc_type = d.doc_type));
      if coalesce(array_length(v_missing, 1), 0) > 0 then
        perform public.motion_emit('shipment.docs_missing', j.reference || ', documents missing: ' || array_to_string(v_missing, ', '),
                                   '/jobs/' || j.id || '?tab=documents', p_job => j.id, p_client => j.client_id,
                                   p_data => jsonb_build_object('missing', to_jsonb(v_missing)),
                                   p_record_kind => 'job', p_record_id => j.id);
      end if;
    end loop;
  end if;

  -- Suppliers: still to accept 24 h after the shipment was created.
  if exists (select 1 from public.mail_workflows where key = 'supplier.accept_reminder' and mode <> 'off') then
    for j in select id, reference, client_id from public.jobs
              where ops_completed_at is null and btrim(coalesce(shipment_status, '')) in ('', 'Created')
                and created_at < now() - interval '24 hours' and created_at > now() - interval '14 days'
    loop
      for s in select * from public.job_suppliers(j.id) loop
        if s.kind <> 'clearing_agent'
           and not exists (select 1 from public.job_partner_assignments a
                            where a.job_id = j.id and a.partner_kind = s.kind and a.partner_id = s.id)
           and not exists (select 1 from public.mail_outbox o
                            where o.workflow_key = 'supplier.accept_reminder' and o.job_id = j.id
                              and o.partner_kind = s.kind and o.partner_id = s.id) then
          perform public.motion_emit('supplier.accept_pending', j.reference || ', waiting for ' || public.supplier_name(s.kind, s.id),
                                     '/jobs/' || j.id || '?tab=partners', p_job => j.id, p_client => j.client_id,
                                     p_data => jsonb_build_object('partner_kind', s.kind, 'partner_id', s.id),
                                     p_record_kind => 'job', p_record_id => j.id);
        end if;
      end loop;
    end loop;
  end if;

  -- Agent: booking details missing 2 days after accepting.
  if exists (select 1 from public.mail_workflows where key = 'supplier.booking_missing' and mode <> 'off') then
    for r in select j.id, j.reference, j.client_id, a.partner_id
               from public.jobs j
               join public.job_partner_assignments a on a.job_id = j.id and a.partner_kind = 'agent' and a.status = 'accepted'
              where j.ops_completed_at is null
                and a.responded_at < now() - interval '2 days' and a.responded_at > now() - interval '14 days'
                and (j.awb_mbl is null or j.etd is null)
                and public.shipment_status_rank(j.shipment_status) < public.shipment_status_rank('Departed')
                and not exists (select 1 from public.mail_outbox o
                                 where o.workflow_key = 'supplier.booking_missing' and o.job_id = j.id and o.partner_id = a.partner_id)
    loop
      perform public.motion_emit('supplier.booking_missing', r.reference || ', booking details missing',
                                 '/jobs/' || r.id, p_job => r.id, p_client => r.client_id,
                                 p_data => jsonb_build_object('partner_kind', 'agent', 'partner_id', r.partner_id),
                                 p_record_kind => 'job', p_record_id => r.id);
    end loop;
  end if;

  -- Agent: HBL / HAWB or packing list missing 2 days before ETD.
  if exists (select 1 from public.mail_workflows where key = 'supplier.docs_needed' and mode <> 'off') then
    for j in select id, reference, client_id, mode from public.jobs
              where ops_completed_at is null and etd between v_today and v_today + 2
                and public.shipment_status_rank(shipment_status) < public.shipment_status_rank('Departed')
                and (mode ilike 'Air%' or mode ilike 'Sea%')
    loop
      for s in select * from public.job_suppliers(j.id) where kind = 'agent' loop
        continue when exists (select 1 from public.mail_outbox o
                               where o.workflow_key = 'supplier.docs_needed' and o.job_id = j.id and o.partner_id = s.id);
        v_missing := array(
          select label from (values (case when j.mode ilike 'Air%' then 'HAWB' else 'HBL' end,
                                     case when j.mode ilike 'Air%' then 'HAWB (house air waybill)' else 'HBL (house bill of lading)' end),
                                    ('Packing List', 'Packing list')) d(doc_type, label)
           where not exists (select 1 from public.shipment_documents x where x.job_id = j.id and x.doc_type = d.doc_type));
        if coalesce(array_length(v_missing, 1), 0) > 0 then
          perform public.motion_emit('supplier.docs_missing', j.reference || ', supplier documents missing',
                                     '/jobs/' || j.id || '?tab=documents', p_job => j.id, p_client => j.client_id,
                                     p_data => jsonb_build_object('partner_kind', 'agent', 'partner_id', s.id, 'missing', to_jsonb(v_missing)),
                                     p_record_kind => 'job', p_record_id => j.id);
        end if;
      end loop;
    end loop;
  end if;

  -- Transporter / destination agent: POD 24 h after delivery.
  if exists (select 1 from public.mail_workflows where key = 'supplier.pod_needed' and mode <> 'off') then
    for j in select jb.id, jb.reference, jb.client_id from public.jobs jb
              where btrim(coalesce(jb.shipment_status, '')) = 'Delivered' and jb.pod_delivered_at is null
                and not exists (select 1 from public.shipment_documents x where x.job_id = jb.id and x.doc_type = 'Proof of Delivery')
                and coalesce((select max(e.created_at) from public.job_events e
                               where e.job_id = jb.id and e.note like 'Shipment Status set to "Delivered"%'), jb.created_at)
                    between now() - interval '14 days' and now() - interval '24 hours'
    loop
      for s in select * from public.job_suppliers(j.id) where kind in ('transporter', 'destination_agent') loop
        continue when exists (select 1 from public.mail_outbox o
                               where o.workflow_key = 'supplier.pod_needed' and o.job_id = j.id and o.partner_id = s.id);
        perform public.motion_emit('supplier.pod_missing', j.reference || ', POD missing', '/jobs/' || j.id || '?tab=documents',
                                   p_job => j.id, p_client => j.client_id,
                                   p_data => jsonb_build_object('partner_kind', s.kind, 'partner_id', s.id),
                                   p_record_kind => 'job', p_record_id => j.id);
      end loop;
    end loop;
  end if;

  -- Agent: RFQ reply due tomorrow, no reply yet.
  if exists (select 1 from public.mail_workflows where key = 'supplier.rfq_reminder' and mode <> 'off') then
    for r in select rr.id, rr.quote_id, rr.partner_id, rr.email, rr.company, rr.token, q.reference
               from public.quote_rfq_recipients rr
               join public.quote_rfqs f on f.id = rr.rfq_id
               join public.quotes q on q.id = rr.quote_id
              where rr.status = 'awaiting' and f.reply_by = v_today + 1
                and not exists (select 1 from public.mail_outbox o
                                 where o.workflow_key = 'supplier.rfq_reminder' and o.context ->> 'rfq_recipient_id' = rr.id::text)
    loop
      perform public.motion_emit('supplier.rfq_reminder', 'Rates request ' || r.reference || ', reminder to ' || coalesce(r.company, r.email),
                                 '/quotes/' || r.quote_id || '/view?tab=rfq', p_quote => r.quote_id,
                                 p_data => jsonb_build_object('partner_kind', 'agent', 'partner_id', r.partner_id,
                                                              'rfq_recipient_id', r.id, 'token', r.token,
                                                              'email', r.email, 'company', r.company),
                                 p_record_kind => 'quote', p_record_id => r.quote_id);
    end loop;
  end if;
exception when others then
  raise warning 'mail_scan failed: %', sqlerrm;
end;
$$;
revoke execute on function private.mail_scan() from public, anon, authenticated;

-- ---------- Matching, re-emitted from 0287 + supplier mails ----------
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

notify pgrst, 'reload schema';
