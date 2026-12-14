import { SITE_ORIGIN } from './site.mjs';
import { signMarketingToken, type MarketingTokenPayload } from './unsubscribeToken';

export interface MarketingLinks {
  token: string;
  unsubscribePage: string;
  preferencesPage: string;
  oneClick: string;
}

export function marketingLinksFor(payload: MarketingTokenPayload): MarketingLinks | null {
  const token = signMarketingToken(payload);
  if (!token) return null;
  const q = encodeURIComponent(token);
  return {
    token,
    unsubscribePage: `${SITE_ORIGIN}/unsubscribe?token=${q}`,
    preferencesPage: `${SITE_ORIGIN}/preferences?token=${q}`,
    oneClick: `${SITE_ORIGIN}/api/unsubscribe?token=${q}`,
  };
}

/** RFC 8058 one-click unsubscribe plus the existing mailto. */
export function listUnsubscribeHeaders(oneClickUrl: string, replyTo: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${oneClickUrl}>, <mailto:${replyTo}?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}
