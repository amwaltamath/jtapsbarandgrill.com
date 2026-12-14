import type { SupabaseClient } from '@supabase/supabase-js';

const REASON_MAX = 500;

export async function suppressSubscribers(
  db: SupabaseClient,
  channel: 'email' | 'sms',
  subscriberIds: number[],
  reason: string,
): Promise<void> {
  const ids = [...new Set(subscriberIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  const trimmed = reason.trim().slice(0, REASON_MAX) || 'Permanent delivery failure';
  const patch =
    channel === 'email'
      ? { email_suppressed_at: now, email_suppression_reason: trimmed }
      : { sms_suppressed_at: now, sms_suppression_reason: trimmed };
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const { error } = await db.from('newsletter_subscribers').update(patch).in('id', slice);
    if (error) throw new Error(error.message);
  }
}
