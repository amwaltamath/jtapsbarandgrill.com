import { createHash } from 'node:crypto';

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isPlausibleEmail(email: string): boolean {
  return EMAIL_OK.test(email);
}

/** Stable for the same recipient set. Retries of that batch reuse it so Resend will not send twice. */
export function emailBatchIdempotencyKey(campaignId: number, subscriberIds: number[]): string {
  const hash = createHash('sha256').update(subscriberIds.join(',')).digest('hex').slice(0, 40);
  return `jtaps-eb-${campaignId}-${hash}`;
}

export function emailRecipientIdempotencyKey(campaignId: number, subscriberId: number): string {
  return `jtaps-e-${campaignId}-${subscriberId}`;
}

export function campaignResumeMessage(channel: 'email' | 'sms', campaignId: number): string {
  return `${channel}:${campaignId}`;
}

export const SEND_BUDGET_MS = 40_000;
export const EMAIL_BATCH_SIZE = 100;
export const LOCK_STALE_MS = 90_000;

export function lockIsFresh(lockedAt: string | null | undefined, now = Date.now()): boolean {
  if (!lockedAt) return false;
  const then = new Date(lockedAt).getTime();
  if (Number.isNaN(then)) return false;
  return now - then < LOCK_STALE_MS;
}

export function remainingCount(total: number, sent: number, failed: number, skipped: number): number {
  return Math.max(0, total - sent - failed - skipped);
}
