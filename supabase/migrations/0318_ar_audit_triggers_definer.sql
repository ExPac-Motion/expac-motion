-- 0318 · Invoicing: audit triggers run as the system
--
-- Creating a tax invoice from a quote failed with
--   new row violates row-level security policy for table "ar_audit_log"
--
-- ar_documents_after and ar_lines_after (0259) write every change to
-- ar_audit_log, but they ran as the signed-in user. ar_audit_log only has a
-- read policy, so the audit insert was refused and the whole invoice rolled
-- back. ar_lines_after also calls ar_recalc, which 0259 revokes from
-- authenticated, so saving lines would have failed next.
--
-- Both trigger functions now run as the owner (security definer), like the
-- other accounting functions. Users still cannot write to ar_audit_log or call
-- ar_recalc directly. actor_id still records the user: auth.uid() reads the
-- request's JWT, which security definer does not change.
-- The bodies are unchanged from 0259.

create or replace function public.ar_lines_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.ar_recalc(case when tg_op = 'DELETE' then old.document_id else new.document_id end);
  insert into public.ar_audit_log (document_id, action, before_json, after_json)
  values (case when tg_op = 'DELETE' then old.document_id else new.document_id end,
          'line_' || lower(tg_op),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end;
$$;

create or replace function public.ar_documents_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.status = 'DRAFT'
     and (new.exchange_rate is distinct from old.exchange_rate
          or new.deposit_applied is distinct from old.deposit_applied) then
    perform public.ar_recalc(new.id);
  end if;
  insert into public.ar_audit_log (document_id, action, before_json, after_json)
  values (case when tg_op = 'DELETE' then old.id else new.id end,
          coalesce(nullif(current_setting('expac.ar_action', true), ''), lower(tg_op)),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end;
$$;
