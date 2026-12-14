import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Twilio signs the exact webhook URL plus the POST params sorted by name.
 * https://www.twilio.com/docs/usage/webhooks/webhooks-security
 */
export function expectedTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
): string {
  const payload = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac('sha1', authToken).update(payload, 'utf8').digest('base64');
}

export function twilioSignatureMatches(
  authToken: string,
  signature: string,
  url: string,
  params: Record<string, string>,
): boolean {
  if (!authToken || !signature) return false;
  const expected = expectedTwilioSignature(authToken, url, params);
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function twilioSignatureMatchesAnyUrl(
  authToken: string,
  signature: string,
  urls: string[],
  params: Record<string, string>,
): boolean {
  return urls.some((url) => twilioSignatureMatches(authToken, signature, url, params));
}
