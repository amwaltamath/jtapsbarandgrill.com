-- Public read of active specials and upcoming games.
-- Idempotent. Drew runs this in the Supabase SQL editor. Do not apply from CI.
--
-- The public site uses the anon key. Logged-in customers and admins already have
-- full access through the existing authenticated policies. These policies add
-- anon SELECT only:
--   specials where active is true
--   game_calendar where game_date is now or later
-- Inactive specials and past games stay hidden from anonymous visitors.

BEGIN;

ALTER TABLE public.specials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_calendar ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read active specials" ON public.specials;
CREATE POLICY "Public can read active specials"
  ON public.specials
  FOR SELECT
  TO anon
  USING (active = true);

DROP POLICY IF EXISTS "Public can read upcoming games" ON public.game_calendar;
CREATE POLICY "Public can read upcoming games"
  ON public.game_calendar
  FOR SELECT
  TO anon
  USING (game_date >= NOW());

GRANT SELECT ON TABLE public.specials TO anon;
GRANT SELECT ON TABLE public.game_calendar TO anon;

CREATE INDEX IF NOT EXISTS idx_specials_active_true
  ON public.specials (created_at DESC)
  WHERE active = true;

NOTIFY pgrst, 'reload schema';

COMMIT;
