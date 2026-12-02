-- Supabase Auth Server Sessions (8-hour expiry, server-revocable) & 5-Attempt Lockouts
create table if not exists public.auth_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  username text not null,
  role text not null check (role in ('operator', 'supervisor', 'admin')),
  display_name text not null,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

create index if not exists idx_auth_sessions_token_hash on public.auth_sessions (token_hash);
create index if not exists idx_auth_sessions_user_id on public.auth_sessions (user_id);

create table if not exists public.auth_lockouts (
  identifier text primary key,
  failed_attempts integer not null default 0,
  first_failed_at timestamptz not null default now(),
  locked_until timestamptz
);

alter table public.auth_sessions enable row level security;
alter table public.auth_lockouts enable row level security;
revoke all on table public.auth_sessions from anon, authenticated;
revoke all on table public.auth_lockouts from anon, authenticated;
notify pgrst, 'reload schema';
