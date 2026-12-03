-- =====================================================================
-- 0298 Fix: the follow-up check (0297) failed every run with
-- 'record "f" is not assigned yet': its loop variable had the same name
-- as a table alias. Renamed. Run in the Supabase SQL editor; safe to
-- run more than once.
-- =====================================================================

create or replace function private.inbox_followups_tick()
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  update public.inbox_followups f
     set status = 'replied', closed_at = now()
   where f.if_no_reply and f.status in ('open', 'due')
     and exists (
       select 1 from public.inbox_messages m
        where m.thread_key = f.thread_key and m.direction = 'in' and m.sent_at > f.created_at
          and not coalesce(m.from_email, '') ~* '(@|\.)expac\.co\.za$'
     );
  for r in
    update public.inbox_followups
       set status = 'due', notified_at = now()
     where status = 'open' and due_at <= now()
    returning id, user_id, thread_key, subject, mailbox_id, if_no_reply
  loop
    perform public.motion_emit('inbox.followup',
                               case when r.if_no_reply then 'No reply yet: ' else 'Follow up: ' end
                                 || coalesce(nullif(r.subject, ''), '(no subject)'),
                               '/inbox?thread=' || r.thread_key,
                               p_users => array[r.user_id],
                               p_record_kind => 'inbox_followup', p_record_id => r.id,
                               p_data => jsonb_build_object('mailbox_id', r.mailbox_id, 'thread_key', r.thread_key));
  end loop;
end;
$$;
revoke execute on function private.inbox_followups_tick() from public, anon, authenticated;

-- Check it now runs (no error):
-- select private.inbox_followups_tick();
