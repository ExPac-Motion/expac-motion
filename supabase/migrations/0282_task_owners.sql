-- =====================================================================
-- 0282 Every task has an owner (docs/tasks-notes-notifications-design.md, step 2)
-- =====================================================================
-- Automatic tasks were never assigned to anyone. From now on a task saved
-- without an assignee gets one:
--   * a task a staff member adds themselves                -> that person
--   * Invoice due / Draft invoice / Supplier invoice       -> Accounts default
--   * Release request / Pre-advice / Service request       -> Warehouse default
--   * Credit application                                   -> Management default
--   * anything else, first that applies:
--       shipment owner, quote's sales person, lead's sales person,
--       customer's sales person, then Sales default (no shipment) or
--       Support default (shipment)
-- A department default that isn't set falls back to that department's
-- manager; if neither is set the task stays in the Unassigned queue.
-- ops_tasks.department records the department a task was routed to.
-- Open tasks without an owner are assigned now, quietly (no "task for you"
-- flood).
--
-- Run in the Supabase SQL editor after 0281. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.ops_tasks add column if not exists department text
  check (department is null or department in ('management', 'support', 'sales', 'accounts', 'bdr', 'warehouse'));

-- The department's default person, else its manager.
create or replace function public.department_person(p_dept text)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(public.staff_or_null(d.default_user_id), public.staff_or_null(d.manager_user_id))
    from public.department_defaults d where d.department = p_dept;
$$;

-- Who a task belongs to when nobody was picked.
create or replace function public.task_default_owner(
  p_title text, p_job uuid, p_quote uuid, p_lead uuid, p_client uuid,
  out owner uuid, out dept text)
language plpgsql stable security definer set search_path = public as $$
declare
  t text := btrim(coalesce(p_title, ''));
begin
  dept := case
    when t like 'Invoice due:%' or t like 'Draft invoice waiting:%' or t like 'Supplier invoice%' then 'accounts'
    when t like 'Release request%' or t like 'Pre-advice%' or t like 'Service request%' then 'warehouse'
    when t like 'Credit application%' then 'management'
  end;
  if dept is not null then
    owner := public.department_person(dept);
    return;
  end if;
  owner := coalesce(
    (select public.staff_or_null(j.ops_owner_id) from public.jobs j where j.id = p_job),
    (select public.staff_or_null(q.sales_person_id) from public.quotes q
      where q.id = coalesce(p_quote, (select j.quote_id from public.jobs j where j.id = p_job))),
    (select public.staff_or_null(l.sales_person_id) from public.leads l where l.id = p_lead),
    (select public.staff_or_null(c.sales_person_id) from public.clients c
      where c.id = coalesce(p_client, (select j.client_id from public.jobs j where j.id = p_job))));
  if owner is null then
    dept := case when p_job is null then 'sales' else 'support' end;
    owner := public.department_person(dept);
  end if;
end;
$$;

create or replace function public.ops_tasks_default_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d record;
begin
  if new.kind <> 'task' or new.assigned_to is not null then
    return new;
  end if;
  -- Added by hand by a staff member: theirs.
  if pg_trigger_depth() = 1 and not coalesce(new.from_portal, false) and public.staff_or_null(auth.uid()) is not null then
    new.assigned_to := auth.uid();
    return new;
  end if;
  select * into d from public.task_default_owner(new.title, new.job_id, new.quote_id, new.lead_id, new.client_id);
  new.assigned_to := d.owner;
  new.department := coalesce(new.department, d.dept);
  return new;
end;
$$;
drop trigger if exists trg_ops_tasks_default_owner on public.ops_tasks;
create trigger trg_ops_tasks_default_owner before insert on public.ops_tasks
  for each row execute function public.ops_tasks_default_owner();

-- Re-emitted from 0281: quiet while this migration assigns existing tasks.
create or replace function public.ev_ops_tasks()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  ref text := (select j.reference from public.jobs j where j.id = new.job_id);
begin
  if coalesce(current_setting('motion.quiet', true), '') = 'on' then
    return null;
  end if;
  if tg_op = 'INSERT' and coalesce(new.from_portal, false) then
    perform public.motion_emit('customer.request',
                               'Customer ' || case when new.kind = 'note' then 'note' else 'request' end
                               || coalesce(' on ' || ref, '') || ', ' || new.title,
                               '/ops?tab=tasks', p_job => new.job_id, p_client => new.client_id,
                               p_record_kind => 'task', p_record_id => new.id);
  end if;
  if new.kind = 'task' and new.status <> 'done' and new.assigned_to is not null
     and (tg_op = 'INSERT' or old.assigned_to is distinct from new.assigned_to) then
    perform public.motion_emit('task.assigned', 'Task for you: ' || new.title || coalesce(' (' || ref || ')', ''),
                               '/ops?tab=tasks', p_job => new.job_id, p_client => new.client_id, p_quote => new.quote_id,
                               p_lead => new.lead_id, p_users => array[new.assigned_to],
                               p_priority => case when new.priority = 'high' then 'high' end,
                               p_record_kind => 'task', p_record_id => new.id);
  end if;
  return null;
end;
$$;

-- Open tasks without an owner: assign them now, without notifications.
select set_config('motion.quiet', 'on', true);
do $$
declare
  t record;
  d record;
begin
  for t in select id, title, job_id, quote_id, lead_id, client_id
             from public.ops_tasks
            where kind = 'task' and status <> 'done' and assigned_to is null
  loop
    select * into d from public.task_default_owner(t.title, t.job_id, t.quote_id, t.lead_id, t.client_id);
    if d.owner is not null or d.dept is not null then
      update public.ops_tasks
         set assigned_to = coalesce(d.owner, assigned_to),
             department = coalesce(department, d.dept)
       where id = t.id;
    end if;
  end loop;
end $$;
select set_config('motion.quiet', 'off', true);

-- Settings › Notifications "Assign unassigned tasks": after department
-- defaults are set, give every open unassigned task its owner (Admin only;
-- each new owner is notified).
create or replace function public.assign_unassigned_tasks()
returns int language plpgsql security definer set search_path = public as $$
declare
  t record;
  d record;
  n int := 0;
begin
  if not public.is_admin() then
    raise exception 'Only an Admin can do this';
  end if;
  for t in select id, title, job_id, quote_id, lead_id, client_id
             from public.ops_tasks
            where kind = 'task' and status <> 'done' and assigned_to is null
  loop
    select * into d from public.task_default_owner(t.title, t.job_id, t.quote_id, t.lead_id, t.client_id);
    if d.owner is not null then
      update public.ops_tasks
         set assigned_to = d.owner, department = coalesce(department, d.dept)
       where id = t.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$$;
revoke execute on function public.assign_unassigned_tasks() from public, anon;
grant execute on function public.assign_unassigned_tasks() to authenticated;

commit;

notify pgrst, 'reload schema';
