-- Check-ins migration for JTAPS.
-- Idempotent. Drew runs this in the Supabase SQL editor. Do not apply from CI.
--
-- Creates public.customer_checkins and the customer_profiles columns the app
-- already reads and writes (10 points per check-in, +5 at a 3-day streak,
-- once per UTC day). customer_profiles must already exist.
--
-- RLS:
--   customers insert and read only their own check-in rows
--   admins (a row in admin_users) read every check-in and every customer profile
--   anon has no access
-- The check-in API uses the service role, which bypasses RLS.

BEGIN;

CREATE TABLE IF NOT EXISTS public.customer_checkins (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  points_awarded INTEGER NOT NULL DEFAULT 10 CHECK (points_awarded >= 0),
  checked_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  method TEXT NOT NULL DEFAULT 'manual' CHECK (method IN ('manual', 'geo', 'qr'))
);

CREATE INDEX IF NOT EXISTS idx_checkins_user_id ON public.customer_checkins (user_id);
CREATE INDEX IF NOT EXISTS idx_checkins_checked_in_at ON public.customer_checkins (checked_in_at DESC);

-- One check-in per customer per UTC day. The API enforces the same window.
CREATE UNIQUE INDEX IF NOT EXISTS customer_checkins_one_per_utc_day
  ON public.customer_checkins (user_id, ((checked_in_at AT TIME ZONE 'UTC')::date));

ALTER TABLE public.customer_profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.customer_profiles
  ADD COLUMN IF NOT EXISTS checkin_points INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_checkins INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS current_streak INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS longest_streak INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_checkin_date DATE;

ALTER TABLE public.customer_checkins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own checkins" ON public.customer_checkins;
CREATE POLICY "Users can view own checkins"
  ON public.customer_checkins
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert own checkins" ON public.customer_checkins;
CREATE POLICY "Users can insert own checkins"
  ON public.customer_checkins
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Admins can read all checkins" ON public.customer_checkins;
CREATE POLICY "Admins can read all checkins"
  ON public.customer_checkins
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.admin_users
      WHERE admin_users.user_id = (SELECT auth.uid())
    )
  );

-- The admin Check-Ins tab reads other customers' profiles with the logged-in admin JWT.
DROP POLICY IF EXISTS "Admins can view customer profiles" ON public.customer_profiles;
CREATE POLICY "Admins can view customer profiles"
  ON public.customer_profiles
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.admin_users
      WHERE admin_users.user_id = (SELECT auth.uid())
    )
  );

REVOKE ALL ON TABLE public.customer_checkins FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.customer_checkins TO authenticated;
GRANT ALL ON TABLE public.customer_checkins TO service_role;

DO $$
DECLARE
  seq regclass;
BEGIN
  seq := pg_get_serial_sequence('public.customer_checkins', 'id')::regclass;
  IF seq IS NOT NULL THEN
    EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM PUBLIC, anon', seq);
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO authenticated, service_role', seq);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
