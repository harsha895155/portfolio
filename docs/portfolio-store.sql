-- For a new Supabase database only. Do not replace an existing portfolio row.
create table if not exists public.portfolio_store (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.portfolio_store enable row level security;
revoke all on table public.portfolio_store from anon, authenticated;
grant select, insert, update on table public.portfolio_store to service_role;
