-- =====================================================================
-- 0309 Supplier Portal: shipper and consignee name on the shipment grids
-- =====================================================================
-- partner_shipments() (re-emitted from 0275) also returns 'shipper_name'
-- and 'consignee_name', so the Supplier Portal's Shipments and Live
-- Tracking grids can offer them under Table settings. The names follow the
-- shipment page (0303):
--   * Shipper: the shipment's supplier, else the quotation's;
--   * Consignee: the quotation's consignee customer / lead, else the
--     customer.
-- A house without its own quotation reads the master's. As on the shipment
-- page, both names stay hidden until this supplier has accepted the
-- shipment. Scoping is unchanged: partner_job_ids() (which also applies
-- the compliance gate) decides which shipments come back.
--
-- Run in the Supabase SQL editor after 0308. Self-contained & idempotent.
-- =====================================================================

create or replace function public.partner_shipments()
returns jsonb language sql stable security definer set search_path = public as $$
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
      'awb_mbl', case when public.my_partner_kind() = 'transporter' then null else j.awb_mbl end,
      'container_no', j.container_no,
      'created_at', j.created_at,
      'container_type', j.container_type,
      'seal_no', j.seal_no,
      'house_no', j.house_no,
      'delivered_at', j.pod_delivered_at,
      'carrier_name', case when public.my_partner_kind() = 'transporter' then null else j.carrier_name end,
      'shipping_line', case when public.my_partner_kind() = 'transporter' then null else j.shipping_line end,
      'voyage_no', case when public.my_partner_kind() = 'transporter' then null else j.voyage_no end,
      'vessel_name', case when public.my_partner_kind() = 'transporter' then null else j.vessel_name end,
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
                  where m.job_id = j.id and m.partner_id = public.my_partner_id()
                    and m.direction = 'out' and m.read_at is null),
      -- What this partner still has to do.
      'action', case public.my_partner_kind()
        when 'agent' then
          case when btrim(coalesce(j.shipment_status, '')) in ('', 'Created')
                 then 'Confirm the booking'
               when j.awb_mbl is null or j.etd is null
                 then 'Booking details missing'
          end
        when 'transporter' then
          case when btrim(coalesce(j.shipment_status, '')) = 'Delivered' and j.pod_delivered_at is null
                 then 'Upload the POD'
               when btrim(coalesce(j.shipment_status, '')) = 'Released'
                 then 'Ready for delivery'
          end
        when 'destination_agent' then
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
    where j.id in (select public.partner_job_ids())
      and (j.ops_completed_at is null or j.ops_completed_at > now() - interval '60 days')
  ) s;
$$;

notify pgrst, 'reload schema';
