import type { APIRoute } from 'astro';
import { requireFullAdmin } from '../../lib/adminAuth';
import { campaignResumeMessage } from '../../lib/campaignSend';
import { withStopFooter } from '../../lib/smsKeywords';
import { normalizePhoneToE164 } from '../../lib/phone';
import { sendSMS } from '../../lib/twilio';
import { getSupabaseAdmin } from '../../lib/supabase';
import { verifyChannelMessage } from '../../lib/unsubscribeToken';
import { createSmsCampaign, readSmsProgress, scheduleSmsCampaign } from '../../lib/smsCampaignRun';

export const prerender = false;
export const maxDuration = 60;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json() as {
      action?: string;
      campaignId?: number;
      clientKey?: string;
      message?: string;
      sendAll?: boolean;
      subscriberIds?: number[];
      testPhone?: string;
      isTest?: boolean;
    };
    const campaignId = Number(body.campaignId);
    const resumeOk = Number.isInteger(campaignId) && campaignId > 0
      && (body.action === 'continue' || body.action === 'status')
      && verifyChannelMessage(campaignResumeMessage('sms', campaignId), request.headers.get('x-campaign-resume'));

    let adminId = '';
    if (!resumeOk) {
      const admin = await requireFullAdmin(request);
      if ('error' in admin) return json({ error: admin.error }, admin.status);
      adminId = admin.user.id;
    }

    const db = getSupabaseAdmin();
    if (!db) return json({ error: 'Supabase not configured' }, 500);

    if (body.action === 'test' || body.isTest === true) {
      if (!adminId) return json({ error: 'Full admin access is required' }, 403);
      const phone = normalizePhoneToE164(body.testPhone || '');
      if (!phone || !body.message?.trim()) return json({ error: 'A valid phone number and message are required' }, 400);
      await sendSMS(phone, withStopFooter(body.message));
      return json({ sent: 1, failed: 0, done: true, test: true });
    }

    if (body.action === 'status' || body.action === 'continue') {
      if (!Number.isInteger(campaignId) || campaignId <= 0) return json({ error: 'Campaign id is required' }, 400);
      if (body.action === 'status') {
        const progress = await readSmsProgress(db, campaignId);
        if (!progress) return json({ error: 'Campaign not found' }, 404);
        return json(progress);
      }
      const progress = await scheduleSmsCampaign(db, campaignId, request);
      if (!progress) return json({ error: 'Campaign not found' }, 404);
      return json(progress);
    }

    const message = body.message?.trim() || '';
    if (!message) return json({ error: 'Message is required' }, 400);
    const clientKey = (body.clientKey || '').trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(clientKey)) {
      return json({ error: 'A client key is required to make this send resumable' }, 400);
    }
    const sendAll = body.sendAll === true;
    const subscriberIds = Array.isArray(body.subscriberIds) ? body.subscriberIds.map(Number).filter((id) => id > 0) : [];
    if (!sendAll && subscriberIds.length === 0) return json({ error: 'Choose at least one subscriber' }, 400);

    const campaign = await createSmsCampaign(db, {
      clientKey,
      message,
      sendAll,
      subscriberIds,
      createdBy: adminId || undefined,
    });
    if (campaign.status === 'completed') {
      const progress = await readSmsProgress(db, campaign.id);
      return json(progress);
    }
    const progress = await scheduleSmsCampaign(db, campaign.id, request);
    return json(progress);
  } catch (err) {
    console.error('SMS campaign error:', err);
    return json({ error: err instanceof Error ? err.message : 'Failed to send texts' }, 500);
  }
};
