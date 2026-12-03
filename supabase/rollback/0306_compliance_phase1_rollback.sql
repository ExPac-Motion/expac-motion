-- =====================================================================
-- ROLLBACK for 0306_compliance_phase1.sql
-- =====================================================================
-- Returns the database to its state before 0306: the 0255 tables, the live
-- function definitions (captured from production before 0306 ran), the
-- original constraints and privileges. The four drafts and their text stay.
--
-- ONLY POSSIBLE WHILE NO AGREEMENT HAS BEEN SIGNED OR PUBLISHED after 0306.
-- It aborts otherwise: executed agreements must never be dropped.
-- Data lost on rollback: legal entity details, signing grants, categories
-- added after 0306, ExPac registered address / legal email, audit events.
--
-- Run in the Supabase SQL editor. One transaction.
-- =====================================================================

begin;

do $$
begin
  if exists (select 1 from public.partner_compliance_acceptances) then
    raise exception 'ABORT rollback: agreements have been signed. Executed records must not be dropped.';
  end if;
  if exists (select 1 from public.compliance_documents where published_at is not null) then
    raise exception 'ABORT rollback: an agreement has been published since 0306.';
  end if;
  if exists (select 1 from public.compliance_documents
              where kind not in ('nda', 'agency_agreement', 'terms', 'credit_application')) then
    raise exception 'ABORT rollback: drafts exist in categories added after 0306. Delete those drafts first.';
  end if;
end;
$$;

-- Triggers on the supplier tables.
drop trigger if exists trg_compliance_partner_deleted on public.agents;
drop trigger if exists trg_compliance_partner_deleted on public.transporters;
drop trigger if exists trg_compliance_partner_deleted on public.clearing_agents;
drop trigger if exists trg_compliance_partner_deleted on public.destination_agents;

-- New tables (dependent functions go with them).
drop table if exists public.compliance_acceptance_events cascade;
drop table if exists public.compliance_credit_decisions cascade;
drop table if exists public.compliance_counters cascade;
drop table if exists public.supplier_signatories cascade;
drop table if exists public.supplier_legal_entity_history cascade;
drop table if exists public.supplier_legal_entity_reviews cascade;
drop table if exists public.supplier_legal_entity_submissions cascade;
drop table if exists public.compliance_document_events cascade;
drop table if exists public.compliance_audit_events cascade;

-- Acceptance table back to 0255 (it is empty).
drop trigger if exists trg_partner_compliance_acceptances_immutable on public.partner_compliance_acceptances;
drop trigger if exists trg_partner_compliance_acceptances_no_truncate on public.partner_compliance_acceptances;
drop index if exists public.partner_compliance_acceptances_reference_key;
drop index if exists public.partner_compliance_acceptances_once_key;
alter table public.partner_compliance_acceptances
  drop constraint if exists pca_confirmations_check,
  drop constraint if exists pca_signer_check,
  drop constraint if exists pca_hash_check;
alter table public.partner_compliance_acceptances
  drop column if exists reference, drop column if exists legal_entity_id, drop column if exists entity_identity_version,
  drop column if exists signer_email, drop column if exists read_confirmed, drop column if exists authority_confirmed,
  drop column if exists esign_consent, drop column if exists declaration_version, drop column if exists declaration_text,
  drop column if exists effective_date, drop column if exists ip_source, drop column if exists forwarded_for,
  drop column if exists rendered_body, drop column if exists snapshot, drop column if exists snapshot_hash,
  drop column if exists hash_algorithm, drop column if exists canonical_version;
alter table public.partner_compliance_acceptances
  alter column signer_title drop not null,
  alter column accepted_by drop not null,
  add column if not exists review_status text not null default 'n/a',
  add column if not exists credit_limit numeric(14, 2),
  add column if not exists credit_currency text,
  add column if not exists payment_terms text,
  add column if not exists review_note text,
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz;
alter table public.partner_compliance_acceptances
  add constraint partner_compliance_acceptances_review_status_check check (review_status in ('n/a', 'pending', 'approved', 'declined')),
  add constraint partner_compliance_acceptances_reviewed_by_fkey foreign key (reviewed_by) references auth.users (id) on delete set null,
  add constraint partner_compliance_acceptances_accepted_by_fkey foreign key (accepted_by) references auth.users (id) on delete set null,
  add constraint partner_compliance_acceptance_document_id_partner_kind_part_key unique (document_id, partner_kind, partner_id);
drop policy if exists "staff read" on public.partner_compliance_acceptances;
drop policy if exists "team full access" on public.partner_compliance_acceptances;
create policy "team full access" on public.partner_compliance_acceptances
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
grant all on public.partner_compliance_acceptances to anon, authenticated;

-- Agreement versions back to 0255.
drop trigger if exists trg_compliance_documents_published on public.compliance_documents;
drop trigger if exists trg_compliance_documents_no_truncate on public.compliance_documents;
drop trigger if exists trg_compliance_documents_guard on public.compliance_documents;
drop index if exists public.compliance_documents_reference_key;
alter table public.compliance_documents
  drop constraint if exists compliance_documents_effective_mode_check,
  drop constraint if exists compliance_documents_kind_fkey;
alter table public.compliance_documents
  drop column if exists reference, drop column if exists effective_mode,
  drop column if exists effective_date, drop column if exists published_by;
alter table public.compliance_documents
  add constraint compliance_documents_kind_check check (kind in ('nda', 'agency_agreement', 'terms', 'credit_application'));
grant all on public.compliance_documents to anon, authenticated;

drop table if exists public.supplier_legal_entities cascade;
drop table if exists public.compliance_categories cascade;
drop table if exists public.compliance_declarations cascade;
drop table if exists public.compliance_settings cascade;
alter table public.company_settings drop column if exists registered_address, drop column if exists legal_email;

-- New functions.
drop function if exists public.partner_agreement_review(uuid);
drop function if exists public.partner_accept_agreement(uuid, text, text, text, text, boolean, boolean, boolean, boolean, jsonb);
drop function if exists public.partner_submit_legal_entity(jsonb);
drop function if exists public.partner_request_signing_help(uuid, text);
drop function if exists public.staff_acceptance_event(uuid, text, text);
drop function if exists public.staff_set_signatory(uuid, boolean, text);
drop function if exists public.staff_review_legal_entity(uuid, boolean, text, boolean);
drop function if exists public.staff_correct_legal_entity(text, uuid, jsonb, text, boolean);
drop function if exists public.compliance_withdraw_document(uuid, text, text);
drop function if exists public.staff_compliance_documents();
drop function if exists public.compliance_set_declaration(text);
drop function if exists public.compliance_set_prefixes(text, text);
drop function if exists public.compliance_verify(uuid);
drop function if exists public.compliance_has_accepted(uuid, text, uuid);
drop function if exists public.compliance_can_sign();
drop function if exists public.compliance_my_email();
drop function if exists public.compliance_missing(text, jsonb);
drop function if exists public.compliance_identity_changed(jsonb, jsonb);
drop function if exists public.compliance_clean_entity(jsonb);
drop function if exists public.compliance_partner_deleted();
drop function if exists public.supplier_legal_entities_check();
drop function if exists public.supplier_signatories_guard();
drop function if exists public.compliance_next_acceptance_reference();
drop function if exists public.compliance_doc_reference(text, integer);
drop function if exists public.compliance_doc_status(uuid);
drop function if exists public.compliance_documents_published();
drop function if exists public.compliance_categories_guard();
drop function if exists public.compliance_render(text, jsonb);
drop function if exists public.compliance_escape(text);
drop function if exists public.compliance_used_tokens(text);
drop function if exists public.compliance_bad_tokens(text);
drop function if exists public.compliance_placeholders();
drop function if exists public.compliance_audit(text, text, uuid, uuid, uuid, uuid, jsonb);
drop function if exists public.compliance_require_admin();
drop function if exists public.compliance_sha256(text);
drop function if exists public.compliance_utc_stamp(timestamptz);
drop function if exists public.compliance_utc_date(timestamptz);
drop function if exists public.compliance_trading_name(text, uuid);
drop function if exists public.compliance_partner_exists(text, uuid);
drop function if exists public.compliance_partner_login();
drop function if exists public.compliance_immutable();

-- Live definitions, restored.
CREATE OR REPLACE FUNCTION public.compliance_documents_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if old.published_at is not null and (new.body is distinct from old.body
       or new.title is distinct from old.title or new.version is distinct from old.version
       or new.kind is distinct from old.kind) then
    raise exception 'This version is published and can no longer be edited. Create a new version instead.';
  end if;
  new.updated_at := now();
  return new;
end;
$function$;

create trigger trg_compliance_documents_guard before update on public.compliance_documents
  for each row execute function public.compliance_documents_guard();

CREATE OR REPLACE FUNCTION public.compliance_current()
 RETURNS SETOF compliance_documents
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select distinct on (kind) *
    from public.compliance_documents
   where published_at is not null
   order by kind, version desc;
$function$;

revoke execute on function public.compliance_current() from public, anon;
grant execute on function public.compliance_current() to authenticated;

CREATE OR REPLACE FUNCTION public.partner_nda_ok()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.my_partner_id() is not null and not exists (
    select 1 from public.compliance_current() d
     where d.blocks_portal
       and public.my_partner_kind() = any (d.required_for)
       and not exists (select 1 from public.partner_compliance_acceptances a
                        where a.document_id = d.id
                          and a.partner_kind = public.my_partner_kind()
                          and a.partner_id = public.my_partner_id()));
$function$;

revoke execute on function public.partner_nda_ok() from public, anon;
grant execute on function public.partner_nda_ok() to authenticated;

CREATE OR REPLACE FUNCTION public.partner_compliance_json(d compliance_documents)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'id', d.id, 'kind', d.kind, 'version', d.version, 'title', d.title, 'summary', d.summary,
    'body', d.body, 'blocks_portal', d.blocks_portal, 'published_at', d.published_at,
    'acceptance', (
      select jsonb_build_object(
        'id', a.id, 'document_id', a.document_id, 'version', cd.version,
        'current', a.document_id = d.id,
        'signer_name', a.signer_name, 'signer_title', a.signer_title, 'signature', a.signature,
        'accepted_at', a.accepted_at, 'form_data', a.form_data,
        'review_status', a.review_status, 'credit_limit', a.credit_limit,
        'credit_currency', a.credit_currency, 'payment_terms', a.payment_terms,
        'review_note', a.review_note, 'reviewed_at', a.reviewed_at)
        from public.partner_compliance_acceptances a
        join public.compliance_documents cd on cd.id = a.document_id
       where cd.kind = d.kind
         and a.partner_kind = public.my_partner_kind()
         and a.partner_id = public.my_partner_id()
       order by cd.version desc, a.accepted_at desc
       limit 1));
$function$;

revoke execute on function public.partner_compliance_json(public.compliance_documents) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.partner_compliance()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if public.my_partner_id() is null then
    raise exception 'Only a supplier portal login can do this';
  end if;
  return jsonb_build_object(
    'ok', public.partner_nda_ok(),
    'documents', coalesce((
      select jsonb_agg(public.partner_compliance_json(d)
                       order by array_position(array['nda', 'agency_agreement', 'terms', 'credit_application'], d.kind))
        from public.compliance_current() d
       where public.my_partner_kind() = any (d.required_for)), '[]'::jsonb));
end;
$function$;

revoke execute on function public.partner_compliance() from public, anon;
grant execute on function public.partner_compliance() to authenticated;

CREATE OR REPLACE FUNCTION public.partner_accept_compliance(p_document uuid, p_name text, p_title text, p_signature text, p_form jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  k text := public.my_partner_kind();
  p uuid := public.my_partner_id();
  d public.compliance_documents%rowtype;
  hdr jsonb;
  aid uuid;
  who text := coalesce(public.partner_company_name(), 'Supplier');
begin
  if p is null then
    raise exception 'Only a supplier portal login can do this';
  end if;
  select * into d from public.compliance_current() c where c.id = p_document;
  if d.id is null or not (k = any (d.required_for)) then
    raise exception 'This document is not open for acceptance';
  end if;
  if coalesce(btrim(p_name), '') = '' or coalesce(btrim(p_signature), '') = '' then
    raise exception 'Your full name and signature are required';
  end if;
  if lower(btrim(p_signature)) <> lower(btrim(p_name)) then
    raise exception 'Type your full name exactly as your signature';
  end if;
  if exists (select 1 from public.partner_compliance_acceptances
              where document_id = d.id and partner_kind = k and partner_id = p) then
    raise exception 'Your company has already accepted this version';
  end if;

  begin
    hdr := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    hdr := null;
  end;

  insert into public.partner_compliance_acceptances
    (document_id, partner_kind, partner_id, signer_name, signer_title, signature, ip, user_agent,
     form_data, review_status)
  values (d.id, k, p, btrim(p_name), nullif(btrim(p_title), ''), btrim(p_signature),
          split_part(coalesce(hdr ->> 'x-forwarded-for', hdr ->> 'cf-connecting-ip', ''), ',', 1),
          left(hdr ->> 'user-agent', 400),
          coalesce(p_form, '{}'::jsonb),
          case when d.kind = 'credit_application' then 'pending' else 'n/a' end)
  returning id into aid;

  insert into public.ops_tasks (kind, title, body, status, priority, created_by,
                                agent_id, transporter_id, clearing_agent_id)
  values ('task',
          case when d.kind = 'credit_application' then 'Credit application from ' || who
               else who || ' accepted the ' || d.title || ' (v' || d.version || ')' end,
          case when d.kind = 'credit_application'
               then 'Review it on the supplier''s record > Compliance and approve or decline with a limit and payment terms.'
               else 'Accepted by ' || btrim(p_name) || coalesce(', ' || nullif(btrim(p_title), ''), '') || '.' end,
          'open', case when d.kind = 'credit_application' then 'high' else 'low' end, auth.uid(),
          case when k = 'agent' then p end, case when k = 'transporter' then p end,
          case when k = 'clearing_agent' then p end);
  return aid;
end;
$function$;

revoke execute on function public.partner_accept_compliance(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.partner_accept_compliance(uuid, text, text, text, jsonb) to authenticated;

CREATE OR REPLACE FUNCTION public.staff_partner_compliance(p_kind text, p_partner uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_staff() then
    raise exception 'Staff only';
  end if;
  return jsonb_build_object(
    'current', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'version', d.version, 'title', d.title,
                                          'blocks_portal', d.blocks_portal,
                                          'accepted', exists (select 1 from public.partner_compliance_acceptances a
                                                               where a.document_id = d.id and a.partner_kind = p_kind
                                                                 and a.partner_id = p_partner))
                       order by array_position(array['nda', 'agency_agreement', 'terms', 'credit_application'], d.kind))
        from public.compliance_current() d where p_kind = any (d.required_for)), '[]'::jsonb),
    'acceptances', coalesce((
      select jsonb_agg(to_jsonb(a) || jsonb_build_object('kind', d.kind, 'version', d.version, 'title', d.title,
                                                         'accepted_by_email', u.email)
                       order by a.accepted_at desc)
        from public.partner_compliance_acceptances a
        join public.compliance_documents d on d.id = a.document_id
        left join auth.users u on u.id = a.accepted_by
       where a.partner_kind = p_kind and a.partner_id = p_partner), '[]'::jsonb));
end;
$function$;

revoke execute on function public.staff_partner_compliance(text, uuid) from public, anon;
grant execute on function public.staff_partner_compliance(text, uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.staff_credit_decision(p_id uuid, p_approve boolean, p_limit numeric DEFAULT NULL::numeric, p_currency text DEFAULT NULL::text, p_terms text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not public.is_staff() then
    raise exception 'Staff only';
  end if;
  if p_approve and (p_limit is null or p_limit <= 0 or coalesce(btrim(p_terms), '') = '') then
    raise exception 'A credit limit and payment terms are required to approve';
  end if;
  if not p_approve and coalesce(btrim(p_note), '') = '' then
    raise exception 'Give a reason for declining';
  end if;
  update public.partner_compliance_acceptances
     set review_status = case when p_approve then 'approved' else 'declined' end,
         credit_limit = case when p_approve then p_limit end,
         credit_currency = case when p_approve then coalesce(nullif(btrim(p_currency), ''), 'ZAR') end,
         payment_terms = case when p_approve then btrim(p_terms) end,
         review_note = nullif(btrim(p_note), ''),
         reviewed_by = auth.uid(), reviewed_at = now()
   where id = p_id and review_status <> 'n/a';
  if not found then
    raise exception 'Credit application not found';
  end if;
end;
$function$;

revoke execute on function public.staff_credit_decision(uuid, boolean, numeric, text, text, text) from public, anon;
grant execute on function public.staff_credit_decision(uuid, boolean, numeric, text, text, text) to authenticated;

commit;

notify pgrst, 'reload schema';
