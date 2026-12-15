import type { SupabaseClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { campaignCtaUrl, createEmailTemplate } from './emailTemplates';
import { listUnsubscribeHeaders, marketingLinksFor } from './marketingLinks';
import {
  EMAIL_BATCH_SIZE,
  LOCK_STALE_MS,
  SEND_BUDGET_MS,
  campaignResumeMessage,
  emailBatchIdempotencyKey,
  emailRecipientIdempotencyKey,
  isPlausibleEmail,
  lockIsFresh,
  remainingCount,
} from './campaignSend';
import { isPermanentEmailFailure } from './sendFailures';
import { suppressSubscribers } from './suppression';
import { signChannelMessage, unsubscribeSigningConfigured } from './unsubscribeToken';

type Db = SupabaseClient;

export interface EmailProgress {
  campaignId: number;
  status: string;
  sent: number;
  failed: number;
  skipped: number;
  remaining: number;
  total: number;
  locked: boolean;
  done: boolean;
  queueComplete: boolean;
}

interface CampaignRow {
  id: number;
  subject: string;
  message: string;
  cta_url: string | null;
  sent_count: number | null;
  failed_count: number | null;
  skipped_count: number | null;
  total_recipients: number | null;
  last_subscriber_id: number | null;
  status: string | null;
  audience_ids: unknown;
  admin_copy_sent: boolean | null;
  queue_complete: boolean | null;
  locked_at: string | null;
  client_key: string | null;
  hide_cta: boolean | null;
}

interface DeliveryRow {
  id: number;
  subscriber_id: number;
  email: string;
  attempts: number;
}

interface BuiltEmail {
  deliveryId: number;
  subscriberId: number;
  payload: {
    from: string;
    to: string;
    replyTo: string;
    subject: string;
    html: string;
    text: string;
    headers: Record<string, string>;
  };
}

const CAMPAIGN_COLUMNS =
  'id, subject, message, cta_url, sent_count, failed_count, skipped_count, total_recipients, last_subscriber_id, status, audience_ids, admin_copy_sent, queue_complete, locked_at, client_key, hide_cta';

/** Resend keeps an idempotency key for 24 hours. Stay inside that window when retrying a batch that may already have been accepted. */
const EMAIL_IDEMPOTENCY_WINDOW_MS = 23 * 60 * 60 * 1000;
const INTERRUPTED_EMAIL =
  'Interrupted after the email may have been accepted, so it was not retried.';

function envValue(name: string, fallback = ''): string {
  const fromProcess = process.env[name];
  if (typeof fromProcess === 'string' && fromProcess.trim()) return fromProcess.trim();
  const meta = import.meta.env as Record<string, string | undefined> | undefined;
  const fromMeta = meta?.[name];
  return typeof fromMeta === 'string' && fromMeta.trim() ? fromMeta.trim() : fallback;
}

function campaignFrom(): string {
  return envValue('CAMPAIGN_FROM_EMAIL', 'JTAPS Bar & Grill <info@jtapsbarandgrill.com>');
}

function campaignReplyTo(): string {
  return envValue('CAMPAIGN_REPLY_TO_EMAIL', 'info@jtapsbarandgrill.com');
}

function asIdList(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const ids = value.map((item) => Number(item)).filter((id) => Number.isInteger(id) && id > 0);
  ids.sort((a, b) => a - b);
  return ids;
}

function progressFrom(row: CampaignRow): EmailProgress {
  const sent = row.sent_count ?? 0;
  const failed = row.failed_count ?? 0;
  const skipped = row.skipped_count ?? 0;
  const total = row.total_recipients ?? 0;
  const status = row.status || 'sending';
  return {
    campaignId: row.id,
    status,
    sent,
    failed,
    skipped,
    remaining: remainingCount(total, sent, failed, skipped),
    total,
    locked: lockIsFresh(row.locked_at),
    done: status === 'completed',
    queueComplete: Boolean(row.queue_complete),
  };
}

export async function loadEmailCampaign(db: Db, campaignId: number): Promise<CampaignRow | null> {
  const { data, error } = await db
    .from('email_campaigns')
    .select(CAMPAIGN_COLUMNS)
    .eq('id', campaignId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as CampaignRow | null) ?? null;
}

export async function findEmailCampaignByKey(db: Db, clientKey: string): Promise<CampaignRow | null> {
  const { data, error } = await db
    .from('email_campaigns')
    .select(CAMPAIGN_COLUMNS)
    .eq('client_key', clientKey)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as CampaignRow | null) ?? null;
}

export function readEmailProgress(row: CampaignRow): EmailProgress {
  return progressFrom(row);
}

export async function createEmailCampaign(
  db: Db,
  input: {
    clientKey: string;
    subject: string;
    message: string;
    ctaUrl?: string | null;
    hideCta?: boolean;
    sendAll: boolean;
    subscriberIds?: number[];
    createdBy?: string;
  },
): Promise<CampaignRow> {
  const existing = await findEmailCampaignByKey(db, input.clientKey);
  if (existing) return existing;

  const audience = input.sendAll ? null : [...new Set(input.subscriberIds ?? [])].filter((id) => id > 0).sort((a, b) => a - b);
  const { data, error } = await db
    .from('email_campaigns')
    .insert({
      subject: input.subject.trim(),
      message: input.message,
      cta_url: campaignCtaUrl(input.ctaUrl),
      hide_cta: input.hideCta === true,
      sent_count: 0,
      failed_count: 0,
      skipped_count: 0,
      total_recipients: 0,
      last_subscriber_id: 0,
      status: 'sending',
      audience_ids: audience,
      admin_copy_sent: false,
      queue_complete: false,
      client_key: input.clientKey,
      sent_at: new Date().toISOString(),
      created_by: input.createdBy ?? null,
    })
    .select(CAMPAIGN_COLUMNS)
    .single();
  if (error || !data) throw new Error(error?.message || 'Failed to create campaign');
  return data as CampaignRow;
}

export async function tryLockEmailCampaign(db: Db, campaignId: number, token: string): Promise<boolean> {
  const stale = new Date(Date.now() - LOCK_STALE_MS).toISOString();
  const { data, error } = await db
    .from('email_campaigns')
    .update({ locked_at: new Date().toISOString(), lock_token: token, status: 'sending' })
    .eq('id', campaignId)
    .in('status', ['sending', 'paused'])
    .or(`locked_at.is.null,locked_at.lt.${stale}`)
    .select('id, lock_token');
  if (error) throw new Error(error.message);
  return Array.isArray(data) && data.some((row) => row.lock_token === token);
}

async function releaseLock(db: Db, campaignId: number, token: string) {
  await db.from('email_campaigns').update({ locked_at: null, lock_token: null }).eq('id', campaignId).eq('lock_token', token);
}

async function insertDeliveries(
  db: Db,
  campaignId: number,
  people: { id: number; email: string }[],
) {
  const pending = [];
  const invalid = [];
  for (const person of people) {
    const email = person.email.trim().toLowerCase();
    if (!email) continue;
    const row = {
      campaign_id: campaignId,
      subscriber_id: person.id,
      email,
      attempts: isPlausibleEmail(email) ? 0 : 3,
      status: isPlausibleEmail(email) ? 'pending' : 'failed',
      error: isPlausibleEmail(email) ? null : 'Invalid email address',
    };
    if (row.status === 'pending') pending.push(row);
    else invalid.push(row);
  }
  for (const group of [pending, invalid]) {
    for (let i = 0; i < group.length; i += 200) {
      const slice = group.slice(i, i + 200);
      if (slice.length === 0) continue;
      const { error } = await db.from('email_campaign_deliveries').upsert(slice, {
        onConflict: 'campaign_id,subscriber_id',
        ignoreDuplicates: true,
      });
      if (error) throw new Error(error.message);
    }
  }
  await suppressSubscribers(
    db,
    'email',
    invalid.map((row) => row.subscriber_id),
    'Invalid email address',
  );
}

async function refreshCounts(db: Db, campaignId: number, status: string): Promise<CampaignRow> {
  const statuses = ['sent', 'failed', 'skipped', 'pending', 'sending'] as const;
  const counts = await Promise.all(
    statuses.map(async (name) => {
      const { count, error } = await db
        .from('email_campaign_deliveries')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaignId)
        .eq('status', name);
      if (error) throw new Error(error.message);
      return count ?? 0;
    }),
  );
  const [sent, failed, skipped, pending, sending] = counts;
  const total = sent + failed + skipped + pending + sending;
  const nextStatus = status === 'paused' ? 'paused' : pending === 0 && status !== 'sending' ? status : status;
  const finalStatus = nextStatus;
  const { data, error } = await db
    .from('email_campaigns')
    .update({
      sent_count: sent,
      failed_count: failed,
      skipped_count: skipped,
      total_recipients: total,
      status: finalStatus,
      sent_at: new Date().toISOString(),
    })
    .eq('id', campaignId)
    .select(CAMPAIGN_COLUMNS)
    .single();
  if (error || !data) throw new Error(error?.message || 'Failed to update campaign counts');
  return data as CampaignRow;
}

async function queueMore(db: Db, campaign: CampaignRow, deadline: number, adminEmail?: string) {
  let cursor = campaign.last_subscriber_id ?? 0;
  const audience = asIdList(campaign.audience_ids);
  let finished = false;

  if (audience) {
    const remainingIds = audience.filter((id) => id > cursor);
    while (remainingIds.length > 0 && Date.now() < deadline) {
      const slice = remainingIds.splice(0, 200);
      const { data, error } = await db
        .from('newsletter_subscribers')
        .select('id, email')
        .in('id', slice)
        .eq('email_opt_in', true)
        .is('email_suppressed_at', null)
        .not('email', 'is', null);
      if (error) throw new Error(error.message);
      await insertDeliveries(db, campaign.id, (data ?? []) as { id: number; email: string }[]);
      cursor = slice[slice.length - 1];
      await db.from('email_campaigns').update({ last_subscriber_id: cursor }).eq('id', campaign.id);
    }
    finished = remainingIds.length === 0;
  } else {
    while (Date.now() < deadline) {
      const { data, error } = await db
        .from('newsletter_subscribers')
        .select('id, email')
        .eq('email_opt_in', true)
        .is('email_suppressed_at', null)
        .not('email', 'is', null)
        .gt('id', cursor)
        .order('id', { ascending: true })
        .limit(1000);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as { id: number; email: string }[];
      if (page.length === 0) {
        finished = true;
        break;
      }
      await insertDeliveries(db, campaign.id, page);
      cursor = page[page.length - 1].id;
      await db.from('email_campaigns').update({ last_subscriber_id: cursor }).eq('id', campaign.id);
      if (page.length < 1000) {
        finished = true;
        break;
      }
    }
  }

  if (!finished) return;

  if (!campaign.admin_copy_sent && adminEmail && isPlausibleEmail(adminEmail)) {
    const { count, error } = await db
      .from('email_campaign_deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id)
      .eq('email', adminEmail);
    if (error) throw new Error(error.message);
    const { count: anyCount, error: anyError } = await db
      .from('email_campaign_deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id);
    if (anyError) throw new Error(anyError.message);
    if ((anyCount ?? 0) > 0 && (count ?? 0) === 0) {
      await insertDeliveries(db, campaign.id, [{ id: 0, email: adminEmail }]);
    }
  }

  await db
    .from('email_campaigns')
    .update({ queue_complete: true, admin_copy_sent: true, last_subscriber_id: cursor })
    .eq('id', campaign.id);
}

function buildEmail(campaign: CampaignRow, delivery: DeliveryRow, name?: string | null): BuiltEmail | null {
  const links = marketingLinksFor({ id: Math.max(delivery.subscriber_id, 0), email: delivery.email });
  if (!links) return null;
  const subject = campaign.subject;
  const html = createEmailTemplate({
    recipientName: name?.trim() || undefined,
    content: campaign.message,
    preheader: subject,
    ctaUrl: campaign.cta_url || undefined,
    showCtaButton: campaign.hide_cta !== true,
    unsubscribeUrl: links.unsubscribePage,
    preferencesUrl: links.preferencesPage,
  });
  const plain = campaign.message.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    deliveryId: delivery.id,
    subscriberId: delivery.subscriber_id,
    payload: {
      from: campaignFrom(),
      to: delivery.email,
      replyTo: campaignReplyTo(),
      subject,
      html,
      text: `${plain}\n\nUnsubscribe: ${links.unsubscribePage}\nEmail preferences: ${links.preferencesPage}`,
      headers: listUnsubscribeHeaders(links.oneClick, campaignReplyTo()),
    },
  };
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelay(headers: Record<string, string> | null, attempt: number): number {
  const raw = headers?.['retry-after'];
  const seconds = raw ? Number(raw) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 15_000);
  return Math.min(1000 * 2 ** attempt, 8_000);
}

/**
 * A previous chunk may have handed a batch to Resend and then stopped before
 * recording it. Recent rows are put back to pending and retried with the same
 * idempotency key, so Resend will not send them twice. Older than that window,
 * they are failed instead of retried.
 */
async function recoverInFlightEmailDeliveries(db: Db, campaignId: number) {
  const cutoff = new Date(Date.now() - EMAIL_IDEMPOTENCY_WINDOW_MS).toISOString();
  const now = new Date().toISOString();
  const stale = await db
    .from('email_campaign_deliveries')
    .update({ status: 'failed', error: INTERRUPTED_EMAIL, updated_at: now })
    .eq('campaign_id', campaignId)
    .eq('status', 'sending')
    .or(`updated_at.is.null,updated_at.lt.${cutoff}`);
  if (stale.error) throw new Error(stale.error.message);
  const fresh = await db
    .from('email_campaign_deliveries')
    .update({ status: 'pending', updated_at: now })
    .eq('campaign_id', campaignId)
    .eq('status', 'sending')
    .gte('updated_at', cutoff);
  if (fresh.error) throw new Error(fresh.error.message);
}

async function claimPending(db: Db, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await db
    .from('email_campaign_deliveries')
    .update({ status: 'sending', updated_at: new Date().toISOString() })
    .in('id', ids)
    .eq('status', 'pending')
    .select('id');
  if (error) throw new Error(error.message);
  return new Set((data ?? []).map((row) => row.id as number));
}

async function markDeliveries(
  db: Db,
  ids: number[],
  patch: { status: string; attempts?: number; error?: string | null },
) {
  if (ids.length === 0) return;
  const { error } = await db
    .from('email_campaign_deliveries')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .in('id', ids);
  if (error) throw new Error(error.message);
}

async function sendBatch(resend: Resend, built: BuiltEmail[], campaignId: number) {
  const ids = built.map((item) => item.subscriberId);
  const key = emailBatchIdempotencyKey(campaignId, ids);
  const payloads = built.map((item) => item.payload);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const result = await resend.batch.send(payloads, { idempotencyKey: key });
    if (!result.error) {
      const body = result.data as { data?: { id: string }[] } | null;
      const accepted = body?.data;
      if (!Array.isArray(accepted) || accepted.length !== built.length) {
        throw new Error('Resend batch response did not match the recipient list');
      }
      return { ok: true as const };
    }
    const name = result.error.name;
    const status = result.error.statusCode ?? 0;
    if (name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded') {
      return { ok: false as const, quota: true as const, message: result.error.message };
    }
    if (name === 'invalid_idempotent_request') {
      return { ok: true as const };
    }
    if (status === 429 || name === 'rate_limit_exceeded' || name === 'concurrent_idempotent_requests' || status >= 500 || status === 0) {
      await sleep(retryDelay(result.headers, attempt));
      continue;
    }
    return { ok: false as const, quota: false as const, message: result.error.message, validation: status === 400 || status === 422 || name === 'validation_error' };
  }
  return { ok: false as const, quota: false as const, message: 'Resend rate limit persisted', validation: false };
}

async function sendOne(resend: Resend, item: BuiltEmail, campaignId: number) {
  const key = emailRecipientIdempotencyKey(campaignId, item.subscriberId);
  for (let attempt = 1; attempt <= 4; attempt++) {
    const result = await resend.emails.send(item.payload, { idempotencyKey: key });
    if (!result.error && result.data?.id) return { ok: true as const };
    const name = result.error?.name;
    const status = result.error?.statusCode ?? 0;
    if (name === 'daily_quota_exceeded' || name === 'monthly_quota_exceeded') {
      return { ok: false as const, quota: true as const, message: result.error?.message || 'Quota exceeded', retry: false };
    }
    if (name === 'invalid_idempotent_request') return { ok: true as const };
    if (status === 429 || name === 'rate_limit_exceeded' || name === 'concurrent_idempotent_requests' || status >= 500 || status === 0) {
      await sleep(retryDelay(result.headers, attempt));
      continue;
    }
    return { ok: false as const, quota: false as const, message: result.error?.message || 'Rejected', retry: false };
  }
  return { ok: false as const, quota: false as const, message: 'Rate limit persisted', retry: true };
}

async function sendPending(db: Db, resend: Resend, campaign: CampaignRow, deadline: number): Promise<'ok' | 'paused' | 'time'> {
  while (Date.now() < deadline) {
    const { data, error } = await db
      .from('email_campaign_deliveries')
      .select('id, subscriber_id, email, attempts')
      .eq('campaign_id', campaign.id)
      .eq('status', 'pending')
      .order('subscriber_id', { ascending: true })
      .limit(EMAIL_BATCH_SIZE);
    if (error) throw new Error(error.message);
    const pending = (data ?? []) as DeliveryRow[];
    if (pending.length === 0) return 'ok';

    const realIds = pending.map((row) => row.subscriber_id).filter((id) => id > 0);
    const names = new Map<number, { name: string | null; emailOptIn: boolean; suppressed: boolean }>();
    if (realIds.length > 0) {
      const { data: subs, error: subError } = await db
        .from('newsletter_subscribers')
        .select('id, name, email_opt_in, email_suppressed_at')
        .in('id', realIds);
      if (subError) throw new Error(subError.message);
      for (const sub of subs ?? []) {
        names.set(sub.id, {
          name: sub.name,
          emailOptIn: sub.email_opt_in !== false,
          suppressed: Boolean(sub.email_suppressed_at),
        });
      }
    }

    const skipped: number[] = [];
    const suppressed: number[] = [];
    const ready: DeliveryRow[] = [];
    for (const row of pending) {
      if (row.subscriber_id === 0) {
        ready.push(row);
        continue;
      }
      const current = names.get(row.subscriber_id);
      if (!current || !current.emailOptIn) skipped.push(row.id);
      else if (current.suppressed) suppressed.push(row.id);
      else ready.push(row);
    }
    await markDeliveries(db, skipped, { status: 'skipped', error: null });
    await markDeliveries(db, suppressed, {
      status: 'skipped',
      error: 'Skipped because this address is suppressed',
    });
    if (ready.length === 0) continue;

    const claimed = await claimPending(db, ready.map((row) => row.id));
    const sending = ready.filter((row) => claimed.has(row.id));
    if (sending.length === 0) continue;

    const built: BuiltEmail[] = [];
    for (const row of sending) {
      const name = row.subscriber_id === 0 ? 'JTAPS Admin' : names.get(row.subscriber_id)?.name;
      const email = buildEmail(campaign, row, name);
      if (!email) throw new Error('UNSUBSCRIBE_SIGNING_SECRET is not configured');
      built.push(email);
    }

    const batch = await sendBatch(resend, built, campaign.id);
    if (batch.ok) {
      await markDeliveries(db, built.map((item) => item.deliveryId), { status: 'sent', error: null });
      await sleep(200);
      continue;
    }
    if (batch.quota) return 'paused';
    if (!batch.validation) return 'time';

    for (const item of built) {
      if (Date.now() > deadline) return 'time';
      const single = await sendOne(resend, item, campaign.id);
      if (single.ok) {
        await markDeliveries(db, [item.deliveryId], { status: 'sent', error: null });
      } else if (single.quota) {
        return 'paused';
      } else if (single.retry) {
        return 'time';
      } else {
        const attempts = (sending.find((row) => row.id === item.deliveryId)?.attempts ?? 0) + 1;
        const permanent = isPermanentEmailFailure(single.message);
        const giveUp = permanent || attempts >= 3;
        await markDeliveries(db, [item.deliveryId], {
          status: giveUp ? 'failed' : 'pending',
          attempts,
          error: single.message,
        });
        if (permanent) await suppressSubscribers(db, 'email', [item.subscriberId], single.message);
      }
      await sleep(120);
    }
  }
  return 'time';
}

export async function runEmailChunk(options: {
  db: Db;
  campaignId: number;
  lockToken: string;
  adminEmail?: string;
  continueUrl: string;
}): Promise<void> {
  const { db, campaignId, lockToken } = options;
  let chain = false;
  try {
    if (!unsubscribeSigningConfigured()) {
      throw new Error('UNSUBSCRIBE_SIGNING_SECRET is not configured');
    }
    const resendKey = envValue('RESEND_API_KEY');
    if (!resendKey) throw new Error('RESEND_API_KEY is not configured');
    const resend = new Resend(resendKey);
    const deadline = Date.now() + SEND_BUDGET_MS;
    let campaign = await loadEmailCampaign(db, campaignId);
    if (!campaign || campaign.status === 'completed') return;
    await recoverInFlightEmailDeliveries(db, campaignId);

    if (!campaign.queue_complete) {
      await queueMore(db, campaign, deadline, options.adminEmail?.trim().toLowerCase());
      campaign = await loadEmailCampaign(db, campaignId);
      if (!campaign) return;
    }

    let outcome: 'ok' | 'paused' | 'time' = 'ok';
    if (campaign.queue_complete && Date.now() < deadline) {
      outcome = await sendPending(db, resend, campaign, deadline);
    }

    const status = outcome === 'paused' ? 'paused' : 'sending';
    const updated = await refreshCounts(db, campaignId, status);
    const pendingLeft = remainingCount(
      updated.total_recipients ?? 0,
      updated.sent_count ?? 0,
      updated.failed_count ?? 0,
      updated.skipped_count ?? 0,
    );
    const done = Boolean(updated.queue_complete) && pendingLeft === 0 && outcome !== 'paused';
    if (done) {
      await db.from('email_campaigns').update({ status: 'completed' }).eq('id', campaignId);
    } else if (outcome === 'paused') {
      await db.from('email_campaigns').update({ status: 'paused' }).eq('id', campaignId);
    }
    chain = !done && outcome !== 'paused';
  } finally {
    await releaseLock(db, campaignId, lockToken);
  }

  if (!chain) return;
  const signature = signChannelMessage(campaignResumeMessage('email', campaignId));
  if (!signature) return;
  try {
    await fetch(options.continueUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-campaign-resume': signature,
      },
      body: JSON.stringify({ action: 'continue', campaignId, channel: 'email' }),
    });
  } catch (err) {
    console.error('Failed to continue email campaign', campaignId, err);
  }
}
