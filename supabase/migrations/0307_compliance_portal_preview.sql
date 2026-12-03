-- =====================================================================
-- 0307: Supplier Compliance in the admin "View portal as supplier" preview
-- Run in the Supabase SQL editor after 0306.
--
-- 0306's portal read functions only answered a real supplier login, so the
-- admin preview showed "Only a supplier portal login can do this". This
-- makes partner_compliance() and partner_agreement_review() answer an admin
-- who is previewing as a supplier, strictly read-only:
--   * nothing is written in preview (the legal entity row is not created);
--   * can_sign is always false and no review token is issued, so nothing
--     can be signed (partner_accept_agreement still requires a supplier login);
--   * the preview also lists the latest draft per category, rendered exactly
--     as the supplier will see it, marked "draft". Drafts are never shown to
--     suppliers.
-- Only functions change; no table or data changes. Re-runnable.
-- Undo: re-run the two function definitions from 0306.
-- =====================================================================
begin;

-- Whose compliance page this is: a supplier login, or an admin previewing
-- the portal as a supplier (preview = true).
create or replace function public.compliance_viewer()
returns table (kind text, id uuid, preview boolean)
language sql stable security definer set search_path = public as $$
  select v.kind, v.id, v.preview from (
    select p.partner_kind as kind, p.partner_id as id, false as preview, 1 as o
      from public.profiles p
     where p.id = auth.uid() and p.role = 'partner' and p.partner_id is not null and p.partner_kind is not null
    union all
    select p.preview_partner_kind, p.preview_partner_id, true, 2
      from public.profiles p
     where p.id = auth.uid() and p.role = 'admin'
       and p.preview_partner_id is not null and p.preview_partner_kind is not null
       and p.preview_until > now()
  ) v order by v.o limit 1;
$$;

-- The supplier's legal entity without creating it (preview is read-only).
create or replace function public.compliance_entity_peek(p_kind text, p_id uuid)
returns public.supplier_legal_entities language plpgsql stable security definer set search_path = public as $$
declare e public.supplier_legal_entities%rowtype;
begin
  select * into e from public.supplier_legal_entities where partner_kind = p_kind and partner_id = p_id;
  if e.id is null then
    e.partner_kind := p_kind;
    e.partner_id := p_id;
    e.status := 'not_submitted';
    e.vat_not_applicable := false;
    e.identity_version := 1;
  end if;
  return e;
end;
$$;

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
    'ok', case when pv then not exists (
                 select 1 from public.compliance_current() d
                  where d.blocks_portal and k = any (d.required_for)
                    and not public.compliance_has_accepted(d.id, k, p))
               else public.partner_nda_ok() end,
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

create or replace function public.partner_agreement_review(p_document uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v record;
  d public.compliance_documents%rowtype;
  e public.supplier_legal_entities%rowtype;
  em text;
  ctx jsonb;
  missing text[];
  dec public.compliance_declarations%rowtype;
  cat public.compliance_categories%rowtype;
  is_draft boolean := false;
begin
  select * into v from public.compliance_viewer();
  if v.id is null then
    raise exception 'Only a supplier portal login can do this';
  end if;

  if v.preview then
    -- Admin preview: the current version or a draft, never signable.
    select * into d from public.compliance_documents x
     where x.id = p_document and v.kind = any (x.required_for)
       and (x.published_at is null or x.id in (select c.id from public.compliance_current() c));
    if d.id is null then
      raise exception 'This agreement is not open for acceptance. It may have been replaced by a newer version.';
    end if;
    is_draft := d.published_at is null;
    if is_draft then
      d.published_at := now();   -- display only: the publication date shows as today
    end if;
    e := public.compliance_entity_peek(v.kind, v.id);
    em := '[Signer''s login email]';
  else
    d := public.compliance_open_document(p_document);
    e := public.compliance_entity(v.kind, v.id);
    em := public.compliance_my_email();
  end if;

  ctx := public.compliance_context(d, e, em, null);
  missing := public.compliance_missing(d.body, ctx);
  if e.status <> 'verified' then
    missing := array_prepend('Verified company details', missing);
  end if;
  select * into dec from public.compliance_declarations order by version desc limit 1;
  select * into cat from public.compliance_categories where key = d.kind;
  return jsonb_build_object(
    'preview', v.preview,
    'draft', is_draft,
    'document', jsonb_build_object('id', d.id, 'kind', d.kind, 'category', cat.label, 'is_credit_form', cat.is_credit_form,
                                   'title', d.title, 'summary', d.summary, 'reference', d.reference, 'version', d.version,
                                   'published_at', case when is_draft then null else d.published_at end,
                                   'effective_mode', d.effective_mode,
                                   'effective_date', d.effective_date, 'blocks_portal', d.blocks_portal, 'draft', is_draft),
    'body', public.compliance_render(d.body, ctx),
    'entity', public.compliance_entity_fields(e) || jsonb_build_object('status', e.status),
    'signer_email', em,
    'missing', to_jsonb(missing),
    'can_sign', case when v.preview then false else public.compliance_can_sign() end,
    'accepted', case when is_draft then false else public.compliance_has_accepted(d.id, v.kind, v.id) end,
    'declaration', jsonb_build_object('version', dec.version, 'text', dec.text),
    'review_token', case when v.preview then null
                         else public.compliance_sha256(public.compliance_review_basis(d, e, em)::text) end);
end;
$$;
revoke execute on function public.partner_agreement_review(uuid) from public, anon;
grant execute on function public.partner_agreement_review(uuid) to authenticated;

revoke execute on function public.compliance_viewer() from public, anon, authenticated;
revoke execute on function public.compliance_entity_peek(text, uuid) from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
