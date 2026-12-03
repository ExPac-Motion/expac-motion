-- Minimal stand-in for the live Supabase schema the compliance module uses.
create schema if not exists auth;
create schema if not exists extensions;
create extension if not exists pgcrypto;
create role anon nologin;
create role authenticated nologin;
grant usage on schema public, auth, extensions to anon, authenticated;

create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated;

-- Supabase default privileges: API roles get everything; RLS restricts.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;

create table public.profiles (
  id uuid primary key, full_name text, role text, partner_kind text, partner_id uuid, email text,
  preview_client_id uuid, preview_partner_id uuid, preview_until timestamptz);
create table public.company_settings (
  id integer primary key, legal_name text not null default '', reg_no text not null default '',
  vat_no text not null default '', tel text not null default '', email text not null default '',
  postal_address text not null default '');
create table public.agents (id uuid primary key default gen_random_uuid(), company text);
create table public.transporters (id uuid primary key default gen_random_uuid(), company text);
create table public.clearing_agents (id uuid primary key default gen_random_uuid(), company text);
create table public.destination_agents (id uuid primary key default gen_random_uuid(), company text);
create table public.ops_tasks (
  id uuid primary key default gen_random_uuid(), kind text, title text, body text, status text, priority text,
  created_by uuid, agent_id uuid, transporter_id uuid, clearing_agent_id uuid, job_id uuid, client_id uuid);
create table public.quotes (id uuid primary key default gen_random_uuid(), agent_id uuid, transporter_id uuid,
  destination_agent_id uuid, clearing_agent_id uuid);
create table public.jobs (id uuid primary key default gen_random_uuid(), quote_id uuid, master_job_id uuid,
  client_id uuid, reference text);
create table public.customs_files (id uuid primary key default gen_random_uuid(), job_id uuid, clearing_agent_id uuid);

create function public.in_portal_preview() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin'
                  and (p.preview_client_id is not null or p.preview_partner_id is not null) and p.preview_until > now()) $$;
create function public.is_staff() returns boolean language sql stable security definer set search_path = public as $$
  select case when public.in_portal_preview() then false
         else coalesce((select role in ('admin', 'user') from public.profiles where id = auth.uid()), false) end $$;
create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select case when public.in_portal_preview() then false
         else coalesce((select role = 'admin' from public.profiles where id = auth.uid()), false) end $$;
create function public.my_partner_kind() returns text language sql stable security definer set search_path = public as $$
  select partner_kind from public.profiles where id = auth.uid() and role = 'partner' and partner_id is not null $$;
create function public.my_partner_id() returns uuid language sql stable security definer set search_path = public as $$
  select partner_id from public.profiles where id = auth.uid() and role = 'partner' and partner_id is not null $$;
create function public.partner_company_name() returns text language sql stable security definer set search_path = public as $$
  select 'Supplier' $$;
