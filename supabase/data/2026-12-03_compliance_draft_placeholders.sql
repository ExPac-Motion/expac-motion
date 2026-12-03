-- =====================================================================
-- Supplier Compliance: NDA draft placeholders -> {{ }} placeholders
-- Run once in the Supabase SQL editor (whole file, nothing highlighted).
-- Data only, no schema change. Ends with ONE result row showing the outcome.
--
-- * EXP-NDA-V001 only, and only while it is a draft (aborts if published).
-- * Replaces the [Bracket] placeholders, the typed company name
--   "EXPAC FORWARDING CC" and the typed "Agreement Version: 1.0" with the
--   system placeholders. On screen they show the same values (from
--   Settings > Company and the version record).
-- * Self-check: apart from the placeholders, the text must stay identical,
--   character for character, or the whole transaction is rolled back.
-- * Aborts if the result contains an unknown placeholder. Safe to re-run.
-- =====================================================================
begin;

do $$
declare
  map constant text[] := array[
    -- old text                           new text
    '[Registration Number]',              '{{ expac.registration_number }}',        -- 1.1: ExPac registration number
    '[Registered Address]',               '{{ expac.registered_address }}',         -- 1.1: ExPac registered address
    '[ExPac Registered Address]',         '{{ expac.registered_address }}',
    '[ExPac Legal or Compliance Email]',  '{{ expac.legal_email }}',
    '[Supplier Legal Name]',              '{{ supplier.legal_name }}',
    '[Supplier Registration Number]',     '{{ supplier.registration_number }}',
    '[Supplier Country]',                 '{{ supplier.country }}',
    '[Supplier Registered Address]',      '{{ supplier.registered_address }}',
    '[Representative Full Name]',         '{{ representative.name }}',
    '[Representative Designation]',       '{{ representative.designation }}',
    '[Representative Email Address]',     '{{ representative.email }}',
    '[Agreement Reference]',              '{{ agreement.reference }}',
    '[Agreement Version]',                '{{ agreement.version }}',
    '[Acceptance Timestamp]',             '{{ acceptance.timestamp }}',
    '[Acceptance Reference]',             '{{ acceptance.reference }}',
    'EXPAC FORWARDING CC',                '{{ expac.legal_name }}',
    '**Agreement Version:** 1.0',         '**Agreement Version:** {{ agreement.version }}'
  ];
  tok constant text := '[{][{] [a-z_]+[.][a-z_]+ [}][}]';
  d record;
  nb text;
  stripped text;
  i int := 1;
begin
  select id, body, published_at into d from public.compliance_documents where reference = 'EXP-NDA-V001';
  if d.id is null then
    raise exception 'ABORT: EXP-NDA-V001 not found';
  end if;
  if d.published_at is not null then
    raise exception 'ABORT: EXP-NDA-V001 is published; published text can never change.';
  end if;

  nb := d.body;
  stripped := d.body;
  while i < array_length(map, 1) loop
    nb := replace(nb, map[i], map[i + 1]);
    -- the expected text: the old text with each replacement minus its placeholders
    stripped := replace(stripped, map[i], regexp_replace(map[i + 1], tok, '', 'g'));
    i := i + 2;
  end loop;

  if regexp_replace(nb, tok, '', 'g') <> regexp_replace(stripped, tok, '', 'g') then
    raise exception 'ABORT: the NDA would change more than its placeholders';
  end if;
  if cardinality(public.compliance_bad_tokens(nb)) > 0 then
    raise exception 'ABORT: invalid placeholders %', public.compliance_bad_tokens(nb);
  end if;
  if nb <> d.body then
    update public.compliance_documents set body = nb where id = d.id;
  end if;
end
$$;

commit;

-- Outcome (one row): expect brackets_left = null, placeholders = 20, invalid = {}
select reference,
       (select string_agg(distinct m[1], ' | ') from regexp_matches(body, '(\[[^]\n]{1,60}\])', 'g') m) as brackets_left,
       (select count(*) from regexp_matches(body, '[{][{]', 'g')) as placeholders,
       public.compliance_bad_tokens(body) as invalid,
       updated_at
  from public.compliance_documents where reference = 'EXP-NDA-V001';
