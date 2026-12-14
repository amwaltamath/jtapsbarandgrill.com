/** E.164: leading + and 8–15 digits, first digit 1–9. */
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normalize a phone number to E.164.
 * US 10-digit and 1+10-digit numbers become +1XXXXXXXXXX.
 * Numbers that already include a country code must start with +.
 */
export function normalizePhoneToE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;

  let candidate = '';
  if (digits.length === 10) {
    if (digits.startsWith('0') || digits.startsWith('1')) return null;
    candidate = `+1${digits}`;
  } else if (digits.length === 11 && digits.startsWith('1')) {
    if (digits[1] === '0' || digits[1] === '1') return null;
    candidate = `+${digits}`;
  } else if (trimmed.startsWith('+') && digits.length >= 8 && digits.length <= 15) {
    candidate = `+${digits}`;
  } else {
    return null;
  }

  return E164.test(candidate) ? candidate : null;
}

/** Variants to match a Twilio From value against phones already stored. */
export function phoneLookupVariants(raw: string | null | undefined): string[] {
  const variants = new Set<string>();
  const trimmed = raw?.trim() ?? '';
  if (trimmed) variants.add(trimmed);
  const e164 = normalizePhoneToE164(trimmed);
  if (e164) variants.add(e164);
  const digits = trimmed.replace(/\D/g, '');
  if (digits) variants.add(digits);
  if (digits.length === 11 && digits.startsWith('1')) {
    variants.add(digits.slice(1));
    variants.add(`+${digits}`);
  }
  if (digits.length === 10) variants.add(`+1${digits}`);
  return [...variants];
}
