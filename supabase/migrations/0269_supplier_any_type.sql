-- =====================================================================
-- 0269 Suppliers: an agent, transporter or clearing agent can be any or
--      all three
-- =====================================================================
-- Until now: agent <-> clearing agent (0014) and clearing agent ->
-- transporter (0247). This adds the missing pairs so every supplier can
-- also be the other two types:
--   agents.also_transporter            -> transporters.source_agent_id
--   transporters.also_agent            -> agents.source_transporter_id
--   transporters.also_clearing_agent   -> clearing_agents.source_transporter_id
-- A ticked type keeps a linked copy (mirror) in that list, kept in sync
-- with the original and removed when it's unticked, same as before. A
-- mirror never creates mirrors of its own (no loops).
--
-- Run in the Supabase SQL editor after 0268. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.agents add column if not exists also_transporter boolean not null default false;
alter table public.agents add column if not exists source_transporter_id uuid references public.transporters (id) on delete cascade;
alter table public.transporters add column if not exists also_agent boolean not null default false;
alter table public.transporters add column if not exists also_clearing_agent boolean not null default false;
alter table public.transporters add column if not exists source_agent_id uuid references public.agents (id) on delete cascade;
alter table public.clearing_agents add column if not exists source_transporter_id uuid references public.transporters (id) on delete cascade;

create unique index if not exists agents_source_transporter_uk on public.agents (source_transporter_id);
create unique index if not exists transporters_source_agent_uk on public.transporters (source_agent_id);
create unique index if not exists clearing_agents_source_transporter_uk on public.clearing_agents (source_transporter_id);

-- ---------- Re-emitted: mirrors never mirror again ----------
create or replace function public.sync_agent_to_clearing()
returns trigger language plpgsql security invoker as $$
begin
  if NEW.source_clearing_agent_id is not null or NEW.source_transporter_id is not null then
    return NEW;
  end if;
  if NEW.also_clearing_agent then
    insert into public.clearing_agents
      (company, contact, email, phone, vat_no, import_code, address, source_agent_id)
    values (NEW.company, NEW.contact, NEW.email, NEW.phone, NEW.vat_no, NEW.import_code, NEW.address, NEW.id)
    on conflict (source_agent_id) do update set
      company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
      vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address;
  else
    delete from public.clearing_agents where source_agent_id = NEW.id;
  end if;
  return NEW;
end;
$$;

create or replace function public.sync_clearing_to_agent()
returns trigger language plpgsql security invoker as $$
begin
  if NEW.source_agent_id is not null or NEW.source_transporter_id is not null then
    return NEW;
  end if;
  if NEW.also_agent then
    insert into public.agents
      (company, contact, email, phone, vat_no, import_code, address, source_clearing_agent_id)
    values (NEW.company, NEW.contact, NEW.email, NEW.phone, NEW.vat_no, NEW.import_code, NEW.address, NEW.id)
    on conflict (source_clearing_agent_id) do update set
      company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
      vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address;
  else
    delete from public.agents where source_clearing_agent_id = NEW.id;
  end if;
  return NEW;
end;
$$;

create or replace function public.sync_clearing_to_transporter()
returns trigger language plpgsql security invoker as $$
begin
  if NEW.source_agent_id is not null or NEW.source_transporter_id is not null then
    return NEW;
  end if;
  if NEW.also_transporter then
    insert into public.transporters
      (company, contact, email, phone, vat_no, import_code, address,
       modes, countries, ports, coverage_notes, source_clearing_agent_id)
    values (NEW.company, NEW.contact, NEW.email, NEW.phone, NEW.vat_no, NEW.import_code, NEW.address,
            NEW.modes, NEW.countries, NEW.ports, NEW.coverage_notes, NEW.id)
    on conflict (source_clearing_agent_id) do update set
      company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
      vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address,
      modes = excluded.modes, countries = excluded.countries, ports = excluded.ports,
      coverage_notes = excluded.coverage_notes;
  else
    delete from public.transporters where source_clearing_agent_id = NEW.id;
  end if;
  return NEW;
end;
$$;

-- ---------- New: agent -> transporter ----------
create or replace function public.sync_agent_to_transporter()
returns trigger language plpgsql security invoker as $$
begin
  if NEW.source_clearing_agent_id is not null or NEW.source_transporter_id is not null then
    return NEW;
  end if;
  if NEW.also_transporter then
    insert into public.transporters
      (company, contact, email, phone, vat_no, import_code, address,
       modes, countries, ports, coverage_notes, source_agent_id)
    values (NEW.company, NEW.contact, NEW.email, NEW.phone, NEW.vat_no, NEW.import_code, NEW.address,
            NEW.modes, NEW.countries, NEW.ports, NEW.coverage_notes, NEW.id)
    on conflict (source_agent_id) do update set
      company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
      vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address,
      modes = excluded.modes, countries = excluded.countries, ports = excluded.ports,
      coverage_notes = excluded.coverage_notes;
  else
    delete from public.transporters where source_agent_id = NEW.id;
  end if;
  return NEW;
end;
$$;
drop trigger if exists sync_agent_to_transporter on public.agents;
create trigger sync_agent_to_transporter after insert or update on public.agents
  for each row execute function public.sync_agent_to_transporter();

-- ---------- New: transporter -> agent / clearing agent ----------
create or replace function public.sync_transporter_to_others()
returns trigger language plpgsql security invoker as $$
begin
  if NEW.source_clearing_agent_id is not null or NEW.source_agent_id is not null then
    return NEW;
  end if;
  if NEW.also_agent then
    insert into public.agents
      (company, contact, email, phone, vat_no, import_code, address,
       modes, countries, ports, coverage_notes, source_transporter_id)
    values (NEW.company, NEW.contact, NEW.email, NEW.phone, NEW.vat_no, NEW.import_code, NEW.address,
            NEW.modes, NEW.countries, NEW.ports, NEW.coverage_notes, NEW.id)
    on conflict (source_transporter_id) do update set
      company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
      vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address,
      modes = excluded.modes, countries = excluded.countries, ports = excluded.ports,
      coverage_notes = excluded.coverage_notes;
  else
    delete from public.agents where source_transporter_id = NEW.id;
  end if;
  if NEW.also_clearing_agent then
    insert into public.clearing_agents
      (company, contact, email, phone, vat_no, import_code, address,
       modes, countries, ports, coverage_notes, source_transporter_id)
    values (NEW.company, NEW.contact, NEW.email, NEW.phone, NEW.vat_no, NEW.import_code, NEW.address,
            NEW.modes, NEW.countries, NEW.ports, NEW.coverage_notes, NEW.id)
    on conflict (source_transporter_id) do update set
      company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
      vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address,
      modes = excluded.modes, countries = excluded.countries, ports = excluded.ports,
      coverage_notes = excluded.coverage_notes;
  else
    delete from public.clearing_agents where source_transporter_id = NEW.id;
  end if;
  return NEW;
end;
$$;
drop trigger if exists sync_transporter_to_others on public.transporters;
create trigger sync_transporter_to_others after insert or update on public.transporters
  for each row execute function public.sync_transporter_to_others();

commit;

notify pgrst, 'reload schema';
