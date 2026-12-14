import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { deferBackground } from './background';
import { LOCK_STALE_MS, SEND_BUDGET_MS, campaignResumeMessage, lockIsFresh, remainingCount } from './campaignSend';
import { withStopFooter } from './smsKeywords';
import { sendSMS } from './twilio';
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
      if (people.length) {
        const { error } = await db.from('sms_campaign_deliveries').upsert(
          people.filter((person) => person.phone?.trim()).map((person) => ({
            campaign_id: campaign.id,
            subscriber_id: person.id,
            phone: person.phone.trim(),
            status: 'pending',
            attempts: 0,
          })),
          { onConflict: 'campaign_id,subscriber_id', ignoreDuplicates: true },
        );
        if (error) throw new Error(error.message);
      }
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
      const { error } = await db.from('sms_campaign_deliveries').upsert(
        page.filter((person) => person.phone?.trim()).map((person) => ({
          campaign_id: campaign.id,
          subscriber_id: person.id,
          phone: person.phone.trim(),
          status: 'pending',
          attempts: 0,
        })),
        { onConflict: 'campaign_id,subscriber_id', ignoreDuplicates: true },
      );
      if (error) throw new Error(error.message);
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

async function refresh(db: Db, id: number, status: string) {
  const names = ['sent', 'failed', 'skipped', 'pending'] as const;
  const counts = await Promise.all(names.map(async (name) => {
    const { count, error } = await db
      .from('sms_campaign_deliveries')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', id)
      .eq('status', name);
    if (error) throw new Error(error.message);
    return count ?? 0;
  }));
  const [sent, failed, skipped, pending] = counts;
  await db.from('sms_campaigns').update({
    sent_count: sent,
    failed_count: failed,
    skipped_count: skipped,
    total_recipients: sent + failed + skipped + pending,
    status,
    sent_at: new Date().toISOString(),
  }).eq('id', id);
  return pending;
}

async function runChunk(db: Db, campaignId: number, lockToken: string, continueUrl: string) {
  let chain = false;
  try {
    const deadline = Date.now() + SEND_BUDGET_MS;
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
    if (!campaign || campaign.status === 'completed') return;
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
        .select('id, sms_opt_in')
        .in('id', ids);
      if (subError) throw new Error(subError.message);
      const opted = new Map((subs ?? []).map((row) => [row.id, row.sms_opt_in === true]));
      for (const row of pending) {
        if (Date.now() > deadline) break;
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
          const attempts = (row.attempts ?? 0) + 1;
          await db.from('sms_campaign_deliveries').update({
            status: attempts >= 3 ? 'failed' : 'pending',
            error: err instanceof Error ? err.message : 'SMS failed',
            updated_at: new Date().toISOString(),
          }).eq('id', row.id);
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
