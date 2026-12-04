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

-- Atomic lockout counter increment RPC (BH-05: eliminates concurrent check-then-act race across regions)
create or replace function public.increment_auth_lockout(
  p_identifier text,
  p_window_ms bigint default 900000,
  p_max_attempts integer default 5
)
returns table(identifier text, failed_attempts integer, first_failed_at timestamptz, locked_until timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_window interval := (p_window_ms || ' milliseconds')::interval;
begin
  return query
  insert into public.auth_lockouts as l (identifier, failed_attempts, first_failed_at, locked_until)
  values (
    p_identifier,
    1,
    v_now,
    case when 1 >= p_max_attempts then v_now + v_window else null end
  )
  on conflict (identifier) do update
  set
    failed_attempts = case
      when l.first_failed_at is null or (v_now - l.first_failed_at) > v_window then 1
      else l.failed_attempts + 1
    end,
    first_failed_at = case
      when l.first_failed_at is null or (v_now - l.first_failed_at) > v_window then v_now
      else l.first_failed_at
    end,
    locked_until = case
      when (
        case
          when l.first_failed_at is null or (v_now - l.first_failed_at) > v_window then 1
          else l.failed_attempts + 1
        end
      ) >= p_max_attempts then v_now + v_window
      else null
    end
  returning l.identifier, l.failed_attempts, l.first_failed_at, l.locked_until;
end;
$$;

revoke all on function public.increment_auth_lockout(text, bigint, integer) from public, anon, authenticated;
notify pgrst, 'reload schema';
