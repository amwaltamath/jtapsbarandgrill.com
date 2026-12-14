import { createHmac, timingSafeEqual } from 'node:crypto';

const MAX_SKEW_SECONDS = 5 * 60;

export interface ResendWebhookHeaders {
  id: string;
  timestamp: string;
  signature: string;
}

export interface ResendWebhookEvent {
  type?: string;
  data?: {
    to?: string[] | string;
    bounce?: {
      type?: string;
      message?: string;
      subType?: string;
    };
  };
}

function webhookKey(secret: string): Buffer {
  const trimmed = secret.trim().replace(/^whsec_/, '');
  return Buffer.from(trimmed, 'base64');
}

/**
 * Resend signs webhooks with Svix: HMAC-SHA256 over `${id}.${timestamp}.${body}`,
 * secret is the base64 key after the `whsec_` prefix.
 */
export function verifyResendWebhook(
  payload: string,
  headers: ResendWebhookHeaders,
  secret: string,
): boolean {
  if (!secret.trim() || !headers.id || !headers.timestamp || !headers.signature) return false;
  const timestamp = Number(headers.timestamp);
  if (!Number.isFinite(timestamp)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > MAX_SKEW_SECONDS) return false;

  let key: Buffer;
  try {
    key = webhookKey(secret);
  } catch {
    return false;
  }
  if (key.length === 0) return false;

  const expected = createHmac('sha256', key)
    .update(`${headers.id}.${headers.timestamp}.${payload}`)
    .digest('base64');
  const expectedBuf = Buffer.from(expected);

  return headers.signature.split(' ').some((part) => {
    const [version, signature] = part.split(',');
    if (version !== 'v1' || !signature) return false;
    const actual = Buffer.from(signature);
    if (actual.length !== expectedBuf.length) return false;
    return timingSafeEqual(actual, expectedBuf);
  });
}

function recipientEmails(to: string[] | string | undefined): string[] {
  const list = Array.isArray(to) ? to : to ? [to] : [];
  const emails: string[] = [];
  for (const value of list) {
    const email = value.trim().toLowerCase();
    if (!email || /[%_\\]/.test(email)) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) continue;
    emails.push(email);
  }
  return [...new Set(emails)];
}

function isTransientBounce(type: string | undefined): boolean {
  const normalized = (type || '').trim().toLowerCase();
  return normalized === 'transient' || normalized === 'temporary' || normalized === 'soft';
}

/**
 * email.bounced (except a transient/soft bounce) and email.complained
 * suppress every address on the event. Other event types are ignored.
 */
export function suppressionFromResendEvent(
  event: ResendWebhookEvent,
): { emails: string[]; reason: string } | null {
  const emails = recipientEmails(event.data?.to);
  if (emails.length === 0) return null;
  if (event.type === 'email.complained') {
    return { emails, reason: 'Resend complaint' };
  }
  if (event.type !== 'email.bounced') return null;
  const bounce = event.data?.bounce;
  if (isTransientBounce(bounce?.type)) return null;
  const kind = bounce?.type?.trim() || 'permanent';
  const detail = bounce?.message?.trim();
  const reason = detail ? `Resend bounce (${kind}): ${detail}` : `Resend bounce (${kind})`;
  return { emails, reason: reason.slice(0, 500) };
}
