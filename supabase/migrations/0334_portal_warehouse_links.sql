-- 0334: portal warehouse requests, the right link and the right number.
--
--   1. Notifications about a customer's pre-advice, release request or
--      service request open that list in Motion WMS, not Tasks & Notes.
--      Notifications already sent are corrected too.
--   2. New pre-advices (PA), release requests (RR) and service requests (VS)
--      get six random digits like shipments and quotations (PA482915), not a
--      count from 000001. Pre-advices still expected with an old number are
--      renumbered, with their task and notifications.
--
-- No emails or notifications are sent by this script.
-- Run in the Supabase SQL editor after 0333. Self-contained & idempotent.

begin;

-- ---------- 1. Links ----------
create or replace function public.ops_task_link(p_title text)
returns text language sql immutable set search_path = public as $$
  select case
    when p_title ~ 'Pre-advice PA[0-9]{6}' then '/wms?tab=receipt&view=expected'
    when p_title ~ 'Release request RR[0-9]{6}' then '/wms?tab=release&view=requests'
    when p_title ~ 'Service request VS[0-9]{6}' then '/wms?tab=billing&view=services'
    else '/ops?tab=tasks'
  end;
$$;

-- Patched as they are live: new task / customer request, and the
-- reminder / overdue / escalation notices.
do $do$
declare
  r record;
  def text;
begin
  for r in
    select * from (values
      ('public.ev_ops_tasks()', 'public.ops_task_link(new.title)'),
      ('private.tasks_tick()', 'public.ops_task_link(t.title)')
    ) v(fn, link)
  loop
    def := pg_get_functiondef(r.fn::regprocedure);
    if position('ops_task_link' in def) > 0 then
      continue;
    end if;
    if position($$'/ops?tab=tasks'$$ in def) = 0 then
      raise exception 'Task link not found in %, nothing changed', r.fn;
    end if;
    execute replace(def, $$'/ops?tab=tasks'$$, r.link);
  end loop;
end $do$;

-- ---------- 2. Numbers ----------
create or replace function public.wms_portal_ref(p_prefix text)
returns text language plpgsql volatile security definer set search_path = public as $$
declare
  ref text;
begin
  loop
    ref := p_prefix || (100000 + floor(random() * 900000))::int::text;
    exit when not exists (select 1 from public.wms_preadvices where preadvice_no = ref)
          and not exists (select 1 from public.wms_release_requests where request_no = ref)
          and not exists (select 1 from public.wms_service_requests where service_no = ref);
  end loop;
  return ref;
end;
$$;
revoke execute on function public.wms_portal_ref(text) from public, anon;
grant execute on function public.wms_portal_ref(text) to authenticated;

alter table public.wms_preadvices alter column preadvice_no set default public.wms_portal_ref('PA');
alter table public.wms_release_requests alter column request_no set default public.wms_portal_ref('RR');
alter table public.wms_service_requests alter column service_no set default public.wms_portal_ref('VS');

do $do$
declare
  p record;
  ref text;
begin
  for p in select id, preadvice_no, task_id from public.wms_preadvices
            where status = 'expected' and preadvice_no < 'PA100000'
  loop
    ref := public.wms_portal_ref('PA');
    update public.wms_preadvices set preadvice_no = ref where id = p.id;
    update public.ops_tasks set title = replace(title, p.preadvice_no, ref) where id = p.task_id;
    update public.notifications set title = replace(title, p.preadvice_no, ref)
     where title like '%' || p.preadvice_no || '%';
    update public.motion_events set title = replace(title, p.preadvice_no, ref)
     where title like '%' || p.preadvice_no || '%';
  end loop;
end $do$;

update public.notifications set link = public.ops_task_link(title)
 where link = '/ops?tab=tasks' and public.ops_task_link(title) <> '/ops?tab=tasks';

commit;

notify pgrst, 'reload schema';

-- The new number(s):
select preadvice_no, status, supplier, eta from public.wms_preadvices order by created_at desc;
