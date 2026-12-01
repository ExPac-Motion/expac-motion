-- =====================================================================
-- 0270 Customs: "Not clearing this shipment"
-- =====================================================================
-- Not every shipment needs an ExPac customs clearance: a full-service DDP
-- delivery is cleared by the agent. jobs.no_customs takes a shipment off
-- the Customs (Clearance) board:
--   * customs_eligible() is false for it, so no customs file opens;
--   * an open file closes, with "Not clearing: <reason>" in its history;
--   * unticking it brings the shipment back (the file reopens).
--
-- Run in the Supabase SQL editor after 0269. Self-contained & idempotent.
-- =====================================================================

alter table public.jobs add column if not exists no_customs boolean not null default false;
alter table public.jobs add column if not exists no_customs_reason text;

-- Re-emitted from 0236 with no_customs.
create or replace function public.customs_eligible(j public.jobs)
returns boolean language sql stable security definer set search_path = public as $$
  select (j.mode like 'Air%' or j.mode like 'Sea%')
     and not coalesce(j.no_customs, false)
     and btrim(coalesce(j.shipment_status, '')) in ('In Transit', 'Clearance Started', 'Arrived', 'Unloaded', 'Customs', 'Detained')
     and j.ops_completed_at is null
     and not (coalesce(j.shipment_kind, 'direct') = 'master' and j.clearance_basis = 'house')
     and not (coalesce(j.shipment_kind, 'direct') = 'house' and exists (
       select 1 from public.jobs m where m.id = j.master_job_id and m.clearance_basis = 'master'));
$$;

-- Re-emitted from 0230: also closes the file when the shipment is marked not cleared by ExPac.
create or replace function public.customs_on_job()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  f public.customs_files%rowtype;
  agent uuid;
begin
  select * into f from public.customs_files where job_id = new.id;
  if public.customs_eligible(new) then
    if f.id is null then
      agent := public.customs_agent_for(new.quote_id);
      insert into public.customs_files (job_id, clearing_agent_id) values (new.id, agent) returning * into f;
      insert into public.customs_events (file_id, kind, stage, note, by)
        values (f.id, 'opened', 'docs_pending', 'Shipment ' || btrim(new.shipment_status), auth.uid());
      perform public.customs_refresh(f.id);
    elsif f.closed_at is not null then
      update public.customs_files set closed_at = null where id = f.id;
      insert into public.customs_events (file_id, kind, note, by)
        values (f.id, 'reopened',
                case when tg_op = 'UPDATE' and old.no_customs and not new.no_customs
                     then 'Back to ExPac clearing'
                     else 'Shipment back to ' || btrim(new.shipment_status) end,
                auth.uid());
    end if;
  elsif f.id is not null and f.closed_at is null and coalesce(new.no_customs, false) then
    update public.customs_files set closed_at = now() where id = f.id;
    insert into public.customs_events (file_id, kind, note, by)
      values (f.id, 'closed', 'Not clearing: ' || coalesce(nullif(btrim(new.no_customs_reason), ''), 'no ExPac clearance needed'), auth.uid());
  elsif f.id is not null and f.closed_at is null and (public.customs_past(new) or new.ops_completed_at is not null) then
    if public.customs_past(new) and f.stage <> 'cleared' then
      update public.customs_files set stage = 'cleared' where id = f.id;
    end if;
    update public.customs_files set closed_at = now() where id = f.id;
    insert into public.customs_events (file_id, kind, note, by)
      values (f.id, 'closed', case when new.ops_completed_at is not null and not public.customs_past(new)
                                   then 'Shipment completed' else 'Shipment ' || btrim(new.shipment_status) end, auth.uid());
  end if;
  return null;
end;
$$;

drop trigger if exists trg_customs_on_job on public.jobs;
create trigger trg_customs_on_job
  after insert or update of shipment_status, mode, ops_completed_at, clearance_basis, no_customs
  on public.jobs for each row execute function public.customs_on_job();

notify pgrst, 'reload schema';
