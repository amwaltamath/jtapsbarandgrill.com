const OPT_IN_KEYS = [
  'sms_opt_in',
  'email_opt_in',
  'sms_consent_at',
  'sms_consent_source',
  'sms_consent_text_version',
  'email_consent_at',
  'email_consent_source',
  'email_consent_text_version',
  'email_unsubscribed_at',
  'sms_unsubscribed_at',
] as const;

/**
 * POS / loyalty contact data is not marketing consent.
 * Updates drop every opt-in and consent field so an opt-out cannot be flipped back on.
 * New rows are opted out of email and SMS until the person subscribes themselves.
 */
export function posNewsletterPayload(
  exists: boolean,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if ((OPT_IN_KEYS as readonly string[]).includes(key)) continue;
    payload[key] = value;
  }
  if (!exists) {
    payload.sms_opt_in = false;
    payload.email_opt_in = false;
  }
  return payload;
}
