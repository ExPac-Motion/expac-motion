-- =====================================================================
-- 0279 Destination agents can set Received at Destination CFS
-- =====================================================================
-- partner_update_shipment (re-emitted from 0243) also accepts the
-- 'Destination Received' status (Received at Destination CFS, 0278) from
-- a destination agent, which books the goods into the destination hub.
--
-- Run in the Supabase SQL editor after 0278. Self-contained & idempotent.
-- =====================================================================

create or replace function public.partner_update_shipment(p_job uuid, p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  k text := public.my_partner_kind();
  who text := public.partner_company_name();
  j public.jobs%rowtype;
  st text := nullif(btrim(coalesce(p ->> 'status', '')), '');
  allowed text[];
  changes text[] := '{}';
  f text;
  v text;
  d date;
  note text := nullif(btrim(coalesce(p ->> 'note', '')), '');
  reason text := nullif(btrim(coalesce(p ->> 'delay_reason', '')), '');
  ms text;
  n int;
begin
  if not public.partner_can_job(p_job::text) then
    raise exception 'This shipment is not assigned to you';
  end if;
  select * into j from public.jobs where id = p_job for update;
  if j.ops_completed_at is not null then
    raise exception 'This shipment is closed';
  end if;

  -- Statuses per partner kind.
  allowed := case k
    when 'agent' then array['Booked', 'Vessel Booked', 'Flight Booked', 'Collected', 'Received', 'Loaded', 'Departed']
    when 'transporter' then array['Collected', 'On-Delivery', 'Delivered']
    when 'destination_agent' then array['Arrived', 'Unloaded', 'Destination Received', 'On-Delivery', 'Delivered']
    else array[]::text[]
  end;
  if st is not null and not (st = any (allowed)) then
    raise exception 'You can''t set the status %', st;
  end if;

  -- Booking details (origin agent).
  if k = 'agent' then
    foreach f in array array['carrier_name', 'shipping_line', 'vessel_name', 'voyage_no', 'awb_mbl', 'container_no', 'seal_no'] loop
      if p ? f then
        v := nullif(btrim(coalesce(p ->> f, '')), '');
        if v is not null and length(v) > 120 then
          raise exception 'Too long: %', f;
        end if;
        execute format('update public.jobs set %I = $1 where id = $2 and %I is distinct from $1', f, f) using v, p_job;
        get diagnostics n = row_count;
        if n > 0 then
          changes := changes || (replace(initcap(replace(f, '_', ' ')), 'Awb Mbl', 'MBL / AWB') || ': ' || coalesce(v, '-'));
        end if;
      end if;
    end loop;
    foreach f in array array['etd', 'eta'] loop
      if p ? f then
        d := nullif(p ->> f, '')::date;
        execute format('update public.jobs set %I = $1 where id = $2 and %I is distinct from $1', f, f) using d, p_job;
        get diagnostics n = row_count;
        if n > 0 then
          changes := changes || (upper(f) || ': ' || coalesce(to_char(d, 'DD/MM/YYYY'), '-'));
        end if;
      end if;
    end loop;
  elsif p ?| array['carrier_name', 'shipping_line', 'vessel_name', 'voyage_no', 'awb_mbl', 'container_no', 'seal_no', 'etd', 'eta'] then
    raise exception 'Only the origin agent can change the booking details';
  end if;

  -- Proof of delivery.
  if (p ? 'pod_signed_by' or p ? 'pod_delivered_at') then
    if k not in ('transporter', 'destination_agent') then
      raise exception 'Only the delivering partner can add the POD';
    end if;
    update public.jobs
       set pod_signed_by = coalesce(nullif(btrim(coalesce(p ->> 'pod_signed_by', '')), ''), pod_signed_by),
           pod_delivered_at = coalesce(nullif(p ->> 'pod_delivered_at', '')::date, pod_delivered_at)
     where id = p_job;
    changes := changes || ('POD: signed by ' || coalesce(nullif(btrim(coalesce(p ->> 'pod_signed_by', '')), ''), '-')
                           || coalesce(' on ' || to_char(nullif(p ->> 'pod_delivered_at', '')::date, 'DD/MM/YYYY'), ''));
  end if;

  -- A delay and the new date: the agent moves the ETA, the delivering partner the delivery date.
  if reason is not null then
    d := nullif(p ->> 'delay_date', '')::date;
    if d is not null then
      if k = 'agent' then
        update public.jobs set eta = d where id = p_job;
      elsif k in ('transporter', 'destination_agent') then
        update public.jobs set provisional_delivery_date = d where id = p_job;
      end if;
    end if;
    changes := changes || ('Delay: ' || reason || coalesce(', new date ' || to_char(d, 'DD/MM/YYYY'), ''));
  end if;

  -- Status last, so the timeline / history triggers see the new dates.
  if st is not null and st is distinct from btrim(coalesce(j.shipment_status, '')) then
    update public.jobs set shipment_status = st where id = p_job;
    changes := changes || ('Status: ' || st);
  end if;

  if cardinality(changes) = 0 and note is null then
    raise exception 'Nothing to save';
  end if;

  select milestone into ms from public.jobs where id = p_job;
  ms := coalesce(case when st is not null then public.milestone_for_status(st) end, ms);
  if st is not null and public.milestone_for_status(st) is not null then
    update public.jobs set milestone = ms where id = p_job and milestone is distinct from ms;
  end if;
  insert into public.job_events (job_id, milestone, note, created_by)
  values (p_job, ms,
          who || ': ' || array_to_string(changes, '; ') || coalesce(case when cardinality(changes) > 0 then '. ' else '' end || note, ''),
          auth.uid());

  perform public.partner_task_for_expac(p_job,
    case when reason is not null then 'Delay reported by ' || who
         when st is not null then who || ' set ' || st
         when cardinality(changes) > 0 then who || ' updated the shipment'
         else 'Note from ' || who end,
    array_to_string(changes, E'\n') || coalesce(E'\n' || note, ''),
    case when reason is not null then 'high' else 'normal' end);
end;
$$;
revoke execute on function public.partner_update_shipment(uuid, jsonb) from public, anon;
grant execute on function public.partner_update_shipment(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
