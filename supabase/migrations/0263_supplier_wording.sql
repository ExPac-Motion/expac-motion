-- =====================================================================
-- 0263 Wording: "Partner" / "Vendor" -> "Supplier" in what people see
-- =====================================================================
-- ExPac calls its agents, transporters, clearing and destination agents
-- SUPPLIERS (creditors in accounting). The app's screens changed in code;
-- this changes the words the database writes: the new-shipment emails,
-- Control Tower task titles / notes, error messages, the Information Hub
-- manual card and the (unpublished) compliance drafts.
--
-- Only prose phrases are replaced. Internal names (partner_kind,
-- partner_id, the 'partner' role, /partner web addresses, function and
-- table names) stay as they are, so nothing that relies on them changes.
-- Functions are rewritten from their own current definition
-- (pg_get_functiondef), so no other logic is touched.
--
-- Run in the Supabase SQL editor after 0262. Safe to re-run.
-- =====================================================================

do $$
declare
  r record;
  def text;
  new_def text;
  phrases text[][] := array[
    ['Partner Portal', 'Supplier Portal'],
    ['partner portal', 'supplier portal'],
    ['Partner portal', 'Supplier portal'],
    ['Booked by partner', 'Booked by supplier'],
    ['Partner booking', 'Supplier booking'],
    ['The partner is the customer', 'The supplier is the customer'],
    ['the partner''''s record', 'the supplier''''s record'],
    ['for the partner''', 'for the supplier'''],
    ['coalesce(r.company, ''Partner'')', 'coalesce(r.company, ''Supplier'')'],
    ['''Partner''', '''Supplier''']
  ];
  i int;
begin
  for r in
    select p.oid, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
       and (pg_get_functiondef(p.oid) ilike '%partner portal%'
            or pg_get_functiondef(p.oid) like '%Booked by partner%'
            or pg_get_functiondef(p.oid) like '%Partner booking%'
            or pg_get_functiondef(p.oid) like '%The partner is the customer%'
            or pg_get_functiondef(p.oid) like '%the partner''''s record%'
            or pg_get_functiondef(p.oid) like '%for the partner''%'
            or pg_get_functiondef(p.oid) like '%''Partner''%')
  loop
    def := pg_get_functiondef(r.oid);
    new_def := def;
    for i in 1 .. array_length(phrases, 1) loop
      new_def := replace(new_def, phrases[i][1], phrases[i][2]);
    end loop;
    if new_def <> def then
      execute new_def;
      raise notice 'reworded %', r.proname;
    end if;
  end loop;
end $$;

-- Information Hub: the manual card.
update public.hub_items
   set title = replace(replace(title, 'Partner Portal', 'Supplier Portal'), 'Partner', 'Supplier'),
       description = replace(replace(coalesce(description, ''), 'Partner Portal', 'Supplier Portal'), 'partner', 'supplier')
 where title ilike '%partner%' or description ilike '%partner%';

-- Compliance drafts not yet published (published versions never change).
update public.compliance_documents
   set title = regexp_replace(regexp_replace(title, '\mPartners\M', 'Suppliers', 'g'), '\mPartner\M', 'Supplier', 'g'),
       summary = regexp_replace(regexp_replace(coalesce(summary, ''), '\mpartners\M', 'suppliers', 'g'), '\mpartner\M', 'supplier', 'g'),
       body = regexp_replace(regexp_replace(regexp_replace(regexp_replace(body,
                '\mPartners\M', 'Suppliers', 'g'), '\mPartner\M', 'Supplier', 'g'),
                '\mpartners\M', 'suppliers', 'g'), '\mpartner\M', 'supplier', 'g')
 where published_at is null
   and (body ~* '\mpartners?\M' or title ~* '\mpartners?\M' or coalesce(summary, '') ~* '\mpartners?\M');

notify pgrst, 'reload schema';
