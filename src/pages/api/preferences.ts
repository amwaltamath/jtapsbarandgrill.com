import type { APIRoute } from 'astro';
import { supabaseAdmin } from '../../lib/supabase';
import { loadSubscriberByToken } from '../../lib/marketingSubscriber';
import { normalizePhoneToE164 } from '../../lib/phone';
import { EMAIL_PREFERENCES_TEXT_VERSION, SMS_PREFERENCES_TEXT_VERSION } from '../../lib/consent';

export const prerender = false;

function redirect(path: string) {
  return new Response(null, { status: 303, headers: { Location: path } });
}

export const POST: APIRoute = async ({ request }) => {
  const form = await request.formData();
  const token = String(form.get('token') || '');
  const lookup = await loadSubscriberByToken(token);
  if (!lookup.ok) return redirect('/preferences?error=invalid');

  const row = lookup.subscriber;
  const emailOptIn = form.get('emailOptIn') === 'on';
  const smsOptIn = form.get('smsOptIn') === 'on';
  const phoneRaw = String(form.get('phone') || '');
  const phone = normalizePhoneToE164(phoneRaw) || (row.phone ? normalizePhoneToE164(row.phone) : null);
  const back = `/preferences?token=${encodeURIComponent(token)}`;

  if (smsOptIn && !phone) return redirect(`${back}&error=phone`);

  const now = new Date().toISOString();
  const update: Record<string, unknown> = {};

  if (emailOptIn && row.email_opt_in !== true) {
    update.email_opt_in = true;
    update.email_consent_at = now;
    update.email_consent_source = 'email_preferences';
    update.email_consent_text_version = EMAIL_PREFERENCES_TEXT_VERSION;
    update.email_unsubscribed_at = null;
  } else if (!emailOptIn && row.email_opt_in !== false) {
    update.email_opt_in = false;
    update.email_unsubscribed_at = now;
  }

  if (smsOptIn) {
    const turningOn = row.sms_opt_in !== true || (phone && phone !== row.phone);
    update.sms_opt_in = true;
    if (phone) update.phone = phone;
    if (turningOn) {
      update.sms_consent_at = now;
      update.sms_consent_source = 'email_preferences';
      update.sms_consent_text_version = SMS_PREFERENCES_TEXT_VERSION;
      update.sms_unsubscribed_at = null;
    }
  } else if (row.sms_opt_in !== false) {
    update.sms_opt_in = false;
    update.sms_unsubscribed_at = now;
  }

  if (Object.keys(update).length > 0) {
    const { error } = await supabaseAdmin.from('newsletter_subscribers').update(update).eq('id', row.id);
    if (error) {
      console.error('Preference update failed', error);
      const code = error.code === '23505' ? 'phone-taken' : 'save';
      return redirect(`${back}&error=${code}`);
    }
  }

  return redirect(`${back}&saved=1`);
};
