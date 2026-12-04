-- =====================================================================
-- 0314 Supplier Portal: the service needed on each shipment
-- =====================================================================
-- Each shipment on the Supplier Portal says what ExPac needs from this
-- supplier, worked out from who is on the quote (no new data entry):
--   forwarding (agent) · clearing (clearing agent) · delivery (transporter)
--   · destination (destination agent); e.g. Clearing & Delivery when the
--   same company is both the clearing agent and the transporter.
-- A supplier with linked records (e.g. Sterdts: a clearing agent with its
-- own transporter record) is one company: its login now sees the
-- shipments of every linked record, accepts / declines, messages, uploads
-- and updates for every role it has on a shipment, and only for those.
--   new:        partner_identities(), partner_job_roles(job),
--               partner_job_as(job), partner_job_services(job)
--   re-emitted from live with those changes: partner_job_ids,
--               partner_acceptance, partner_can_open, partner_respond,
--               partner_send_message, partner_mark_read,
--               partner_task_for_expac, partner_add_document,
--               partner_update_shipment, partner_shipment, partner_shipments
-- Grants are unchanged (create or replace keeps them).
--
-- Run in the Supabase SQL editor after 0313. Self-contained & idempotent.
-- =====================================================================

-- ---------- 1. Who this login is: its own record and every linked one ----------
-- A supplier set up as, say, a clearing agent with its own transporter record
-- (the transporter's source_clearing_agent_id points at it, 0247) is one
-- company: its login sees and acts on both records' shipments.
create or replace function public.partner_identities()
returns table (kind text, id uuid)
language sql stable security definer set search_path = public as $$
  with links as (
    select 'agent'::text as kind, a.id,
           case when a.source_clearing_agent_id is not null then 'clearing_agent'
                when a.source_transporter_id is not null then 'transporter'
                when a.source_destination_agent_id is not null then 'destination_agent' end as mk,
           coalesce(a.source_clearing_agent_id, a.source_transporter_id, a.source_destination_agent_id) as mid
      from public.agents a
    union all
    select 'transporter', t.id,
           case when t.source_clearing_agent_id is not null then 'clearing_agent'
                when t.source_agent_id is not null then 'agent'
                when t.source_destination_agent_id is not null then 'destination_agent' end,
           coalesce(t.source_clearing_agent_id, t.source_agent_id, t.source_destination_agent_id)
      from public.transporters t
    union all
    select 'clearing_agent', c.id,
           case when c.source_agent_id is not null then 'agent'
                when c.source_transporter_id is not null then 'transporter'
                when c.source_destination_agent_id is not null then 'destination_agent' end,
           coalesce(c.source_agent_id, c.source_transporter_id, c.source_destination_agent_id)
      from public.clearing_agents c
    union all
    select 'destination_agent', d.id,
           case when d.source_clearing_agent_id is not null then 'clearing_agent'
                when d.source_agent_id is not null then 'agent'
                when d.source_transporter_id is not null then 'transporter' end,
           coalesce(d.source_clearing_agent_id, d.source_agent_id, d.source_transporter_id)
      from public.destination_agents d
  ),
  me as (
    select public.my_partner_kind() as k, public.my_partner_id() as p
     where public.my_partner_id() is not null
  ),
  root as (
    select coalesce(l.mk, me.k) as rk, coalesce(l.mid, me.p) as rid
      from me left join links l on l.kind = me.k and l.id = me.p and l.mid is not null
  )
  select me.k, me.p from me
  union
  select root.rk, root.rid from root
  union
  select l.kind, l.id from links l join root on l.mk = root.rk and l.mid = root.rid;
$$;
revoke execute on function public.partner_identities() from public, anon;
grant execute on function public.partner_identities() to authenticated;

-- ---------- 2. The roles this login has on one shipment ----------
-- Own record first, then clearing, transport, destination, forwarding.
create or replace function public.partner_job_roles(p_job uuid)
returns table (kind text, id uuid)
language sql stable security definer set search_path = public as $$
  with j as (
    select jj.id, jj.master_job_id,
           coalesce(jj.quote_id, (select m.quote_id from public.jobs m where m.id = jj.master_job_id)) as qid
      from public.jobs jj where jj.id = p_job
  ),
  q as (select qq.* from public.quotes qq join j on qq.id = j.qid),
  cf as (
    select c.clearing_agent_id from public.customs_files c join j on c.job_id = coalesce(j.master_job_id, j.id)
     where c.clearing_agent_id is not null order by c.created_at desc limit 1
  ),
  ids as (select i.kind, i.id from public.partner_identities() i)
  select ids.kind, ids.id
    from ids
   where (ids.kind = 'agent' and ids.id = (select q.agent_id from q))
      or (ids.kind = 'transporter' and ids.id = (select q.transporter_id from q))
      or (ids.kind = 'destination_agent' and ids.id = (select q.destination_agent_id from q))
      or (ids.kind = 'clearing_agent' and ids.id = coalesce((select cf.clearing_agent_id from cf), (select q.clearing_agent_id from q)))
   order by (ids.kind = public.my_partner_kind() and ids.id = public.my_partner_id()) desc,
            case ids.kind when 'clearing_agent' then 1 when 'transporter' then 2 when 'destination_agent' then 3 else 4 end;
$$;
revoke execute on function public.partner_job_roles(uuid) from public, anon;
grant execute on function public.partner_job_roles(uuid) to authenticated;

-- The record this login acts as on a shipment (messages, uploads, tasks):
-- its first role, else its own record.
create or replace function public.partner_job_as(p_job uuid)
returns table (kind text, id uuid)
language sql stable security definer set search_path = public as $$
  select x.kind, x.id from (
    select r.kind, r.id, 1 as o from (select * from public.partner_job_roles(p_job) limit 1) r
    union all
    select public.my_partner_kind(), public.my_partner_id(), 2
  ) x
  where x.id is not null
  order by x.o
  limit 1;
$$;
revoke execute on function public.partner_job_as(uuid) from public, anon;
grant execute on function public.partner_job_as(uuid) to authenticated;

-- What ExPac needs from this supplier on a shipment:
-- forwarding / clearing / delivery / destination.
create or replace function public.partner_job_services(p_job uuid)
returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array(
    select s from (
      select case r.kind when 'agent' then 'forwarding' when 'clearing_agent' then 'clearing'
                         when 'transporter' then 'delivery' when 'destination_agent' then 'destination' end as s,
             case r.kind when 'agent' then 1 when 'clearing_agent' then 2 when 'transporter' then 3 else 4 end as o
        from public.partner_job_roles(p_job) r
    ) x group by s order by min(o)
  ), '{}');
$$;
revoke execute on function public.partner_job_services(uuid) from public, anon;
grant execute on function public.partner_job_services(uuid) to authenticated;

-- ---------- 3. Scoping and actions, re-emitted ----------
CREATE OR REPLACE FUNCTION public.partner_job_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- 0314: every record linked to this login (partner_identities), e.g. a
  -- clearing agent's own transporter record, not only the login's own.
  with ids as (select i.kind, i.id from public.partner_identities() i where public.partner_nda_ok()),
  direct as (
    select j.id
      from public.jobs j
      join public.quotes q on q.id = j.quote_id
     where exists (
       select 1 from ids
        where (ids.kind = 'agent' and q.agent_id = ids.id)
           or (ids.kind = 'transporter' and q.transporter_id = ids.id)
           or (ids.kind = 'destination_agent' and q.destination_agent_id = ids.id)
           or (ids.kind = 'clearing_agent' and q.clearing_agent_id = ids.id
               and not exists (select 1 from public.customs_files cf
                                where cf.job_id = j.id and cf.clearing_agent_id is not null
                                  and cf.clearing_agent_id not in (select x.id from ids x where x.kind = 'clearing_agent'))))
    union
    select cf.job_id
      from public.customs_files cf
      join ids on ids.kind = 'clearing_agent' and cf.clearing_agent_id = ids.id
  )
  select id from direct
  union
  select h.id from public.jobs h where h.master_job_id in (select id from direct);
$function$;

CREATE OR REPLACE FUNCTION public.partner_acceptance(p_job uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when exists (
      select 1 from public.job_partner_assignments a
       where (a.partner_kind, a.partner_id) in (select i.kind, i.id from public.partner_identities() i)
         and a.status = 'accepted'
         and a.job_id in (p_job, (select j.master_job_id from public.jobs j where j.id = p_job)))
      then 'accepted'
    when not exists (
      select 1 from public.job_partner_assignments a
       where (a.partner_kind, a.partner_id) in (select i.kind, i.id from public.partner_identities() i)
         and a.status = 'declined'
         and a.job_id = p_job)
     and exists (
      select 1 from public.jobs j
        left join public.jobs m on m.id = j.master_job_id
       where j.id = p_job
         and (public.job_past_created(j.shipment_status) or public.job_past_created(m.shipment_status)))
      then 'accepted'
    else 'pending' end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_can_open(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.my_partner_id() is not null and exists (
    select 1
      from public.shipment_documents sd
      join public.jobs j on j.id in (select public.partner_job_ids())
     where sd.storage_path = p_path
       and (sd.job_id = j.id or sd.job_id = j.master_job_id)
       -- invoices to the customer stay with ExPac
       and coalesce(sd.doc_type, '') <> 'Invoice'
       and (sd.from_partner_id in (select i.id from public.partner_identities() i)
            or (sd.from_partner_id is null
                and coalesce(sd.visible_to_partner, public.partner_doc_type_shared(sd.doc_type)))
            or (sd.from_broker and exists (select 1 from public.partner_identities() i where i.kind = 'clearing_agent'))));
$function$;

CREATE OR REPLACE FUNCTION public.partner_respond(p_job uuid, p_accept boolean, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  k text;
  p uuid;
  r record;
  who text := coalesce(public.partner_company_name(), 'Supplier');
  j public.jobs%rowtype;
  qid uuid;
  why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if not public.partner_can_job(p_job::text) then
    raise exception 'This shipment is not assigned to you';
  end if;
  select * into j from public.jobs where id = p_job;
  select x.kind, x.id into k, p from public.partner_job_roles(p_job) x limit 1;
  qid := coalesce(j.quote_id, (select m.quote_id from public.jobs m where m.id = j.master_job_id));

  if p_accept then
    for r in select x.kind, x.id from public.partner_job_roles(p_job) x loop
      insert into public.job_partner_assignments (job_id, partner_kind, partner_id, status, reason)
      values (p_job, r.kind, r.id, 'accepted', why)
      on conflict (job_id, partner_kind, partner_id)
        do update set status = 'accepted', reason = excluded.reason, responded_at = now(), responded_by = auth.uid();
    end loop;
    insert into public.job_events (job_id, milestone, note, created_by)
    values (p_job, j.milestone, who || ' accepted the shipment' || coalesce(': ' || why, ''), auth.uid());
    perform public.partner_task_for_expac(p_job, who || ' accepted the shipment',
      coalesce(why, 'Accepted on the supplier portal.'), 'normal');
  else
    if why is null then
      raise exception 'Tell ExPac why you are declining';
    end if;
    for r in select x.kind, x.id from public.partner_job_roles(p_job) x loop
      insert into public.job_partner_assignments (job_id, partner_kind, partner_id, status, reason)
      values (p_job, r.kind, r.id, 'declined', why)
      on conflict (job_id, partner_kind, partner_id)
        do update set status = 'declined', reason = excluded.reason, responded_at = now(), responded_by = auth.uid();
    end loop;
    insert into public.job_events (job_id, milestone, note, created_by)
    values (p_job, j.milestone, who || ' declined the shipment: ' || why, auth.uid());
    perform public.partner_task_for_expac(p_job, who || ' declined the shipment',
      'Reason: ' || why || E'\nPick another ' || replace(coalesce(k, 'supplier'), '_', ' ') || ' on the quote.', 'high');
    -- Back to ExPac: clear this partner from the quote.
    for r in select x.kind, x.id from public.partner_job_roles(p_job) x loop
      if r.kind = 'agent' then
        update public.quotes set agent_id = null where id = qid and agent_id = r.id;
      elsif r.kind = 'transporter' then
        update public.quotes set transporter_id = null where id = qid and transporter_id = r.id;
      elsif r.kind = 'destination_agent' then
        update public.quotes set destination_agent_id = null where id = qid and destination_agent_id = r.id;
      elsif r.kind = 'clearing_agent' then
        update public.quotes set clearing_agent_id = null where id = qid and clearing_agent_id = r.id;
      end if;
    end loop;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_send_message(p_job uuid, p_body text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  b text := nullif(btrim(coalesce(p_body, '')), '');
  who text := public.partner_company_name();
begin
  if not public.partner_can_job(p_job::text) then
    raise exception 'This shipment is not assigned to you';
  end if;
  if b is null then
    raise exception 'Write a message';
  end if;
  insert into public.job_partner_messages (job_id, partner_kind, partner_id, direction, body)
  select p_job, x.kind, x.id, 'in', left(b, 4000) from public.partner_job_as(p_job) x;
  perform public.partner_task_for_expac(p_job, 'Message from ' || who, left(b, 1000), 'normal');
end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_mark_read(p_job uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.partner_can_job(p_job::text) then
    return;
  end if;
  update public.job_partner_messages
     set read_at = now()
   where job_id = p_job and partner_id in (select i.id from public.partner_identities() i) and direction = 'out' and read_at is null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_task_for_expac(p_job uuid, p_title text, p_body text, p_priority text DEFAULT 'normal'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  j public.jobs%rowtype;
  k text;
  p uuid;
begin
  select x.kind, x.id into k, p from public.partner_job_as(p_job) x;
  select * into j from public.jobs where id = p_job;
  insert into public.ops_tasks (kind, title, body, status, priority, job_id, client_id, created_by,
                                agent_id, transporter_id, clearing_agent_id)
  values ('task', p_title || ' – ' || coalesce(j.reference, ''), p_body, 'open', p_priority, j.id, j.client_id, auth.uid(),
          case when k = 'agent' then p end,
          case when k = 'transporter' then p end,
          case when k = 'clearing_agent' then p end);
end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_add_document(p_job uuid, p_name text, p_path text, p_doc_type text, p_size bigint)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  k text;
  p uuid;
  roles text[];
  who text := public.partner_company_name();
  allowed text[];
  v_id uuid;
begin
  if not public.partner_can_job(p_job::text) then
    raise exception 'This shipment is not assigned to you';
  end if;
  select x.kind, x.id into k, p from public.partner_job_as(p_job) x;
  roles := array(select x.kind from public.partner_job_roles(p_job) x);
  allowed := '{}';
  if 'agent' = any (roles) then allowed := allowed || array['Bill of Lading / AWB', 'HBL', 'HAWB', 'Commercial Invoice', 'Packing List', 'Certificate of Origin', 'Supplier Invoice', 'Photos', 'Other']; end if;
  if 'transporter' = any (roles) then allowed := allowed || array['Proof of Delivery', 'Delivery Note', 'Supplier Invoice', 'Photos', 'Other']; end if;
  if 'destination_agent' = any (roles) then allowed := allowed || array['Arrival Notification (ANF)', 'Proof of Delivery', 'Delivery Note', 'Supplier Invoice', 'Photos', 'Other']; end if;
  if 'clearing_agent' = any (roles) then allowed := allowed || array['Customs Release Note', 'Customs Entry', 'Duty / VAT Invoice', 'Customs', 'Supplier Invoice', 'Other']; end if;
  /* before 0314: allowed := case k
    when 'agent' then array['Bill of Lading / AWB', 'HBL', 'HAWB', 'Commercial Invoice', 'Packing List', 'Certificate of Origin', 'Supplier Invoice', 'Photos', 'Other']
    when 'transporter' then array['Proof of Delivery', 'Delivery Note', 'Supplier Invoice', 'Photos', 'Other']
    when 'destination_agent' then array['Arrival Notification (ANF)', 'Proof of Delivery', 'Delivery Note', 'Supplier Invoice', 'Photos', 'Other']
    when 'clearing_agent' then array['Customs Release Note', 'Customs Entry', 'Duty / VAT Invoice', 'Customs', 'Supplier Invoice', 'Other']
    else array[]::text[]
  end; */
  if not (p_doc_type = any (allowed)) then
    raise exception 'Pick a document type';
  end if;
  if p_path is null or p_path not like 'partner/' || p_job::text || '/%' then
    raise exception 'Upload the file to this shipment first';
  end if;
  insert into public.shipment_documents (job_id, name, storage_path, kind, doc_type, size_bytes, visible_to_client,
                                         from_partner_kind, from_partner_id)
  values (p_job, left(coalesce(nullif(btrim(p_name), ''), 'Document'), 200), p_path, 'upload', p_doc_type, p_size, false,
          k, p)
  returning id into v_id;
  insert into public.job_events (job_id, milestone, note, created_by)
  select p_job, j.milestone, who || ' uploaded ' || p_doc_type || ': ' || coalesce(p_name, ''), auth.uid()
    from public.jobs j where j.id = p_job;
  perform public.partner_task_for_expac(p_job, who || ' uploaded ' || p_doc_type, 'File: ' || coalesce(p_name, '') || '.',
    case when p_doc_type in ('Proof of Delivery', 'Customs Release Note', 'Bill of Lading / AWB') then 'high' else 'normal' end);
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_update_shipment(p_job uuid, p jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  k text;
  roles text[];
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
  roles := array(select x.kind from public.partner_job_roles(p_job) x);
  k := roles[1];
  if j.ops_completed_at is not null then
    raise exception 'This shipment is closed';
  end if;

  -- Statuses per partner kind.
  allowed := '{}';
  if 'agent' = any (roles) then allowed := allowed || array['Booked', 'Vessel Booked', 'Flight Booked', 'Collected', 'Received', 'Loaded', 'Departed']; end if;
  if 'transporter' = any (roles) then allowed := allowed || array['Collected', 'On-Delivery', 'Delivered']; end if;
  if 'destination_agent' = any (roles) then allowed := allowed || array['Arrived', 'Unloaded', 'Destination Received', 'On-Delivery', 'Delivered']; end if;
  if st is not null and not (st = any (allowed)) then
    raise exception 'You can''t set the status %', st;
  end if;

  -- Booking details (origin agent).
  if 'agent' = any (roles) then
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
    if not (roles && array['transporter', 'destination_agent']) then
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
      if 'agent' = any (roles) then
        update public.jobs set eta = d where id = p_job;
      elsif roles && array['transporter', 'destination_agent'] then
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
$function$;

CREATE OR REPLACE FUNCTION public.partner_shipment(p_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  k text := public.my_partner_kind();
  p uuid := public.my_partner_id();
  j public.jobs%rowtype;
  q public.quotes%rowtype;
  qid uuid;
  sup public.suppliers%rowtype;
  v_con_company text;
  v_con_address text;
  v_con_contact text;
  v_con_phone text;
  v_con_email text;
  cf public.customs_files%rowtype;
  res jsonb;
  roles text[];
begin
  if not public.partner_can_job(p_job::text) then
    raise exception 'This shipment is not assigned to you';
  end if;
  select * into j from public.jobs where id = p_job;
  roles := array(select x.kind from public.partner_job_roles(p_job) x);
  -- A house without its own quote reads the master's.
  qid := coalesce(j.quote_id, (select m.quote_id from public.jobs m where m.id = j.master_job_id));
  select * into q from public.quotes where id = qid;
  select * into cf from public.customs_files where job_id = coalesce(j.master_job_id, j.id) order by created_at desc limit 1;

  res := jsonb_build_object(
    'id', j.id,
    'partner_kind', k,
    'services', public.partner_job_services(j.id),
    'roles', to_jsonb(roles),
    'reference', j.reference,
    'shipment_kind', j.shipment_kind,
    'master_reference', (select m.reference from public.jobs m where m.id = j.master_job_id),
    'mode', j.mode,
    'origin', j.origin,
    'destination', j.destination,
    'incoterms', q.incoterms,
    'delivery_terms', q.delivery_terms,
    'commodity', q.commodity,
    'container_type', coalesce(j.container_type, q.container_type),
    'shipment_status', j.shipment_status,
    'ready_date', q.request_ready_date,
    'etd', j.etd,
    'eta', j.eta,
    'delivery_date', j.provisional_delivery_date,
    'carrier_name', j.carrier_name,
    'shipping_line', j.shipping_line,
    'vessel_name', j.vessel_name,
    'voyage_no', j.voyage_no,
    'awb_mbl', j.awb_mbl,
    'container_no', j.container_no,
    'seal_no', j.seal_no,
    'pod_signed_by', j.pod_signed_by,
    'pod_delivered_at', j.pod_delivered_at,
    'completed', j.ops_completed_at is not null or btrim(coalesce(j.shipment_status, '')) = 'Delivered',
    'notes', q.request_notes
  );

  -- Transporters see the dates and the release, not the booking details.
  if roles <@ array['transporter'] then
    res := res - 'carrier_name' - 'shipping_line' - 'vessel_name' - 'voyage_no' - 'awb_mbl' - 'seal_no';
  end if;

  -- Customs stage for those who need it.
  if roles && array['clearing_agent', 'destination_agent', 'transporter'] and cf.id is not null then
    res := res || jsonb_build_object(
      'customs_stage', cf.stage,
      'customs_released', cf.stage = 'cleared' or btrim(coalesce(j.shipment_status, '')) in ('Released', 'On-Delivery', 'Delivered'),
      'entry_no', case when roles <@ array['transporter'] then null else cf.entry_no end);
  end if;

  -- Every supplier (0303): the shipper and the consignee, name and details.
  select * into sup from public.suppliers where id = coalesce(j.supplier_id, q.supplier_id);
  res := res || jsonb_build_object('pickup', jsonb_build_object(
    'company', sup.company,
    'address', coalesce(nullif(btrim(coalesce(q.request_pickup, '')), ''), sup.address),
    'contact', sup.contact, 'phone', sup.phone, 'email', sup.email));

  -- Consignee as on the quotation: the customer's own consignee, else the
  -- consignee customer or lead, else the customer.
  select cc.company, cc.address, cc.contact, cc.phone, cc.email
    into v_con_company, v_con_address, v_con_contact, v_con_phone, v_con_email
    from public.client_consignees cc where cc.id = q.client_consignee_id;
  if v_con_company is null and q.consignee_id is not null then
    select c.company, c.address, c.contact, coalesce(c.phone, c.company_phone), c.email
      into v_con_company, v_con_address, v_con_contact, v_con_phone, v_con_email
      from public.clients c where c.id = q.consignee_id;
  end if;
  if v_con_company is null and q.consignee_lead_id is not null then
    select l.company, l.address, l.contact, coalesce(l.phone, l.company_phone), l.email
      into v_con_company, v_con_address, v_con_contact, v_con_phone, v_con_email
      from public.leads l where l.id = q.consignee_lead_id;
  end if;
  if v_con_company is null then
    select c.company, c.address, c.contact, coalesce(c.phone, c.company_phone), c.email
      into v_con_company, v_con_address, v_con_contact, v_con_phone, v_con_email
      from public.clients c where c.id = coalesce(q.client_id, j.client_id);
  end if;
  res := res || jsonb_build_object('delivery', jsonb_build_object(
    'company', v_con_company,
    'address', coalesce(nullif(btrim(coalesce(q.request_delivery, '')), ''), v_con_address),
    'contact', v_con_contact, 'phone', v_con_phone, 'email', v_con_email));

  res := res || jsonb_build_object(
    'packing', coalesce((
      select jsonb_agg(jsonb_build_object('length_cm', pk.length_cm, 'width_cm', pk.width_cm, 'height_cm', pk.height_cm,
                                          'actual_kg', pk.actual_kg, 'qty_pcs', pk.qty_pcs, 'qty_ctns', pk.qty_ctns, 'cbm', pk.cbm)
                       order by pk.position)
        from public.packing_list_items pk where pk.quote_id = qid), '[]'::jsonb),

    -- Their own buy lines (in the line's currency), as on our rate sheet to them.
    'charges', coalesce((
      select jsonb_agg(jsonb_build_object('category', l.category, 'code', l.code, 'description', l.description,
                                          'unit', l.unit, 'cur', l.cur, 'rate', l.buy,
                                          'qty', l.qty)
                       order by l.position)
        from public.quote_lines l
       where l.quote_id = qid and coalesce(l.buy, 0) > 0
         and case
               when l.category = 'Destination Handling and Delivery Charges' and coalesce(l.code, '') ~ '^(TR|WH)-' then 'transporter'
               when l.category in ('International Freight Charges', 'Ex-Works Charges', 'FOB Charges') then 'agent'
               when l.category = 'Destination Handling and Delivery Charges' then 'destination_agent'
               when l.category = 'Customs Clearance, VAT and Duty Charges' then 'clearing_agent'
             end = any (roles)), '[]'::jsonb),

    'documents', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'doc_type', d.doc_type, 'storage_path', d.storage_path,
                                          'size_bytes', d.size_bytes, 'created_at', d.created_at,
                                          'mine', d.from_partner_id in (select i.id from public.partner_identities() i))
                       order by d.created_at)
        from public.shipment_documents d
       where d.job_id in (j.id, j.master_job_id)
         and public.partner_can_open(d.storage_path)), '[]'::jsonb),

    'timeline', coalesce((
      select jsonb_agg(jsonb_build_object('step', t.step, 'done', t.done, 'planned_date', t.planned_date,
                                          'actual_date', t.actual_date)
                       order by t.sort_order)
        from public.job_timeline_steps t
       where t.job_id = j.id and not t.skipped), '[]'::jsonb),

    'messages', coalesce((
      select jsonb_agg(jsonb_build_object('id', m.id, 'direction', m.direction, 'body', m.body, 'created_at', m.created_at)
                       order by m.created_at)
        from public.job_partner_messages m
       where m.job_id = j.id and m.partner_id in (select i.id from public.partner_identities() i)), '[]'::jsonb),

    'tracking', (
      select jsonb_build_object('vessel_name', t.vessel_name, 'voyage', t.voyage, 'status', t.tracking_status,
                                'vessel_lat', t.vessel_lat, 'vessel_lon', t.vessel_lon, 'position_at', t.position_at,
                                'speed_kn', t.speed_kn, 'pol_lat', t.pol_lat, 'pol_lon', t.pol_lon,
                                'pod_lat', t.pod_lat, 'pod_lon', t.pod_lon, 'route_path', t.route_path,
                                'pol', t.pol, 'pod', t.pod, 'eta', t.eta, 'synced_at', t.synced_at,
                                'atd', t.atd, 'etd', coalesce(t.etd, j.etd), 'pod_ata', t.pod_ata, 'pod_eta', t.pod_eta)
        from public.job_tracking t
       where t.job_id = coalesce(j.master_job_id, j.id)
       order by t.synced_at desc nulls last limit 1),

    'history', coalesce((
      select jsonb_agg(jsonb_build_object('at', h.changed_at, 'status', h.status) order by h.changed_at desc)
        from public.job_status_history h where h.job_id = j.id), '[]'::jsonb)
  );
  res := res || jsonb_build_object('acceptance', public.partner_acceptance(p_job));
  if res ->> 'acceptance' <> 'accepted' then
    res := res - 'documents' - 'messages' - 'pickup' - 'delivery' - 'history';
  end if;
  return res;
end;
$function$;

CREATE OR REPLACE FUNCTION public.partner_shipments()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(x order by x ->> 'sort'), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'id', j.id,
      'sort', case when j.ops_completed_at is null and btrim(coalesce(j.shipment_status, '')) <> 'Delivered' then '0' else '1' end
              || coalesce(j.eta::text, j.etd::text, '9999'),
      'reference', j.reference,
      'shipment_kind', j.shipment_kind,
      'master_reference', (select m.reference from public.jobs m where m.id = j.master_job_id),
      'mode', j.mode,
      'origin', j.origin,
      'destination', j.destination,
      'incoterms', q.incoterms,
      'shipment_status', j.shipment_status,
      'ready_date', q.request_ready_date,
      'etd', j.etd,
      'eta', j.eta,
      'delivery_date', j.provisional_delivery_date,
      'awb_mbl', case when sv.svc <@ array['delivery'] then null else j.awb_mbl end,
      'container_no', j.container_no,
      'created_at', j.created_at,
      'container_type', j.container_type,
      'seal_no', j.seal_no,
      'house_no', j.house_no,
      'delivered_at', j.pod_delivered_at,
      'carrier_name', case when sv.svc <@ array['delivery'] then null else j.carrier_name end,
      'shipping_line', case when sv.svc <@ array['delivery'] then null else j.shipping_line end,
      'voyage_no', case when sv.svc <@ array['delivery'] then null else j.voyage_no end,
      'vessel_name', case when sv.svc <@ array['delivery'] then null else j.vessel_name end,
      'services', to_jsonb(sv.svc),
      'commodity', q.commodity,
      'packages', (select nullif(sum(p.qty_ctns), 0) from public.packing_list_items p where p.quote_id = j.quote_id),
      'gross_kg', (select nullif(sum(p.actual_kg * p.qty_ctns), 0) from public.packing_list_items p where p.quote_id = j.quote_id),
      'cbm', (select nullif(round(sum(coalesce(p.cbm, p.length_cm * p.width_cm * p.height_cm / 1000000.0) * p.qty_ctns), 3), 0) from public.packing_list_items p where p.quote_id = j.quote_id),
      -- 0309: party names, only once this supplier has accepted the shipment.
      'shipper_name', case when acc.ok then
        (select s.company from public.suppliers s where s.id = coalesce(j.supplier_id, eq.supplier_id)) end,
      'consignee_name', case when acc.ok then
        coalesce((select c.company from public.clients c where c.id = eq.consignee_id),
                 (select l.company from public.leads l where l.id = eq.consignee_lead_id),
                 (select c.company from public.clients c where c.id = coalesce(eq.client_id, j.client_id))) end,
      'tracking', (select jsonb_build_object('vessel_lat', t.vessel_lat, 'vessel_lon', t.vessel_lon, 'position_at', t.position_at,
                                             'pol_lat', t.pol_lat, 'pol_lon', t.pol_lon, 'pod_lat', t.pod_lat, 'pod_lon', t.pod_lon,
                                             'status', t.tracking_status)
                     from public.job_tracking t where t.job_id = coalesce(j.master_job_id, j.id)
                     order by t.synced_at desc nulls last limit 1),
      'completed', j.ops_completed_at is not null or btrim(coalesce(j.shipment_status, '')) = 'Delivered',
      'unread', (select count(*) from public.job_partner_messages m
                  where m.job_id = j.id and m.partner_id in (select i.id from public.partner_identities() i)
                    and m.direction = 'out' and m.read_at is null),
      -- What this partner still has to do.
      'action', case
        when 'forwarding' = any (sv.svc) then
          case when btrim(coalesce(j.shipment_status, '')) in ('', 'Created')
                 then 'Confirm the booking'
               when j.awb_mbl is null or j.etd is null
                 then 'Booking details missing'
          end
        when 'delivery' = any (sv.svc) then
          case when btrim(coalesce(j.shipment_status, '')) = 'Delivered' and j.pod_delivered_at is null
                 then 'Upload the POD'
               when btrim(coalesce(j.shipment_status, '')) = 'Released'
                 then 'Ready for delivery'
          end
        when 'destination' = any (sv.svc) then
          case when btrim(coalesce(j.shipment_status, '')) = 'Delivered' and j.pod_delivered_at is null
                 then 'Upload the POD'
          end
      end
    ) as x
    from public.jobs j
    left join public.quotes q on q.id = j.quote_id
    -- The quotation the parties come from: the job's own, else its master's.
    left join public.quotes eq on eq.id = coalesce(j.quote_id, (select m.quote_id from public.jobs m where m.id = j.master_job_id))
    cross join lateral (select public.partner_acceptance(j.id) = 'accepted' as ok) acc
    cross join lateral (select public.partner_job_services(j.id) as svc) sv
    where j.id in (select public.partner_job_ids())
      and (j.ops_completed_at is null or j.ops_completed_at > now() - interval '60 days')
  ) s;
$function$;

-- ---------- 4. The Service column, right after Shipment in the supplier layout ----------
update public.ui_default_table_prefs d
   set layout = jsonb_set(d.layout, '{order}', (
         select coalesce(jsonb_agg(x.v order by x.o), '[]'::jsonb)
           from (select e.v, e.o::numeric as o
                   from jsonb_array_elements(d.layout -> 'order') with ordinality e(v, o)
                 union all
                 select to_jsonb('service'::text),
                        coalesce((select e2.o from jsonb_array_elements(d.layout -> 'order') with ordinality e2(v, o)
                                   where e2.v = to_jsonb('shipment'::text)), 0) + 0.5) x)),
       updated_at = now()
 where d.audience = 'partner'
   and d.table_key in ('partner-jobs-all', 'partner-tracking')
   and jsonb_typeof(d.layout -> 'order') = 'array'
   and not (d.layout -> 'order' ? 'service');

notify pgrst, 'reload schema';
