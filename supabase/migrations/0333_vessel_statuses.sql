-- 0333: three sea shipment statuses after "Arrived at port" and before
-- "Discharged": Vessel Berthed, Vessel Working, Vessel Complete.
-- All three count as the Arrived milestone. Sea shipments only.
--
-- The five existing functions are patched as they are live. If a list is not
-- found the script stops and changes nothing. Then every sea shipment's
-- timeline gets the new steps in place (ticked, without a date, where the
-- shipment is already past them); existing steps, dates and statuses stay.
-- No status changes, so no notifications and no emails.
--
-- Run in the Supabase SQL editor after 0332. Self-contained & idempotent.

begin;

do $do$
declare
  r record;
  def text;
begin
  for r in
    select * from (values
      ('public.job_timeline_template(text)', $$'Arrived', 'Unloaded',$$,
        $$'Arrived', 'Vessel Berthed', 'Vessel Working', 'Vessel Complete', 'Unloaded',$$),
      ('public.ai_status_rank(text)', $$'Arrived', 'Unloaded',$$,
        $$'Arrived', 'Vessel Berthed', 'Vessel Working', 'Vessel Complete', 'Unloaded',$$),
      ('public.customs_eligible(public.jobs)', $$'Arrived', 'Unloaded',$$,
        $$'Arrived', 'Vessel Berthed', 'Vessel Working', 'Vessel Complete', 'Unloaded',$$),
      ('public.shipment_status_rank(text)', $$'arrived', 'unloaded',$$,
        $$'arrived', 'vessel berthed', 'vessel working', 'vessel complete', 'unloaded',$$),
      ('public.milestone_for_status(text)', $$when 'Unloaded' then 'Arrived'$$,
        $$when 'Vessel Berthed' then 'Arrived'
    when 'Vessel Working' then 'Arrived'
    when 'Vessel Complete' then 'Arrived'
    when 'Unloaded' then 'Arrived'$$)
    ) as v(fn, was, now_is)
  loop
    def := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    if position('vessel berthed' in lower(def)) > 0 then
      continue; -- already done
    end if;
    if (length(def) - length(replace(def, r.was, ''))) / length(r.was) <> 1 then
      raise exception '0333: expected one "%" in %, nothing was changed', r.was, r.fn;
    end if;
    execute replace(def, r.was, replace(r.now_is, E'\r\n', E'\n'));
  end loop;
end;
$do$;

do $do$
declare
  r record;
begin
  for r in select id from public.jobs where mode like 'Sea%' loop
    perform public.job_timeline_seed(r.id);
  end loop;
end;
$do$;

notify pgrst, 'reload schema';

commit;

-- Check: sea_steps 20, sea_shipments = with_new_steps, the rest true.
select cardinality(public.job_timeline_template('Sea Freight (FCL)')) as sea_steps,
       (select count(*) from public.jobs where mode like 'Sea%') as sea_shipments,
       (select count(*) from public.job_timeline_steps where step = 'Vessel Berthed') as with_new_steps,
       public.shipment_status_rank('Vessel Complete') between public.shipment_status_rank('Arrived') and public.shipment_status_rank('Unloaded') as rank_ok,
       public.ai_status_rank('Vessel Complete') between public.ai_status_rank('Arrived') and public.ai_status_rank('Unloaded') as ai_rank_ok,
       public.milestone_for_status('Vessel Working') = 'Arrived' as milestone_ok,
       pg_get_functiondef('public.customs_eligible(public.jobs)'::regprocedure) like '%Vessel Berthed%' as customs_ok;
