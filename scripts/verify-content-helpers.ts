import assert from 'node:assert/strict';
import { normalizeServiceAccountPrivateKey, resolveGoogleAnalyticsCredentials, DEFAULT_GA4_PROPERTY_ID } from '../src/lib/googleServiceAccount.ts';
import { mapGameRow, mapSpecialRow, offerForSpecial, staticSpecialCards } from '../src/lib/publicContent.ts';

const pem = '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n';

const escaped = normalizeServiceAccountPrivateKey('"-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n"');
assert.equal(escaped.privateKey, '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----');

const raw = normalizeServiceAccountPrivateKey(pem);
assert.equal(raw.privateKey, pem.trim());

const encoded = normalizeServiceAccountPrivateKey(Buffer.from(pem).toString('base64'));
assert.equal(encoded.privateKey, pem.trim());

const jsonKey = JSON.stringify({
  client_email: 'reader@example.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n',
});
const fromJson = normalizeServiceAccountPrivateKey(jsonKey);
assert.equal(fromJson.clientEmail, 'reader@example.iam.gserviceaccount.com');
assert.ok(fromJson.privateKey.includes('-----BEGIN PRIVATE KEY-----'));
assert.ok(fromJson.privateKey.includes('\nABC\n'));

delete process.env.GA4_PROPERTY_ID;
delete process.env.GA_CLIENT_EMAIL;
delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
delete process.env.GA_PRIVATE_KEY;
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64;

assert.equal(resolveGoogleAnalyticsCredentials(), null);

process.env.GA_CLIENT_EMAIL = 'ga-reader@example.iam.gserviceaccount.com';
process.env.GA_PRIVATE_KEY = '"-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n"';
const fromGaNames = resolveGoogleAnalyticsCredentials();
assert.ok(fromGaNames);
assert.equal(fromGaNames?.clientEmail, 'ga-reader@example.iam.gserviceaccount.com');
assert.equal(fromGaNames?.propertyId, DEFAULT_GA4_PROPERTY_ID);
assert.equal(fromGaNames?.usedDefaultPropertyId, true);
assert.ok(fromGaNames?.privateKey.startsWith('-----BEGIN PRIVATE KEY-----\n'));

process.env.GA4_PROPERTY_ID = '361386298';
delete process.env.GA_CLIENT_EMAIL;
delete process.env.GA_PRIVATE_KEY;
process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'wallet@example.iam.gserviceaccount.com';
process.env.GOOGLE_SERVICE_ACCOUNT_KEY_BASE64 = Buffer.from(pem).toString('base64');
const fromWalletNames = resolveGoogleAnalyticsCredentials();
assert.equal(fromWalletNames?.clientEmail, 'wallet@example.iam.gserviceaccount.com');
assert.equal(fromWalletNames?.propertyId, '361386298');
assert.equal(fromWalletNames?.usedDefaultPropertyId, false);
assert.equal(fromWalletNames?.privateKey, pem.trim());

const deal = mapSpecialRow({
  title: 'Wing Night',
  description: '90 cent wings',
  discount_type: 'deal',
  discount_amount: null,
  start_time: '16:00:00',
  end_time: '22:00:00',
  days_of_week: ['Monday'],
}, 'Monday');
assert.equal(deal.isToday, true);
assert.equal(deal.emoji, '🍗');
assert.equal(deal.offer, '90 cent wings');
assert.equal(deal.extra, '4:00 PM – 10:00 PM');
assert.equal(offerForSpecial({
  title: 'Drafts',
  description: 'Short drafts',
  discount_type: 'fixed',
  discount_amount: '3.00',
  start_time: null,
  end_time: null,
  days_of_week: [],
}), '$3 off');

const game = mapGameRow({
  sport: 'NFL',
  league: 'AFC',
  matchup: 'Bengals vs Ravens',
  game_date: '2026-12-20T20:00:00.000Z',
  tv_channel: 'CBS',
  importance: 5,
  notes: 'Who Dey',
});
assert.equal(game.kickoffLabel.includes('PM'), true);
assert.equal(game.tvChannel, 'CBS');

const fallback = staticSpecialCards('Thursday');
assert.equal(fallback.length, 7);
assert.equal(fallback.find((card) => card.isToday)?.dayLabel, 'Thursday');

console.log('content helper checks passed');
