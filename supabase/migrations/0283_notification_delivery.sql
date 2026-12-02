-- =====================================================================
-- 0283 Notification delivery: email and desktop (design step 3)
-- =====================================================================
-- notification_prefs: each login's own settings (missing row = defaults)
--   email_priority      lowest priority emailed straight away
--                       (default high: High and Urgent; 'off' = never)
--   desktop_priority    lowest priority shown as a desktop alert while
--                       Motion is open (default normal; 'off' = never)
--   email_off_domains / desktop_off_domains   groups never sent that way
--                       (sales, shipments, operations, mail)
--   quiet_start / quiet_end   no emails in between (South African time),
--                       except Urgent; they wait for the daily digest
--   digest              the 07:00 digest (step 4)
-- private.notifications_email_send(), every minute: one email per person
-- with what's new for them (up to 10 items), from
-- notifications@send.expac.co.za, replies to support@. Only notifications
-- from the last 2 hours that are still unread; each is emailed once.
-- Sent through Resend with the key already in the vault (0207), and
-- watched by System health like the other notification emails.
--
-- Run in the Supabase SQL editor after 0282. Self-contained & idempotent.
-- =====================================================================

begin;

create table if not exists public.notification_prefs (
  user_id             uuid primary key references public.profiles (id) on delete cascade,
  email_priority      text not null default 'high' check (email_priority in ('off', 'urgent', 'high', 'normal', 'low')),
  desktop_priority    text not null default 'normal' check (desktop_priority in ('off', 'urgent', 'high', 'normal', 'low')),
  email_off_domains   text[] not null default '{}',
  desktop_off_domains text[] not null default '{}',
  quiet_start         time not null default '18:00',
  quiet_end           time not null default '07:00',
  digest              boolean not null default true,
  updated_at          timestamptz not null default now()
);
alter table public.notification_prefs enable row level security;
drop policy if exists "own prefs" on public.notification_prefs;
create policy "own prefs" on public.notification_prefs
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- low 1 .. urgent 4; 'off' never matches.
create or replace function public.notify_priority_rank(p text)
returns int language sql immutable as $$
  select case p when 'low' then 1 when 'normal' then 2 when 'high' then 3 when 'urgent' then 4 else 99 end;
$$;

create or replace function public.notify_in_quiet(p_now time, p_start time, p_end time)
returns boolean language sql immutable as $$
  select case
    when p_start = p_end then false
    when p_start < p_end then p_now >= p_start and p_now < p_end
    else p_now >= p_start or p_now < p_end
  end;
$$;

-- Notifications due an instant email now.
create or replace function private.notifications_to_email()
returns table (id uuid, user_id uuid, priority text, title text, link text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select n.id, n.user_id, n.priority, n.title, n.link, n.created_at
    from public.notifications n
    left join public.notification_prefs p on p.user_id = n.user_id
   where n.emailed_at is null
     and n.read_at is null
     and n.archived_at is null
     and n.created_at > now() - interval '2 hours'
     and public.notify_priority_rank(n.priority) >= public.notify_priority_rank(coalesce(p.email_priority, 'high'))
     and not (n.domain = any (coalesce(p.email_off_domains, '{}'::text[])))
     and (n.priority = 'urgent'
          or not public.notify_in_quiet((now() at time zone 'Africa/Johannesburg')::time,
                                        coalesce(p.quiet_start, time '18:00'), coalesce(p.quiet_end, time '07:00')));
$$;

create or replace function private.html_escape(p text)
returns text language sql immutable as $$
  select replace(replace(replace(coalesce(p, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
$$;

create or replace function private.notifications_email_send()
returns int language plpgsql security definer set search_path = public, extensions as $$
declare
  v_key   text;
  v_cfg   private.follow_up_config%rowtype;
  v_site  text;
  u       record;
  r       record;
  v_ids   uuid[];
  v_rows  text;
  v_first text;
  v_count int;
  v_top   text;
  v_urgent boolean;
  v_email text;
  v_name  text;
  v_sent  int := 0;
  req     bigint;
begin
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'resend_api_key' limit 1;
  if v_key is null then
    return 0;
  end if;
  select * into v_cfg from private.follow_up_config where id = 1;
  v_site := rtrim(coalesce(nullif(v_cfg.site_url, ''), 'https://expac-motion.pages.dev'), '/');

  for u in select distinct e.user_id from private.notifications_to_email() e loop
    v_ids := '{}';
    v_rows := '';
    v_count := 0;
    v_urgent := false;
    v_top := null;
    for r in select * from private.notifications_to_email() e where e.user_id = u.user_id
              order by public.notify_priority_rank(e.priority) desc, e.created_at desc limit 10 loop
      v_ids := v_ids || r.id;
      v_count := v_count + 1;
      v_urgent := v_urgent or r.priority = 'urgent';
      v_top := coalesce(v_top, r.title);
      v_rows := v_rows
        || '<tr><td style="padding:8px 0;border-bottom:1px solid #e6e6e6;font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;">'
        || case when r.priority in ('high', 'urgent')
             then '<span style="background:' || case when r.priority = 'urgent' then '#ef4910;color:#ffffff' else '#fcf1d6;color:#8f6406' end
                  || ';border-radius:10px;padding:1px 7px;font-size:9pt;font-weight:bold;">'
                  || case when r.priority = 'urgent' then 'Urgent' else 'High' end || '</span>&nbsp; '
             else '' end
        || '<a href="' || v_site || coalesce(r.link, '/ops?tab=notifications') || '" style="color:#2e2e2e;text-decoration:none;">'
        || private.html_escape(r.title) || '</a></td></tr>';
    end loop;
    if v_count = 0 then
      continue;
    end if;

    select a.email, coalesce(nullif(split_part(btrim(p.full_name), ' ', 1), ''), 'there')
      into v_email, v_name
      from auth.users a left join public.profiles p on p.id = a.id
     where a.id = u.user_id;

    if coalesce(v_email, '') <> '' then
      req := net.http_post(
        url := 'https://api.resend.com/emails',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
        body := jsonb_build_object(
          'from', 'ExPac Motion <notifications@send.expac.co.za>',
          'reply_to', 'support@expac.co.za',
          'to', jsonb_build_array(v_email),
          'subject', case
            when v_count = 1 then case when v_urgent then 'Urgent: ' else '' end || left(v_top, 140)
            else case when v_urgent then 'Urgent: ' else '' end || v_count || ' notifications in Motion need you' end,
          'html',
            '<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;color:#2e2e2e;">'
            || '<p>Hi ' || private.html_escape(v_name) || ',</p>'
            || '<p>' || case when v_count = 1 then 'This needs you in Motion:' else 'These need you in Motion:' end || '</p>'
            || '<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:600px;">' || v_rows || '</table>'
            || '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0;"><tr>'
            || '<td style="background:#02a5aa;border-radius:6px;padding:10px 18px;">'
            || '<a href="' || v_site || '/ops?tab=notifications" style="color:#ffffff;text-decoration:none;font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt;font-weight:bold;">Open notifications</a>'
            || '</td></tr></table>'
            || '<p style="color:#888888;font-size:9pt;">You get these emails for High and Urgent notifications by default. '
            || 'Change it in Motion: Control Tower, Notifications, My settings.</p>'
            || '</div>',
          'text', 'Hi ' || v_name || E',\n\n' || v_top
            || case when v_count > 1 then E'\n(and ' || (v_count - 1) || ' more)' else '' end
            || E'\n\nOpen notifications: ' || v_site || '/ops?tab=notifications'
        ),
        timeout_milliseconds := 20000
      );
      v_sent := v_sent + 1;
    end if;

    -- Emailed once (also when the login has no email address).
    update public.notifications set emailed_at = now() where id = any (v_ids);
  end loop;
  return v_sent;
exception when others then
  raise warning 'notifications_email_send failed: %', sqlerrm;
  return v_sent;
end;
$$;
revoke execute on function private.notifications_email_send() from public, anon, authenticated;

commit;

-- Every minute.
do $$
begin
  perform 1 from pg_extension where extname = 'pg_cron';
  if not found then
    raise notice 'pg_cron not enabled, notification emails will not be sent';
    return;
  end if;
  perform cron.unschedule(jobname) from cron.job where jobname = 'notify-email';
  perform cron.schedule('notify-email', '* * * * *', 'select private.notifications_email_send()');
end $$;

notify pgrst, 'reload schema';
