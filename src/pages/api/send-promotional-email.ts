import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { Resend } from 'resend';
import { requireFullAdmin } from '../../lib/adminAuth';
import { deferBackground } from '../../lib/background';
import { campaignResumeMessage } from '../../lib/campaignSend';
import { campaignCtaUrl, createEmailTemplate } from '../../lib/emailTemplates';
import {
  createEmailCampaign,
  loadEmailCampaign,
  readEmailProgress,
  runEmailChunk,
  tryLockEmailCampaign,
  type EmailProgress,
} from '../../lib/emailCampaignRun';
import { listUnsubscribeHeaders, marketingLinksFor } from '../../lib/marketingLinks';
import { getSupabaseAdmin } from '../../lib/supabase';
import { unsubscribeSigningConfigured, verifyChannelMessage } from '../../lib/unsubscribeToken';

export const prerender = false;
export const maxDuration = 60;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function continuationUrl(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || request.headers.get('host');
  if (proto && host) return `${proto}://${host}${url.pathname}`;
  return `${url.origin}${url.pathname}`;
}

function isTestSubject(subject: string) {
  return subject.trim().toUpperCase().startsWith('[TEST]');
}

async function sendTest(options: {
  to: string;
  subject: string;
  message: string;
  ctaUrl?: string | null;
  hideCta?: boolean;
}) {
  if (!unsubscribeSigningConfigured()) {
    return json({ error: 'UNSUBSCRIBE_SIGNING_SECRET is not configured' }, 500);
  }
  const apiKey = process.env.RESEND_API_KEY || import.meta.env.RESEND_API_KEY;
  if (!apiKey) return json({ error: 'RESEND_API_KEY is not configured' }, 500);
  const resend = new Resend(apiKey);
  const db = getSupabaseAdmin();
  let subscriberId = 0;
  if (db) {
    const { data } = await db
      .from('newsletter_subscribers')
      .select('id')
      .eq('email', options.to.trim().toLowerCase())
      .maybeSingle();
    if (data?.id) subscriberId = data.id;
  }
  const links = marketingLinksFor({ id: subscriberId, email: options.to.trim().toLowerCase() });
  if (!links) return json({ error: 'Could not sign an unsubscribe link' }, 500);
  const replyTo = process.env.CAMPAIGN_REPLY_TO_EMAIL || import.meta.env.CAMPAIGN_REPLY_TO_EMAIL || 'info@jtapsbarandgrill.com';
  const from = process.env.CAMPAIGN_FROM_EMAIL || import.meta.env.CAMPAIGN_FROM_EMAIL || 'JTAPS Bar & Grill <info@jtapsbarandgrill.com>';
  const html = createEmailTemplate({
    content: options.message,
    preheader: options.subject,
    ctaUrl: campaignCtaUrl(options.ctaUrl),
    showCtaButton: options.hideCta !== true,
    unsubscribeUrl: links.unsubscribePage,
    preferencesUrl: links.preferencesPage,
  });
  const result = await resend.emails.send({
    from,
    to: options.to.trim(),
    replyTo,
    subject: options.subject,
    html,
    text: options.message.replace(/<[^>]+>/g, ' '),
    headers: listUnsubscribeHeaders(links.oneClick, replyTo),
  });
  if (result.error || !result.data?.id) {
    return json({ error: result.error?.message || 'Resend did not accept the test email' }, 502);
  }
  return json({ success: true, sent: 1, failed: 0, done: true, test: true });
}

function schedule(db: NonNullable<ReturnType<typeof getSupabaseAdmin>>, campaignId: number, request: Request, adminEmail?: string) {
  const token = randomUUID();
  return tryLockEmailCampaign(db, campaignId, token).then(async (acquired) => {
    const row = await loadEmailCampaign(db, campaignId);
    if (!row) return json({ error: 'Campaign not found' }, 404);
    const progress = readEmailProgress(row);
    if (!acquired) return json({ ...progress, locked: true });
    const task = runEmailChunk({
      db,
      campaignId,
      lockToken: token,
      adminEmail,
      continueUrl: continuationUrl(request),
    }).catch((err) => {
      console.error('Email chunk failed', campaignId, err);
    });
    deferBackground(task);
    return json({ ...progress, locked: true, status: progress.status === 'paused' ? 'sending' : progress.status });
  });
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = (await request.json()) as {
      action?: string;
      campaignId?: number;
      clientKey?: string;
      subject?: string;
      message?: string;
      ctaUrl?: string;
      hideCta?: boolean;
      sendAll?: boolean;
      subscriberIds?: number[];
      testEmail?: string;
      channel?: string;
    };

    const campaignId = Number(body.campaignId);
    const resumeOk =
      Number.isInteger(campaignId) &&
      campaignId > 0 &&
      (body.action === 'continue' || body.action === 'status') &&
      verifyChannelMessage(
        campaignResumeMessage('email', campaignId),
        request.headers.get('x-campaign-resume'),
      );

    let adminEmail = '';
    let adminId = '';
    if (!resumeOk) {
      const admin = await requireFullAdmin(request);
      if ('error' in admin) return json({ error: admin.error }, admin.status);
      adminEmail = admin.user.email?.trim().toLowerCase() || '';
      adminId = admin.user.id;
    }

    const db = getSupabaseAdmin();
    if (!db) return json({ error: 'Supabase not configured' }, 500);

    const subject = body.subject?.trim() || '';
    const testing = body.action === 'test' || isTestSubject(subject);
    if (testing) {
      if (!adminId) return json({ error: 'Full admin access is required' }, 403);
      const to = (body.testEmail || '').trim();
      if (!to || !subject || !body.message?.trim()) {
        return json({ error: 'Subject, message, and test email are required' }, 400);
      }
      return sendTest({ to, subject, message: body.message, ctaUrl: body.ctaUrl, hideCta: body.hideCta === true });
    }

    if (body.action === 'status') {
      if (!Number.isInteger(campaignId) || campaignId <= 0) return json({ error: 'Campaign id is required' }, 400);
      const row = await loadEmailCampaign(db, campaignId);
      if (!row) return json({ error: 'Campaign not found' }, 404);
      return json(readEmailProgress(row) satisfies EmailProgress);
    }

    if (body.action === 'continue') {
      if (!Number.isInteger(campaignId) || campaignId <= 0) return json({ error: 'Campaign id is required' }, 400);
      const row = await loadEmailCampaign(db, campaignId);
      if (!row) return json({ error: 'Campaign not found' }, 404);
      if (row.status === 'completed') return json(readEmailProgress(row));
      return schedule(db, campaignId, request, adminEmail);
    }

    if (!subject || !body.message?.trim()) {
      return json({ error: 'Subject and message are required' }, 400);
    }
    const clientKey = (body.clientKey || '').trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(clientKey)) {
      return json({ error: 'A client key is required to make this send resumable' }, 400);
    }
    const sendAll = body.sendAll === true;
    const subscriberIds = Array.isArray(body.subscriberIds) ? body.subscriberIds.map(Number).filter((id) => id > 0) : [];
    if (!sendAll && subscriberIds.length === 0) {
      return json({ error: 'Choose at least one subscriber' }, 400);
    }

    const campaign = await createEmailCampaign(db, {
      clientKey,
      subject,
      message: body.message,
      ctaUrl: body.ctaUrl,
      hideCta: body.hideCta === true,
      sendAll,
      subscriberIds,
      createdBy: adminId || undefined,
    });
    if (campaign.status === 'completed') return json(readEmailProgress(campaign));
    return schedule(db, campaign.id, request, adminEmail);
  } catch (err) {
    console.error('Email campaign error:', err);
    return json({ error: err instanceof Error ? err.message : 'Failed to send emails' }, 500);
  }
};
