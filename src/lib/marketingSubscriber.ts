import { supabaseAdmin } from './supabase';
import { verifyMarketingToken } from './unsubscribeToken';

export interface MarketingSubscriber {
  id: number;
  email: string | null;
  phone: string | null;
  name: string | null;
  email_opt_in: boolean | null;
  sms_opt_in: boolean | null;
}

export type TokenLookup =
  | { ok: false; reason: 'missing' | 'invalid' | 'not-found' }
  | { ok: true; subscriber: MarketingSubscriber };

const SUBSCRIBER_COLUMNS = 'id, email, phone, name, email_opt_in, sms_opt_in';

export async function loadSubscriberByToken(token: string | null | undefined): Promise<TokenLookup> {
  if (!token) return { ok: false, reason: 'missing' };
  const payload = verifyMarketingToken(token);
  if (!payload) return { ok: false, reason: 'invalid' };

  if (payload.id > 0) {
    const { data, error } = await supabaseAdmin
      .from('newsletter_subscribers')
      .select(SUBSCRIBER_COLUMNS)
      .eq('id', payload.id)
      .maybeSingle();
    if (error || !data) return { ok: false, reason: 'not-found' };
    const email = (data.email || '').trim().toLowerCase();
    if (!email || email !== payload.email) return { ok: false, reason: 'not-found' };
    return { ok: true, subscriber: data as MarketingSubscriber };
  }

  const { data, error } = await supabaseAdmin
    .from('newsletter_subscribers')
    .select(SUBSCRIBER_COLUMNS)
    .eq('email', payload.email)
    .maybeSingle();
  if (error || !data) return { ok: false, reason: 'not-found' };
  return { ok: true, subscriber: data as MarketingSubscriber };
}
