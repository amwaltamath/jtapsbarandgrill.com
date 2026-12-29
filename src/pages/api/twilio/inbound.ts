import type { APIRoute } from 'astro';
import { supabaseAdmin } from '../../../lib/supabase';
import { phoneLookupVariants } from '../../../lib/phone';
import { classifySmsKeyword } from '../../../lib/smsKeywords';
import { twilioSignatureMatchesAnyUrl } from '../../../lib/twilioSignature';
import { SITE_ORIGIN } from '../../../lib/site.mjs';
import { SMS_KEYWORD_START_VERSION } from '../../../lib/consent';

export const prerender = false;

/**
 * Twilio inbound SMS webhook.
 * Drew sets this in the Twilio console on the JTAPS number:
 *   https://jtapsbarandgrill.com/api/twilio/inbound
 * Method: HTTP POST.
 * When a message comes in → Webhook.
 */

const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function twiml(status = 200) {
  return new Response(EMPTY_TWIML, {
    status,
    headers: { 'Content-Type': 'text/xml' },
  });
}

function candidateUrls(request: Request): string[] {
  const reqUrl = new URL(request.url);
  const path = `${reqUrl.pathname}${reqUrl.search}`;
  const urls = new Set<string>();
  urls.add(`${reqUrl.origin}${path}`);
  urls.add(`${SITE_ORIGIN}${path}`);
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const host = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '')
    .split(',')[0]
    ?.trim();
  if (proto && host) urls.add(`${proto}://${host}${path}`);
  return [...urls];
}

export const POST: APIRoute = async ({ request }) => {
  const authToken = process.env.TWILIO_AUTH_TOKEN || import.meta.env.TWILIO_AUTH_TOKEN || '';
  if (!authToken) return new Response('Twilio is not configured', { status: 500 });

  const raw = await request.text();
  const params = Object.fromEntries(new URLSearchParams(raw).entries());
  const signature = request.headers.get('x-twilio-signature') || '';
  if (!twilioSignatureMatchesAnyUrl(authToken, signature, candidateUrls(request), params)) {
    return new Response('Invalid signature', { status: 403 });
  }

  const keyword = classifySmsKeyword(params.Body);
  if (!keyword) return twiml();

  const variants = phoneLookupVariants(params.From);
  if (variants.length === 0) return twiml();

  if (keyword === 'start') {
    const { data: rows } = await supabaseAdmin
      .from('newsletter_subscribers')
      .select('id, sms_suppressed_at')
      .in('phone', variants);
    const allBlocked =
      (rows ?? []).length > 0 && (rows ?? []).every((r) => Boolean(r.sms_suppressed_at));
    if (allBlocked) return twiml();
  }

  const now = new Date().toISOString();
  const update = keyword === 'stop'
    ? { sms_opt_in: false, sms_unsubscribed_at: now }
    : {
        sms_opt_in: true,
        sms_consent_at: now,
        sms_consent_source: 'twilio_keyword',
        sms_consent_text_version: SMS_KEYWORD_START_VERSION,
        sms_unsubscribed_at: null,
      };

  const startQuery = supabaseAdmin.from('newsletter_subscribers').update(update).in('phone', variants);
  const { error } =
    keyword === 'start'
      ? await startQuery.is('sms_suppressed_at', null)
      : await startQuery;

  if (error) {
    console.error('Twilio inbound update failed', error);
    return new Response('Database error', { status: 500 });
  }

  return twiml();
};
