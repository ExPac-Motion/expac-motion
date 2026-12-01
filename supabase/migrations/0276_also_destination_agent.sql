-- =====================================================================
-- 0276 Suppliers: "Is also Destination Agent"
-- =====================================================================
-- 0269 let an agent, transporter or clearing agent be any or all three.
-- Destination agents join in, both ways:
--   agents / transporters / clearing_agents.also_destination_agent
--       -> destination_agents.source_agent_id / source_transporter_id /
--          source_clearing_agent_id
--   destination_agents.also_agent / also_transporter / also_clearing_agent
--       -> agents / transporters / clearing_agents.source_destination_agent_id
-- A ticked type keeps a linked copy (mirror) in that list, kept in sync
-- with the original and removed when unticked, same as 0269. A mirror
-- never creates mirrors of its own.
--
-- Run in the Supabase SQL editor after 0275. Self-contained & idempotent.
-- =====================================================================

begin;

alter table public.agents          add column if not exists also_destination_agent boolean not null default false;
alter table public.transporters    add column if not exists also_destination_agent boolean not null default false;
alter table public.clearing_agents add column if not exists also_destination_agent boolean not null default false;

alter table public.destination_agents add column if not exists also_agent boolean not null default false;
alter table public.destination_agents add column if not exists also_transporter boolean not null default false;
alter table public.destination_agents add column if not exists also_clearing_agent boolean not null default false;
alter table public.destination_agents add column if not exists source_agent_id uuid references public.agents (id) on delete cascade;
alter table public.destination_agents add column if not exists source_transporter_id uuid references public.transporters (id) on delete cascade;
alter table public.destination_agents add column if not exists source_clearing_agent_id uuid references public.clearing_agents (id) on delete cascade;

alter table public.agents          add column if not exists source_destination_agent_id uuid references public.destination_agents (id) on delete cascade;
alter table public.transporters    add column if not exists source_destination_agent_id uuid references public.destination_agents (id) on delete cascade;
alter table public.clearing_agents add column if not exists source_destination_agent_id uuid references public.destination_agents (id) on delete cascade;

create unique index if not exists destination_agents_source_agent_uk on public.destination_agents (source_agent_id);
create unique index if not exists destination_agents_source_transporter_uk on public.destination_agents (source_transporter_id);
create unique index if not exists destination_agents_source_clearing_uk on public.destination_agents (source_clearing_agent_id);
create unique index if not exists agents_source_destination_uk on public.agents (source_destination_agent_id);
create unique index if not exists transporters_source_destination_uk on public.transporters (source_destination_agent_id);
create unique index if not exists clearing_agents_source_destination_uk on public.clearing_agents (source_destination_agent_id);

-- True when the row is itself a mirror of another supplier record.
create or replace function public.supplier_row_is_mirror(p_row jsonb)
returns boolean language sql immutable as $$
  select exists (select 1 from jsonb_each_text(p_row) e where e.key like 'source\_%' and e.value is not null);
$$;

-- Upsert or remove the mirror of one supplier record in another list.
-- p_table: target table; p_src_col: its source_* column pointing back.
create or replace function public.mirror_supplier(p_on boolean, p_table text, p_src_col text, r jsonb)
returns void language plpgsql security invoker as $$
begin
  if p_on then
    execute format(
      'insert into public.%I (company, contact, email, phone, vat_no, import_code, address, modes, countries, ports, coverage_notes, %I)
       values ($1->>''company'', $1->>''contact'', $1->>''email'', $1->>''phone'', $1->>''vat_no'', $1->>''import_code'', $1->>''address'',
               array(select jsonb_array_elements_text(coalesce($1->''modes'', ''[]''))),
               array(select jsonb_array_elements_text(coalesce($1->''countries'', ''[]''))),
               array(select jsonb_array_elements_text(coalesce($1->''ports'', ''[]''))),
               $1->>''coverage_notes'', ($1->>''id'')::uuid)
       on conflict (%I) do update set
         company = excluded.company, contact = excluded.contact, email = excluded.email, phone = excluded.phone,
         vat_no = excluded.vat_no, import_code = excluded.import_code, address = excluded.address,
         modes = excluded.modes, countries = excluded.countries, ports = excluded.ports,
         coverage_notes = excluded.coverage_notes',
      p_table, p_src_col, p_src_col) using r;
  else
    execute format('delete from public.%I where %I = $1', p_table, p_src_col) using (r->>'id')::uuid;
  end if;
end;
$$;

-- agents / transporters / clearing_agents -> destination_agents
-- (tg_argv[0] = the source_* column on destination_agents)
create or replace function public.sync_to_destination_agent()
returns trigger language plpgsql security invoker as $$
declare r jsonb := to_jsonb(NEW);
begin
  if public.supplier_row_is_mirror(r) then
    return NEW;
  end if;
  perform public.mirror_supplier(coalesce((r->>'also_destination_agent')::boolean, false), 'destination_agents', tg_argv[0], r);
  return NEW;
end;
$$;

drop trigger if exists sync_agent_to_destination on public.agents;
create trigger sync_agent_to_destination after insert or update on public.agents
  for each row execute function public.sync_to_destination_agent('source_agent_id');
drop trigger if exists sync_transporter_to_destination on public.transporters;
create trigger sync_transporter_to_destination after insert or update on public.transporters
  for each row execute function public.sync_to_destination_agent('source_transporter_id');
drop trigger if exists sync_clearing_to_destination on public.clearing_agents;
create trigger sync_clearing_to_destination after insert or update on public.clearing_agents
  for each row execute function public.sync_to_destination_agent('source_clearing_agent_id');

-- destination_agents -> agents / transporters / clearing_agents
create or replace function public.sync_destination_agent_to_others()
returns trigger language plpgsql security invoker as $$
declare r jsonb := to_jsonb(NEW);
begin
  if public.supplier_row_is_mirror(r) then
    return NEW;
  end if;
  perform public.mirror_supplier(coalesce((r->>'also_agent')::boolean, false), 'agents', 'source_destination_agent_id', r);
  perform public.mirror_supplier(coalesce((r->>'also_transporter')::boolean, false), 'transporters', 'source_destination_agent_id', r);
  perform public.mirror_supplier(coalesce((r->>'also_clearing_agent')::boolean, false), 'clearing_agents', 'source_destination_agent_id', r);
  return NEW;
end;
$$;
drop trigger if exists sync_destination_agent_to_others on public.destination_agents;
create trigger sync_destination_agent_to_others after insert or update on public.destination_agents
  for each row execute function public.sync_destination_agent_to_others();

commit;

notify pgrst, 'reload schema';
