-- 0332: ETB, the Estimated Berth Date published by Transnet (sea shipments).
-- A plain date typed in by hand on the shipment; no feed yet. Shown between
-- ETA and PDD for staff, customers, suppliers and on public tracking.
-- A master's ETB flows down to its houses, exactly like its ETA. Changing it
-- sends no notifications and no emails.
--
-- The four existing functions are patched as they are live: one line added
-- after ETA. If a line is not found the script stops and changes nothing.
--
-- Run in the Supabase SQL editor after 0331. Self-contained & idempotent.

begin;

alter table public.jobs add column if not exists etb date;
comment on column public.jobs.etb is 'Estimated Berth Date as published by Transnet, entered by hand (0332)';

do $do$
declare
  r record;
  def text;
begin
  for r in
    select * from (values
      ('public.jobs_master_flow_down()', E'    eta            = new.eta\n', E'    eta            = new.eta,\n    etb            = new.etb\n'),
      ('public.jobs_master_flow_down()', 'h.etd, h.eta)', 'h.etd, h.eta, h.etb)'),
      ('public.jobs_master_flow_down()', 'new.etd, new.eta)', 'new.etd, new.eta, new.etb)'),
      ('public.jobs_master_link()', E'    new.eta            := coalesce(m.eta, new.eta);\n',
        E'    new.eta            := coalesce(m.eta, new.eta);\n    new.etb            := coalesce(m.etb, new.etb);\n'),
      ('public.partner_shipment(uuid)', E'    ''eta'', j.eta,\n', E'    ''eta'', j.eta,\n    ''etb'', j.etb,\n'),
      ('public.partner_shipments()', E'      ''eta'', j.eta,\n', E'      ''eta'', j.eta,\n      ''etb'', j.etb,\n'),
      ('public.track_shipment(text, text)', E'    ''pdd'', j.provisional_delivery_date::text,\n',
        E'    ''etb'', j.etb::text,\n    ''pdd'', j.provisional_delivery_date::text,\n')
    ) as v(fn, was, now_is)
  loop
    def := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    if position(r.now_is in def) > 0 then
      continue; -- already done
    end if;
    if (length(def) - length(replace(def, r.was, ''))) / length(r.was) <> 1 then
      raise exception '0332: expected one "%" in %, nothing was changed', btrim(r.was), r.fn;
    end if;
    execute replace(def, r.was, r.now_is);
  end loop;
end;
$do$;

drop trigger if exists trg_jobs_master_flow_down on public.jobs;
create trigger trg_jobs_master_flow_down
  after update of vessel_name, voyage_no, vessel_mmsi, container_no, container_type, shipping_line,
                  carrier_name, scac, awb_mbl, etd, eta, etb, reference, mode
  on public.jobs for each row execute function public.jobs_master_flow_down();

-- Customer Portal: client_jobs as live (0315), plus etb at the end.
create or replace view public.client_jobs
with (security_barrier = true) as
select j.id,
       j.reference,
       j.client_id,
       j.mode,
       j.milestone,
       j.shipment_status,
       j.awb_mbl,
       j.container_no,
       j.shipping_line,
       j.vessel_name,
       j.carrier_name,
       j.provisional_delivery_date,
       j.etd,
       j.eta,
       j.origin,
       j.destination,
       j.created_at,
       s.company as supplier_company,
       j.po_no,
       j.pod_signed_by,
       j.pod_delivered_at,
       j.quote_id,
       j.shipment_kind,
       j.master_job_id,
       j.house_no,
       j.clearance_basis,
       j.seal_no,
       j.manual_legs,
       -- 0315
       j.voyage_no,
       j.container_type,
       (select m.reference from public.jobs m where m.id = j.master_job_id) as master_reference,
       q.incoterms,
       q.commodity,
       coalesce((select cc.company from public.client_consignees cc where cc.id = q.client_consignee_id),
                (select c.company from public.clients c where c.id = q.consignee_id),
                (select l.company from public.leads l where l.id = q.consignee_lead_id)) as consignee_company,
       (select nullif(sum(p.qty_ctns), 0) from public.packing_list_items p where p.quote_id = q.id) as packages,
       (select nullif(sum(p.actual_kg * p.qty_ctns), 0) from public.packing_list_items p where p.quote_id = q.id) as gross_kg,
       (select nullif(round(sum(coalesce(p.cbm, p.length_cm * p.width_cm * p.height_cm / 1000000.0) * p.qty_ctns), 3), 0)
          from public.packing_list_items p where p.quote_id = q.id) as cbm,
       -- 0332
       j.etb
  from public.jobs j
  left join public.suppliers s on s.id = j.supplier_id
  left join public.quotes q on q.id = coalesce(j.quote_id, (select m.quote_id from public.jobs m where m.id = j.master_job_id))
 where j.client_id = public.my_client_id();

grant select on public.client_jobs to authenticated;

notify pgrst, 'reload schema';

commit;

-- Check: one row, every value should be true.
select exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'jobs' and column_name = 'etb') as jobs_etb,
       exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'client_jobs' and column_name = 'etb') as portal_etb,
       pg_get_functiondef('public.jobs_master_flow_down()'::regprocedure) like '%new.etb)%' as houses_etb,
       pg_get_functiondef('public.jobs_master_link()'::regprocedure) like '%m.etb%' as join_etb,
       pg_get_functiondef('public.partner_shipment(uuid)'::regprocedure) like '%j.etb%' as supplier_etb,
       pg_get_functiondef('public.partner_shipments()'::regprocedure) like '%j.etb%' as supplier_list_etb,
       pg_get_functiondef('public.track_shipment(text, text)'::regprocedure) like '%j.etb%' as tracking_etb;
