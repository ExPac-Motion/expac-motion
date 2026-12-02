-- =====================================================================
-- 0286 Mail workflows and the Outbox (docs/customer-supplier-mail-design.md, step 1)
-- =====================================================================
-- mail_workflows   one row per trigger: which event, which statuses, mode
--                  (off / draft / auto), delay, freight modes, the opening
--                  message. Admin-editable.
-- mail_outbox      every triggered mail: waiting for approval (draft) or
--                  scheduled (auto), then sent / cancelled / failed. The
--                  app renders it with the Shipment / Quotation Comms
--                  templates and sends it like a manual Comms mail (so it
--                  lands in the shipment's Comms history).
-- New events (no bell notification of their own):
--   shipment.status_changed   data: from, to
--   quote.changed             a quotation already Sent changes (route, mode,
--                             incoterm, cargo, dates, validity, routing,
--                             transit time, currency, price)
-- First workflows (all Draft, agreed 02/12/2026): customer Departed,
-- Arrived, Delivered, Quotation updated. A draft waiting notifies the
-- shipment owner / quote's sales person ("outbox.waiting").
--
-- Run in the Supabase SQL editor after 0285. Self-contained & idempotent.
-- =====================================================================

begin;

create table if not exists public.mail_workflows (
  key           text primary key,
  label         text not null,
  audience      text not null check (audience in ('customer', 'agent', 'transporter', 'clearing_agent', 'destination_agent')),
  event_type    text not null,
  statuses      text[] not null default '{}',
  mode          text not null default 'draft' check (mode in ('off', 'draft', 'auto')),
  delay_minutes int not null default 10 check (delay_minutes between 0 and 1440),
  modes         text[] not null default '{}',
  message       text not null default '',
  template      text not null default 'shipment' check (template in ('shipment', 'quote')),
  sort          int not null default 0,
  updated_at    timestamptz not null default now()
);
alter table public.mail_workflows enable row level security;
drop policy if exists "staff read" on public.mail_workflows;
create policy "staff read" on public.mail_workflows
  for select to authenticated using (public.is_staff());
drop policy if exists "admin write" on public.mail_workflows;
create policy "admin write" on public.mail_workflows
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

insert into public.mail_workflows (key, label, audience, event_type, statuses, mode, delay_minutes, message, template, sort) values
  ('customer.departed', 'Shipment departed', 'customer', 'shipment.status_changed', '{Departed}', 'draft', 10,
   'Your shipment has departed. The vessel or flight and the expected arrival are below.', 'shipment', 10),
  ('customer.arrived', 'Shipment arrived', 'customer', 'shipment.status_changed', '{Arrived}', 'draft', 10,
   'Your shipment has arrived at the port of discharge. We will keep you updated on clearance and delivery.', 'shipment', 20),
  ('customer.delivered', 'Shipment delivered', 'customer', 'shipment.status_changed', '{Delivered}', 'draft', 10,
   'Your shipment has been delivered. Thank you for shipping with ExPac.', 'shipment', 30),
  ('customer.quote_changed', 'Quotation updated', 'customer', 'quote.changed', '{}', 'draft', 10,
   'Your quotation has been updated. The latest quotation is attached and the details are below.', 'quote', 40)
on conflict (key) do nothing;

create table if not exists public.mail_outbox (
  id            uuid primary key default gen_random_uuid(),
  workflow_key  text not null references public.mail_workflows (key) on delete cascade,
  event_id      uuid references public.motion_events (id) on delete set null,
  job_id        uuid references public.jobs (id) on delete cascade,
  quote_id      uuid references public.quotes (id) on delete cascade,
  client_id     uuid references public.clients (id) on delete set null,
  partner_kind  text,
  partner_id    uuid,
  status        text not null default 'waiting' check (status in ('waiting', 'scheduled', 'sent', 'cancelled', 'failed')),
  send_at       timestamptz not null default now(),
  remarks       text,
  sent_at       timestamptz,
  sent_by       uuid references public.profiles (id) on delete set null,
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists mail_outbox_status_idx on public.mail_outbox (status, send_at);
create index if not exists mail_outbox_job_idx on public.mail_outbox (job_id);
create index if not exists mail_outbox_quote_idx on public.mail_outbox (quote_id);

alter table public.mail_outbox enable row level security;
drop policy if exists "staff read" on public.mail_outbox;
create policy "staff read" on public.mail_outbox
  for select to authenticated using (public.is_staff());
drop policy if exists "staff update" on public.mail_outbox;
create policy "staff update" on public.mail_outbox
  for update to authenticated using (public.is_staff()) with check (public.is_staff());
-- Rows come from the database (mail_match); staff approve / cancel / mark sent.
revoke insert on public.mail_outbox from authenticated, anon;

insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('outbox.waiting', 'Customer / supplier email waiting for approval', 'mail', '{shipment_owner,quote_sales}', 'dept:support', 'normal', true, 220)
on conflict (event_type) do nothing;

-- ---------- Events ----------
create or replace function public.ev_job_status_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if btrim(coalesce(new.shipment_status, '')) = btrim(coalesce(old.shipment_status, '')) then
    return null;
  end if;
  perform public.motion_emit('shipment.status_changed', new.reference || ', status ' || coalesce(new.shipment_status, 'cleared'),
                             '/jobs/' || new.id, p_job => new.id, p_client => new.client_id, p_quote => new.quote_id,
                             p_data => jsonb_build_object('from', old.shipment_status, 'to', new.shipment_status),
                             p_record_kind => 'job', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_job_status_changed on public.jobs;
create trigger trg_ev_job_status_changed after update of shipment_status on public.jobs
  for each row execute function public.ev_job_status_changed();

create or replace function public.ev_quote_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status <> 'sent' or new.status <> 'sent' then
    return null;
  end if;
  if (old.mode, old.commodity, old.origin, old.destination, old.delivery_terms, old.valid_until, old.incoterms,
      old.sell_currency, old.container_type, old.routing, old.transit_time, old.etd, old.eta, old.opportunity_value)
     is not distinct from
     (new.mode, new.commodity, new.origin, new.destination, new.delivery_terms, new.valid_until, new.incoterms,
      new.sell_currency, new.container_type, new.routing, new.transit_time, new.etd, new.eta, new.opportunity_value) then
    return null;
  end if;
  perform public.motion_emit('quote.changed', 'Quotation ' || new.reference || ' changed', '/quotes/' || new.id || '/view',
                             p_client => new.client_id, p_quote => new.id, p_record_kind => 'quote', p_record_id => new.id);
  return null;
end;
$$;
drop trigger if exists trg_ev_quote_changed on public.quotes;
create trigger trg_ev_quote_changed after update on public.quotes
  for each row execute function public.ev_quote_changed();

-- ---------- Matching: event -> outbox ----------
create or replace function public.mail_match()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  w public.mail_workflows%rowtype;
  v_job public.jobs%rowtype;
  v_quote uuid := case when new.record_kind = 'quote' then new.record_id end;
  v_client uuid := new.client_id;
  v_ref text;
  v_pending uuid;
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
    -- Freight modes (prefixes, e.g. 'Sea', 'Air'); empty = all.
    if cardinality(w.modes) > 0 and new.job_id is not null
       and not exists (select 1 from unnest(w.modes) m where coalesce(v_job.mode, '') ilike m || '%') then
      continue;
    end if;
    if w.template = 'quote' then
      if v_quote is null then
        continue;
      end if;
      -- One waiting mail per quotation: a further change refreshes it.
      select id into v_pending from public.mail_outbox
       where workflow_key = w.key and quote_id = v_quote and status in ('waiting', 'scheduled') limit 1;
      if v_pending is not null then
        update public.mail_outbox
           set event_id = new.id, updated_at = now(),
               send_at = case when status = 'scheduled' then now() + make_interval(mins => w.delay_minutes) else send_at end
         where id = v_pending;
        continue;
      end if;
      v_ref := (select reference from public.quotes where id = v_quote);
    else
      if new.job_id is null then
        continue;
      end if;
      -- Once per shipment per workflow (unless the earlier one was cancelled).
      if exists (select 1 from public.mail_outbox
                  where workflow_key = w.key and job_id = new.job_id and status in ('waiting', 'scheduled', 'sent')) then
        continue;
      end if;
      v_ref := v_job.reference;
    end if;

    insert into public.mail_outbox (workflow_key, event_id, job_id, quote_id, client_id, status, send_at, remarks)
    values (w.key, new.id, new.job_id, v_quote, v_client,
            case when w.mode = 'auto' then 'scheduled' else 'waiting' end,
            now() + make_interval(mins => w.delay_minutes), w.message);

    if w.mode = 'draft' then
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
drop trigger if exists trg_mail_match on public.motion_events;
create trigger trg_mail_match after insert on public.motion_events
  for each row execute function public.mail_match();

commit;

do $$
begin
  if not exists (select 1 from pg_publication_tables
                  where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'mail_outbox') then
    execute 'alter publication supabase_realtime add table public.mail_outbox';
  end if;
end;
$$;

notify pgrst, 'reload schema';
