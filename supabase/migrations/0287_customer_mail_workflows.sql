-- =====================================================================
-- 0287 Customer mail workflows, contact ticks, automatic sending (part 2 step 2)
-- =====================================================================
-- New customer workflows (defaults agreed 02/12/2026):
--   Booking confirmed      Booked / Vessel Booked / Flight Booked   Draft
--   Collected              Collected                                Off
--   Received at origin     Received (Origin CFS / warehouse)        Off
--   Customs released       Released                                 Draft
--   Out for delivery       On-Delivery                              Off
--   ETA changed            ETA moves 1+ day after departure         Draft
--   Documents needed       Commercial invoice / packing list still
--                          missing 3 days before ETD                Draft
-- mail_workflows.repeat: the workflow can run again on the same shipment /
-- quotation (ETA changed, Quotation updated); one waiting mail at a time,
-- a newer trigger refreshes it. Others run once per shipment.
-- clients.mail_updates: switch shipment-update mails off for a customer.
-- client_contacts.gets_updates / gets_accounts: contacts copied on shipment
-- updates / accounts mails (the customer's main email always gets them).
-- Automatic sending: every minute pg_cron calls /api/outbox-send, which
-- renders due "scheduled" mails with the Shipment Comms template and sends
-- them in the shipment owner's name, like a manual Comms mail.
--
-- Run in the Supabase SQL editor after 0286. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.mail_workflows add column if not exists repeat boolean not null default false;
alter table public.clients add column if not exists mail_updates boolean not null default true;
alter table public.client_contacts add column if not exists gets_updates boolean not null default false;
alter table public.client_contacts add column if not exists gets_accounts boolean not null default false;

insert into public.mail_workflows (key, label, audience, event_type, statuses, mode, delay_minutes, message, template, sort, repeat) values
  ('customer.booked', 'Booking confirmed', 'customer', 'shipment.status_changed', '{Booked,"Vessel Booked","Flight Booked"}', 'draft', 10,
   'Your shipment is booked. The booking details are below; we will let you know when it departs.', 'shipment', 5, false),
  ('customer.collected', 'Cargo collected', 'customer', 'shipment.status_changed', '{Collected}', 'off', 10,
   'Your cargo has been collected and is on its way to the origin warehouse.', 'shipment', 6, false),
  ('customer.received_origin', 'Received at origin', 'customer', 'shipment.status_changed', '{Received}', 'off', 10,
   'Your cargo has been received at our origin warehouse and is being prepared for shipping.', 'shipment', 7, false),
  ('customer.eta_changed', 'Arrival date changed', 'customer', 'shipment.eta_changed', '{}', 'draft', 10,
   'Please note the expected arrival of your shipment has changed to {{ shipment.eta }}.', 'shipment', 15, true),
  ('customer.released', 'Customs released', 'customer', 'shipment.status_changed', '{Released}', 'draft', 10,
   'Your shipment has been released by customs. We are arranging delivery.', 'shipment', 25, false),
  ('customer.on_delivery', 'Out for delivery', 'customer', 'shipment.status_changed', '{On-Delivery}', 'off', 10,
   'Your shipment is out for delivery today.', 'shipment', 27, false),
  ('customer.docs_needed', 'Documents needed', 'customer', 'shipment.docs_missing', '{}', 'draft', 10,
   'To keep your shipment on schedule, please send us the documents listed below as soon as possible.', 'shipment', 3, false)
on conflict (key) do nothing;
update public.mail_workflows set repeat = true where key in ('customer.quote_changed', 'customer.eta_changed');

-- ---------- ETA changed (after departure, by a day or more) ----------
create or replace function public.ev_job_eta_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.eta is null or new.eta is null or abs(new.eta - old.eta) < 1 then
    return null;
  end if;
  if public.shipment_status_rank(new.shipment_status) < public.shipment_status_rank('Departed')
     or public.shipment_status_rank(new.shipment_status) >= public.shipment_status_rank('Delivered') then
    return null;
  end if;
  perform public.motion_emit('shipment.eta_changed',
                             new.reference || ', ETA ' || to_char(old.eta, 'DD/MM/YYYY') || ' to ' || to_char(new.eta, 'DD/MM/YYYY'),
                             '/jobs/' || new.id, p_job => new.id, p_client => new.client_id,
                             p_data => jsonb_build_object('from', old.eta, 'to', new.eta),
                             p_record_kind => 'job', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_job_eta_changed on public.jobs;
create trigger trg_ev_job_eta_changed after update of eta on public.jobs
  for each row execute function public.ev_job_eta_changed();

-- ---------- Documents needed (hourly scan) ----------
create or replace function private.mail_scan()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Africa/Johannesburg')::date;
  j record;
  v_missing text[];
begin
  if not exists (select 1 from public.mail_workflows where key = 'customer.docs_needed' and mode <> 'off') then
    return;
  end if;
  for j in select id, reference, client_id from public.jobs
            where ops_completed_at is null
              and etd between v_today and v_today + 3
              and public.shipment_status_rank(shipment_status) < public.shipment_status_rank('Departed')
              and not exists (select 1 from public.mail_outbox o
                               where o.workflow_key = 'customer.docs_needed' and o.job_id = jobs.id)
  loop
    v_missing := array(
      select label from (values ('Commercial Invoice', 'Commercial invoice'), ('Packing List', 'Packing list')) d(doc_type, label)
       where not exists (select 1 from public.shipment_documents s where s.job_id = j.id and s.doc_type = d.doc_type));
    if coalesce(array_length(v_missing, 1), 0) > 0 then
      perform public.motion_emit('shipment.docs_missing', j.reference || ', documents missing: ' || array_to_string(v_missing, ', '),
                                 '/jobs/' || j.id || '?tab=documents', p_job => j.id, p_client => j.client_id,
                                 p_data => jsonb_build_object('missing', to_jsonb(v_missing)),
                                 p_record_kind => 'job', p_record_id => j.id);
    end if;
  end loop;
exception when others then
  raise warning 'mail_scan failed: %', sqlerrm;
end;
$$;
revoke execute on function private.mail_scan() from public, anon, authenticated;

-- ---------- Matching, re-emitted from 0286 ----------
-- + repeat workflows (one waiting mail, refreshed), customer switch,
--   missing documents added to the opening message.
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
    -- Customer switched shipment updates off.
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

-- ---------- Schedules ----------
do $$
begin
  perform 1 from pg_extension where extname = 'pg_cron';
  if not found then
    raise notice 'pg_cron not enabled, no automatic customer mails';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname in ('outbox-send', 'mail-scan');
  perform cron.schedule('outbox-send', '* * * * *',
    $c$select private.call_job('outbox-send', '/api/outbox-send', 55000)$c$);
  perform cron.schedule('mail-scan', '7 * * * *', 'select private.mail_scan()');
end $$;

notify pgrst, 'reload schema';
