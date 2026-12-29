import assert from 'node:assert/strict';
import { normalizePhoneToE164, phoneLookupVariants } from '../src/lib/phone.ts';
import { classifySmsKeyword, withStopFooter } from '../src/lib/smsKeywords.ts';
import { posNewsletterPayload } from '../src/lib/posSubscriber.ts';
import { expectedTwilioSignature, twilioSignatureMatches } from '../src/lib/twilioSignature.ts';
import { signMarketingToken, verifyMarketingToken } from '../src/lib/unsubscribeToken.ts';
import { createHmac } from 'node:crypto';
import { emailBatchIdempotencyKey, emailRecipientIdempotencyKey, remainingCount } from '../src/lib/campaignSend.ts';
import { campaignCtaUrl } from '../src/lib/emailTemplates.ts';
import { isPermanentEmailFailure, isPermanentTwilioCode } from '../src/lib/sendFailures.ts';
import { suppressionFromResendEvent, verifyResendWebhook } from '../src/lib/resendWebhook.ts';
import { contactHoursLines, footerHoursLines, headerHoursLine, shortHoursLine } from '../src/data/hours.ts';
import {
  parseSubscriberRemoveCsv,
  splitCsvLine,
} from '../src/lib/subscriberRemoveCsv.ts';
import { isEmailMarketingBlocked } from '../src/lib/marketingSuppression.ts';

process.env.UNSUBSCRIBE_SIGNING_SECRET = 'test-secret-test-secret-test-secret';

assert.equal(normalizePhoneToE164('(513) 574-9777'), '+15135749777');
assert.equal(normalizePhoneToE164('15135749777'), '+15135749777');
assert.equal(normalizePhoneToE164('+15135749777'), '+15135749777');
assert.equal(normalizePhoneToE164('123'), null);
assert.equal(normalizePhoneToE164(''), null);
assert.ok(phoneLookupVariants('+15135749777').includes('+15135749777'));

assert.equal(classifySmsKeyword(' stop please '), 'stop');
assert.equal(classifySmsKeyword('UNSUBSCRIBE'), 'stop');
assert.equal(classifySmsKeyword('START'), 'start');
assert.equal(classifySmsKeyword('hello'), null);
assert.equal(withStopFooter('Wings tonight'), 'Wings tonight\nReply STOP to opt out');
assert.equal(withStopFooter('Wings tonight\nReply STOP to opt out'), 'Wings tonight\nReply STOP to opt out');

const update = posNewsletterPayload(true, { name: 'A', sms_opt_in: true, email_opt_in: true, phone: '+15135550100' });
assert.equal(update.sms_opt_in, undefined);
assert.equal(update.email_opt_in, undefined);
assert.equal(update.phone, '+15135550100');
const insert = posNewsletterPayload(false, { name: 'B', sms_opt_in: true, email: 'a@b.com' });
assert.equal(insert.sms_opt_in, false);
assert.equal(insert.email_opt_in, false);

const params = { Body: 'STOP', From: '+15551212', To: '+15550000' };
const url = 'https://jtapsbarandgrill.com/api/twilio/inbound';
const sig = expectedTwilioSignature('token', url, params);
assert.equal(twilioSignatureMatches('token', sig, url, params), true);
assert.equal(twilioSignatureMatches('token', sig, url + '?x=1', params), false);
assert.equal(twilioSignatureMatches('nope', sig, url, params), false);

const token = signMarketingToken({ id: 12, email: 'Guest@Example.com' });
assert.ok(token);
assert.deepEqual(verifyMarketingToken(token), { id: 12, email: 'guest@example.com' });
assert.equal(verifyMarketingToken(`${token}x`), null);

assert.equal(emailBatchIdempotencyKey(4, [1, 2, 3]), emailBatchIdempotencyKey(4, [1, 2, 3]));
assert.notEqual(emailBatchIdempotencyKey(4, [1, 2, 3]), emailBatchIdempotencyKey(4, [1, 2, 4]));
assert.equal(emailRecipientIdempotencyKey(4, 9), 'jtaps-e-4-9');
assert.equal(remainingCount(4885, 429, 0, 0), 4456);

assert.equal(campaignCtaUrl(''), 'https://jtapsbarandgrill.com');
assert.equal(campaignCtaUrl('javascript:alert(1)'), 'https://jtapsbarandgrill.com');
assert.equal(campaignCtaUrl('https://jtapsbarandgrill.com/wing-week'), 'https://jtapsbarandgrill.com/wing-week');

const html = (await import('../src/lib/emailTemplates.ts')).createEmailTemplate({
  content: '<p>Hi</p>',
  ctaUrl: 'https://jtapsbarandgrill.com/specials',
});
assert.match(html, /\(513\) 574-9777/);
assert.doesNotMatch(html, /644-2337/);
assert.match(html, /https:\/\/jtapsbarandgrill.com\/specials/);
assert.match(html, /Visit Our Website/);

const withoutButton = (await import('../src/lib/emailTemplates.ts')).createEmailTemplate({
  content: '<p>Hi</p>',
  showCtaButton: false,
});
assert.doesNotMatch(withoutButton, /Visit Our Website/);
assert.match(withoutButton, /6441 Glenway Avenue/);
assert.match(withoutButton, /Find Us/);

assert.equal(isPermanentEmailFailure('Invalid email address'), true);
assert.equal(isPermanentEmailFailure('Email address is suppressed'), true);
assert.equal(isPermanentEmailFailure('The recipient mailbox bounced'), true);
assert.equal(isPermanentEmailFailure('Rate limit exceeded'), false);
assert.equal(isPermanentTwilioCode(21211), true);
assert.equal(isPermanentTwilioCode(21614), true);
assert.equal(isPermanentTwilioCode(21610), true);
assert.equal(isPermanentTwilioCode(20429), false);
assert.equal(isPermanentTwilioCode(null), false);

const rawKey = Buffer.from('jtaps-webhook-test-key!!');
const webhookSecret = `whsec_${rawKey.toString('base64')}`;
const webhookBody = JSON.stringify({
  type: 'email.bounced',
  data: { to: ['Guest@Example.com'], bounce: { type: 'Permanent', message: 'User unknown' } },
});
const webhookId = 'msg_test';
const webhookTimestamp = String(Math.floor(Date.now() / 1000));
const webhookSig = createHmac('sha256', rawKey)
  .update(`${webhookId}.${webhookTimestamp}.${webhookBody}`)
  .digest('base64');
assert.equal(
  verifyResendWebhook(webhookBody, { id: webhookId, timestamp: webhookTimestamp, signature: `v1,${webhookSig}` }, webhookSecret),
  true,
);
assert.equal(
  verifyResendWebhook(webhookBody, { id: webhookId, timestamp: webhookTimestamp, signature: `v1,${webhookSig}` }, 'whsec_aaaa'),
  false,
);
assert.equal(
  verifyResendWebhook(webhookBody, { id: webhookId, timestamp: '100', signature: `v1,${webhookSig}` }, webhookSecret),
  false,
);
assert.deepEqual(suppressionFromResendEvent(JSON.parse(webhookBody)), {
  emails: ['guest@example.com'],
  reason: 'Resend bounce (Permanent): User unknown',
});
assert.equal(
  suppressionFromResendEvent({ type: 'email.bounced', data: { to: ['a@b.com'], bounce: { type: 'Transient' } } }),
  null,
);
assert.deepEqual(suppressionFromResendEvent({ type: 'email.complained', data: { to: ['A@B.com'] } }), {
  emails: ['a@b.com'],
  reason: 'Resend complaint',
});
assert.equal(suppressionFromResendEvent({ type: 'email.delivered', data: { to: ['a@b.com'] } }), null);

assert.equal(headerHoursLine(), 'Mon-Thu 11am-12am · Fri-Sat 11am-1am · Sun 11am-11pm');
assert.deepEqual(footerHoursLines(), ['Mon–Thu: 11am – 12am', 'Fri–Sat: 11am – 1am', 'Sun: 11am – 11pm']);
assert.equal(shortHoursLine(), 'Mon–Thu 11am–12am · Fri–Sat 11am–1am · Sun 11am–11pm');
assert.deepEqual(contactHoursLines(), [
  { label: 'Monday - Thursday', hours: '11am - 12am' },
  { label: 'Friday - Saturday', hours: '11am - 1am' },
  { label: 'Sunday', hours: '11am - 11pm' },
]);

assert.deepEqual(splitCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);

const flagged = parseSubscriberRemoveCsv(
  'id,email,name,bucket\n3754,f.o.x..n.a.be@gmail.com,,Likely bot\n,Guest@Example.com,,\n',
);
assert.equal(flagged.rows.length, 2);
assert.equal(flagged.rows[0].id, 3754);
assert.equal(flagged.rows[0].email, 'f.o.x..n.a.be@gmail.com');
assert.equal(flagged.rows[1].id, null);
assert.equal(flagged.rows[1].email, 'guest@example.com');

const emailsOnly = parseSubscriberRemoveCsv('one@example.com\ntwo@example.com\n');
assert.equal(emailsOnly.rows.length, 2);
assert.equal(emailsOnly.rows[0].email, 'one@example.com');

assert.equal(isEmailMarketingBlocked({ email_suppressed_at: null }), false);
assert.equal(isEmailMarketingBlocked({ email_suppressed_at: '2026-01-01T00:00:00Z' }), true);

console.log('marketing checks passed');
