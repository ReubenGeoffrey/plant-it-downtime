-- Run in Supabase SQL Editor ONLY after the app is deployed using SUPABASE_SERVICE_ROLE_KEY
alter table public.incidents enable row level security;
alter table public.user_accounts enable row level security;
revoke all on table public.incidents from anon, authenticated;
revoke all on table public.user_accounts from anon, authenticated;
notify pgrst, 'reload schema';
-- Verify: both rows must show rowsecurity = true
select tablename, rowsecurity from pg_tables where schemaname = 'public' and tablename in ('incidents','user_accounts');
