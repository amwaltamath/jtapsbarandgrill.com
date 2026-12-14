export const SMS_STOP_FOOTER = 'Reply STOP to opt out';

const STOP_KEYWORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT']);
const START_KEYWORDS = new Set(['START', 'UNSTOP']);

export type SmsKeyword = 'stop' | 'start';

/** First word of an inbound SMS. STOPALL is included because Twilio treats it as opt-out. */
export function classifySmsKeyword(body: string | null | undefined): SmsKeyword | null {
  const word = (body ?? '')
    .trim()
    .toUpperCase()
    .split(/\s+/)[0]
    ?.replace(/[^A-Z]/g, '');
  if (!word) return null;
  if (STOP_KEYWORDS.has(word)) return 'stop';
  if (START_KEYWORDS.has(word)) return 'start';
  return null;
}

export function withStopFooter(message: string): string {
  const trimmed = message.trim();
  if (/reply\s+stop\s+to\s+opt\s+out/i.test(trimmed)) return trimmed;
  return `${trimmed}\n${SMS_STOP_FOOTER}`;
}
