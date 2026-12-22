-- 0331 New design for the Motion emails to the team
-- =====================================================================
-- The daily "Your Motion day" email and the High / Urgent notification
-- emails are now built by the site (/api/notify-mail) instead of in SQL.
-- When they go out, and who gets them, does not change.
--
-- BDR logins get their own version of the daily email. It stays OFF until
-- the BDR portal is live; then run:
--   update public.company_settings set bdr_daily_mail = true where id = 1;
--
-- Run in the Supabase SQL editor AFTER the new version of the site is live.
-- Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.company_settings add column if not exists bdr_daily_mail boolean not null default false;

-- Who gets the daily email.
create or replace function public.notify_daily_people()
returns table (user_id uuid, email text, first_name text, role text)
language sql stable security definer set search_path = public as $$
  select p.id, a.email::text, coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'there'), p.role
    from public.profiles p
    join auth.users a on a.id = p.id
    left join public.notification_prefs np on np.user_id = p.id
   where (p.role in ('admin', 'user')
          or (p.role = 'bdr' and (select s.bdr_daily_mail from public.company_settings s where s.id = 1)))
     and coalesce(np.digest, true)
     and coalesce(a.email, '') <> '';
$$;
revoke execute on function public.notify_daily_people() from public, anon, authenticated;
grant execute on function public.notify_daily_people() to service_role;

-- The notifications due an email now, marked emailed so they go out once.
create or replace function public.notify_email_claim()
returns table (id uuid, user_id uuid, email text, first_name text, priority text, title text, link text)
language sql volatile security definer set search_path = public as $$
  with claimed as (
    update public.notifications n set emailed_at = now()
     where n.emailed_at is null and n.id in (select e.id from private.notifications_to_email() e)
    returning n.id, n.user_id, n.priority, n.title, n.link, n.created_at
  )
  select c.id, c.user_id, a.email::text,
         coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'there'),
         c.priority, c.title, c.link
    from claimed c
    join auth.users a on a.id = c.user_id
    left join public.profiles p on p.id = c.user_id
   order by public.notify_priority_rank(c.priority) desc, c.created_at desc;
$$;
revoke execute on function public.notify_email_claim() from public, anon, authenticated;
grant execute on function public.notify_email_claim() to service_role;

-- Calls the site only when something is waiting.
create or replace function private.notify_instant_tick()
returns void language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from private.notifications_to_email()) then
    perform private.call_job('notify-mail', '/api/notify-mail?kind=instant', 55000);
  end if;
end;
$$;
revoke execute on function private.notify_instant_tick() from public, anon, authenticated;

select cron.unschedule(jobname) from cron.job where jobname in ('notify-email', 'notify-digest');
select cron.schedule('notify-email', '* * * * *', 'select private.notify_instant_tick()');
select cron.schedule('notify-digest', '0 5 * * 1-5',
  $c$select private.call_job('notify-mail', '/api/notify-mail?kind=daily', 55000)$c$);

commit;

notify pgrst, 'reload schema';

select jobname, schedule, command from cron.job where jobname in ('notify-email', 'notify-digest') order by jobname;
