-- Plant IT Downtime Management Portal: Supabase Schema Migration
-- Safe to run repeatedly in Supabase Dashboard -> SQL Editor

ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS issue_time      TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS closed_time     TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS shift           TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS created_by      TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS created_by_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS updated_by      TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS actor_name      TEXT DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_incidents_date_area
  ON public.incidents (date DESC, area);

CREATE INDEX IF NOT EXISTS idx_incidents_status
  ON public.incidents (status);

NOTIFY pgrst, 'reload schema';

-- For Row-Level Security lockdown after deploying with SUPABASE_SERVICE_ROLE_KEY, run docs/supabase_rls_lockdown.sql
