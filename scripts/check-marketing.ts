import assert from 'node:assert/strict';
import { normalizePhoneToE164, phoneLookupVariants } from '../src/lib/phone.ts';
import { classifySmsKeyword, withStopFooter } from '../src/lib/smsKeywords.ts';
import { posNewsletterPayload } from '../src/lib/posSubscriber.ts';
import { expectedTwilioSignature, twilioSignatureMatches } from '../src/lib/twilioSignature.ts';
import { signMarketingToken, verifyMarketingToken } from '../src/lib/unsubscribeToken.ts';
import { emailBatchIdempotencyKey, emailRecipientIdempotencyKey, remainingCount } from '../src/lib/campaignSend.ts';
import { campaignCtaUrl } from '../src/lib/emailTemplates.ts';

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

console.log('marketing checks passed');
