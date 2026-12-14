import { createHmac, timingSafeEqual } from 'node:crypto';

export interface MarketingTokenPayload {
  id: number;
  email: string;
}

function signingSecret(): string {
  const fromProcess = process.env.UNSUBSCRIBE_SIGNING_SECRET;
  if (typeof fromProcess === 'string' && fromProcess.trim()) return fromProcess.trim();
  const metaEnv = import.meta.env;
  const fromMeta = metaEnv?.UNSUBSCRIBE_SIGNING_SECRET;
  return typeof fromMeta === 'string' ? fromMeta.trim() : '';
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlDecode(value: string): Buffer {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4));
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export function unsubscribeSigningConfigured(): boolean {
  return signingSecret().length > 0;
}

export function signChannelMessage(message: string): string | null {
  const secret = signingSecret();
  if (!secret || !message) return null;
  return createHmac('sha256', secret).update(message).digest('base64url');
}

export function verifyChannelMessage(message: string, signature: string | null | undefined): boolean {
  const secret = signingSecret();
  if (!secret || !message || !signature) return false;
  const expected = createHmac('sha256', secret).update(message).digest('base64url');
  const actualBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(actualBuf, expectedBuf);
}

/** HMAC token for unsubscribe and preference links. Does not expire; rotating the secret invalidates old links. */
export function signMarketingToken(payload: MarketingTokenPayload): string | null {
  const secret = signingSecret();
  if (!secret) return null;
  const email = payload.email.trim().toLowerCase();
  const id = payload.id;
  if (!email || !Number.isInteger(id) || id < 0) return null;
  const encoded = b64url(Buffer.from(JSON.stringify({ id, email, p: 'm' }), 'utf8'));
  const sig = b64url(createHmac('sha256', secret).update(encoded).digest());
  return `${encoded}.${sig}`;
}

export function verifyMarketingToken(token: string | null | undefined): MarketingTokenPayload | null {
  const secret = signingSecret();
  if (!secret || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = b64url(createHmac('sha256', secret).update(encoded).digest());
  const actualBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }
  try {
    const json = JSON.parse(b64urlDecode(encoded).toString('utf8')) as {
      id?: unknown;
      email?: unknown;
      p?: unknown;
    };
    if (json.p !== 'm') return null;
    const id = Number(json.id);
    const email = String(json.email ?? '').trim().toLowerCase();
    if (!Number.isInteger(id) || id < 0 || !email) return null;
    return { id, email };
  } catch {
    return null;
  }
}
