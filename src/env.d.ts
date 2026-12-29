/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_SUPABASE_URL: string;
  readonly PUBLIC_SUPABASE_ANON_KEY: string;
  /** Cloudflare Turnstile site key (public). Pair with TURNSTILE_SECRET_KEY on the server. */
  readonly PUBLIC_TURNSTILE_SITE_KEY?: string;
  /** Cloudflare Turnstile secret for /api/subscribe verification. */
  readonly TURNSTILE_SECRET_KEY?: string;
  readonly SUPABASE_SERVICE_ROLE_KEY: string;
  readonly PUBLIC_VAPID_PUBLIC_KEY: string;
  readonly VAPID_PRIVATE_KEY: string;
  readonly VAPID_SUBJECT: string;
  readonly FOCUS_POS_API_URL?: string;
  readonly FOCUS_POS_USER_ID?: string;
  readonly FOCUS_POS_PASSWORD?: string;
  readonly FOCUS_POS_MERCHANT_ID?: string;
  readonly FOCUS_POS_MEMO?: string;
  readonly FOCUS_POS_OPERATOR_ID?: string;
  readonly FOCUS_POS_REQUEST_FORMAT?: string;
  readonly FOCUS_POS_XML_PARAM?: string;
  /** HMAC secret for per-recipient unsubscribe and email-preference links. */
  readonly UNSUBSCRIBE_SIGNING_SECRET?: string;
  /** Svix signing secret for the Resend bounce and complaint webhook. */
  readonly RESEND_WEBHOOK_SECRET?: string;
  readonly TWILIO_ACCOUNT_SID?: string;
  readonly TWILIO_AUTH_TOKEN?: string;
  readonly TWILIO_PHONE_NUMBER?: string;
  /** GA4 property. Defaults to 361386298 (J Taps) when unset. */
  readonly GA4_PROPERTY_ID?: string;
  /** Analytics reader. GA_CLIENT_EMAIL is the name already set on Vercel. */
  readonly GA_CLIENT_EMAIL?: string;
  /** PEM or base64 PEM. GA_PRIVATE_KEY is the name already set on Vercel. */
  readonly GA_PRIVATE_KEY?: string;
  readonly GOOGLE_SERVICE_ACCOUNT_EMAIL?: string;
  readonly GOOGLE_SERVICE_ACCOUNT_KEY_BASE64?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
