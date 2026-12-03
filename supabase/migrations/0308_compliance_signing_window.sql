-- =====================================================================
-- 0308 Supplier Compliance: 3-day signing window before the portal locks
--
-- Until now a published agreement that blocks the portal (NDA, NCA, FAA)
-- locked an unsigned supplier out the moment it was published. Suppliers
-- now get 3 days to sign, counted from the later of:
--   * the date the version was published, and
--   * the date the supplier's first portal login was created.
-- So existing suppliers get 3 days from publishing, a supplier invited later
-- gets 3 days from their login, and a new version gives everyone 3 days again.
--
-- During the window the portal stays fully open and shows a "sign by" date.
-- After it, the existing lock applies unchanged (no shipments, customs files
-- or documents until signed). Nothing about signing, acceptances or the
-- published-text freeze changes. No data changes.
-- =====================================================================

-- Days a supplier has to sign before the portal locks.
create or replace function public.compliance_signing_days()
returns int language sql immutable set search_path = public as $$
  select 3;
$$;

-- When this supplier's first portal login was created (null: no login yet).
create or replace function public.compliance_partner_since(p_kind text, p_partner uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select min(pr.created_at) from public.profiles pr
   where pr.role = 'partner' and pr.partner_kind = p_kind and pr.partner_id = p_partner;
$$;

-- The date by which this supplier must sign this version.
-- A draft (admin preview only) is shown as if published now.
create or replace function public.compliance_sign_by(p_published timestamptz, p_kind text, p_partner uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select greatest(coalesce(p_published, now()),
                  coalesce(public.compliance_partner_since(p_kind, p_partner), now()))
         + make_interval(days => public.compliance_signing_days());
$$;

-- Is this supplier locked out? Only by a blocking version that is unsigned
-- AND past its sign-by date.
create or replace function public.compliance_locked(p_kind text, p_partner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.compliance_current() d
     where d.blocks_portal
       and p_kind = any (d.required_for)
       and not public.compliance_has_accepted(d.id, p_kind, p_partner)
       and now() >= public.compliance_sign_by(d.published_at, p_kind, p_partner));
$$;

-- The gate every partner RPC already uses (partner_job_ids, broker_agent_id, ...).
create or replace function public.partner_nda_ok()
returns boolean language sql stable security definer set search_path = public as $$
  select public.my_partner_id() is not null
     and not public.compliance_locked(public.my_partner_kind(), public.my_partner_id());
$$;
revoke execute on function public.partner_nda_ok() from public, anon;
grant execute on function public.partner_nda_ok() to authenticated;

revoke execute on function public.compliance_partner_since(text, uuid) from public, anon, authenticated;
revoke execute on function public.compliance_sign_by(timestamptz, text, uuid) from public, anon, authenticated;
revoke execute on function public.compliance_locked(text, uuid) from public, anon, authenticated;

-- Re-emitted from 0307: 'ok' follows the window, plus per-document 'sign_by'
-- and an overall 'sign_by' (earliest date among unsigned blocking versions).
create or replace function public.partner_compliance()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v record;
  k text;
  p uuid;
  pv boolean;
  e public.supplier_legal_entities%rowtype;
begin
  select * into v from public.compliance_viewer();
  if v.id is null then
    raise exception 'Only a supplier portal login can do this';
  end if;
  k := v.kind; p := v.id; pv := v.preview;
  if pv then
    e := public.compliance_entity_peek(k, p);
  else
    e := public.compliance_entity(k, p);
  end if;
  return jsonb_build_object(
    'preview', pv,
    'ok', case when pv then not public.compliance_locked(k, p)
               else public.partner_nda_ok() end,
    'sign_by', (select min(public.compliance_sign_by(d.published_at, k, p))
                  from public.compliance_current() d
                 where d.blocks_portal and k = any (d.required_for)
                   and not public.compliance_has_accepted(d.id, k, p)),
    'can_sign', case when pv then false else public.compliance_can_sign() end,
    'entity', public.compliance_entity_fields(e) || jsonb_build_object(
       'status', e.status, 'verified_at', e.verified_at,
       'pending', (select s.fields || jsonb_build_object('submitted_at', s.submitted_at)
                     from public.supplier_legal_entity_submissions s
                    where e.id is not null and s.entity_id = e.id
                      and not exists (select 1 from public.supplier_legal_entity_reviews r where r.submission_id = s.id)
                    order by s.submitted_at desc limit 1),
       'last_rejection', (select jsonb_build_object('note', r.note, 'reviewed_at', r.reviewed_at)
                            from public.supplier_legal_entity_reviews r
                            join public.supplier_legal_entity_submissions s on s.id = r.submission_id
                           where e.id is not null and s.entity_id = e.id and r.decision = 'rejected'
                           order by r.reviewed_at desc limit 1)),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'kind', d.kind, 'category', c.label, 'is_credit_form', c.is_credit_form,
               'title', d.title, 'summary', d.summary, 'reference', d.reference, 'version', d.version,
               'blocks_portal', d.blocks_portal, 'published_at', d.published_at, 'draft', d.draft,
               'sign_by', case when d.blocks_portal then public.compliance_sign_by(d.published_at, k, p) end,
               'accepted', case when d.draft then false else public.compliance_has_accepted(d.id, k, p) end)
             order by c.sort, d.kind, d.draft)
        from (
          select cur.*, false as draft from public.compliance_current() cur
           where k = any (cur.required_for)
          union all
          select x.*, true from (
            select distinct on (dd.kind) dd.* from public.compliance_documents dd
             where pv and dd.published_at is null and k = any (dd.required_for)
             order by dd.kind, dd.version desc) x
        ) d
        join public.compliance_categories c on c.key = d.kind
       where not d.draft or c.active), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(public.compliance_acceptance_json(a) order by a.accepted_at desc)
        from public.partner_compliance_acceptances a
       where a.partner_kind = k and a.partner_id = p), '[]'::jsonb));
end;
$$;
revoke execute on function public.partner_compliance() from public, anon;
grant execute on function public.partner_compliance() to authenticated;
