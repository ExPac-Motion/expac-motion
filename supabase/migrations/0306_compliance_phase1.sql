-- =====================================================================
-- 0306 Supplier Compliance, Phase 1: legal and security infrastructure
-- =====================================================================
-- Design: docs/supplier-compliance-phase1.md (read it first).
--
--   * Published agreement versions are immutable (database guard for every
--     account, admin included); lifecycle (published / superseded / retired /
--     archived) is recorded separately in compliance_document_events.
--   * Managed agreement categories with configurable reference codes
--     (EXP-NDA-V001); acceptance references ACC-2026-000001.
--   * Allowlisted placeholders {{ group.field }}, validated on publish.
--   * Supplier legal entity (verified values kept apart from supplier
--     proposals; admin approval; append-only history).
--   * Signing authority per portal login, off by default, granted by an
--     admin, audited.
--   * The executed record: full resolved text + snapshot + SHA-256 hash,
--     approved declaration, three server-validated confirmations; immutable.
--   * Credit decisions and administrative events in their own append-only
--     tables; everything audited in compliance_audit_events.
--
-- SAFETY: aborts if any acceptance exists (the acceptance table is
-- restructured). Runs in one transaction: either all of it applies or none.
-- Keeps the four existing drafts and their text. Publishes nothing.
-- Rollback (only while there are no acceptances): 0306_rollback.sql.
--
-- Run in the Supabase SQL editor.
-- =====================================================================

begin;

do $$
begin
  if exists (select 1 from public.partner_compliance_acceptances) then
    raise exception 'ABORT 0306: partner_compliance_acceptances is not empty. Stop and reassess before migrating.';
  end if;
  if exists (select 1 from public.compliance_documents where published_at is not null) then
    raise exception 'ABORT 0306: a compliance document is already published. Stop and reassess before migrating.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 1. Shared helpers
-- ---------------------------------------------------------------------

-- Refuses any change: used on every append-only / immutable table.
create or replace function public.compliance_immutable()
returns trigger language plpgsql as $$
begin
  raise exception '% records are permanent and cannot be changed or deleted. Record a correction instead.', tg_table_name
    using errcode = 'insufficient_privilege';
end;
$$;

-- A signed-in supplier portal login (never a staff member previewing the portal).
create or replace function public.compliance_partner_login()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p
                  where p.id = auth.uid() and p.role = 'partner' and p.partner_id is not null);
$$;

-- Does a supplier record exist?
create or replace function public.compliance_partner_exists(p_kind text, p_id uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  return case p_kind
    when 'agent' then exists (select 1 from public.agents where id = p_id)
    when 'transporter' then exists (select 1 from public.transporters where id = p_id)
    when 'clearing_agent' then exists (select 1 from public.clearing_agents where id = p_id)
    when 'destination_agent' then exists (select 1 from public.destination_agents where id = p_id)
    else false end;
end;
$$;

-- The supplier's trading name (the existing "company" field).
create or replace function public.compliance_trading_name(p_kind text, p_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare v text;
begin
  case p_kind
    when 'agent' then select company into v from public.agents where id = p_id;
    when 'transporter' then select company into v from public.transporters where id = p_id;
    when 'clearing_agent' then select company into v from public.clearing_agents where id = p_id;
    when 'destination_agent' then select company into v from public.destination_agents where id = p_id;
    else v := null;
  end case;
  return v;
end;
$$;

create or replace function public.compliance_utc_date(t timestamptz)
returns text language sql immutable as $$ select to_char(t at time zone 'UTC', 'DD/MM/YYYY') $$;

create or replace function public.compliance_utc_stamp(t timestamptz)
returns text language sql immutable as $$ select to_char(t at time zone 'UTC', 'DD/MM/YYYY HH24:MI:SS') || ' UTC' $$;

create or replace function public.compliance_sha256(p text)
returns text language sql immutable set search_path = public, extensions as $$
  select encode(digest(convert_to(p, 'UTF8'), 'sha256'), 'hex');
$$;

-- ---------------------------------------------------------------------
-- 2. Audit trail (append-only)
-- ---------------------------------------------------------------------
create table if not exists public.compliance_audit_events (
  id             uuid primary key default gen_random_uuid(),
  event          text not null,
  actor          uuid default auth.uid(),
  occurred_at    timestamptz not null default now(),
  partner_kind   text,
  partner_id     uuid,
  document_id    uuid,
  acceptance_id  uuid,
  profile_id     uuid,
  details        jsonb not null default '{}'::jsonb
);
create index if not exists compliance_audit_partner_idx on public.compliance_audit_events (partner_kind, partner_id, occurred_at desc);
create index if not exists compliance_audit_document_idx on public.compliance_audit_events (document_id);

create or replace function public.compliance_audit(
  p_event text, p_kind text default null, p_partner uuid default null, p_document uuid default null,
  p_acceptance uuid default null, p_profile uuid default null, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.compliance_audit_events (event, partner_kind, partner_id, document_id, acceptance_id, profile_id, details)
  values (p_event, p_kind, p_partner, p_document, p_acceptance, p_profile, coalesce(p_details, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------
-- 3. Configuration: reference prefixes, declarations, ExPac details
-- ---------------------------------------------------------------------
create table if not exists public.compliance_settings (
  id                     integer primary key default 1 check (id = 1),
  agreement_ref_prefix   text not null default 'EXP' check (agreement_ref_prefix ~ '^[A-Z0-9]{2,8}$'),
  acceptance_ref_prefix  text not null default 'ACC' check (acceptance_ref_prefix ~ '^[A-Z0-9]{2,8}$'),
  updated_by             uuid,
  updated_at             timestamptz not null default now()
);
insert into public.compliance_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.compliance_declarations (
  version     integer primary key,
  text        text not null check (btrim(text) <> ''),
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
insert into public.compliance_declarations (version, text, created_by)
values (1, 'I hereby confirm that I have read and understood this Agreement. I confirm that I am duly authorised to enter into this Agreement on behalf of the Supplier identified herein. By selecting Accept & Sign Agreement, I voluntarily provide my electronic signature and agree that the Supplier shall be bound by the terms and conditions of this Agreement.', null)
on conflict (version) do nothing;

alter table public.company_settings
  add column if not exists registered_address text not null default '',
  add column if not exists legal_email text not null default '';

-- ---------------------------------------------------------------------
-- 4. Agreement categories (replaces the fixed kind list)
-- ---------------------------------------------------------------------
create table if not exists public.compliance_categories (
  key             text primary key check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  label           text not null check (btrim(label) <> ''),
  ref_code        text not null unique check (ref_code ~ '^[A-Z]{2,5}$'),
  is_credit_form  boolean not null default false,
  sort            integer not null default 100,
  active          boolean not null default true,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now()
);
insert into public.compliance_categories (key, label, ref_code, is_credit_form, sort, created_by) values
  ('nda',                'Confidentiality and Non-Disclosure Agreement', 'NDA', false, 10,  null),
  ('non_circumvention',  'Non-Circumvention Agreement',                  'NCA', false, 20,  null),
  ('agency_agreement',   'Freight Forwarding Agency Agreement',          'FAA', false, 30,  null),
  ('supplier_service',   'Supplier and Service Provider Agreement',      'SSA', false, 40,  null),
  ('transporter',        'Transporter Agreement',                        'TRA', false, 50,  null),
  ('clearing_agent',     'Customs Clearing Agent Agreement',             'CCA', false, 60,  null),
  ('warehousing',        'Warehousing Agreement',                        'WHA', false, 70,  null),
  ('sla',                'Service Level Agreement',                      'SLA', false, 80,  null),
  ('data_processing',    'Data Processing Agreement',                    'DPA', false, 90,  null),
  ('terms',              'Standard Terms and Conditions',                'TC',  false, 100, null),
  ('credit_application', 'Credit Facility Application',                  'CFA', true,  110, null)
on conflict (key) do nothing;

alter table public.compliance_documents drop constraint if exists compliance_documents_kind_check;
alter table public.compliance_documents drop constraint if exists compliance_documents_kind_fkey;
alter table public.compliance_documents
  add constraint compliance_documents_kind_fkey foreign key (kind) references public.compliance_categories (key) on update restrict on delete restrict;

-- A category's reference code is frozen once a version of it is published.
create or replace function public.compliance_categories_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Categories cannot be deleted. Mark it inactive instead.';
  end if;
  if new.key is distinct from old.key then
    raise exception 'A category key cannot be changed.';
  end if;
  if new.ref_code is distinct from old.ref_code
     and exists (select 1 from public.compliance_documents d where d.kind = old.key and d.published_at is not null) then
    raise exception 'This category has published agreements, so its reference code can no longer change.';
  end if;
  if new.is_credit_form is distinct from old.is_credit_form
     and exists (select 1 from public.compliance_documents d where d.kind = old.key and d.published_at is not null) then
    raise exception 'This category has published agreements, so its type can no longer change.';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_compliance_categories_guard on public.compliance_categories;
create trigger trg_compliance_categories_guard before update or delete on public.compliance_categories
  for each row execute function public.compliance_categories_guard();

-- ---------------------------------------------------------------------
-- 5. Placeholders: the allowlist, validation and rendering
-- ---------------------------------------------------------------------
-- The only tokens Motion knows. The editor reads this list too.
--   required:   a missing value blocks signing (when the token is used)
--   at_signing: only known when the agreement is signed
create or replace function public.compliance_placeholders()
returns table (token text, label text, grp text, required boolean, at_signing boolean)
language sql immutable as $$
  values
    ('expac.legal_name',               'ExPac legal name',                 'ExPac',                     true,  false),
    ('expac.registration_number',      'ExPac registration number',        'ExPac',                     true,  false),
    ('expac.vat_number',               'ExPac VAT number',                 'ExPac',                     false, false),
    ('expac.address',                  'ExPac address',                    'ExPac',                     true,  false),
    ('expac.registered_address',       'ExPac registered address',         'ExPac',                     true,  false),
    ('expac.email',                    'ExPac email',                      'ExPac',                     true,  false),
    ('expac.phone',                    'ExPac phone',                      'ExPac',                     false, false),
    ('expac.legal_email',              'ExPac legal email',                'ExPac',                     true,  false),
    ('supplier.legal_name',            'Supplier registered legal name',   'Supplier',                  true,  false),
    ('supplier.registration_number',   'Supplier registration number',     'Supplier',                  true,  false),
    ('supplier.country',               'Supplier country of registration', 'Supplier',                  true,  false),
    ('supplier.registered_address',    'Supplier registered address',      'Supplier',                  true,  false),
    ('supplier.vat_number',            'Supplier VAT / tax number',        'Supplier',                  true,  false),
    ('representative.name',            'Representative full name',         'Authorised representative', true,  true),
    ('representative.designation',     'Representative designation',       'Authorised representative', true,  true),
    ('representative.email',           'Representative email',             'Authorised representative', true,  false),
    ('agreement.title',                'Agreement title',                  'Agreement',                 true,  false),
    ('agreement.reference',            'Agreement reference',              'Agreement',                 true,  false),
    ('agreement.version',              'Agreement version',                'Agreement',                 true,  false),
    ('agreement.publication_date',     'Publication date',                 'Agreement',                 true,  false),
    ('agreement.effective_date',       'Effective date',                   'Agreement',                 true,  true),
    ('acceptance.timestamp',           'Acceptance date and time (UTC)',   'Electronic acceptance',     true,  true),
    ('acceptance.reference',           'Acceptance reference',             'Electronic acceptance',     true,  true)
$$;

-- Every placeholder problem in a text: unknown tokens and stray braces.
create or replace function public.compliance_bad_tokens(p_body text)
returns text[] language plpgsql immutable as $$
declare
  m text[];
  bad text[] := '{}';
  rest text := coalesce(p_body, '');
begin
  for m in select regexp_matches(rest, '\{\{([^{}]*)\}\}', 'g') loop
    if not exists (select 1 from public.compliance_placeholders() p where p.token = btrim(m[1])) then
      bad := array_append(bad, '{{' || m[1] || '}}');
    end if;
  end loop;
  rest := regexp_replace(rest, '\{\{[^{}]*\}\}', '', 'g');
  if position('{{' in rest) > 0 or position('}}' in rest) > 0 then
    bad := array_append(bad, 'unmatched {{ or }}');
  end if;
  return (select coalesce(array_agg(distinct b), '{}') from unnest(bad) b);
end;
$$;

-- The tokens a text uses.
create or replace function public.compliance_used_tokens(p_body text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(distinct btrim(m[1])), '{}')
    from regexp_matches(coalesce(p_body, ''), '\{\{([^{}]*)\}\}', 'g') m;
$$;

-- A value placed into agreement text: one line, Markdown characters escaped,
-- so a company name can never add headings, formatting or markup.
create or replace function public.compliance_escape(p text)
returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(btrim(coalesce(p, '')), '\s*[\r\n]+\s*', ', ', 'g'),
           '([\\`*_#\[\]<>|~{}])', '\\\1', 'g');
$$;

-- Replaces each allowlisted token with its value from p_ctx (token -> value).
-- A token with no value shows as a marked gap: [Assigned on signing] for
-- signing values, [Missing: label] otherwise.
create or replace function public.compliance_render(p_body text, p_ctx jsonb)
returns text language plpgsql immutable as $$
declare
  m text[];
  out text := coalesce(p_body, '');
  ph record;
  v text;
begin
  for m in select distinct regexp_matches(coalesce(p_body, ''), '\{\{([^{}]*)\}\}', 'g') loop
    select * into ph from public.compliance_placeholders() p where p.token = btrim(m[1]);
    if ph.token is null then
      continue;
    end if;
    v := nullif(btrim(coalesce(p_ctx ->> ph.token, '')), '');
    out := replace(out, '{{' || m[1] || '}}',
                   case when v is not null then public.compliance_escape(v)
                        when ph.at_signing then '[Assigned on signing]'
                        else '[Missing: ' || ph.label || ']' end);
  end loop;
  return out;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Agreement versions: reference, effective date, immutability
-- ---------------------------------------------------------------------
alter table public.compliance_documents
  add column if not exists reference      text,
  add column if not exists effective_mode text not null default 'on_acceptance',
  add column if not exists effective_date date,
  add column if not exists published_by   uuid;
alter table public.compliance_documents drop constraint if exists compliance_documents_effective_mode_check;
alter table public.compliance_documents
  add constraint compliance_documents_effective_mode_check check (effective_mode in ('on_acceptance', 'fixed'));
create unique index if not exists compliance_documents_reference_key on public.compliance_documents (reference);

create or replace function public.compliance_doc_reference(p_kind text, p_version integer)
returns text language sql stable security definer set search_path = public as $$
  select s.agreement_ref_prefix || '-' || c.ref_code || '-V' || lpad(p_version::text, 3, '0')
    from public.compliance_settings s, public.compliance_categories c
   where s.id = 1 and c.key = p_kind;
$$;

-- Lifecycle, kept apart from the immutable content.
create table if not exists public.compliance_document_events (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.compliance_documents (id) on delete restrict,
  event        text not null check (event in ('published', 'superseded', 'retired', 'archived')),
  reason       text,
  actor        uuid default auth.uid(),
  occurred_at  timestamptz not null default now(),
  unique (document_id, event)
);

-- draft / published / superseded / retired / archived
create or replace function public.compliance_doc_status(p_id uuid)
returns text language sql stable security definer set search_path = public as $$
  select case
    when d.published_at is null then 'draft'
    when exists (select 1 from public.compliance_document_events e where e.document_id = d.id and e.event = 'archived') then 'archived'
    when exists (select 1 from public.compliance_document_events e where e.document_id = d.id and e.event = 'retired') then 'retired'
    when exists (select 1 from public.compliance_document_events e where e.document_id = d.id and e.event = 'superseded') then 'superseded'
    else 'published' end
  from public.compliance_documents d where d.id = p_id;
$$;

create or replace function public.compliance_documents_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  bad text[];
begin
  if tg_op = 'DELETE' then
    if old.published_at is not null then
      raise exception 'A published agreement can never be deleted. Retire or archive it instead.';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.published_at is not null then
      raise exception 'Create the agreement as a draft, then publish it.';
    end if;
    new.published_by := null;
    new.reference := public.compliance_doc_reference(new.kind, new.version);
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE of a published version: nothing may change.
  if old.published_at is not null then
    if (new.kind, new.version, new.reference, new.title, new.summary, new.body, new.required_for,
        new.blocks_portal, new.effective_mode, new.effective_date, new.published_at, new.published_by, new.created_at)
       is distinct from
       (old.kind, old.version, old.reference, old.title, old.summary, old.body, old.required_for,
        old.blocks_portal, old.effective_mode, old.effective_date, old.published_at, old.published_by, old.created_at) then
      raise exception 'This version is published and can never be changed. Create a new version instead.';
    end if;
    new.updated_at := old.updated_at;
    return new;
  end if;

  -- UPDATE of a draft.
  new.reference := public.compliance_doc_reference(new.kind, new.version);
  new.updated_at := now();
  if new.published_at is null then
    new.published_by := null;
    return new;
  end if;

  -- Publishing.
  if not public.is_admin() then
    raise exception 'Only an administrator can publish an agreement.';
  end if;
  if btrim(coalesce(new.body, '')) = '' or btrim(coalesce(new.title, '')) = '' then
    raise exception 'An agreement needs a title and text before it can be published.';
  end if;
  bad := public.compliance_bad_tokens(new.body);
  if cardinality(bad) > 0 then
    raise exception 'Unknown or invalid placeholders: %', array_to_string(bad, ', ');
  end if;
  if cardinality(new.required_for) = 0 then
    raise exception 'Choose at least one supplier type who must accept it.';
  end if;
  if new.effective_mode = 'fixed' and new.effective_date is null then
    raise exception 'Choose the effective date, or make it effective on acceptance.';
  end if;
  if exists (select 1 from public.compliance_documents d
              where d.kind = new.kind and d.published_at is not null and d.version >= new.version) then
    raise exception 'Version % is not newer than the published version.', new.version;
  end if;
  if not exists (select 1 from public.compliance_categories c where c.key = new.kind and c.active) then
    raise exception 'This agreement category is inactive.';
  end if;
  new.published_at := now();
  new.published_by := auth.uid();
  return new;
end;
$$;
drop trigger if exists trg_compliance_documents_guard on public.compliance_documents;
create trigger trg_compliance_documents_guard before insert or update or delete on public.compliance_documents
  for each row execute function public.compliance_documents_guard();

-- After publishing: record it, and mark older versions superseded.
create or replace function public.compliance_documents_published()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o record;
begin
  if old.published_at is null and new.published_at is not null then
    insert into public.compliance_document_events (document_id, event, reason) values (new.id, 'published', null);
    perform public.compliance_audit('agreement_published', null, null, new.id, null, null,
      jsonb_build_object('reference', new.reference, 'version', new.version, 'title', new.title));
    for o in select d.id, d.reference from public.compliance_documents d
              where d.kind = new.kind and d.published_at is not null and d.id <> new.id
                and not exists (select 1 from public.compliance_document_events e where e.document_id = d.id and e.event = 'superseded') loop
      insert into public.compliance_document_events (document_id, event, reason)
      values (o.id, 'superseded', 'Replaced by ' || new.reference);
      perform public.compliance_audit('agreement_superseded', null, null, o.id, null, null,
        jsonb_build_object('reference', o.reference, 'superseded_by', new.reference));
    end loop;
  end if;
  return null;
end;
$$;
drop trigger if exists trg_compliance_documents_published on public.compliance_documents;
create trigger trg_compliance_documents_published after update on public.compliance_documents
  for each row execute function public.compliance_documents_published();

-- References for the existing drafts (text untouched).
update public.compliance_documents set reference = null where published_at is null;

-- The current version of each category: its latest published version,
-- unless that version is retired or archived (then the category has none).
create or replace function public.compliance_current()
returns setof public.compliance_documents language sql stable security definer set search_path = public as $$
  select d.* from (
    select distinct on (kind) * from public.compliance_documents
     where published_at is not null
     order by kind, version desc
  ) d
  where not exists (select 1 from public.compliance_document_events e
                     where e.document_id = d.id and e.event in ('retired', 'archived'));
$$;
revoke execute on function public.compliance_current() from public, anon;
grant execute on function public.compliance_current() to authenticated;

-- ---------------------------------------------------------------------
-- 7. Supplier legal entity
-- ---------------------------------------------------------------------
-- Verified values only (written by an administrator's approval or
-- correction). Supplier proposals live in the submissions table.
create table if not exists public.supplier_legal_entities (
  id                   uuid primary key default gen_random_uuid(),
  partner_kind         text not null check (partner_kind in ('agent', 'transporter', 'clearing_agent', 'destination_agent')),
  partner_id           uuid not null,
  status               text not null default 'not_submitted'
                         check (status in ('not_submitted', 'pending_verification', 'verified', 'changes_pending', 'rejected')),
  legal_name           text,
  registration_number  text,
  country              text,
  registered_address   text,
  postal_address       text,
  vat_number           text,
  vat_not_applicable   boolean not null default false,
  identity_version     integer not null default 1,
  verified_by          uuid,
  verified_at          timestamptz,
  partner_deleted_at   timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (partner_kind, partner_id)
);
-- For future consolidation of records that belong to one verified entity.
create index if not exists supplier_legal_entities_regno_idx
  on public.supplier_legal_entities (lower(country), lower(registration_number)) where registration_number is not null;

create or replace function public.supplier_legal_entities_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Supplier legal entity records cannot be deleted.';
  end if;
  if tg_op = 'INSERT' then
    if not public.compliance_partner_exists(new.partner_kind, new.partner_id) then
      raise exception 'Unknown supplier';
    end if;
  elsif (new.partner_kind, new.partner_id) is distinct from (old.partner_kind, old.partner_id) then
    raise exception 'A legal entity record cannot move to another supplier.';
  elsif new.identity_version < old.identity_version then
    raise exception 'The identity version can only go up.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists trg_supplier_legal_entities_check on public.supplier_legal_entities;
create trigger trg_supplier_legal_entities_check before insert or update or delete on public.supplier_legal_entities
  for each row execute function public.supplier_legal_entities_check();

create table if not exists public.supplier_legal_entity_submissions (
  id            uuid primary key default gen_random_uuid(),
  entity_id     uuid not null references public.supplier_legal_entities (id) on delete restrict,
  fields        jsonb not null,
  submitted_by  uuid default auth.uid(),
  submitted_at  timestamptz not null default now()
);
create table if not exists public.supplier_legal_entity_reviews (
  id                     uuid primary key default gen_random_uuid(),
  submission_id          uuid not null unique references public.supplier_legal_entity_submissions (id) on delete restrict,
  decision               text not null check (decision in ('approved', 'rejected')),
  note                   text,
  identity_change        boolean not null default false,
  requires_reacceptance  boolean not null default false,
  reviewed_by            uuid default auth.uid(),
  reviewed_at            timestamptz not null default now()
);
create table if not exists public.supplier_legal_entity_history (
  id                     uuid primary key default gen_random_uuid(),
  entity_id              uuid not null references public.supplier_legal_entities (id) on delete restrict,
  change_type            text not null check (change_type in ('verified', 'correction')),
  previous               jsonb,
  current                jsonb not null,
  reason                 text,
  identity_change        boolean not null default false,
  requires_reacceptance  boolean not null default false,
  identity_version       integer not null,
  submission_id          uuid references public.supplier_legal_entity_submissions (id) on delete restrict,
  actor                  uuid default auth.uid(),
  occurred_at            timestamptz not null default now()
);

-- A deleted supplier keeps its legal entity record (flagged), never an orphan.
create or replace function public.compliance_partner_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
declare k text := tg_argv[0];
begin
  update public.supplier_legal_entities set partner_deleted_at = now()
   where partner_kind = k and partner_id = old.id and partner_deleted_at is null;
  return old;
end;
$$;
drop trigger if exists trg_compliance_partner_deleted on public.agents;
create trigger trg_compliance_partner_deleted after delete on public.agents
  for each row execute function public.compliance_partner_deleted('agent');
drop trigger if exists trg_compliance_partner_deleted on public.transporters;
create trigger trg_compliance_partner_deleted after delete on public.transporters
  for each row execute function public.compliance_partner_deleted('transporter');
drop trigger if exists trg_compliance_partner_deleted on public.clearing_agents;
create trigger trg_compliance_partner_deleted after delete on public.clearing_agents
  for each row execute function public.compliance_partner_deleted('clearing_agent');
drop trigger if exists trg_compliance_partner_deleted on public.destination_agents;
create trigger trg_compliance_partner_deleted after delete on public.destination_agents
  for each row execute function public.compliance_partner_deleted('destination_agent');

-- The supplier's legal entity row, created on first use.
create or replace function public.compliance_entity(p_kind text, p_id uuid)
returns public.supplier_legal_entities language plpgsql security definer set search_path = public as $$
declare e public.supplier_legal_entities%rowtype;
begin
  select * into e from public.supplier_legal_entities where partner_kind = p_kind and partner_id = p_id;
  if e.id is null then
    insert into public.supplier_legal_entities (partner_kind, partner_id) values (p_kind, p_id)
    on conflict (partner_kind, partner_id) do nothing;
    select * into e from public.supplier_legal_entities where partner_kind = p_kind and partner_id = p_id;
  end if;
  return e;
end;
$$;

create or replace function public.compliance_entity_fields(e public.supplier_legal_entities)
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'legal_name', e.legal_name, 'registration_number', e.registration_number, 'country', e.country,
    'registered_address', e.registered_address, 'postal_address', e.postal_address,
    'vat_number', e.vat_number, 'vat_not_applicable', e.vat_not_applicable);
$$;

-- Cleans and checks legal entity fields (supplier or staff input).
create or replace function public.compliance_clean_entity(p jsonb)
returns jsonb language plpgsql immutable as $$
declare
  v jsonb;
  na boolean := coalesce((p ->> 'vat_not_applicable')::boolean, false);
begin
  v := jsonb_build_object(
    'legal_name',          nullif(btrim(coalesce(p ->> 'legal_name', '')), ''),
    'registration_number', nullif(btrim(coalesce(p ->> 'registration_number', '')), ''),
    'country',             nullif(btrim(coalesce(p ->> 'country', '')), ''),
    'registered_address',  nullif(btrim(coalesce(p ->> 'registered_address', '')), ''),
    'postal_address',      nullif(btrim(coalesce(p ->> 'postal_address', '')), ''),
    'vat_number',          case when na then null else nullif(btrim(coalesce(p ->> 'vat_number', '')), '') end,
    'vat_not_applicable',  na);
  if v ->> 'legal_name' is null then raise exception 'The registered legal name is required.'; end if;
  if v ->> 'registration_number' is null then raise exception 'The company registration number is required.'; end if;
  if v ->> 'country' is null then raise exception 'The country of registration is required.'; end if;
  if v ->> 'registered_address' is null then raise exception 'The registered physical address is required.'; end if;
  if v ->> 'vat_number' is null and not na then
    raise exception 'Enter the VAT / tax number, or tick that the supplier is not VAT registered.';
  end if;
  if length(v::text) > 4000 then raise exception 'These details are too long.'; end if;
  return v;
end;
$$;

-- Fields that identify the contracting legal entity.
create or replace function public.compliance_identity_changed(a jsonb, b jsonb)
returns boolean language sql immutable as $$
  select a is not null and (
         lower(coalesce(a ->> 'legal_name', '')) <> lower(coalesce(b ->> 'legal_name', ''))
      or lower(coalesce(a ->> 'registration_number', '')) <> lower(coalesce(b ->> 'registration_number', ''))
      or lower(coalesce(a ->> 'country', '')) <> lower(coalesce(b ->> 'country', '')));
$$;

-- ---------------------------------------------------------------------
-- 8. Signing authority per portal login (off by default)
-- ---------------------------------------------------------------------
create table if not exists public.supplier_signatories (
  id             uuid primary key default gen_random_uuid(),
  profile_id     uuid not null,
  partner_kind   text not null check (partner_kind in ('agent', 'transporter', 'clearing_agent', 'destination_agent')),
  partner_id     uuid not null,
  email          text,
  granted_by     uuid default auth.uid(),
  granted_at     timestamptz not null default now(),
  grant_reason   text,
  revoked_by     uuid,
  revoked_at     timestamptz,
  revoke_reason  text
);
create unique index if not exists supplier_signatories_active_key
  on public.supplier_signatories (profile_id, partner_kind, partner_id) where revoked_at is null;

-- A grant is permanent; only its revocation may be added, once.
create or replace function public.supplier_signatories_guard()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Signing grants are permanent records. Revoke it instead.';
  end if;
  if old.revoked_at is not null
     or (new.id, new.profile_id, new.partner_kind, new.partner_id, new.email, new.granted_by, new.granted_at, new.grant_reason)
        is distinct from
        (old.id, old.profile_id, old.partner_kind, old.partner_id, old.email, old.granted_by, old.granted_at, old.grant_reason)
     or new.revoked_at is null then
    raise exception 'A signing grant can only be revoked, once.';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_supplier_signatories_guard on public.supplier_signatories;
create trigger trg_supplier_signatories_guard before update or delete on public.supplier_signatories
  for each row execute function public.supplier_signatories_guard();

create or replace function public.compliance_can_sign()
returns boolean language sql stable security definer set search_path = public as $$
  select public.compliance_partner_login() and exists (
    select 1 from public.supplier_signatories s
     where s.profile_id = auth.uid() and s.revoked_at is null
       and s.partner_kind = public.my_partner_kind() and s.partner_id = public.my_partner_id());
$$;

-- ---------------------------------------------------------------------
-- 9. The executed record
-- ---------------------------------------------------------------------
-- No acceptance exists (checked above), so the table is restructured freely.
alter table public.partner_compliance_acceptances
  drop constraint if exists partner_compliance_acceptances_review_status_check,
  drop constraint if exists partner_compliance_acceptances_reviewed_by_fkey,
  drop constraint if exists partner_compliance_acceptances_accepted_by_fkey,
  drop constraint if exists partner_compliance_acceptance_document_id_partner_kind_part_key,
  drop constraint if exists partner_compliance_acceptances_document_id_partner_kind_partner_id_key;
alter table public.partner_compliance_acceptances
  drop column if exists review_status,
  drop column if exists credit_limit,
  drop column if exists credit_currency,
  drop column if exists payment_terms,
  drop column if exists review_note,
  drop column if exists reviewed_by,
  drop column if exists reviewed_at;
alter table public.partner_compliance_acceptances
  add column if not exists reference                text,
  add column if not exists legal_entity_id          uuid references public.supplier_legal_entities (id) on delete restrict,
  add column if not exists entity_identity_version  integer,
  add column if not exists signer_email             text,
  add column if not exists read_confirmed           boolean,
  add column if not exists authority_confirmed      boolean,
  add column if not exists esign_consent            boolean,
  add column if not exists declaration_version      integer references public.compliance_declarations (version) on delete restrict,
  add column if not exists declaration_text         text,
  add column if not exists effective_date           date,
  add column if not exists ip_source                text,
  add column if not exists forwarded_for            text,
  add column if not exists rendered_body            text,
  add column if not exists snapshot                 jsonb,
  add column if not exists snapshot_hash            text,
  add column if not exists hash_algorithm           text not null default 'SHA-256',
  add column if not exists canonical_version        text not null default 'motion-jsonb-v1';
alter table public.partner_compliance_acceptances
  alter column reference set not null,
  alter column legal_entity_id set not null,
  alter column entity_identity_version set not null,
  alter column signer_email set not null,
  alter column signer_title set not null,
  alter column accepted_by set not null,
  alter column read_confirmed set not null,
  alter column authority_confirmed set not null,
  alter column esign_consent set not null,
  alter column declaration_version set not null,
  alter column declaration_text set not null,
  alter column effective_date set not null,
  alter column rendered_body set not null,
  alter column snapshot set not null,
  alter column snapshot_hash set not null;
alter table public.partner_compliance_acceptances
  drop constraint if exists pca_confirmations_check,
  drop constraint if exists pca_signer_check,
  drop constraint if exists pca_hash_check;
alter table public.partner_compliance_acceptances
  add constraint pca_confirmations_check check (read_confirmed and authority_confirmed and esign_consent),
  add constraint pca_signer_check check (btrim(signer_name) <> '' and btrim(signer_title) <> '' and btrim(signature) <> '' and btrim(signer_email) <> ''),
  add constraint pca_hash_check check (snapshot_hash ~ '^[0-9a-f]{64}$');
create unique index if not exists partner_compliance_acceptances_reference_key on public.partner_compliance_acceptances (reference);
-- One acceptance per agreement version, supplier and legal identity.
create unique index if not exists partner_compliance_acceptances_once_key
  on public.partner_compliance_acceptances (document_id, partner_kind, partner_id, entity_identity_version);

-- Credit decisions: append-only; the latest is the current one.
create table if not exists public.compliance_credit_decisions (
  id              uuid primary key default gen_random_uuid(),
  acceptance_id   uuid not null references public.partner_compliance_acceptances (id) on delete restrict,
  decision        text not null check (decision in ('approved', 'declined')),
  credit_limit    numeric(14, 2),
  credit_currency text,
  payment_terms   text,
  note            text,
  decided_by      uuid default auth.uid(),
  decided_at      timestamptz not null default now()
);
create index if not exists compliance_credit_decisions_acc_idx on public.compliance_credit_decisions (acceptance_id, decided_at desc);

-- Notes, corrections, cancellations, revocations: append-only, never on the record itself.
create table if not exists public.compliance_acceptance_events (
  id             uuid primary key default gen_random_uuid(),
  acceptance_id  uuid not null references public.partner_compliance_acceptances (id) on delete restrict,
  event          text not null check (event in ('note', 'correction', 'cancellation', 'revocation')),
  reason         text not null check (btrim(reason) <> ''),
  actor          uuid default auth.uid(),
  occurred_at    timestamptz not null default now()
);

-- Gapless, concurrency-safe acceptance numbers per year.
create table if not exists public.compliance_counters (
  scope  text primary key,
  last   bigint not null default 0
);

create or replace function public.compliance_next_acceptance_reference()
returns text language plpgsql security definer set search_path = public as $$
declare
  yr text := to_char(now() at time zone 'UTC', 'YYYY');
  pre text;
  n bigint;
begin
  select acceptance_ref_prefix into pre from public.compliance_settings where id = 1;
  insert into public.compliance_counters as c (scope, last) values (pre || '-' || yr, 1)
  on conflict (scope) do update set last = c.last + 1
  returning last into n;
  return pre || '-' || yr || '-' || lpad(n::text, 6, '0');
end;
$$;

-- ---------------------------------------------------------------------
-- 10. Permanence: triggers + privileges + RLS
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['partner_compliance_acceptances', 'compliance_credit_decisions', 'compliance_acceptance_events',
                           'compliance_audit_events', 'compliance_document_events', 'compliance_declarations',
                           'supplier_legal_entity_submissions', 'supplier_legal_entity_reviews',
                           'supplier_legal_entity_history'] loop
    execute format('drop trigger if exists trg_%1$s_immutable on public.%1$I', t);
    execute format('create trigger trg_%1$s_immutable before update or delete on public.%1$I
                      for each row execute function public.compliance_immutable()', t);
    execute format('drop trigger if exists trg_%1$s_no_truncate on public.%1$I', t);
    execute format('create trigger trg_%1$s_no_truncate before truncate on public.%1$I
                      for each statement execute function public.compliance_immutable()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists "team full access" on public.%I', t);
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (public.is_staff())', t);
  end loop;

  foreach t in array array['supplier_legal_entities', 'supplier_signatories', 'compliance_counters', 'compliance_settings'] loop
    execute format('drop trigger if exists trg_%1$s_no_truncate on public.%1$I', t);
    execute format('create trigger trg_%1$s_no_truncate before truncate on public.%1$I
                      for each statement execute function public.compliance_immutable()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (public.is_staff())', t);
  end loop;
end;
$$;

-- Categories: staff read; administrators add and edit (never delete).
alter table public.compliance_categories enable row level security;
revoke all on public.compliance_categories from anon, authenticated;
grant select, insert, update on public.compliance_categories to authenticated;
drop policy if exists "staff read" on public.compliance_categories;
create policy "staff read" on public.compliance_categories for select to authenticated using (public.is_staff());
drop policy if exists "admin add" on public.compliance_categories;
create policy "admin add" on public.compliance_categories for insert to authenticated with check (public.is_admin());
drop policy if exists "admin edit" on public.compliance_categories;
create policy "admin edit" on public.compliance_categories for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Agreement versions: staff draft; publishing checked by the guard.
revoke all on public.compliance_documents from anon;
revoke truncate on public.compliance_documents from authenticated;
drop trigger if exists trg_compliance_documents_no_truncate on public.compliance_documents;
create trigger trg_compliance_documents_no_truncate before truncate on public.compliance_documents
  for each statement execute function public.compliance_immutable();

-- ---------------------------------------------------------------------
-- 11. Mandatory gate (unchanged rule; identity-aware; ignores withdrawn versions)
-- ---------------------------------------------------------------------
-- Does this supplier hold a valid acceptance of this version?
create or replace function public.compliance_has_accepted(p_document uuid, p_kind text, p_partner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.partner_compliance_acceptances a
     where a.document_id = p_document and a.partner_kind = p_kind and a.partner_id = p_partner
       and a.entity_identity_version = coalesce(
             (select e.identity_version from public.supplier_legal_entities e
               where e.partner_kind = p_kind and e.partner_id = p_partner), 1)
       and not exists (select 1 from public.compliance_acceptance_events x
                        where x.acceptance_id = a.id and x.event in ('cancellation', 'revocation')));
$$;

create or replace function public.partner_nda_ok()
returns boolean language sql stable security definer set search_path = public as $$
  select public.my_partner_id() is not null and not exists (
    select 1 from public.compliance_current() d
     where d.blocks_portal
       and public.my_partner_kind() = any (d.required_for)
       and not public.compliance_has_accepted(d.id, public.my_partner_kind(), public.my_partner_id()));
$$;
revoke execute on function public.partner_nda_ok() from public, anon;
grant execute on function public.partner_nda_ok() to authenticated;

-- ---------------------------------------------------------------------
-- 12. Building what the supplier reviews and signs
-- ---------------------------------------------------------------------
-- Token values. p_signing: name, designation, signature time and reference
-- (null while reviewing).
create or replace function public.compliance_context(
  d public.compliance_documents, e public.supplier_legal_entities, p_email text, p_signing jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  cs public.company_settings%rowtype;
  v_at timestamptz := (p_signing ->> 'accepted_at')::timestamptz;
begin
  select * into cs from public.company_settings order by id limit 1;
  return jsonb_build_object(
    'expac.legal_name',             nullif(btrim(cs.legal_name), ''),
    'expac.registration_number',    nullif(btrim(cs.reg_no), ''),
    'expac.vat_number',             coalesce(nullif(btrim(cs.vat_no), ''), 'Not applicable'),
    'expac.address',                nullif(btrim(cs.postal_address), ''),
    'expac.registered_address',     nullif(btrim(cs.registered_address), ''),
    'expac.email',                  nullif(btrim(cs.email), ''),
    'expac.phone',                  coalesce(nullif(btrim(cs.tel), ''), 'Not applicable'),
    'expac.legal_email',            coalesce(nullif(btrim(cs.legal_email), ''), nullif(btrim(cs.email), '')),
    'supplier.legal_name',          case when e.status in ('verified', 'changes_pending') then e.legal_name end,
    'supplier.registration_number', case when e.status in ('verified', 'changes_pending') then e.registration_number end,
    'supplier.country',             case when e.status in ('verified', 'changes_pending') then e.country end,
    'supplier.registered_address',  case when e.status in ('verified', 'changes_pending') then e.registered_address end,
    'supplier.vat_number',          case when e.status in ('verified', 'changes_pending')
                                         then case when e.vat_not_applicable then 'Not applicable' else e.vat_number end end,
    'representative.name',          p_signing ->> 'name',
    'representative.designation',   p_signing ->> 'designation',
    'representative.email',         p_email,
    'agreement.title',              d.title,
    'agreement.reference',          d.reference,
    'agreement.version',            d.version::text,
    'agreement.publication_date',   public.compliance_utc_date(d.published_at),
    'agreement.effective_date',     case when d.effective_mode = 'fixed' then to_char(d.effective_date, 'DD/MM/YYYY')
                                         when v_at is not null then public.compliance_utc_date(v_at) end,
    'acceptance.timestamp',         case when v_at is not null then public.compliance_utc_stamp(v_at) end,
    'acceptance.reference',         p_signing ->> 'reference');
end;
$$;

-- Required values the text uses that are missing (signing values excluded).
create or replace function public.compliance_missing(p_body text, p_ctx jsonb)
returns text[] language sql immutable as $$
  select coalesce(array_agg(p.label order by p.token), '{}')
    from public.compliance_placeholders() p
   where p.token = any (public.compliance_used_tokens(p_body))
     and p.required and not p.at_signing
     and nullif(btrim(coalesce(p_ctx ->> p.token, '')), '') is null;
$$;

-- The current version open to this supplier, or an error.
create or replace function public.compliance_open_document(p_document uuid)
returns public.compliance_documents language plpgsql stable security definer set search_path = public as $$
declare d public.compliance_documents%rowtype;
begin
  if public.my_partner_id() is null then
    raise exception 'Only a supplier portal login can do this';
  end if;
  select * into d from public.compliance_current() c where c.id = p_document;
  if d.id is null or not (public.my_partner_kind() = any (d.required_for)) then
    raise exception 'This agreement is not open for acceptance. It may have been replaced by a newer version.';
  end if;
  return d;
end;
$$;

-- Everything the review depends on; its hash is the review token.
create or replace function public.compliance_review_basis(d public.compliance_documents, e public.supplier_legal_entities, p_email text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'document_id', d.id, 'reference', d.reference, 'published_at', extract(epoch from d.published_at)::text,
    'body', public.compliance_render(d.body, public.compliance_context(d, e, p_email, null)),
    'entity_id', e.id, 'entity_status', e.status, 'identity_version', e.identity_version,
    'entity', public.compliance_entity_fields(e),
    'signer_email', p_email,
    'declaration_version', (select max(version) from public.compliance_declarations));
$$;

create or replace function public.compliance_my_email()
returns text language sql stable security definer set search_path = public as $$
  select lower(btrim(email)) from auth.users where id = auth.uid();
$$;

-- What the supplier reviews before signing.
create or replace function public.partner_agreement_review(p_document uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  d public.compliance_documents%rowtype;
  e public.supplier_legal_entities%rowtype;
  em text := public.compliance_my_email();
  ctx jsonb;
  missing text[];
  dec public.compliance_declarations%rowtype;
  cat public.compliance_categories%rowtype;
begin
  d := public.compliance_open_document(p_document);
  e := public.compliance_entity(public.my_partner_kind(), public.my_partner_id());
  ctx := public.compliance_context(d, e, em, null);
  missing := public.compliance_missing(d.body, ctx);
  if e.status <> 'verified' then
    missing := array_prepend('Verified company details', missing);
  end if;
  select * into dec from public.compliance_declarations order by version desc limit 1;
  select * into cat from public.compliance_categories where key = d.kind;
  return jsonb_build_object(
    'document', jsonb_build_object('id', d.id, 'kind', d.kind, 'category', cat.label, 'is_credit_form', cat.is_credit_form,
                                   'title', d.title, 'summary', d.summary, 'reference', d.reference, 'version', d.version,
                                   'published_at', d.published_at, 'effective_mode', d.effective_mode,
                                   'effective_date', d.effective_date, 'blocks_portal', d.blocks_portal),
    'body', public.compliance_render(d.body, ctx),
    'entity', public.compliance_entity_fields(e) || jsonb_build_object('status', e.status),
    'signer_email', em,
    'missing', to_jsonb(missing),
    'can_sign', public.compliance_can_sign(),
    'accepted', public.compliance_has_accepted(d.id, public.my_partner_kind(), public.my_partner_id()),
    'declaration', jsonb_build_object('version', dec.version, 'text', dec.text),
    'review_token', public.compliance_sha256(public.compliance_review_basis(d, e, em)::text));
end;
$$;
revoke execute on function public.partner_agreement_review(uuid) from public, anon;
grant execute on function public.partner_agreement_review(uuid) to authenticated;

-- Accept & Sign. Atomic: the acceptance, its reference, snapshot, hash,
-- audit event and ExPac task are written together or not at all.
create or replace function public.partner_accept_agreement(
  p_document uuid, p_review_token text, p_name text, p_designation text, p_signature text,
  p_email_confirmed boolean, p_read boolean, p_authority boolean, p_consent boolean,
  p_form jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  k text := public.my_partner_kind();
  p uuid := public.my_partner_id();
  d public.compliance_documents%rowtype;
  e public.supplier_legal_entities%rowtype;
  cat public.compliance_categories%rowtype;
  dec public.compliance_declarations%rowtype;
  em text := public.compliance_my_email();
  ctx jsonb;
  missing text[];
  hdr jsonb;
  ip text;
  ip_src text;
  fwd text;
  ua text;
  v_at timestamptz;
  ref text;
  body text;
  snap jsonb;
  hash text;
  aid uuid;
  who text;
  nm text := btrim(coalesce(p_name, ''));
  des text := btrim(coalesce(p_designation, ''));
  sig text := btrim(coalesce(p_signature, ''));
  frm jsonb := coalesce(p_form, '{}'::jsonb);
begin
  if not public.compliance_partner_login() then
    raise exception 'Only a supplier portal login can sign an agreement.';
  end if;
  if not public.compliance_can_sign() then
    raise exception 'You are not authorised to sign agreements for your company. ExPac must enable signing for you first.';
  end if;
  d := public.compliance_open_document(p_document);
  select * into cat from public.compliance_categories where key = d.kind;

  -- One signing at a time per supplier and agreement.
  perform pg_advisory_xact_lock(hashtext('compliance:' || d.id::text || ':' || k || ':' || p::text));

  e := public.compliance_entity(k, p);
  if public.compliance_has_accepted(d.id, k, p) then
    raise exception 'Your company has already accepted this version.';
  end if;
  if not (coalesce(p_read, false) and coalesce(p_authority, false) and coalesce(p_consent, false)) then
    raise exception 'Confirm that you have read the agreement, that you are authorised to bind the supplier, and that you consent to signing electronically.';
  end if;
  if not coalesce(p_email_confirmed, false) or em is null then
    raise exception 'Confirm your email address.';
  end if;
  if nm = '' or des = '' then
    raise exception 'Your full name and designation are required.';
  end if;
  if length(nm) > 200 or length(des) > 200 then
    raise exception 'Your name or designation is too long.';
  end if;
  if sig = '' or lower(sig) <> lower(nm) then
    raise exception 'Type your full name exactly as your signature.';
  end if;
  if e.status <> 'verified' then
    raise exception 'Your company details must be verified by ExPac before you can sign.';
  end if;
  ctx := public.compliance_context(d, e, em, null);
  missing := public.compliance_missing(d.body, ctx);
  if cardinality(missing) > 0 then
    raise exception 'Information is missing: %', array_to_string(missing, ', ');
  end if;
  if p_review_token is null
     or p_review_token <> public.compliance_sha256(public.compliance_review_basis(d, e, em)::text) then
    raise exception 'This agreement or your company details changed after you opened it. Please review it again.';
  end if;
  if cat.is_credit_form and frm = '{}'::jsonb then
    raise exception 'Complete the application details.';
  end if;
  if length(frm::text) > 20000 then
    raise exception 'The application details are too long.';
  end if;

  select * into dec from public.compliance_declarations order by version desc limit 1;

  begin
    hdr := nullif(current_setting('request.headers', true), '')::jsonb;
  exception when others then
    hdr := null;
  end;
  fwd := left(hdr ->> 'x-forwarded-for', 500);
  if nullif(btrim(hdr ->> 'cf-connecting-ip'), '') is not null then
    ip := btrim(hdr ->> 'cf-connecting-ip'); ip_src := 'cf-connecting-ip';
  elsif nullif(btrim(fwd), '') is not null then
    ip := btrim(regexp_replace(fwd, '^.*,', '')); ip_src := 'x-forwarded-for (right-most)';
  else
    ip := null; ip_src := 'unavailable';
  end if;
  ua := left(hdr ->> 'user-agent', 400);

  v_at := now();
  ref := public.compliance_next_acceptance_reference();
  ctx := public.compliance_context(d, e, em,
           jsonb_build_object('name', nm, 'designation', des, 'accepted_at', v_at, 'reference', ref));
  body := public.compliance_render(d.body, ctx);

  snap := jsonb_build_object(
    'canonical_version', 'motion-jsonb-v1',
    'agreement', jsonb_build_object(
       'id', d.id, 'category', d.kind, 'category_label', cat.label, 'title', d.title, 'reference', d.reference,
       'version', d.version, 'published_at', d.published_at, 'publication_date', ctx ->> 'agreement.publication_date',
       'effective_mode', d.effective_mode, 'effective_date', ctx ->> 'agreement.effective_date'),
    'expac', jsonb_build_object(
       'legal_name', ctx ->> 'expac.legal_name', 'registration_number', ctx ->> 'expac.registration_number',
       'vat_number', ctx ->> 'expac.vat_number', 'address', ctx ->> 'expac.address',
       'registered_address', ctx ->> 'expac.registered_address', 'email', ctx ->> 'expac.email',
       'phone', ctx ->> 'expac.phone', 'legal_email', ctx ->> 'expac.legal_email'),
    'supplier', jsonb_build_object(
       'partner_kind', k, 'partner_id', p, 'trading_name', public.compliance_trading_name(k, p),
       'legal_entity_id', e.id, 'identity_version', e.identity_version, 'verified_at', e.verified_at)
       || public.compliance_entity_fields(e),
    'representative', jsonb_build_object('name', nm, 'designation', des, 'email', em, 'user_id', auth.uid(),
                                         'typed_signature', sig, 'signature_type', 'typed electronic signature'),
    'declaration', jsonb_build_object('version', dec.version, 'text', dec.text,
                                      'read_confirmed', true, 'authority_confirmed', true, 'esign_consent', true),
    'acceptance', jsonb_build_object('reference', ref, 'accepted_at', v_at,
                                     'timestamp_utc', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                                     'ip', ip, 'ip_source', ip_src, 'forwarded_for', fwd, 'user_agent', ua),
    'form', frm,
    'rendered_body', body);
  hash := public.compliance_sha256(snap::text);

  insert into public.partner_compliance_acceptances
    (document_id, partner_kind, partner_id, accepted_by, signer_name, signer_title, signature, ip, user_agent,
     form_data, accepted_at, reference, legal_entity_id, entity_identity_version, signer_email,
     read_confirmed, authority_confirmed, esign_consent, declaration_version, declaration_text,
     effective_date, ip_source, forwarded_for, rendered_body, snapshot, snapshot_hash)
  values
    (d.id, k, p, auth.uid(), nm, des, sig, ip, ua,
     frm, v_at, ref, e.id, e.identity_version, em,
     true, true, true, dec.version, dec.text,
     case when d.effective_mode = 'fixed' then d.effective_date else (v_at at time zone 'UTC')::date end,
     ip_src, fwd, body, snap, hash)
  returning id into aid;

  perform public.compliance_audit('acceptance_created', k, p, d.id, aid, auth.uid(),
    jsonb_build_object('reference', ref, 'agreement', d.reference, 'hash', hash));

  who := coalesce(e.legal_name, public.compliance_trading_name(k, p), 'Supplier');
  insert into public.ops_tasks (kind, title, body, status, priority, created_by, agent_id, transporter_id, clearing_agent_id)
  values ('task',
          case when cat.is_credit_form then 'Credit application from ' || who
               else who || ' signed ' || d.reference || ' (' || ref || ')' end,
          case when cat.is_credit_form
               then 'Review it on the supplier''s record > Compliance and approve or decline with a limit and payment terms.'
               else 'Signed by ' || nm || ', ' || des || '.' end,
          'open', case when cat.is_credit_form then 'high' else 'low' end, auth.uid(),
          case when k = 'agent' then p end, case when k = 'transporter' then p end,
          case when k = 'clearing_agent' then p end);

  return jsonb_build_object('id', aid, 'reference', ref, 'hash', hash, 'accepted_at', v_at);
exception
  when unique_violation then
    raise exception 'Your company has already accepted this version.';
end;
$$;
revoke execute on function public.partner_accept_agreement(uuid, text, text, text, text, boolean, boolean, boolean, boolean, jsonb) from public, anon;
grant execute on function public.partner_accept_agreement(uuid, text, text, text, text, boolean, boolean, boolean, boolean, jsonb) to authenticated;

-- The legacy function is withdrawn: it can no longer create an acceptance.
create or replace function public.partner_accept_compliance(
  p_document uuid, p_name text, p_title text, p_signature text, p_form jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Motion has been updated. Please refresh the page to review and sign this agreement.';
end;
$$;

-- Recompute an acceptance's hash (staff, or the supplier for its own).
create or replace function public.compliance_verify(p_acceptance uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a public.partner_compliance_acceptances%rowtype; h text;
begin
  select * into a from public.partner_compliance_acceptances where id = p_acceptance;
  if a.id is null or not (public.is_staff()
       or (a.partner_kind = public.my_partner_kind() and a.partner_id = public.my_partner_id())) then
    raise exception 'Not found';
  end if;
  h := public.compliance_sha256(a.snapshot::text);
  return jsonb_build_object('match', h = a.snapshot_hash and a.snapshot ->> 'rendered_body' = a.rendered_body,
                            'stored', a.snapshot_hash, 'computed', h, 'algorithm', a.hash_algorithm,
                            'canonical_version', a.canonical_version);
end;
$$;
revoke execute on function public.compliance_verify(uuid) from public, anon;
grant execute on function public.compliance_verify(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 13. Supplier portal functions
-- ---------------------------------------------------------------------
create or replace function public.compliance_acceptance_json(a public.partner_compliance_acceptances)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', a.id, 'document_id', a.document_id, 'reference', a.reference,
    'agreement_reference', a.snapshot -> 'agreement' ->> 'reference',
    'title', a.snapshot -> 'agreement' ->> 'title', 'version', (a.snapshot -> 'agreement' ->> 'version')::int,
    'kind', a.snapshot -> 'agreement' ->> 'category',
    'signer_name', a.signer_name, 'signer_title', a.signer_title, 'signer_email', a.signer_email,
    'signature', a.signature, 'accepted_at', a.accepted_at, 'effective_date', a.effective_date,
    'form_data', a.form_data, 'snapshot', a.snapshot, 'rendered_body', a.rendered_body,
    'snapshot_hash', a.snapshot_hash, 'hash_algorithm', a.hash_algorithm, 'canonical_version', a.canonical_version,
    'entity_identity_version', a.entity_identity_version,
    'valid', a.entity_identity_version = coalesce((select e.identity_version from public.supplier_legal_entities e
                                                    where e.partner_kind = a.partner_kind and e.partner_id = a.partner_id), 1)
             and not exists (select 1 from public.compliance_acceptance_events x
                              where x.acceptance_id = a.id and x.event in ('cancellation', 'revocation')),
    'credit', (select jsonb_build_object('decision', c.decision, 'credit_limit', c.credit_limit,
                                         'credit_currency', c.credit_currency, 'payment_terms', c.payment_terms,
                                         'note', c.note, 'decided_at', c.decided_at)
                 from public.compliance_credit_decisions c where c.acceptance_id = a.id
                order by c.decided_at desc limit 1),
    'events', coalesce((select jsonb_agg(jsonb_build_object('event', x.event, 'reason', x.reason, 'occurred_at', x.occurred_at)
                                         order by x.occurred_at)
                          from public.compliance_acceptance_events x where x.acceptance_id = a.id), '[]'::jsonb));
$$;
revoke execute on function public.compliance_acceptance_json(public.partner_compliance_acceptances) from public, anon, authenticated;

drop function if exists public.partner_compliance_json(public.compliance_documents);

-- The supplier's Document Vault.
create or replace function public.partner_compliance()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  k text := public.my_partner_kind();
  p uuid := public.my_partner_id();
  e public.supplier_legal_entities%rowtype;
begin
  if p is null then
    raise exception 'Only a supplier portal login can do this';
  end if;
  e := public.compliance_entity(k, p);
  return jsonb_build_object(
    'ok', public.partner_nda_ok(),
    'can_sign', public.compliance_can_sign(),
    'entity', public.compliance_entity_fields(e) || jsonb_build_object(
       'status', e.status, 'verified_at', e.verified_at,
       'pending', (select s.fields || jsonb_build_object('submitted_at', s.submitted_at)
                     from public.supplier_legal_entity_submissions s
                    where s.entity_id = e.id
                      and not exists (select 1 from public.supplier_legal_entity_reviews r where r.submission_id = s.id)
                    order by s.submitted_at desc limit 1),
       'last_rejection', (select jsonb_build_object('note', r.note, 'reviewed_at', r.reviewed_at)
                            from public.supplier_legal_entity_reviews r
                            join public.supplier_legal_entity_submissions s on s.id = r.submission_id
                           where s.entity_id = e.id and r.decision = 'rejected'
                           order by r.reviewed_at desc limit 1)),
    'documents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', d.id, 'kind', d.kind, 'category', c.label, 'is_credit_form', c.is_credit_form,
               'title', d.title, 'summary', d.summary, 'reference', d.reference, 'version', d.version,
               'blocks_portal', d.blocks_portal, 'published_at', d.published_at,
               'accepted', public.compliance_has_accepted(d.id, k, p))
             order by c.sort, d.kind)
        from public.compliance_current() d join public.compliance_categories c on c.key = d.kind
       where k = any (d.required_for)), '[]'::jsonb),
    'history', coalesce((
      select jsonb_agg(public.compliance_acceptance_json(a) order by a.accepted_at desc)
        from public.partner_compliance_acceptances a
       where a.partner_kind = k and a.partner_id = p), '[]'::jsonb));
end;
$$;
revoke execute on function public.partner_compliance() from public, anon;
grant execute on function public.partner_compliance() to authenticated;

-- The supplier submits or proposes changes to its legal entity details.
create or replace function public.partner_submit_legal_entity(p_fields jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  k text := public.my_partner_kind();
  p uuid := public.my_partner_id();
  e public.supplier_legal_entities%rowtype;
  v jsonb;
  who text;
begin
  if not public.compliance_partner_login() then
    raise exception 'Only a supplier portal login can do this';
  end if;
  v := public.compliance_clean_entity(p_fields);
  e := public.compliance_entity(k, p);
  if exists (select 1 from public.supplier_legal_entity_submissions s
              where s.entity_id = e.id
                and not exists (select 1 from public.supplier_legal_entity_reviews r where r.submission_id = s.id)) then
    raise exception 'Your company details are already waiting for ExPac to review them.';
  end if;
  if e.status = 'verified' and v = public.compliance_entity_fields(e) then
    raise exception 'These are already your verified company details.';
  end if;
  insert into public.supplier_legal_entity_submissions (entity_id, fields) values (e.id, v);
  update public.supplier_legal_entities
     set status = case when status in ('verified', 'changes_pending') then 'changes_pending' else 'pending_verification' end
   where id = e.id;
  perform public.compliance_audit('legal_entity_submitted', k, p, null, null, auth.uid(), jsonb_build_object('fields', v));
  who := coalesce(public.compliance_trading_name(k, p), 'Supplier');
  insert into public.ops_tasks (kind, title, body, status, priority, created_by, agent_id, transporter_id, clearing_agent_id)
  values ('task', 'Verify company details: ' || who,
          'Review and approve or reject them on the supplier''s record > Compliance > Legal entity.',
          'open', 'normal', auth.uid(),
          case when k = 'agent' then p end, case when k = 'transporter' then p end,
          case when k = 'clearing_agent' then p end);
end;
$$;
revoke execute on function public.partner_submit_legal_entity(jsonb) from public, anon;
grant execute on function public.partner_submit_legal_entity(jsonb) to authenticated;

-- A supplier user without signing authority asks for help.
create or replace function public.partner_request_signing_help(p_document uuid, p_message text)
returns void language plpgsql security definer set search_path = public as $$
declare
  k text := public.my_partner_kind();
  p uuid := public.my_partner_id();
  d public.compliance_documents%rowtype;
  msg text := left(btrim(coalesce(p_message, '')), 1000);
begin
  if not public.compliance_partner_login() then
    raise exception 'Only a supplier portal login can do this';
  end if;
  d := public.compliance_open_document(p_document);
  if exists (select 1 from public.compliance_audit_events a
              where a.event = 'signing_help_requested' and a.profile_id = auth.uid() and a.document_id = d.id
                and a.occurred_at > now() - interval '1 day') then
    raise exception 'You already asked ExPac about this agreement today.';
  end if;
  perform public.compliance_audit('signing_help_requested', k, p, d.id, null, auth.uid(), jsonb_build_object('message', msg));
  insert into public.ops_tasks (kind, title, body, status, priority, created_by, agent_id, transporter_id, clearing_agent_id)
  values ('task', 'Signing help: ' || coalesce(public.compliance_trading_name(k, p), 'Supplier') || ', ' || d.reference,
          coalesce(public.compliance_my_email(), '') || ' needs an authorised signatory for this agreement.'
            || case when msg <> '' then ' Message: ' || msg else '' end
            || ' Enable signing on the supplier''s record > Compliance > Authorised signatories.',
          'open', 'normal', auth.uid(),
          case when k = 'agent' then p end, case when k = 'transporter' then p end,
          case when k = 'clearing_agent' then p end);
end;
$$;
revoke execute on function public.partner_request_signing_help(uuid, text) from public, anon;
grant execute on function public.partner_request_signing_help(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- 14. Staff and administrator functions
-- ---------------------------------------------------------------------
create or replace function public.compliance_require_admin()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Only an administrator can do this.';
  end if;
end;
$$;

-- One supplier's compliance: current agreements, executed records, legal
-- entity, signatories.
create or replace function public.staff_partner_compliance(p_kind text, p_partner uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e public.supplier_legal_entities%rowtype;
begin
  if not public.is_staff() then
    raise exception 'Staff only';
  end if;
  if not public.compliance_partner_exists(p_kind, p_partner) then
    raise exception 'Unknown supplier';
  end if;
  e := public.compliance_entity(p_kind, p_partner);
  return jsonb_build_object(
    'is_admin', public.is_admin(),
    'current', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'version', d.version, 'title', d.title,
                                          'reference', d.reference, 'blocks_portal', d.blocks_portal,
                                          'accepted', public.compliance_has_accepted(d.id, p_kind, p_partner))
                       order by c.sort)
        from public.compliance_current() d join public.compliance_categories c on c.key = d.kind
       where p_kind = any (d.required_for)), '[]'::jsonb),
    'acceptances', coalesce((
      select jsonb_agg(public.compliance_acceptance_json(a)
                       || jsonb_build_object('ip', a.ip, 'ip_source', a.ip_source, 'user_agent', a.user_agent,
                                             'is_credit_form', coalesce(c.is_credit_form, false))
                       order by a.accepted_at desc)
        from public.partner_compliance_acceptances a
        left join public.compliance_categories c on c.key = a.snapshot -> 'agreement' ->> 'category'
       where a.partner_kind = p_kind and a.partner_id = p_partner), '[]'::jsonb),
    'entity', to_jsonb(e) || jsonb_build_object('trading_name', public.compliance_trading_name(p_kind, p_partner)),
    'submissions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'fields', s.fields, 'submitted_at', s.submitted_at,
                                          'submitted_by_email', (select u.email from auth.users u where u.id = s.submitted_by),
                                          'decision', r.decision, 'note', r.note, 'reviewed_at', r.reviewed_at)
                       order by s.submitted_at desc)
        from public.supplier_legal_entity_submissions s
        left join public.supplier_legal_entity_reviews r on r.submission_id = s.id
       where s.entity_id = e.id), '[]'::jsonb),
    'entity_history', coalesce((
      select jsonb_agg(to_jsonb(h) order by h.occurred_at desc)
        from public.supplier_legal_entity_history h where h.entity_id = e.id), '[]'::jsonb),
    'same_registration', coalesce((
      select jsonb_agg(jsonb_build_object('partner_kind', o.partner_kind, 'partner_id', o.partner_id,
                                          'trading_name', public.compliance_trading_name(o.partner_kind, o.partner_id)))
        from public.supplier_legal_entities o
       where e.registration_number is not null and o.id <> e.id
         and lower(o.registration_number) = lower(e.registration_number)
         and lower(coalesce(o.country, '')) = lower(coalesce(e.country, ''))), '[]'::jsonb),
    'logins', coalesce((
      select jsonb_agg(jsonb_build_object(
               'profile_id', pr.id, 'name', pr.full_name, 'email', coalesce(pr.email, u.email),
               'signatory', (select jsonb_build_object('id', s.id, 'granted_at', s.granted_at, 'grant_reason', s.grant_reason)
                               from public.supplier_signatories s
                              where s.profile_id = pr.id and s.partner_kind = p_kind and s.partner_id = p_partner
                                and s.revoked_at is null))
             order by pr.full_name)
        from public.profiles pr left join auth.users u on u.id = pr.id
       where pr.role = 'partner' and pr.partner_kind = p_kind and pr.partner_id = p_partner), '[]'::jsonb),
    'signatory_history', coalesce((
      select jsonb_agg(to_jsonb(s) order by s.granted_at desc)
        from public.supplier_signatories s where s.partner_kind = p_kind and s.partner_id = p_partner), '[]'::jsonb));
end;
$$;
revoke execute on function public.staff_partner_compliance(text, uuid) from public, anon;
grant execute on function public.staff_partner_compliance(text, uuid) to authenticated;

-- Credit decision: appended, never written onto the signed record.
create or replace function public.staff_credit_decision(
  p_id uuid, p_approve boolean, p_limit numeric default null, p_currency text default null,
  p_terms text default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare a public.partner_compliance_acceptances%rowtype;
begin
  if not public.is_staff() then
    raise exception 'Staff only';
  end if;
  select * into a from public.partner_compliance_acceptances where id = p_id;
  if a.id is null or not exists (select 1 from public.compliance_categories c
                                  where c.key = a.snapshot -> 'agreement' ->> 'category' and c.is_credit_form) then
    raise exception 'Credit application not found';
  end if;
  if p_approve and (p_limit is null or p_limit <= 0 or coalesce(btrim(p_terms), '') = '') then
    raise exception 'A credit limit and payment terms are required to approve';
  end if;
  if not p_approve and coalesce(btrim(p_note), '') = '' then
    raise exception 'Give a reason for declining';
  end if;
  insert into public.compliance_credit_decisions (acceptance_id, decision, credit_limit, credit_currency, payment_terms, note)
  values (a.id, case when p_approve then 'approved' else 'declined' end,
          case when p_approve then p_limit end,
          case when p_approve then coalesce(nullif(upper(btrim(p_currency)), ''), 'ZAR') end,
          case when p_approve then btrim(p_terms) end, nullif(btrim(p_note), ''));
  perform public.compliance_audit('credit_decision', a.partner_kind, a.partner_id, a.document_id, a.id, null,
    jsonb_build_object('approve', p_approve, 'limit', p_limit, 'currency', p_currency, 'terms', p_terms));
end;
$$;
revoke execute on function public.staff_credit_decision(uuid, boolean, numeric, text, text, text) from public, anon;
grant execute on function public.staff_credit_decision(uuid, boolean, numeric, text, text, text) to authenticated;

-- Note (staff), correction / cancellation / revocation (administrator).
create or replace function public.staff_acceptance_event(p_acceptance uuid, p_event text, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare a public.partner_compliance_acceptances%rowtype;
begin
  if not public.is_staff() then
    raise exception 'Staff only';
  end if;
  if p_event <> 'note' then
    perform public.compliance_require_admin();
  end if;
  select * into a from public.partner_compliance_acceptances where id = p_acceptance;
  if a.id is null then
    raise exception 'Acceptance not found';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'A reason is required';
  end if;
  insert into public.compliance_acceptance_events (acceptance_id, event, reason) values (a.id, p_event, btrim(p_reason));
  perform public.compliance_audit('acceptance_' || p_event, a.partner_kind, a.partner_id, a.document_id, a.id, null,
    jsonb_build_object('reason', btrim(p_reason)));
end;
$$;
revoke execute on function public.staff_acceptance_event(uuid, text, text) from public, anon;
grant execute on function public.staff_acceptance_event(uuid, text, text) to authenticated;

-- Grant or revoke signing authority (administrator).
create or replace function public.staff_set_signatory(p_profile uuid, p_grant boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  pr public.profiles%rowtype;
  s public.supplier_signatories%rowtype;
begin
  perform public.compliance_require_admin();
  select * into pr from public.profiles where id = p_profile;
  if pr.id is null or pr.role <> 'partner' or pr.partner_id is null then
    raise exception 'That is not a supplier portal login';
  end if;
  select * into s from public.supplier_signatories
   where profile_id = pr.id and partner_kind = pr.partner_kind and partner_id = pr.partner_id and revoked_at is null;
  if p_grant then
    if s.id is not null then
      raise exception 'This login can already sign';
    end if;
    insert into public.supplier_signatories (profile_id, partner_kind, partner_id, email, grant_reason)
    values (pr.id, pr.partner_kind, pr.partner_id,
            coalesce(pr.email, (select u.email from auth.users u where u.id = pr.id)), nullif(btrim(p_reason), ''));
    perform public.compliance_audit('signing_granted', pr.partner_kind, pr.partner_id, null, null, pr.id,
      jsonb_build_object('reason', p_reason));
  else
    if s.id is null then
      raise exception 'This login cannot sign';
    end if;
    if coalesce(btrim(p_reason), '') = '' then
      raise exception 'A reason is required to revoke signing authority';
    end if;
    update public.supplier_signatories
       set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = btrim(p_reason)
     where id = s.id;
    perform public.compliance_audit('signing_revoked', pr.partner_kind, pr.partner_id, null, null, pr.id,
      jsonb_build_object('reason', p_reason));
  end if;
end;
$$;
revoke execute on function public.staff_set_signatory(uuid, boolean, text) from public, anon;
grant execute on function public.staff_set_signatory(uuid, boolean, text) to authenticated;

-- Writes verified values (used by approval and correction).
create or replace function public.compliance_write_entity(
  e public.supplier_legal_entities, v jsonb, p_type text, p_reason text, p_reaccept boolean, p_submission uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  prev jsonb := case when e.verified_at is not null then public.compliance_entity_fields(e) end;
  ident boolean := public.compliance_identity_changed(prev, v);
  newver integer := e.identity_version + case when coalesce(p_reaccept, false) then 1 else 0 end;
begin
  update public.supplier_legal_entities
     set legal_name = v ->> 'legal_name', registration_number = v ->> 'registration_number', country = v ->> 'country',
         registered_address = v ->> 'registered_address', postal_address = v ->> 'postal_address',
         vat_number = v ->> 'vat_number', vat_not_applicable = (v ->> 'vat_not_applicable')::boolean,
         status = 'verified', verified_by = auth.uid(), verified_at = now(), identity_version = newver
   where id = e.id;
  insert into public.supplier_legal_entity_history
    (entity_id, change_type, previous, current, reason, identity_change, requires_reacceptance, identity_version, submission_id)
  values (e.id, p_type, prev, v, nullif(btrim(p_reason), ''), ident, coalesce(p_reaccept, false), newver, p_submission);
  perform public.compliance_audit('legal_entity_' || p_type, e.partner_kind, e.partner_id, null, null, null,
    jsonb_build_object('identity_change', ident, 'requires_reacceptance', coalesce(p_reaccept, false),
                       'identity_version', newver, 'reason', p_reason));
  if ident then
    insert into public.ops_tasks (kind, title, body, status, priority, created_by, agent_id, transporter_id, clearing_agent_id)
    values ('task', 'Compliance review: legal entity changed for ' || coalesce(public.compliance_trading_name(e.partner_kind, e.partner_id), 'supplier'),
            'The registered name, registration number or country changed. '
              || case when coalesce(p_reaccept, false) then 'Fresh acceptance of current agreements was required.'
                      else 'Existing agreements were kept. Check whether fresh acceptance is needed.' end,
            'open', 'high', auth.uid(),
            case when e.partner_kind = 'agent' then e.partner_id end,
            case when e.partner_kind = 'transporter' then e.partner_id end,
            case when e.partner_kind = 'clearing_agent' then e.partner_id end);
  end if;
end;
$$;
revoke execute on function public.compliance_write_entity(public.supplier_legal_entities, jsonb, text, text, boolean, uuid) from public, anon, authenticated;

-- Approve or reject a supplier's submission (administrator).
create or replace function public.staff_review_legal_entity(
  p_submission uuid, p_approve boolean, p_note text, p_requires_reacceptance boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare
  s public.supplier_legal_entity_submissions%rowtype;
  e public.supplier_legal_entities%rowtype;
  prev jsonb;
begin
  perform public.compliance_require_admin();
  select * into s from public.supplier_legal_entity_submissions where id = p_submission;
  if s.id is null then
    raise exception 'Submission not found';
  end if;
  if exists (select 1 from public.supplier_legal_entity_reviews r where r.submission_id = s.id) then
    raise exception 'This submission has already been reviewed';
  end if;
  select * into e from public.supplier_legal_entities where id = s.entity_id;
  prev := case when e.verified_at is not null then public.compliance_entity_fields(e) end;
  if not p_approve and coalesce(btrim(p_note), '') = '' then
    raise exception 'Give a reason for rejecting';
  end if;
  insert into public.supplier_legal_entity_reviews (submission_id, decision, note, identity_change, requires_reacceptance)
  values (s.id, case when p_approve then 'approved' else 'rejected' end, nullif(btrim(p_note), ''),
          public.compliance_identity_changed(prev, s.fields), p_approve and coalesce(p_requires_reacceptance, false));
  if p_approve then
    perform public.compliance_write_entity(e, public.compliance_clean_entity(s.fields), 'verified', p_note,
                                           coalesce(p_requires_reacceptance, false), s.id);
  else
    update public.supplier_legal_entities
       set status = case when verified_at is not null then 'verified' else 'rejected' end
     where id = e.id;
    perform public.compliance_audit('legal_entity_rejected', e.partner_kind, e.partner_id, null, null, null,
      jsonb_build_object('note', p_note, 'submission', s.id));
  end if;
end;
$$;
revoke execute on function public.staff_review_legal_entity(uuid, boolean, text, boolean) from public, anon;
grant execute on function public.staff_review_legal_entity(uuid, boolean, text, boolean) to authenticated;

-- Enter or correct verified details directly (administrator, reason required).
create or replace function public.staff_correct_legal_entity(
  p_kind text, p_partner uuid, p_fields jsonb, p_reason text, p_requires_reacceptance boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare e public.supplier_legal_entities%rowtype;
begin
  perform public.compliance_require_admin();
  if not public.compliance_partner_exists(p_kind, p_partner) then
    raise exception 'Unknown supplier';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'A reason is required';
  end if;
  e := public.compliance_entity(p_kind, p_partner);
  if exists (select 1 from public.supplier_legal_entity_submissions s
              where s.entity_id = e.id
                and not exists (select 1 from public.supplier_legal_entity_reviews r where r.submission_id = s.id)) then
    raise exception 'The supplier has submitted details that are waiting for review. Approve or reject them first.';
  end if;
  perform public.compliance_write_entity(e, public.compliance_clean_entity(p_fields),
                                         case when e.verified_at is null then 'verified' else 'correction' end,
                                         p_reason, coalesce(p_requires_reacceptance, false), null);
end;
$$;
revoke execute on function public.staff_correct_legal_entity(text, uuid, jsonb, text, boolean) from public, anon;
grant execute on function public.staff_correct_legal_entity(text, uuid, jsonb, text, boolean) to authenticated;

-- Retire or archive a published version (administrator).
create or replace function public.compliance_withdraw_document(p_document uuid, p_event text, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare d public.compliance_documents%rowtype;
begin
  perform public.compliance_require_admin();
  if p_event not in ('retired', 'archived') then
    raise exception 'Choose retire or archive';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'A reason is required';
  end if;
  select * into d from public.compliance_documents where id = p_document;
  if d.id is null or d.published_at is null then
    raise exception 'Only a published version can be retired or archived. Delete a draft instead.';
  end if;
  if exists (select 1 from public.compliance_document_events e where e.document_id = d.id and e.event = p_event) then
    raise exception 'Already %', p_event;
  end if;
  insert into public.compliance_document_events (document_id, event, reason) values (d.id, p_event, btrim(p_reason));
  perform public.compliance_audit('agreement_' || p_event, null, null, d.id, null, null,
    jsonb_build_object('reference', d.reference, 'reason', btrim(p_reason)));
end;
$$;
revoke execute on function public.compliance_withdraw_document(uuid, text, text) from public, anon;
grant execute on function public.compliance_withdraw_document(uuid, text, text) to authenticated;

-- Agreement versions with their lifecycle, for Settings.
create or replace function public.staff_compliance_documents()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Staff only';
  end if;
  return jsonb_build_object(
    'documents', coalesce((
      select jsonb_agg(to_jsonb(d) || jsonb_build_object(
               'status', public.compliance_doc_status(d.id),
               'bad_tokens', to_jsonb(public.compliance_bad_tokens(d.body)),
               'acceptances', (select count(*) from public.partner_compliance_acceptances a where a.document_id = d.id),
               'events', coalesce((select jsonb_agg(jsonb_build_object('event', e.event, 'reason', e.reason, 'occurred_at', e.occurred_at)
                                                    order by e.occurred_at)
                                     from public.compliance_document_events e where e.document_id = d.id), '[]'::jsonb))
             order by d.kind, d.version desc)
        from public.compliance_documents d), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(to_jsonb(c) order by c.sort, c.label) from public.compliance_categories c), '[]'::jsonb),
    'placeholders', coalesce((select jsonb_agg(to_jsonb(p)) from public.compliance_placeholders() p), '[]'::jsonb),
    'settings', (select to_jsonb(s) from public.compliance_settings s where s.id = 1),
    'declaration', (select to_jsonb(x) from public.compliance_declarations x order by x.version desc limit 1),
    'is_admin', public.is_admin());
end;
$$;
revoke execute on function public.staff_compliance_documents() from public, anon;
grant execute on function public.staff_compliance_documents() to authenticated;

-- New declaration wording (administrator): a new version; old ones stay.
create or replace function public.compliance_set_declaration(p_text text)
returns integer language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  perform public.compliance_require_admin();
  if coalesce(btrim(p_text), '') = '' then
    raise exception 'The declaration cannot be empty';
  end if;
  if btrim(p_text) = (select text from public.compliance_declarations order by version desc limit 1) then
    raise exception 'The wording has not changed';
  end if;
  select coalesce(max(version), 0) + 1 into v from public.compliance_declarations;
  insert into public.compliance_declarations (version, text) values (v, btrim(p_text));
  perform public.compliance_audit('declaration_changed', null, null, null, null, null, jsonb_build_object('version', v));
  return v;
end;
$$;
revoke execute on function public.compliance_set_declaration(text) from public, anon;
grant execute on function public.compliance_set_declaration(text) to authenticated;

-- Reference prefixes (administrator). Published references never change.
create or replace function public.compliance_set_prefixes(p_agreement text, p_acceptance text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.compliance_require_admin();
  update public.compliance_settings
     set agreement_ref_prefix = upper(btrim(p_agreement)), acceptance_ref_prefix = upper(btrim(p_acceptance)),
         updated_by = auth.uid(), updated_at = now()
   where id = 1;
  update public.compliance_documents set reference = null where published_at is null;
  perform public.compliance_audit('reference_prefixes_changed', null, null, null, null, null,
    jsonb_build_object('agreement', upper(btrim(p_agreement)), 'acceptance', upper(btrim(p_acceptance))));
end;
$$;
revoke execute on function public.compliance_set_prefixes(text, text) from public, anon;
grant execute on function public.compliance_set_prefixes(text, text) to authenticated;

-- Internal helpers: not callable from the API.
revoke execute on function public.compliance_audit(text, text, uuid, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.compliance_entity(text, uuid) from public, anon, authenticated;
revoke execute on function public.compliance_next_acceptance_reference() from public, anon, authenticated;
revoke execute on function public.compliance_context(public.compliance_documents, public.supplier_legal_entities, text, jsonb) from public, anon, authenticated;
revoke execute on function public.compliance_review_basis(public.compliance_documents, public.supplier_legal_entities, text) from public, anon, authenticated;
revoke execute on function public.compliance_open_document(uuid) from public, anon, authenticated;
revoke execute on function public.compliance_trading_name(text, uuid) from public, anon, authenticated;
revoke execute on function public.compliance_partner_exists(text, uuid) from public, anon, authenticated;
revoke execute on function public.compliance_my_email() from public, anon, authenticated;
revoke execute on function public.compliance_has_accepted(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.compliance_doc_status(uuid) from public, anon, authenticated;
revoke execute on function public.compliance_require_admin() from public, anon, authenticated;
revoke execute on function public.compliance_doc_reference(text, integer) from public, anon, authenticated;
revoke execute on function public.compliance_partner_login() from public, anon, authenticated;
grant execute on function public.compliance_can_sign() to authenticated;
revoke execute on function public.compliance_can_sign() from public, anon;

commit;

notify pgrst, 'reload schema';
