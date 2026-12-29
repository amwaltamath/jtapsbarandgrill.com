/** Whether marketing signup / preference flows may re-enable a channel. */

export function isEmailMarketingBlocked(row: {
  email_suppressed_at?: string | null;
}): boolean {
  return Boolean(row.email_suppressed_at);
}

export function isSmsMarketingBlocked(row: {
  sms_suppressed_at?: string | null;
}): boolean {
  return Boolean(row.sms_suppressed_at);
}

export const EMAIL_SUPPRESSED_MESSAGE =
  "This email address cannot be subscribed. Contact the restaurant if you believe this is a mistake.";

export const SMS_SUPPRESSED_MESSAGE =
  "This phone number cannot receive marketing texts. Contact the restaurant if you believe this is a mistake.";