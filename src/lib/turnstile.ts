function env(key: string): string {
  return import.meta.env[key] || process.env[key] || "";
}

export function turnstileSiteKey(): string {
  return env("PUBLIC_TURNSTILE_SITE_KEY");
}

export function turnstileSecretKey(): string {
  return env("TURNSTILE_SECRET_KEY");
}

/** When both keys are set, /api/subscribe requires a valid Turnstile token. */
export function turnstileConfigured(): boolean {
  return Boolean(turnstileSiteKey() && turnstileSecretKey());
}

type TurnstileVerifyResponse = {
  success: boolean;
  "error-codes"?: string[];
};

export async function verifyTurnstileToken(
  token: string,
  remoteIp?: string | null,
): Promise<{ ok: true } | { ok: false; errorCodes: string[] }> {
  const secret = turnstileSecretKey();
  if (!secret) {
    return { ok: false, errorCodes: ["missing-secret"] };
  }

  const body = new URLSearchParams({
    secret,
    response: token,
  });
  if (remoteIp) body.set("remoteip", remoteIp);

  let payload: TurnstileVerifyResponse;
  try {
    const res = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
    );
    payload = (await res.json()) as TurnstileVerifyResponse;
  } catch (err) {
    console.error("Turnstile siteverify request failed:", err);
    return { ok: false, errorCodes: ["siteverify-unavailable"] };
  }

  if (payload.success) return { ok: true };
  return { ok: false, errorCodes: payload["error-codes"] ?? ["verify-failed"] };
}

export function clientIpFromRequest(request: Request): string | null {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || null;
  const realIp = request.headers.get("x-real-ip");
  return realIp?.trim() || null;
}