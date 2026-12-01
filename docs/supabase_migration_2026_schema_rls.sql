-- ============================================================================
-- Plant IT Downtime Management Portal — Supabase Schema & Security Migration
-- Run once in Supabase Dashboard -> SQL Editor (fully idempotent)
-- ============================================================================

-- 1. Add missing timestamp, shift, and audit trail columns to public.incidents
ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS issue_time      TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS closed_time     TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS shift           TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS created_by      TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS created_by_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS updated_by      TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS actor_name      TEXT DEFAULT '';

-- 2. Helpful indexes for fast dashboard filtering & duplicate checks
CREATE INDEX IF NOT EXISTS idx_incidents_date_area
  ON public.incidents (date DESC, area);

CREATE INDEX IF NOT EXISTS idx_incidents_status
  ON public.incidents (status);

-- 3. Reload PostgREST schema cache so new columns are immediately usable
NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- 4. OPTIONAL HARDENING (Run ONLY AFTER setting SUPABASE_SERVICE_ROLE_KEY
--    and JWT_SECRET in Vercel Project Settings -> Environment Variables!)
--    This blocks direct public anon-key reads of user_accounts & password hashes.
-- ============================================================================
/*
ALTER TABLE public.user_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Block anon access to user_accounts" ON public.user_accounts;
CREATE POLICY "Block anon access to user_accounts"
  ON public.user_accounts
  FOR ALL
  TO anon
  USING (false)
  WITH CHECK (false);
*/
