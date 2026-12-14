-- Campaign failure suppression, and the optional "hide template button" flag.
--
-- APPLY THIS YOURSELF in the Supabase SQL editor for the JTAPS project.
-- Do not run it from the app. It is idempotent and safe to run more than once.
-- Run it BEFORE deploying the app that contains this change. Sends and the
-- admin subscriber counts query the new columns and will error until they exist.
--
-- Per-recipient failures are already stored. This file does not recreate them:
--   public.email_campaign_deliveries (email, status, error, updated_at)
--   public.sms_campaign_deliveries (phone, status, error, updated_at)
-- The admin "Failed recipients" view reads those rows.
--
-- What this changes:
-- * Flags a subscriber after a permanent failure so later campaigns skip them.
--   email_suppressed_at / sms_suppressed_at is separate from opt-out. Turning
--   email or SMS back on does not clear the flag. To let someone receive
--   campaigns again, set the timestamp and reason columns back to NULL.
-- * Backfills that flag from failed deliveries already on file, but only when
--   the stored error looks permanent (invalid address, suppressed, bounced,
--   complaint, or a Twilio invalid/unreachable code). Rate limits and
--   "interrupted" rows are left alone.
-- * Adds email_campaigns.hide_cta (default false) so a resumed send keeps the
--   same Visit Our Website button choice.
--
-- After this SQL, in Resend add a webhook:
--   URL: https://jtapsbarandgrill.com/api/resend/webhook
--   Events: email.bounced, email.complained
-- and set RESEND_WEBHOOK_SECRET in Vercel to that endpoint's signing secret
-- (it starts with whsec_). A transient/soft bounce does not set the flag.

ALTER TABLE public.newsletter_subscribers
  ADD COLUMN IF NOT EXISTS email_suppressed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_suppression_reason TEXT,
  ADD COLUMN IF NOT EXISTS sms_suppressed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sms_suppression_reason TEXT;

ALTER TABLE public.email_campaigns
  ADD COLUMN IF NOT EXISTS hide_cta BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_newsletter_email_sendable
  ON public.newsletter_subscribers (id)
  WHERE email_opt_in = true
    AND email IS NOT NULL
    AND email_suppressed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_newsletter_sms_sendable
  ON public.newsletter_subscribers (id)
  WHERE sms_opt_in = true
    AND phone IS NOT NULL
    AND sms_suppressed_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_email_deliveries_failed
  ON public.email_campaign_deliveries (campaign_id, updated_at DESC)
  WHERE status = 'failed';

CREATE INDEX IF NOT EXISTS idx_sms_deliveries_failed
  ON public.sms_campaign_deliveries (campaign_id, updated_at DESC)
  WHERE status = 'failed';

-- Existing permanent email failures (today's campaign included, when the
-- stored reason matches). The latest matching error wins.
UPDATE public.newsletter_subscribers AS sub
SET
  email_suppressed_at = NOW(),
  email_suppression_reason = flagged.reason
FROM (
  SELECT DISTINCT ON (subscriber_id)
    subscriber_id,
    LEFT(error, 500) AS reason
  FROM public.email_campaign_deliveries
  WHERE status = 'failed'
    AND subscriber_id > 0
    AND error IS NOT NULL
    AND (
      error ILIKE '%invalid email%'
      OR error ILIKE '%invalid address%'
      OR error ILIKE '%not a valid email%'
      OR error ILIKE '%suppressed%'
      OR error ILIKE '%bounced%'
      OR error ILIKE '%bounce%'
      OR error ILIKE '%complaint%'
    )
  ORDER BY subscriber_id, updated_at DESC
) AS flagged
WHERE sub.id = flagged.subscriber_id
  AND sub.email_suppressed_at IS NULL;

UPDATE public.newsletter_subscribers AS sub
SET
  sms_suppressed_at = NOW(),
  sms_suppression_reason = flagged.reason
FROM (
  SELECT DISTINCT ON (subscriber_id)
    subscriber_id,
    LEFT(error, 500) AS reason
  FROM public.sms_campaign_deliveries
  WHERE status = 'failed'
    AND subscriber_id > 0
    AND error IS NOT NULL
    AND (
      error ~ '(^|[^0-9])(21211|21217|21610|21612|21614|30005|30006)([^0-9]|$)'
      OR error ILIKE '%invalid phone%'
      OR error ILIKE '%invalid ''to'' phone%'
      OR error ILIKE '%not a valid mobile%'
      OR error ILIKE '%unsubscribed recipient%'
      OR error ILIKE '%unknown destination handset%'
      OR error ILIKE '%landline%'
      OR error ILIKE '%unreachable carrier%'
    )
  ORDER BY subscriber_id, updated_at DESC
) AS flagged
WHERE sub.id = flagged.subscriber_id
  AND sub.sms_suppressed_at IS NULL;
