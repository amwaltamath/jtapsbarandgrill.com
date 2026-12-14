-- Marketing consent, resumable campaigns, and admin-only access.
--
-- APPLY THIS YOURSELF in the Supabase SQL editor for the JTAPS project.
-- Do not run it from the app. It is idempotent.
--
-- Order:
-- 1. Open Supabase Dashboard → SQL Editor → New query.
-- 2. Paste this entire file and run it.
-- 3. In Vercel, set UNSUBSCRIBE_SIGNING_SECRET (a long random string) for Production
--    before sending email. Campaign sends refuse to start until it is set.
-- 4. Deploy the app that contains this change after this SQL succeeds.
--    The subscribe form writes the new consent columns and will error until they exist.
--
-- What this changes:
-- * Records SMS and email consent (timestamp, source, text version) and opt-out times.
-- * Adds a per-recipient delivery log so campaign sends can resume without emailing anyone twice.
-- * Adds sent/failed/skipped progress columns.
-- * Replaces wide "any authenticated user" policies on the marketing tables
--   with full-admin-only policies. The service role (server API routes) still bypasses RLS.
-- * beer_menu staff and regular customer accounts can no longer read or edit these tables.

CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.is_full_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE user_id = (SELECT auth.uid())
      AND COALESCE(role, 'admin') = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION private.is_full_admin() FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_full_admin() TO authenticated;

-- ----- newsletter_subscribers: consent columns -----

ALTER TABLE public.newsletter_subscribers
  ADD COLUMN IF NOT EXISTS sms_consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sms_consent_source TEXT,
  ADD COLUMN IF NOT EXISTS sms_consent_text_version TEXT,
  ADD COLUMN IF NOT EXISTS email_consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_consent_source TEXT,
  ADD COLUMN IF NOT EXISTS email_consent_text_version TEXT,
  ADD COLUMN IF NOT EXISTS email_unsubscribed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sms_unsubscribed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_newsletter_email_send
  ON public.newsletter_subscribers (id)
  WHERE email_opt_in = true AND email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_newsletter_sms_send
  ON public.newsletter_subscribers (id)
  WHERE sms_opt_in = true AND phone IS NOT NULL;

-- ----- campaign progress -----

ALTER TABLE public.email_campaigns
  ADD COLUMN IF NOT EXISTS failed_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS skipped_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_recipients INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_subscriber_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status TEXT,
  ADD COLUMN IF NOT EXISTS audience_ids JSONB,
  ADD COLUMN IF NOT EXISTS admin_copy_sent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS client_key TEXT,
  ADD COLUMN IF NOT EXISTS cta_url TEXT,
  ADD COLUMN IF NOT EXISTS queue_complete BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lock_token TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_campaigns_client_key
  ON public.email_campaigns (client_key)
  WHERE client_key IS NOT NULL;

ALTER TABLE public.sms_campaigns
  ADD COLUMN IF NOT EXISTS failed_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS skipped_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_recipients INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_subscriber_id BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status TEXT,
  ADD COLUMN IF NOT EXISTS audience_ids JSONB,
  ADD COLUMN IF NOT EXISTS client_key TEXT,
  ADD COLUMN IF NOT EXISTS queue_complete BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lock_token TEXT;

-- One row per recipient so a resumed send can skip anyone already accepted.
-- ignore-duplicates inserts keep a sent row from being reset to pending.
CREATE TABLE IF NOT EXISTS public.email_campaign_deliveries (
  id BIGSERIAL PRIMARY KEY,
  campaign_id BIGINT NOT NULL REFERENCES public.email_campaigns(id) ON DELETE CASCADE,
  subscriber_id BIGINT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, subscriber_id)
);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_pending
  ON public.email_campaign_deliveries (campaign_id, subscriber_id)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.sms_campaign_deliveries (
  id BIGSERIAL PRIMARY KEY,
  campaign_id BIGINT NOT NULL REFERENCES public.sms_campaigns(id) ON DELETE CASCADE,
  subscriber_id BIGINT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, subscriber_id)
);

CREATE INDEX IF NOT EXISTS idx_sms_deliveries_pending
  ON public.sms_campaign_deliveries (campaign_id, subscriber_id)
  WHERE status = 'pending';

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.email_campaign_deliveries TO service_role, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sms_campaign_deliveries TO service_role, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.email_campaign_deliveries_id_seq TO service_role, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.sms_campaign_deliveries_id_seq TO service_role, authenticated;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_campaigns_client_key
  ON public.sms_campaigns (client_key)
  WHERE client_key IS NOT NULL;

-- ----- lock marketing tables to full admins -----
-- Drops every existing policy on these tables, including the old
-- "any authenticated user" policies, then installs admin-only ones.
-- anon inserts are removed; public signup goes through /api/subscribe (service role).

DO $$
DECLARE
  r record;
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'newsletter_subscribers',
    'email_campaigns',
    'sms_campaigns',
    'email_campaign_progress',
    'email_campaign_deliveries',
    'sms_campaign_deliveries'
  ]
  LOOP
    FOR r IN
      SELECT policyname
      FROM pg_policies
      WHERE schemaname = 'public' AND tablename = target
    LOOP
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, target);
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE public.newsletter_subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_campaign_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_campaign_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sms_campaign_deliveries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Full admins read newsletter subscribers"
  ON public.newsletter_subscribers
  FOR SELECT
  TO authenticated
  USING ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins insert newsletter subscribers"
  ON public.newsletter_subscribers
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins update newsletter subscribers"
  ON public.newsletter_subscribers
  FOR UPDATE
  TO authenticated
  USING ((SELECT private.is_full_admin()))
  WITH CHECK ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins delete newsletter subscribers"
  ON public.newsletter_subscribers
  FOR DELETE
  TO authenticated
  USING ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins manage email campaigns"
  ON public.email_campaigns
  FOR ALL
  TO authenticated
  USING ((SELECT private.is_full_admin()))
  WITH CHECK ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins manage sms campaigns"
  ON public.sms_campaigns
  FOR ALL
  TO authenticated
  USING ((SELECT private.is_full_admin()))
  WITH CHECK ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins manage email campaign progress"
  ON public.email_campaign_progress
  FOR ALL
  TO authenticated
  USING ((SELECT private.is_full_admin()))
  WITH CHECK ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins manage email deliveries"
  ON public.email_campaign_deliveries
  FOR ALL
  TO authenticated
  USING ((SELECT private.is_full_admin()))
  WITH CHECK ((SELECT private.is_full_admin()));

CREATE POLICY "Full admins manage sms deliveries"
  ON public.sms_campaign_deliveries
  FOR ALL
  TO authenticated
  USING ((SELECT private.is_full_admin()))
  WITH CHECK ((SELECT private.is_full_admin()));
