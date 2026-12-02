-- =====================================================================
-- 0293 Motion AI server-side guards (Operations v2, PR 2)
-- =====================================================================
-- Enforced in the database, not left to the instructions:
--   * ai_set_shipment_status (Motion AI's only way to change a status):
--       - the status must be one of Motion's statuses;
--       - forward only (skipping steps is fine); a backwards move is a
--         person's change on the board. Undo of Motion AI's own change is
--         the one exception (p_undo, only back to the status it replaced);
--       - Delivered needs a "Proof of Delivery" document on the shipment;
--       - a completed shipment can't be changed.
--   * ai_actions.dedupe_key + a unique index over waiting (pending)
--     actions: the same task / note / status change can't be waiting twice.
--   * The Operations instructions get the "Destination Received" status
--     (0278) and the labels the board shows.
--
-- Run in the Supabase SQL editor after 0292. Idempotent.
-- =====================================================================

begin;

-- Motion's statuses in order (SHIPMENT_STATUSES in src/lib/types.ts).
create or replace function public.ai_status_rank(p_status text)
returns int language sql immutable set search_path = public as $$
  select array_position(array[
    'Created', 'Booked', 'Vessel Booked', 'Flight Booked', 'Collected', 'Received', 'Loaded',
    'Departed', 'In Transit', 'Clearance Started', 'Arrived', 'Unloaded', 'Destination Received',
    'Customs', 'Detained', 'Released', 'On-Delivery', 'Delivered'
  ]::text[], btrim(coalesce(p_status, '')));
$$;

drop function if exists public.ai_set_shipment_status(uuid, text, text);
create or replace function public.ai_set_shipment_status(
  p_job uuid, p_status text, p_note text default null, p_undo_from text default null
)
returns text language plpgsql security invoker set search_path = public as $$
declare
  st   text := btrim(coalesce(p_status, ''));
  j    public.jobs%rowtype;
  cur  int;
  nxt  int;
  ms   text;
begin
  if st = '' then
    raise exception 'A status is required.';
  end if;
  nxt := public.ai_status_rank(st);
  if nxt is null then
    raise exception '"%" is not a shipment status.', st;
  end if;
  -- Row lock: the checks and the change see the same shipment.
  select * into j from public.jobs where id = p_job for update;
  if not found then
    raise exception 'Shipment not found or not allowed.';
  end if;
  if j.ops_completed_at is not null then
    raise exception '% is completed; its status can''t be changed by Motion AI.', j.reference;
  end if;
  if coalesce(j.shipment_status, '') = st then
    raise exception '% is already "%".', j.reference, st;
  end if;
  cur := public.ai_status_rank(j.shipment_status);
  if p_undo_from is not null then
    -- Undo of Motion AI's own change: only while the shipment is still on it.
    if coalesce(j.shipment_status, '') <> p_undo_from then
      raise exception '% has moved on to "%" since; change it on the board instead.', j.reference, coalesce(j.shipment_status, 'no status');
    end if;
  elsif cur is not null and nxt < cur then
    raise exception '% is "%"; Motion AI only moves a status forward. A backwards change is made on the board.',
      j.reference, j.shipment_status;
  end if;
  if st = 'Delivered' and p_undo_from is null and not exists (
    select 1 from public.shipment_documents d where d.job_id = p_job and d.doc_type = 'Proof of Delivery'
  ) then
    raise exception '% has no Proof of Delivery document; upload the POD before setting Delivered.', j.reference;
  end if;
  perform set_config('motion_ai.acting', 'on', true);
  ms := public.milestone_for_status(st);
  update public.jobs set shipment_status = st, milestone = coalesce(ms, milestone) where id = p_job;
  insert into public.job_events (job_id, milestone, note)
  select p_job, x.milestone, coalesce(p_note, 'Shipment Status set to "' || st || '"')
    from public.jobs x where x.id = p_job;
  return st;
end;
$$;
revoke execute on function public.ai_set_shipment_status(uuid, text, text, text) from public, anon;
grant execute on function public.ai_set_shipment_status(uuid, text, text, text) to authenticated, service_role;

-- Duplicate prevention: one waiting action per dedupe key and bot.
alter table public.ai_actions add column if not exists dedupe_key text;
create unique index if not exists ai_actions_pending_dedupe
  on public.ai_actions (bot_key, dedupe_key)
  where status = 'pending' and dedupe_key is not null;

-- Instructions: the Destination Received status and the board's labels.
update public.ai_bots
   set system_prompt = replace(system_prompt,
         'Arrived, Unloaded, Customs, Detained, Released, On-Delivery, Delivered.',
         'Arrived, Unloaded, Destination Received, Customs, Detained, Released, On-Delivery, Delivered. On the board "Received" shows as "Received at Origin CFS" and "Destination Received" as "Received at Destination CFS"; use the stored names with update_shipment_status.'),
       updated_at = now()
 where key = 'ops' and system_prompt not like '%Destination Received%';

commit;

notify pgrst, 'reload schema';
