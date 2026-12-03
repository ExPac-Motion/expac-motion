-- =====================================================================
-- 0305 Top bar counts: Quotations and Shipments
-- =====================================================================
-- nav_counts() gains two counts for the top bar:
--   * quotes_not_won: every quotation except accepted and completed ones
--     (open, sent and not proceeding);
--   * jobs_not_delivered: every shipment that is not Ops Complete and not
--     delivered (shipment status or milestone "Delivered").
-- Everything else is exactly as the live 0199 version.
--
-- Run in the Supabase SQL editor. Safe to run more than once.
-- =====================================================================

create or replace function public.nav_counts()
returns jsonb language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'jobs_active',     (select count(*) from public.jobs j where j.ops_completed_at is null),
    'jobs_air',        (select count(*) from public.jobs j where j.ops_completed_at is null and j.mode like 'Air%'),
    'jobs_courier',    (select count(*) from public.jobs j where j.ops_completed_at is null and j.mode like 'Courier%'),
    'jobs_sea',        (select count(*) from public.jobs j where j.ops_completed_at is null and j.mode like 'Sea%'),
    'jobs_road',       (select count(*) from public.jobs j where j.ops_completed_at is null and j.mode like 'Road%'),
    'jobs_not_delivered', (select count(*) from public.jobs j
                            where j.ops_completed_at is null
                              and coalesce(j.shipment_status, '') <> 'Delivered'
                              and coalesce(j.milestone, '') <> 'Delivered'),
    'quotes_open',     (select count(*) from public.quotes q where q.status = 'open'),
    'quotes_sent',     (select count(*) from public.quotes q where q.status = 'sent'),
    'quotes_accepted', (select count(*) from public.quotes q where q.status = 'accepted'),
    'quotes_not_won',  (select count(*) from public.quotes q where q.status not in ('accepted', 'completed')),
    'quotes_bdr',      (select count(*) from public.quotes q
                         where q.status = 'open' and q.bdr_requested_at is not null
                           and not exists (select 1 from public.quote_lines ql where ql.quote_id = q.id)),
    'tasks_open',      (select count(*) from public.ops_tasks t where t.status <> 'done'),
    'chat_unread',     (select count(*) from public.client_chat c where c.direction = 'in' and c.read_at is null),
    'portal_pending',  (select count(*) from public.profiles p where p.portal_status = 'pending' and public.is_staff()),
    'leads_total',     (select count(*) from public.leads l where l.promoted_client_id is null),
    'clients_total',   (select count(*) from public.clients),
    'suppliers_total', (select count(*) from public.suppliers),
    'bdr_quotes_open', (select count(*) from public.bdr_quotes b where b.status in ('open', 'sent'))
  );
$$;
grant execute on function public.nav_counts() to authenticated;

notify pgrst, 'reload schema';
