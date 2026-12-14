/**
 * Google Analytics credentials.
 *
 * Vercel already stores the reader account as GA_CLIENT_EMAIL and GA_PRIVATE_KEY.
 * Wallet setup uses GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_KEY_BASE64.
 * Either pair is accepted. The private key may be a PEM (real newlines or escaped
 * \n sequences, optionally wrapped in quotes) or base64 of that PEM.
 *
 * GA4 property 361386298 is J Taps. It is used only when GA4_PROPERTY_ID is unset.
 */
export const DEFAULT_GA4_PROPERTY_ID = '361386298';

export interface GoogleAnalyticsCredentials {
  propertyId: string;
  clientEmail: string;
  privateKey: string;
  usedDefaultPropertyId: boolean;
}

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Vite throws or returns undefined when import.meta.env is absent (unit tests, some runtimes). */
function readViteEnv(read: () => unknown): string {
  try {
    return trimString(read());
  } catch {
    return '';
  }
}

function readProcessEnv(name: string): string {
  if (typeof process === 'undefined') return '';
  return trimString(process.env[name]);
}

/** Runtime process.env wins so Vercel can rotate a value without a stale build-time inline. */
function firstEnv(processName: string, readVite: () => unknown): string {
  return readProcessEnv(processName) || readViteEnv(readVite);
}

function unescapeNewlines(value: string): string {
  return value.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
}

function stripWrappingQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function pemFromText(value: string): string {
  const pem = unescapeNewlines(stripWrappingQuotes(value)).trim();
  return pem.startsWith('-----BEGIN') ? pem : '';
}

function parseServiceAccountJson(value: string): { privateKey: string; clientEmail: string } | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as { private_key?: unknown; client_email?: unknown };
    const privateKey = typeof parsed.private_key === 'string' ? pemFromText(parsed.private_key) : '';
    if (!privateKey) return null;
    const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
    return { privateKey, clientEmail };
  } catch {
    return null;
  }
}

function decodeBase64(value: string): string {
  const compact = value.replace(/\s/g, '');
  if (compact.length < 32 || !/^[A-Za-z0-9+/=_-]+$/.test(compact)) return '';
  try {
    return Buffer.from(compact, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Turn a PEM, a PEM with escaped newlines, a base64 PEM, or a service-account JSON
 * blob into the private key string google-auth-library expects.
 */
export function normalizeServiceAccountPrivateKey(raw: string): { privateKey: string; clientEmail: string } {
  const value = stripWrappingQuotes(raw.trim());
  if (!value) return { privateKey: '', clientEmail: '' };

  const directPem = pemFromText(value);
  if (directPem) return { privateKey: directPem, clientEmail: '' };

  const directJson = parseServiceAccountJson(value);
  if (directJson) return directJson;

  const decoded = decodeBase64(value);
  if (decoded) {
    const decodedPem = pemFromText(decoded);
    if (decodedPem) return { privateKey: decodedPem, clientEmail: '' };
    const decodedJson = parseServiceAccountJson(decoded);
    if (decodedJson) return decodedJson;
  }

  return { privateKey: unescapeNewlines(value).trim(), clientEmail: '' };
}

export function resolveGoogleAnalyticsCredentials(): GoogleAnalyticsCredentials | null {
  const propertyFromEnv = firstEnv('GA4_PROPERTY_ID', () => import.meta.env.GA4_PROPERTY_ID);
  const propertyId = propertyFromEnv || DEFAULT_GA4_PROPERTY_ID;

  let clientEmail =
    firstEnv('GA_CLIENT_EMAIL', () => import.meta.env.GA_CLIENT_EMAIL) ||
    firstEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', () => import.meta.env.GOOGLE_SERVICE_ACCOUNT_EMAIL);

  const keyRaw =
    firstEnv('GA_PRIVATE_KEY', () => import.meta.env.GA_PRIVATE_KEY) ||
    firstEnv('GOOGLE_SERVICE_ACCOUNT_KEY_BASE64', () => import.meta.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64);

  if (!keyRaw) return null;

  const parsed = normalizeServiceAccountPrivateKey(keyRaw);
  if (!parsed.privateKey.startsWith('-----BEGIN')) return null;
  if (!clientEmail && parsed.clientEmail) clientEmail = parsed.clientEmail;
  if (!clientEmail) return null;

  return {
    propertyId,
    clientEmail,
    privateKey: parsed.privateKey,
    usedDefaultPropertyId: !propertyFromEnv,
  };
}
