/**
 * Permanent delivery failures. These addresses and numbers are suppressed
 * so the next campaign does not try them again.
 *
 * Transient errors (rate limits, timeouts, a handset that is off) are not
 * in these lists and can be retried.
 */

/** Twilio errors for an invalid, non-mobile, unsubscribed, or unreachable number. */
export const PERMANENT_TWILIO_ERROR_CODES = [
  21211, // Invalid 'To' Phone Number
  21217, // Phone number does not appear to be valid
  21610, // Attempt to send to unsubscribed recipient
  21612, // To/From combination cannot be routed (not reachable via SMS)
  21614, // 'To' number is not a valid mobile number
  30005, // Unknown destination handset
  30006, // Landline or unreachable carrier
] as const;

const PERMANENT_TWILIO = new Set<number>(PERMANENT_TWILIO_ERROR_CODES);

export function isPermanentTwilioCode(code: number | null | undefined): boolean {
  return code != null && PERMANENT_TWILIO.has(code);
}

/** Pull a Twilio error code out of a stored message such as "Twilio 21211: ...". */
export function twilioCodeFromMessage(message: string): number | null {
  const labeled = message.match(/Twilio(?: error)?\s+(\d{4,6})\b/i);
  if (!labeled) return null;
  const code = Number(labeled[1]);
  return Number.isInteger(code) ? code : null;
}

/**
 * Resend (or our own pre-check) rejected this address for good.
 * A generic validation error about the campaign itself must not match,
 * or one bad subject would suppress the whole list.
 */
export function isPermanentEmailFailure(message: string): boolean {
  const text = message.toLowerCase().replace(/[`'"]/g, '');
  if (!text.trim()) return false;
  return (
    text.includes('invalid email') ||
    text.includes('invalid address') ||
    text.includes('not a valid email') ||
    text.includes('email address is invalid') ||
    text.includes('invalid to field') ||
    text.includes('suppressed') ||
    text.includes('bounced') ||
    /\bbounce\b/.test(text) ||
    text.includes('complaint') ||
    text.includes('mailbox not found') ||
    text.includes('user unknown') ||
    text.includes('recipient address rejected') ||
    text.includes('no such user')
  );
}
