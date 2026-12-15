import type { APIRoute } from 'astro';
import { suppressionFromResendEvent, verifyResendWebhook, type ResendWebhookEvent } from '../../../lib/resendWebhook';
import { getSupabaseAdmin } from '../../../lib/supabase';

export const prerender = false;

function header(request: Request, ...names: string[]): string {
  for (const name of names) {
    const value = request.headers.get(name);
    if (value) return value;
  }
  return '';
}

/**
 * Resend webhook for bounces and complaints.
 * Dashboard → Webhooks → https://jtapsbarandgrill.com/api/resend/webhook
 * Events: email.bounced, email.complained.
 * Signing secret: RESEND_WEBHOOK_SECRET (Svix `whsec_...`).
 */
export const POST: APIRoute = async ({ request }) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET || import.meta.env.RESEND_WEBHOOK_SECRET || '';
  if (!secret) return new Response('Webhook is not configured', { status: 500 });

  const payload = await request.text();
  const ok = verifyResendWebhook(
    payload,
    {
      id: header(request, 'svix-id', 'webhook-id'),
      timestamp: header(request, 'svix-timestamp', 'webhook-timestamp'),
      signature: header(request, 'svix-signature', 'webhook-signature'),
    },
    secret,
  );
  if (!ok) return new Response('Invalid signature', { status: 401 });

  let event: ResendWebhookEvent;
  try {
    event = JSON.parse(payload) as ResendWebhookEvent;
  } catch {
    return new Response('Invalid payload', { status: 400 });
  }

  const decision = suppressionFromResendEvent(event);
  if (!decision) return new Response('Ignored', { status: 200 });

  const db = getSupabaseAdmin();
  if (!db) return new Response('Database is not configured', { status: 500 });

  const now = new Date().toISOString();
  const reason = decision.reason.slice(0, 500);
  for (const email of decision.emails) {
    const { error } = await db
      .from('newsletter_subscribers')
      .update({ email_suppressed_at: now, email_suppression_reason: reason })
      .ilike('email', email);
    if (error) {
      console.error('Resend suppression update failed', error.message);
      return new Response('Database error', { status: 500 });
    }
  }

  return new Response('OK', { status: 200 });
};
