-- =====================================================================
-- 0278 Received at Origin CFS / Received at Destination CFS
-- =====================================================================
-- "Received at CFS" becomes two steps on every mode, and these two steps
-- are what book goods into Motion WMS:
--   Received              (stored as before) "Received at Origin CFS"
--                          (air / courier / road: "... Origin warehouse"),
--                          now on Sea FCL and Road too;
--   Destination Received  (new) "Received at Destination CFS"
--                          (air / courier / road: "... Destination
--                          warehouse"), after Discharged / Arrived.
-- Motion WMS:
--   origin hub       receipt at Received,              release at Departed
--   destination hub  receipt at Destination Received,  release at On-Delivery
--   a receipt booked by hand moves the shipment to Received (origin) or
--   Destination Received (destination).
-- Automatic receipts booked before their step (at Collected / Arrived /
-- Unloaded) are removed when nothing has happened to them; touched ones
-- stay and the sync check flags them. Includes 0277's clean-up.
--
-- Updates job_timeline_template, milestone_for_status,
-- shipment_status_rank, customs_eligible, job_hub_expect,
-- wms_receipt_to_job and ai_scan, then rebuilds every shipment's steps
-- (new steps added in place, ticked if the shipment is already past them).
--
-- Run in the Supabase SQL editor after 0277 (or instead of it).
-- Self-contained & idempotent.
-- =====================================================================

create or replace function public.job_timeline_template(p_mode text)
returns text[] language sql immutable as $$
  select case
    when p_mode ilike 'Sea%' then array[
      'Created', 'Booked', 'Vessel Booked', 'Collected', 'Received', 'Loaded', 'Departed', 'In Transit', 'Clearance Started', 'Arrived', 'Unloaded',
      'Destination Received', 'Customs', 'Detained', 'Released', 'On-Delivery', 'Delivered']
    when p_mode ilike 'Road%' then array[
      'Created', 'Booked', 'Collected', 'Received', 'Departed', 'In Transit', 'Clearance Started', 'Arrived',
      'Destination Received', 'Customs', 'Detained', 'Released', 'On-Delivery', 'Delivered']
    else array[
      'Created', 'Booked', 'Flight Booked', 'Collected', 'Received', 'Departed', 'In Transit', 'Clearance Started', 'Arrived',
      'Destination Received', 'Customs', 'Detained', 'Released', 'On-Delivery', 'Delivered']
  end;
$$;

-- Same mapping as MILESTONE_BY_STATUS in the app.
create or replace function public.milestone_for_status(p text)
returns text language sql immutable as $$
  select case btrim(coalesce(p, ''))
    when 'Created' then 'Created'
    when 'Booked' then 'Booked'
    when 'Vessel Booked' then 'Booked'
    when 'Flight Booked' then 'Booked'
    when 'Collected' then 'Booked'
    when 'Received' then 'Booked'
    when 'Loaded' then 'In Transit'
    when 'Departed' then 'In Transit'
    when 'In Transit' then 'In Transit'
    when 'Clearance Started' then 'In Transit'
    when 'Arrived' then 'Arrived'
    when 'Unloaded' then 'Arrived'
    when 'Destination Received' then 'Arrived'
    when 'Customs' then 'Customs'
    when 'Detained' then 'Customs'
    when 'Released' then 'Customs'
    when 'On-Delivery' then 'On Delivery'
    when 'Delivered' then 'Delivered'
  end;
$$;

-- Position in the board's status list (types.ts SHIPMENT_STATUSES); 0 = blank.
create or replace function public.shipment_status_rank(p_status text)
returns int language sql immutable set search_path = public as $$
  select coalesce(array_position(array[
    'created', 'booked', 'vessel booked', 'flight booked', 'collected', 'received',
    'loaded', 'departed', 'in transit', 'clearance started', 'arrived', 'unloaded', 'destination received', 'customs',
    'detained', 'released', 'on-delivery', 'delivered'
  ], lower(btrim(coalesce(p_status, '')))), 0);
$$;

-- Re-emitted from 0270, plus Destination Received.
create or replace function public.customs_eligible(j public.jobs)
returns boolean language sql stable security definer set search_path = public as $$
  select (j.mode like 'Air%' or j.mode like 'Sea%')
     and not coalesce(j.no_customs, false)
     and btrim(coalesce(j.shipment_status, '')) in ('In Transit', 'Clearance Started', 'Arrived', 'Unloaded', 'Destination Received', 'Customs', 'Detained')
     and j.ops_completed_at is null
     and not (coalesce(j.shipment_kind, 'direct') = 'master' and j.clearance_basis = 'house')
     and not (coalesce(j.shipment_kind, 'direct') = 'house' and exists (
       select 1 from public.jobs m where m.id = j.master_job_id and m.clearance_basis = 'master'));
$$;

-- Re-emitted from 0277: the two receipt steps book the hubs in.
create or replace function public.job_hub_expect(p_hub uuid, out want_in boolean, out want_out boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  hub_role text;
  rk int;
begin
  select h.role, public.shipment_status_rank(j.shipment_status) into hub_role, rk
    from public.job_hubs h join public.jobs j on j.id = h.job_id
   where h.id = p_hub;
  rk := coalesce(rk, 0);
  if hub_role = 'origin' then
    want_in := rk >= public.shipment_status_rank('Received');
    want_out := rk >= public.shipment_status_rank('Departed');
  elsif hub_role = 'destination' then
    want_in := rk >= public.shipment_status_rank('Destination Received');
    want_out := rk >= public.shipment_status_rank('On-Delivery');
  else
    want_in := false;
    want_out := false;
  end if;
end;
$$;

-- Re-emitted from 0213: a destination receipt by hand moves the shipment to Destination Received.
create or replace function public.wms_receipt_to_job()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  hid uuid;
  hub_role text;
begin
  if pg_trigger_depth() > 1 or new.job_id is null or new.auto_created then
    return null;
  end if;
  select id, role into hid, hub_role from public.job_hubs
   where job_id = new.job_id and warehouse_id = new.warehouse_id;
  if hid is null then
    select case
             when not exists (select 1 from public.job_hubs where job_id = new.job_id and role = 'origin') then 'origin'
             else 'transit'
           end into hub_role;
    insert into public.job_hubs (job_id, warehouse_id, role, position, auto)
    values (new.job_id, new.warehouse_id, hub_role, case hub_role when 'origin' then 0 else 50 end, false)
    returning id into hid;
  end if;
  if new.job_hub_id is null
     and not exists (select 1 from public.wms_receipts where job_hub_id = hid) then
    update public.wms_receipts set job_hub_id = hid where id = new.id;
  end if;
  if hub_role = 'origin' then
    perform public.wms_advance_job_status(new.job_id, 'Received', new.receipt_no);
  elsif hub_role = 'destination' then
    perform public.wms_advance_job_status(new.job_id, 'Destination Received', new.receipt_no);
  end if;
  return null;
end;
$$;

-- Re-emitted from 0218: 'not arrived yet' by status order, so new steps count.
create or replace function public.ai_scan()
returns void language plpgsql security definer set search_path = public as $$
declare
  s        public.ai_settings%rowtype;
  v_now    timestamp := now() at time zone 'Africa/Johannesburg';
  v_today  date := (now() at time zone 'Africa/Johannesburg')::date;
  v_week   text := to_char(now() at time zone 'Africa/Johannesburg', 'IYYY-IW');
  r        record;
begin
  select * into s from public.ai_settings where id = 1;
  if not found or not s.enabled then
    return;
  end if;

  -- Events stuck in "running" (worker died) go back in the queue.
  update public.ai_events set status = 'queued', run_after = now()
   where status = 'running' and started_at < now() - interval '10 minutes';

  -- Daily briefing at the set time on the set days.
  if extract(isodow from v_now)::int = any (s.briefing_days) and v_now::time >= s.briefing_time then
    perform public.ai_enqueue('daily_briefing', jsonb_build_object('date', v_today), 'briefing:' || v_today);
  end if;

  -- Overdue-task digest, weekdays from 10:00.
  if extract(isodow from v_now)::int between 1 and 5 and v_now::time >= time '10:00'
     and exists (select 1 from public.ops_tasks where status <> 'done' and due_date < v_today) then
    perform public.ai_enqueue('tasks_overdue', jsonb_build_object('date', v_today), 'overdue:' || v_today);
  end if;

  -- Quote follow-ups: sent 3 to 14 days ago, still no answer; once a week
  -- per quote, at most 10 new per scan, working hours only.
  if extract(isodow from v_now)::int between 1 and 5 and v_now::time between time '07:00' and time '16:00' then
    for r in
      select q.id, q.reference, q.sent_at, q.valid_until
        from public.quotes q
       where q.status = 'sent'
         and q.sent_at between now() - interval '14 days' and now() - interval '3 days'
         and not exists (select 1 from public.ai_events e where e.dedupe_key = 'quote-fu:' || q.id || ':' || v_week)
       order by q.sent_at
       limit 10
    loop
      perform public.ai_enqueue('quote_follow_up',
        jsonb_build_object('quote_id', r.id, 'reference', r.reference, 'sent_at', r.sent_at, 'valid_until', r.valid_until),
        'quote-fu:' || r.id || ':' || v_week);
    end loop;

    -- ETA passed (up to 14 days ago), not arrived, still active; once a day.
    for r in
      select j.id, j.reference, j.eta, j.shipment_status
        from public.jobs j
       where j.ops_completed_at is null
         and j.eta < v_today and j.eta >= v_today - 14
         and public.shipment_status_rank(j.shipment_status) < public.shipment_status_rank('Arrived')
         and not exists (select 1 from public.ai_events e where e.dedupe_key = 'eta:' || j.id || ':' || v_today)
       order by j.eta
       limit 10
    loop
      perform public.ai_enqueue('eta_overdue',
        jsonb_build_object('job_id', r.id, 'reference', r.reference, 'eta', r.eta, 'status', r.shipment_status),
        'eta:' || r.id || ':' || v_today);
    end loop;
  end if;
end;
$$;
revoke all on function public.ai_scan() from public, anon, authenticated;

-- Undo automatic receipts booked before their step.
do $$
declare
  h record;
begin
  for h in
    select jh.id
      from public.job_hubs jh
      join public.jobs j on j.id = jh.job_id
     where (jh.role = 'origin' and public.shipment_status_rank(j.shipment_status) < public.shipment_status_rank('Received'))
        or (jh.role = 'destination' and public.shipment_status_rank(j.shipment_status) < public.shipment_status_rank('Destination Received'))
  loop
    perform public.wms_hub_undo(h.id, true);
  end loop;
end $$;

-- Rebuild every shipment's steps (adds the new steps, keeps the rest).
do $$
declare
  r record;
begin
  for r in select id from public.jobs loop
    perform public.job_timeline_seed(r.id);
  end loop;
end $$;

notify pgrst, 'reload schema';
