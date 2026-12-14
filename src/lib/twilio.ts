function getEnv(key: string): string {
  return import.meta.env[key] || process.env[key] || '';
}

/** Twilio rejected the message, or the request never finished. `code` is null when it is unclear whether Twilio accepted it. */
export class TwilioSendError extends Error {
  readonly code: number | null;

  constructor(message: string, code: number | null) {
    super(message);
    this.name = 'TwilioSendError';
    this.code = code;
  }
}

function asTwilioCode(value: unknown): number | null {
  const code = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(code) ? code : null;
}

export const sendSMS = async (to: string, message: string) => {
  const accountSid = getEnv('TWILIO_ACCOUNT_SID');
  const authToken = getEnv('TWILIO_AUTH_TOKEN');
  const fromNumber = getEnv('TWILIO_PHONE_NUMBER');

  if (!accountSid || !authToken || !fromNumber) {
    throw new Error('Twilio is not configured. Check TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER.');
  }

  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const body = new URLSearchParams({
    To: to,
    From: fromNumber,
    Body: message,
  });

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + btoa(`${accountSid}:${authToken}`),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Twilio request failed';
    throw new TwilioSendError(message, null);
  }

  let result: { message?: string; code?: number | string; more_info?: string; sid?: string };
  try {
    result = await response.json();
  } catch {
    throw new TwilioSendError(`Twilio returned HTTP ${response.status}`, null);
  }

  if (!response.ok) {
    const code = asTwilioCode(result.code);
    const detail = result.message || result.more_info || 'Message rejected';
    const text = code ? `Twilio ${code}: ${detail}` : detail;
    throw new TwilioSendError(text, code);
  }

  return result;
};