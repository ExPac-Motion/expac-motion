-- =====================================================================
-- 0284 Task reminders, overdue escalation and the daily digest (design step 4)
-- =====================================================================
-- Every 5 minutes (private.tasks_tick):
--   * Reminder: a task with a due time reminds its owner at that time
--     ("Due now"), once.
--   * Overdue: from 07:00 the morning after its due date, the owner gets a
--     High "Overdue" notification, once.
--   * Escalation: after the department's escalation delay (default 2
--     working days) the department manager gets a High notification, once
--     (weekdays 07:00-18:00). Department = the task's, else the owner's;
--     Management's manager when that department has none. Not when the
--     manager is the owner.
--   Changing a task's due date or time starts these over.
-- Weekdays at 07:00 (private.notifications_digest_send): one email per
-- person who wants it (My settings, on by default) with their tasks due
-- today, their overdue tasks and the notifications they haven't read from
-- the last day. Nothing to report = no email.
-- The bell's "Task due / Overdue task" items worked out in the browser are
-- replaced by these.
--
-- Run in the Supabase SQL editor after 0283. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.ops_tasks add column if not exists reminded_at timestamptz;
alter table public.ops_tasks add column if not exists overdue_notified_at timestamptz;
alter table public.ops_tasks add column if not exists escalated_at timestamptz;

alter table public.department_defaults add column if not exists escalate_after_days int not null default 2
  check (escalate_after_days between 1 and 30);

insert into public.notification_rules (event_type, label, domain, audience, fallback, priority, enabled, sort) values
  ('task.reminder',  'Task reminder at its due time',            'operations', '{assignee}', null, 'normal', true, 180),
  ('task.overdue',   'Your task is overdue',                     'operations', '{assignee}', null, 'high',   true, 190),
  ('task.escalated', 'Overdue task escalated to the manager',    'operations', '{assignee}', null, 'high',   true, 200)
on conflict (event_type) do nothing;

-- A new due date / time starts reminders, overdue and escalation over.
create or replace function public.ops_tasks_reset_reminders()
returns trigger language plpgsql as $$
begin
  if new.due_date is distinct from old.due_date or new.due_time is distinct from old.due_time then
    new.reminded_at := null;
    new.overdue_notified_at := null;
    new.escalated_at := null;
  end if;
  return new;
end;
$$;
drop trigger if exists trg_ops_tasks_reset_reminders on public.ops_tasks;
create trigger trg_ops_tasks_reset_reminders before update of due_date, due_time on public.ops_tasks
  for each row execute function public.ops_tasks_reset_reminders();

-- Weekdays after p_from up to and including p_to.
create or replace function public.working_days_between(p_from date, p_to date)
returns int language sql immutable as $$
  select count(*)::int
    from generate_series(p_from + 1, p_to, interval '1 day') d
   where extract(isodow from d) < 6;
$$;

create or replace function private.tasks_tick()
returns void language plpgsql security definer set search_path = public as $$
declare
  v_now   timestamp := now() at time zone 'Africa/Johannesburg';
  v_today date := v_now::date;
  v_time  time := v_now::time;
  v_work  boolean := extract(isodow from v_now) < 6 and v_now::time between time '07:00' and time '18:00';
  t record;
  v_mgr uuid;
  v_days int;
  v_name text;
begin
  -- Reminders at the due time.
  for t in select * from public.ops_tasks
            where kind = 'task' and status <> 'done' and assigned_to is not null and reminded_at is null
              and due_date = v_today and due_time is not null and due_time <= v_time
  loop
    perform public.motion_emit('task.reminder', 'Due now: ' || t.title, '/ops?tab=tasks',
                               p_job => t.job_id, p_client => t.client_id, p_quote => t.quote_id, p_lead => t.lead_id,
                               p_users => array[t.assigned_to], p_record_kind => 'task', p_record_id => t.id);
    update public.ops_tasks set reminded_at = now() where id = t.id;
  end loop;

  -- Overdue: the morning after the due date.
  if v_time >= time '07:00' then
    for t in select * from public.ops_tasks
              where kind = 'task' and status <> 'done' and assigned_to is not null and overdue_notified_at is null
                and due_date < v_today
    loop
      perform public.motion_emit('task.overdue', 'Overdue: ' || t.title || ' (due ' || to_char(t.due_date, 'DD/MM/YYYY') || ')',
                                 '/ops?tab=tasks', p_job => t.job_id, p_client => t.client_id, p_quote => t.quote_id,
                                 p_lead => t.lead_id, p_users => array[t.assigned_to],
                                 p_record_kind => 'task', p_record_id => t.id);
      update public.ops_tasks set overdue_notified_at = now() where id = t.id;
    end loop;
  end if;

  -- Escalation to the department manager, working hours only.
  if v_work then
    for t in select ot.*, coalesce(ot.department, p.department) as dept, p.full_name as owner_name
               from public.ops_tasks ot
               left join public.profiles p on p.id = ot.assigned_to
              where ot.kind = 'task' and ot.status <> 'done' and ot.assigned_to is not null
                and ot.escalated_at is null and ot.due_date < v_today
    loop
      select coalesce(d.escalate_after_days, 2) into v_days
        from public.department_defaults d where d.department = t.dept;
      v_days := coalesce(v_days, 2);
      if public.working_days_between(t.due_date, v_today) < v_days then
        continue;
      end if;
      v_mgr := coalesce(
        (select public.staff_or_null(d.manager_user_id) from public.department_defaults d where d.department = t.dept),
        (select public.staff_or_null(d.manager_user_id) from public.department_defaults d where d.department = 'management'));
      if v_mgr is not null and v_mgr <> t.assigned_to then
        v_name := coalesce(nullif(btrim(t.owner_name), ''), 'someone');
        perform public.motion_emit('task.escalated',
                                   'Overdue ' || public.working_days_between(t.due_date, v_today) || ' working days: ' || t.title
                                   || ' (' || v_name || ')',
                                   '/ops?tab=tasks', p_job => t.job_id, p_client => t.client_id, p_quote => t.quote_id,
                                   p_lead => t.lead_id, p_users => array[v_mgr],
                                   p_record_kind => 'task', p_record_id => t.id);
      end if;
      -- Marked either way, so a missing manager doesn't re-check every 5 minutes.
      update public.ops_tasks set escalated_at = now() where id = t.id;
    end loop;
  end if;
exception when others then
  raise warning 'tasks_tick failed: %', sqlerrm;
end;
$$;
revoke execute on function private.tasks_tick() from public, anon, authenticated;

-- ---------- Daily digest ----------
create or replace function private.notifications_digest_send()
returns int language plpgsql security definer set search_path = public, extensions as $$
declare
  v_key   text;
  v_cfg   private.follow_up_config%rowtype;
  v_site  text;
  v_today date := (now() at time zone 'Africa/Johannesburg')::date;
  u       record;
  r       record;
  v_due   text;
  v_over  text;
  v_unread text;
  n_due   int;
  n_over  int;
  n_unread int;
  v_sent  int := 0;
  v_name  text;
  req     bigint;
  li constant text := '<tr><td style="padding:6px 0;border-bottom:1px solid #e6e6e6;font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;">';
begin
  if extract(isodow from v_today) >= 6 then
    return 0;
  end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if v_key is null then
    return 0;
  end if;
  select * into v_cfg from private.follow_up_config where id = 1;
  v_site := rtrim(coalesce(nullif(v_cfg.site_url, ''), 'https://expac-motion.pages.dev'), '/');

  for u in
    select p.id, a.email, coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'there') as first_name
      from public.profiles p
      join auth.users a on a.id = p.id
      left join public.notification_prefs np on np.user_id = p.id
     where p.role in ('admin', 'user') and coalesce(np.digest, true) and coalesce(a.email, '') <> ''
  loop
    v_due := ''; v_over := ''; v_unread := '';
    n_due := 0; n_over := 0; n_unread := 0;

    for r in select title, due_time from public.ops_tasks
              where kind = 'task' and status <> 'done' and assigned_to = u.id and due_date = v_today
              order by due_time nulls last, created_at limit 15 loop
      n_due := n_due + 1;
      v_due := v_due || li || coalesce(to_char(r.due_time, 'HH24:MI') || '&nbsp; ', '') || private.html_escape(r.title) || '</td></tr>';
    end loop;

    for r in select title, due_date from public.ops_tasks
              where kind = 'task' and status <> 'done' and assigned_to = u.id and due_date < v_today
              order by due_date, created_at limit 15 loop
      n_over := n_over + 1;
      v_over := v_over || li || private.html_escape(r.title)
        || ' <span style="color:#ef4910;">(due ' || to_char(r.due_date, 'DD/MM/YYYY') || ')</span></td></tr>';
    end loop;

    for r in select title, priority from public.notifications
              where user_id = u.id and read_at is null and archived_at is null
                and created_at > now() - interval '1 day'
                and event_type not in ('task.reminder', 'task.overdue')
              order by public.notify_priority_rank(priority) desc, created_at desc limit 15 loop
      n_unread := n_unread + 1;
      v_unread := v_unread || li
        || case when r.priority in ('high', 'urgent') then '<b>' || case when r.priority = 'urgent' then 'Urgent' else 'High' end || ':</b> ' else '' end
        || private.html_escape(r.title) || '</td></tr>';
    end loop;

    if n_due + n_over + n_unread = 0 then
      continue;
    end if;

    req := net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := jsonb_build_object(
        'from', 'ExPac Motion <notifications@send.expac.co.za>',
        'reply_to', 'support@expac.co.za',
        'to', jsonb_build_array(u.email),
        'subject', 'Your Motion day, ' || to_char(v_today, 'DD/MM/YYYY') || ': '
          || n_due || ' due today'
          || case when n_over > 0 then ', ' || n_over || ' overdue' else '' end,
        'html',
          '<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;color:#2e2e2e;">'
          || '<p>Good morning ' || private.html_escape(u.first_name) || ',</p>'
          || case when n_due > 0 then '<p style="margin:16px 0 4px;"><b>Due today (' || n_due || ')</b></p><table role="presentation" width="100%" style="max-width:600px;">' || v_due || '</table>' else '' end
          || case when n_over > 0 then '<p style="margin:16px 0 4px;color:#ef4910;"><b>Overdue (' || n_over || ')</b></p><table role="presentation" width="100%" style="max-width:600px;">' || v_over || '</table>' else '' end
          || case when n_unread > 0 then '<p style="margin:16px 0 4px;"><b>Not read yet (' || n_unread || ')</b></p><table role="presentation" width="100%" style="max-width:600px;">' || v_unread || '</table>' else '' end
          || '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;"><tr>'
          || '<td style="background:#02a5aa;border-radius:6px;padding:10px 18px;">'
          || '<a href="' || v_site || '/ops?tab=tasks" style="color:#ffffff;text-decoration:none;font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;font-weight:bold;">Open my tasks</a>'
          || '</td></tr></table>'
          || '<p style="color:#888888;font-size:9pt;">Switch the daily digest off in Motion: Control Tower, Notifications, My settings.</p>'
          || '</div>',
        'text', 'Good morning ' || u.first_name || E',\n\n' || n_due || ' due today, ' || n_over || ' overdue, '
          || n_unread || E' not read yet.\n\nOpen my tasks: ' || v_site || '/ops?tab=tasks'
      ),
      timeout_milliseconds := 20000
    );
    v_sent := v_sent + 1;
  end loop;
  return v_sent;
exception when others then
  raise warning 'notifications_digest_send failed: %', sqlerrm;
  return v_sent;
end;
$$;
revoke execute on function private.notifications_digest_send() from public, anon, authenticated;

-- Tasks overdue already: no flood of "Overdue" / escalation notices for old
-- tasks; only tasks that fall due from now on.
update public.ops_tasks
   set overdue_notified_at = coalesce(overdue_notified_at, now()),
       escalated_at = coalesce(escalated_at, now())
 where kind = 'task' and status <> 'done'
   and due_date < (now() at time zone 'Africa/Johannesburg')::date;

commit;

do $$
begin
  perform 1 from pg_extension where extname = 'pg_cron';
  if not found then
    raise notice 'pg_cron not enabled, no task reminders or digest';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname in ('tasks-tick', 'notify-digest');
  perform cron.schedule('tasks-tick', '*/5 * * * *', 'select private.tasks_tick()');
  -- 05:00 UTC = 07:00 South African time, Monday to Friday.
  perform cron.schedule('notify-digest', '0 5 * * 1-5', 'select private.notifications_digest_send()');
end $$;

notify pgrst, 'reload schema';
