-- =====================================================================
-- 0274 Suppliers: a shipment past "Created" counts as accepted
-- =====================================================================
-- A supplier only counted as having accepted a shipment once they clicked
-- Accept on the Supplier Portal. When ExPac books the shipment (status
-- Booked or anything after Created), the supplier has accepted it in
-- practice, so:
--   * partner_acceptance() is 'accepted' for a shipment (or its master)
--     whose status is past Created, so the portal stops asking and every
--     "accept first" guard lets the supplier work on it;
--   * a trigger records the acceptance (job_partner_assignments, reason
--     "Booked by ExPac") for the shipment's suppliers when its status moves
--     past Created, so ExPac's Partners tab shows Accepted too;
--   * shipments already past Created are backfilled the same way.
-- A supplier who declined stays declined.
--
-- Run in the Supabase SQL editor after 0273. Self-contained & idempotent.
-- =====================================================================

create or replace function public.job_past_created(p_status text)
returns boolean language sql immutable as $$
  select btrim(coalesce(p_status, '')) not in ('', 'Created');
$$;

-- Re-emitted from 0249.
create or replace function public.partner_acceptance(p_job uuid)
returns text language sql stable security definer set search_path = public as $$
  select case
    when exists (
      select 1 from public.job_partner_assignments a
       where a.partner_kind = public.my_partner_kind()
         and a.partner_id = public.my_partner_id()
         and a.status = 'accepted'
         and a.job_id in (p_job, (select j.master_job_id from public.jobs j where j.id = p_job)))
      then 'accepted'
    when not exists (
      select 1 from public.job_partner_assignments a
       where a.partner_kind = public.my_partner_kind()
         and a.partner_id = public.my_partner_id()
         and a.status = 'declined'
         and a.job_id = p_job)
     and exists (
      select 1 from public.jobs j
        left join public.jobs m on m.id = j.master_job_id
       where j.id = p_job
         and (public.job_past_created(j.shipment_status) or public.job_past_created(m.shipment_status)))
      then 'accepted'
    else 'pending' end;
$$;
revoke execute on function public.partner_acceptance(uuid) from public, anon;
grant execute on function public.partner_acceptance(uuid) to authenticated;

-- Record "accepted" for the shipment's suppliers (quote partners and the
-- customs file's clearing agent); declines are left alone.
create or replace function public.accept_job_partners(p_job uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.job_partner_assignments (job_id, partner_kind, partner_id, status, reason, responded_by)
  select p_job, x.kind, x.id, 'accepted', p_reason, null
    from public.jobs j
    join public.quotes q on q.id = j.quote_id
    cross join lateral (values
      ('agent', q.agent_id),
      ('transporter', q.transporter_id),
      ('clearing_agent', coalesce((select cf.clearing_agent_id from public.customs_files cf where cf.job_id = j.id), q.clearing_agent_id)),
      ('destination_agent', q.destination_agent_id)) as x(kind, id)
   where j.id = p_job and x.id is not null
  on conflict (job_id, partner_kind, partner_id) do nothing;
end;
$$;
revoke execute on function public.accept_job_partners(uuid, text) from public, anon, authenticated;

create or replace function public.jobs_booked_accepts()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.job_past_created(new.shipment_status)
     and (tg_op = 'INSERT' or not public.job_past_created(old.shipment_status)) then
    perform public.accept_job_partners(new.id, 'Booked by ExPac');
  end if;
  return null;
end;
$$;
drop trigger if exists trg_jobs_booked_accepts on public.jobs;
create trigger trg_jobs_booked_accepts after insert or update of shipment_status on public.jobs
  for each row execute function public.jobs_booked_accepts();

-- Shipments already past Created.
do $$
declare r record;
begin
  for r in select id from public.jobs where public.job_past_created(shipment_status) loop
    perform public.accept_job_partners(r.id, 'Booked by ExPac');
  end loop;
end $$;

notify pgrst, 'reload schema';
