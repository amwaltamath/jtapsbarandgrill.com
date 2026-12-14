/** Checkbox label on the footer form and account signup. */
export const SMS_CONSENT_TEXT =
  "I'd like to receive SMS promotions and agree to the SMS Terms & Conditions";
export const SMS_CONSENT_TEXT_VERSION = 'sms-terms-2026-12-14';

/** Footer newsletter pitch plus the "unsubscribe anytime" line. */
export const EMAIL_CONSENT_TEXT =
  'Get exclusive deals, event updates, and news from JTAPS — straight to your inbox. No spam, ever. Unsubscribe anytime.';
export const EMAIL_CONSENT_TEXT_VERSION = 'email-newsletter-2026-12-14';

export const EMAIL_PREFERENCES_TEXT = 'Email me promotions from JTAPS Bar and Grill.';
export const EMAIL_PREFERENCES_TEXT_VERSION = 'email-preferences-2026-12-14';

export const SMS_PREFERENCES_TEXT =
  'Text me promotions. Message and data rates may apply. Reply STOP to opt out.';
export const SMS_PREFERENCES_TEXT_VERSION = 'sms-preferences-2026-12-14';

export const SMS_KEYWORD_START_VERSION = 'sms-keyword-start';

export const CONSENT_SOURCES = [
  'footer_newsletter',
  'account_signup',
  'email_preferences',
  'twilio_keyword',
  'admin_csv_import',
  'admin_sms_import',
] as const;

export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export function consentSource(value: unknown, fallback: ConsentSource): ConsentSource {
  if (typeof value === 'string' && (CONSENT_SOURCES as readonly string[]).includes(value)) {
    return value as ConsentSource;
  }
  return fallback;
}
