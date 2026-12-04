-- 0315: Customer Portal › Shipments, more columns in Table settings.
-- client_jobs as live, plus (appended, so the existing columns keep their
-- place): voyage, container type, master shipment number, incoterms,
-- commodity, consignee, packages, gross kg, CBM. A house without its own
-- quotation reads its master's. Same customer scoping (my_client_id()).
--
-- Run in the Supabase SQL editor after 0314. Self-contained & idempotent.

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
          from public.packing_list_items p where p.quote_id = q.id) as cbm
  from public.jobs j
  left join public.suppliers s on s.id = j.supplier_id
  left join public.quotes q on q.id = coalesce(j.quote_id, (select m.quote_id from public.jobs m where m.id = j.master_job_id))
 where j.client_id = public.my_client_id();

grant select on public.client_jobs to authenticated;

notify pgrst, 'reload schema';
