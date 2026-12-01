-- =====================================================================
-- 0262 Accounting: Business Budget, Expense Control, Notes & Calendar
-- =====================================================================
-- The old Control Tower "Personal Vault" (0059-0098, dropped in 0226) comes
-- back under Accounting for the BUSINESS side only:
--   acc_budget_entries   monthly income / expense budget (amount + paid)
--   acc_expense_items    Expense Control: forecast expenses, transferred
--                        to the budget when paid
--   acc_notes            business notes / tasks with due dates (Calendar)
-- Same columns as the vault tables, but shared by every login with the
-- Accounting permission instead of one owner. Starts empty (the vault's
-- tables were empty when 0226 dropped them).
--
-- Run in the Supabase SQL editor after 0261. Self-contained & idempotent.
-- =====================================================================

create table if not exists public.acc_budget_entries (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references auth.users (id) on delete set null default auth.uid(),
  kind        text not null check (kind in ('income', 'expense')),
  scope       text not null default 'business' check (scope in ('personal', 'business')),
  category    text,
  amount      numeric not null default 0,
  amount_paid numeric not null default 0,
  occurred_on date not null default current_date,
  note        text,
  created_at  timestamptz not null default now()
);
create index if not exists acc_budget_entries_month_idx on public.acc_budget_entries (scope, occurred_on desc);

create table if not exists public.acc_expense_items (
  id                     uuid primary key default gen_random_uuid(),
  user_id                uuid references auth.users (id) on delete set null default auth.uid(),
  title                  text not null default '',
  forecasted             numeric not null default 0,
  transferred_to         text,
  scope                  text not null default 'business' check (scope in ('personal', 'business')),
  linked_budget_entry_id uuid references public.acc_budget_entries (id) on delete set null,
  done                   boolean not null default false,
  sort_order             int not null default 0,
  created_at             timestamptz not null default now()
);
create index if not exists acc_expense_items_idx on public.acc_expense_items (scope, sort_order, created_at);

create table if not exists public.acc_notes (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references auth.users (id) on delete set null default auth.uid(),
  scope       text not null default 'business' check (scope in ('personal', 'business')),
  kind        text not null default 'task',
  title       text not null,
  body        text,
  status      text not null default 'open',
  priority    text not null default 'normal',
  due_date    date,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  done_at     timestamptz
);
create index if not exists acc_notes_idx on public.acc_notes (scope, status, due_date);

do $$
declare t text;
begin
  foreach t in array array['acc_budget_entries', 'acc_expense_items', 'acc_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "accounting full access" on public.%I', t);
    execute format('create policy "accounting full access" on public.%I for all to authenticated using (public.can_accounting()) with check (public.can_accounting())', t);
  end loop;
end $$;

notify pgrst, 'reload schema';
