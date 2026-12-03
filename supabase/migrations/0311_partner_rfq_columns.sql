-- 0311: Supplier Portal › Quotes, more columns in Table settings.
-- partner_rfqs() as live, plus the cargo of the request (commodity, ready
-- date, container type, packages, gross kg, CBM), ExPac's note on the
-- request and how many charges were asked for. Still no customer, shipper
-- or consignee on a rate request (0241). Scoping unchanged. Also clears the
-- staff note automatic requests briefly carried (see the end).
--
-- Run in the Supabase SQL editor after 0310. Self-contained & idempotent.

CREATE OR REPLACE FUNCTION public.partner_rfqs()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(jsonb_agg(x order by x ->> 'sort' desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
      'id', r.id,
      'sort', coalesce(r.sent_at, f.created_at)::text,
      'token', r.token,
      'rfq_number', 'RFQ-' || q.reference,
      'reference', q.reference,
      'mode', q.mode,
      'origin', q.origin,
      'destination', q.destination,
      'incoterms', q.incoterms,
      'reply_by', f.reply_by,
      'sent_at', coalesce(r.sent_at, f.created_at),
      'status', r.status,
      'responded_at', r.responded_at,
      'validity', r.validity,
      'transit_time', r.transit_time,
      'remarks', r.remarks,
      -- 0311: more columns for Table settings (cargo, no parties).
      'expac_notes', f.notes,
      'charges_requested', jsonb_array_length(coalesce(f.charges, '[]'::jsonb)),
      'commodity', q.commodity,
      'ready_date', q.request_ready_date,
      'container_type', q.container_type,
      'packages', (select nullif(sum(p.qty_ctns), 0) from public.packing_list_items p where p.quote_id = q.id),
      'gross_kg', (select nullif(sum(p.actual_kg * p.qty_ctns), 0) from public.packing_list_items p where p.quote_id = q.id),
      'cbm', (select nullif(round(sum(coalesce(p.cbm, p.length_cm * p.width_cm * p.height_cm / 1000000.0) * p.qty_ctns), 3), 0)
                from public.packing_list_items p where p.quote_id = q.id),
      'rates', coalesce((
        select jsonb_agg(jsonb_build_object('code', rr.code, 'description', rr.description, 'unit', rr.unit,
                                            'cur', rr.cur, 'rate', rr.rate, 'min_charge', rr.min_charge, 'remarks', rr.remarks)
                         order by rr.position)
          from public.quote_rfq_rates rr where rr.recipient_id = r.id), '[]'::jsonb)
    ) as x
    from public.quote_rfq_recipients r
    join public.quote_rfqs f on f.id = r.rfq_id
    join public.quotes q on q.id = f.quote_id
    where public.my_partner_id() is not null
      and f.partner_kind = public.my_partner_kind()
      and (r.partner_id = public.my_partner_id()
           or (r.partner_id is null and public.my_partner_email() <> '' and lower(btrim(r.email)) = public.my_partner_email()))
      and coalesce(r.sent_at, f.created_at) > now() - interval '120 days'
  ) s;
$function$;

revoke execute on function public.partner_rfqs() from public, anon;
grant execute on function public.partner_rfqs() to authenticated;

-- Automatic portal requests (PR #122) briefly carried a staff note that the
-- agent's reply page shows as 'Notes from ExPac'; clear it.
update public.quote_rfqs set notes = null
 where notes = 'Sent on the Supplier Portal when the quote was saved with this agent.';

notify pgrst, 'reload schema';
