-- =====================================================================
-- 0290 Supplier "new shipment" email in the Shipment Comms format
-- =====================================================================
-- The "ExPac has handed you the shipment(s) below, please reply to confirm"
-- email (0250) was built here in its own plain layout. It now goes through
-- the Outbox like every other supplier mail:
--   * workflow supplier.assigned (Auto, after 2 minutes): "ExPac Forwarding
--     has handed you the shipment (s) below, or you have been assigned to
--     the shipment, thank you." in the Shipment Comms layout with the saved
--     email signature, no request to confirm;
--   * a shipment handed to a supplier (the 0250 triggers queue it in
--     partner_alerts) raises the supplier.assigned event instead of the old
--     email; the old 5-minute partner-alerts sender is paused;
--   * the "Reminder to accept" mail is switched off (no request to confirm
--     or accept), it can be switched back on in Settings › Workflows.
-- Clearing agents keep the Broker Desk handover (no email), as before.
--
-- Run in the Supabase SQL editor after 0289. Self-contained & idempotent.
-- =====================================================================

begin;

insert into public.mail_workflows (key, label, audience, event_type, statuses, mode, delay_minutes, message, template, sort, repeat) values
  ('supplier.assigned', 'New shipment for you', 'supplier', 'supplier.assigned', '{}', 'auto', 2,
   'ExPac Forwarding has handed you the shipment (s) below, or you have been assigned to the shipment, thank you.', 'supplier', 100, false)
on conflict (key) do nothing;

update public.mail_workflows set mode = 'off', updated_at = now()
 where key = 'supplier.accept_reminder' and mode <> 'off';

-- A shipment handed to a supplier: the Outbox mail, not the old one.
create or replace function public.partner_alert_to_outbox()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype;
begin
  if new.kind <> 'assigned' or new.sent_at is not null then
    return new;
  end if;
  new.sent_at := now();  -- the old sender skips it
  if new.partner_kind = 'clearing_agent' then
    return new;
  end if;
  select * into j from public.jobs where id = new.job_id;
  perform public.motion_emit('supplier.assigned',
                             coalesce(j.reference, 'Shipment') || ' handed to ' || public.supplier_name(new.partner_kind, new.partner_id),
                             '/jobs/' || new.job_id || '?tab=partners', p_job => new.job_id, p_client => j.client_id,
                             p_data => jsonb_build_object('partner_kind', new.partner_kind, 'partner_id', new.partner_id),
                             p_record_kind => 'job', p_record_id => new.job_id);
  return new;
end;
$$;
drop trigger if exists trg_partner_alert_to_outbox on public.partner_alerts;
create trigger trg_partner_alert_to_outbox before insert on public.partner_alerts
  for each row execute function public.partner_alert_to_outbox();

-- Anything still queued for the old sender is not sent the old way.
update public.partner_alerts set sent_at = now() where sent_at is null;

commit;

do $$
begin
  perform 1 from pg_extension where extname = 'pg_cron';
  if found then
    perform cron.alter_job(jobid, active := false) from cron.job where jobname = 'partner-alerts';
  end if;
end $$;

notify pgrst, 'reload schema';
