import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { deferBackground } from './background';
import { LOCK_STALE_MS, SEND_BUDGET_MS, campaignResumeMessage, lockIsFresh, remainingCount } from './campaignSend';
import { normalizePhoneToE164 } from './phone';
import { isPermanentTwilioCode, twilioCodeFromMessage } from './sendFailures';
import { withStopFooter } from './smsKeywords';
import { suppressSubscribers } from './suppression';
import { TwilioSendError, sendSMS } from './twilio';
import { signChannelMessage } from './unsubscribeToken';

type Db = SupabaseClient;

const COLUMNS =
  'id, message, sent_count, failed_count, skipped_count, total_recipients, last_subscriber_id, status, audience_ids, queue_complete, locked_at, client_key';

interface SmsCampaign {
  id: number;
  message: string;
  sent_count: number | null;
  failed_count: number | null;
  skipped_count: number | null;
  total_recipients: number | null;
  last_subscriber_id: number | null;
  status: string | null;
  audience_ids: unknown;
  queue_complete: boolean | null;
  locked_at: string | null;
}

export interface SmsProgress {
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

function asIds(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  return value.map(Number).filter((id) => Number.isInteger(id) && id > 0).sort((a, b) => a - b);
}

function toProgress(row: SmsCampaign): SmsProgress {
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

async function load(db: Db, id: number): Promise<SmsCampaign | null> {
  const { data, error } = await db.from('sms_campaigns').select(COLUMNS).eq('id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as SmsCampaign | null) ?? null;
}

export async function readSmsProgress(db: Db, id: number): Promise<SmsProgress | null> {
  const row = await load(db, id);
  return row ? toProgress(row) : null;
}

export async function createSmsCampaign(
  db: Db,
  input: { clientKey: string; message: string; sendAll: boolean; subscriberIds?: number[]; createdBy?: string },
): Promise<SmsCampaign> {
  const { data: existing, error: findError } = await db
    .from('sms_campaigns')
    .select(COLUMNS)
    .eq('client_key', input.clientKey)
    .maybeSingle();
  if (findError) throw new Error(findError.message);
  if (existing) return existing as SmsCampaign;

  const audience = input.sendAll ? null : [...new Set(input.subscriberIds ?? [])].filter((id) => id > 0);
  const { data, error } = await db
    .from('sms_campaigns')
    .insert({
      message: withStopFooter(input.message),
      sent_count: 0,
      failed_count: 0,
      skipped_count: 0,
      total_recipients: 0,
      last_subscriber_id: 0,
      status: 'sending',
      audience_ids: audience,
      queue_complete: false,
      client_key: input.clientKey,
      sent_at: new Date().toISOString(),
      created_by: input.createdBy ?? null,
    })
    .select(COLUMNS)
    .single();
  if (error || !data) throw new Error(error?.message || 'Failed to create SMS campaign');
  return data as SmsCampaign;
}

async function tryLock(db: Db, id: number, token: string): Promise<boolean> {
  const stale = new Date(Date.now() - LOCK_STALE_MS).toISOString();
  const { data, error } = await db
    .from('sms_campaigns')
    .update({ locked_at: new Date().toISOString(), lock_token: token, status: 'sending' })
    .eq('id', id)
    .in('status', ['sending', 'paused'])
    .or(`locked_at.is.null,locked_at.lt.${stale}`)
    .select('id, lock_token');
  if (error) throw new Error(error.message);
  return Array.isArray(data) && data.some((row) => row.lock_token === token);
}

async function queueMore(db: Db, campaign: SmsCampaign, deadline: number) {
  let cursor = campaign.last_subscriber_id ?? 0;
  const audience = asIds(campaign.audience_ids);
  let finished = false;
  const pull = async (ids?: number[]) => {
    let query = db
      .from('newsletter_subscribers')
      .select('id, phone')
      .eq('sms_opt_in', true)
      .is('sms_suppressed_at', null)
      .not('phone', 'is', null);
    if (ids) query = query.in('id', ids);
    else query = query.gt('id', cursor).order('id', { ascending: true }).limit(1000);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return (data ?? []) as { id: number; phone: string }[];
  };

  if (audience) {
    const rest = audience.filter((id) => id > cursor);
    while (rest.length && Date.now() < deadline) {
      const slice = rest.splice(0, 200);
      const people = await pull(slice);
      if (people.length) await saveSmsDeliveries(db, campaign.id, people);
      cursor = slice[slice.length - 1];
      await db.from('sms_campaigns').update({ last_subscriber_id: cursor }).eq('id', campaign.id);
    }
    finished = rest.length === 0;
  } else {
    while (Date.now() < deadline) {
      const page = await pull();
      if (page.length === 0) {
        finished = true;
        break;
      }
      await saveSmsDeliveries(db, campaign.id, page);
      cursor = page[page.length - 1].id;
      await db.from('sms_campaigns').update({ last_subscriber_id: cursor }).eq('id', campaign.id);
      if (page.length < 1000) {
        finished = true;
        break;
      }
    }
  }
  if (finished) {
    await db.from('sms_campaigns').update({ queue_complete: true, last_subscriber_id: cursor }).eq('id', campaign.id);
  }
}

function smsDeliveryRows(campaignId: number, people: { id: number; phone: string }[]) {
  return people
    .filter((person) => person.phone?.trim())
    .map((person) => {
      const phone = person.phone.trim();
      const valid = normalizePhoneToE164(phone) !== null;
      return {
        campaign_id: campaignId,
        subscriber_id: person.id,
        phone,
        status: valid ? 'pending' : 'failed',
        attempts: valid ? 0 : 1,
        error: valid ? null : 'Invalid phone number',
      };
    });
}

async function saveSmsDeliveries(db: Db, campaignId: number, people: { id: number; phone: string }[]) {
  const rows = smsDeliveryRows(campaignId, people);
  if (rows.length === 0) return;
  const { error } = await db.from('sms_campaign_deliveries').upsert(rows, {
    onConflict: 'campaign_id,subscriber_id',
    ignoreDuplicates: true,
  });
  if (error) throw new Error(error.message);
  await suppressSubscribers(
    db,
    'sms',
    rows.filter((row) => row.status === 'failed').map((row) => row.subscriber_id),
    'Invalid phone number',
  );
}

async function refresh(db: Db, id: number, status: string) {
  const names = ['sent', 'failed', 'skipped', 'pending', 'sending'] as const;
  const counts = await Promise.all(names.map(async (name) => {
    const { count, error } = await db
      .from('sms_campaign_deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', id)
      .eq('status', name);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }));
  const [sent, failed, skipped, pending, sending] = counts;
  await db.from('sms_campaigns').update({
    sent_count: sent,
    failed_count: failed,
    skipped_count: skipped,
    total_recipients: sent + failed + skipped + pending + sending,
    status,
    sent_at: new Date().toISOString(),
  }).eq('id', id);
  return pending + sending;
}

async function runChunk(db: Db, campaignId: number, lockToken: string, continueUrl: string) {
  let chain = false;
  try {
    const deadline = Date.now() + SEND_BUDGET_MS;
    // Twilio has no idempotency key. A row left in "sending" may already have
    // been accepted, so a resume records it as failed and does not send again.
    await db
      .from('sms_campaign_deliveries')
      .update({
        status: 'failed',
        error: 'Interrupted after the text was handed to Twilio, so it was not retried.',
        updated_at: new Date().toISOString(),
      })
      .eq('campaign_id', campaignId)
      .eq('status', 'sending');
    let campaign = await load(db, campaignId);
    if (!campaign) return;
    if (campaign.status === 'completed') {
      await refresh(db, campaignId, 'completed');
      return;
    }
    if (!campaign.queue_complete) {
      await queueMore(db, campaign, deadline);
      campaign = await load(db, campaignId);
      if (!campaign) return;
    }
    while (campaign.queue_complete && Date.now() < deadline) {
      const { data, error } = await db
        .from('sms_campaign_deliveries')
        .select('id, subscriber_id, phone, attempts')
        .eq('campaign_id', campaignId)
        .eq('status', 'pending')
        .order('subscriber_id', { ascending: true })
        .limit(40);
      if (error) throw new Error(error.message);
      const pending = data ?? [];
      if (pending.length === 0) break;
      const ids = pending.map((row) => row.subscriber_id);
      const { data: subs, error: subError } = await db
        .from('newsletter_subscribers')
        .select('id, sms_opt_in, sms_suppressed_at')
        .in('id', ids);
      if (subError) throw new Error(subError.message);
      const opted = new Map((subs ?? []).map((row) => [row.id, row.sms_opt_in === true]));
      const suppressed = new Map((subs ?? []).map((row) => [row.id, Boolean(row.sms_suppressed_at)]));
      for (const row of pending) {
        if (Date.now() > deadline) break;
        if (suppressed.get(row.subscriber_id)) {
          await db.from('sms_campaign_deliveries').update({
            status: 'skipped',
            error: 'Skipped because this number is suppressed',
            updated_at: new Date().toISOString(),
          }).eq('id', row.id);
          continue;
        }
        if (!opted.get(row.subscriber_id)) {
          await db.from('sms_campaign_deliveries').update({ status: 'skipped', updated_at: new Date().toISOString() }).eq('id', row.id);
          continue;
        }
        const claimed = await db
          .from('sms_campaign_deliveries')
          .update({ status: 'sending', attempts: (row.attempts ?? 0) + 1, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .eq('status', 'pending')
          .select('id');
        if (claimed.error) throw new Error(claimed.error.message);
        if (!claimed.data?.length) continue;
        try {
          await sendSMS(row.phone, campaign.message);
          await db.from('sms_campaign_deliveries').update({ status: 'sent', error: null, updated_at: new Date().toISOString() }).eq('id', row.id);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'SMS failed';
          const code = err instanceof TwilioSendError ? err.code : twilioCodeFromMessage(message);
          const permanent = isPermanentTwilioCode(code);
          // No error code means the request may have reached Twilio. Do not retry it.
          const unknownOutcome = !(err instanceof TwilioSendError) || err.code === null;
          const attempts = (row.attempts ?? 0) + 1;
          const retry = !permanent && !unknownOutcome && attempts < 3;
          await db.from('sms_campaign_deliveries').update({
            status: retry ? 'pending' : 'failed',
            error: unknownOutcome && !permanent
              ? `${message} (not retried, because it is unclear whether Twilio accepted it)`
              : message,
            updated_at: new Date().toISOString(),
          }).eq('id', row.id);
          if (permanent) await suppressSubscribers(db, 'sms', [row.subscriber_id], message);
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
    const pendingLeft = await refresh(db, campaignId, 'sending');
    const current = await load(db, campaignId);
    const done = Boolean(current?.queue_complete) && pendingLeft === 0;
    if (done) await db.from('sms_campaigns').update({ status: 'completed' }).eq('id', campaignId);
    chain = !done;
  } finally {
    await db.from('sms_campaigns').update({ locked_at: null, lock_token: null }).eq('id', campaignId).eq('lock_token', lockToken);
  }
  if (!chain) return;
  const signature = signChannelMessage(campaignResumeMessage('sms', campaignId));
  if (!signature) return;
  try {
    await fetch(continueUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-campaign-resume': signature },
      body: JSON.stringify({ action: 'continue', campaignId, channel: 'sms' }),
    });
  } catch (err) {
    console.error('Failed to continue SMS campaign', campaignId, err);
  }
}

export async function scheduleSmsCampaign(db: Db, campaignId: number, request: Request) {
  const token = randomUUID();
  const acquired = await tryLock(db, campaignId, token);
  const progress = await readSmsProgress(db, campaignId);
  if (!progress) return null;
  if (!acquired) return { ...progress, locked: true };
  const url = new URL(request.url);
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host');
  const continueUrl = proto && host ? `${proto}://${host}${url.pathname}` : `${url.origin}${url.pathname}`;
  deferBackground(runChunk(db, campaignId, token, continueUrl).catch((err) => {
    console.error('SMS chunk failed', campaignId, err);
  }));
  return { ...progress, locked: true, status: 'sending' };
}
