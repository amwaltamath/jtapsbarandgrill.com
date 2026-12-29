import type { APIRoute } from "astro";
import { supabaseAdmin } from "../../lib/supabase";
import { getResend } from "../../lib/resend";
import { createEmailTemplate } from "../../lib/emailTemplates";
import { normalizePhoneToE164 } from "../../lib/phone";
import {
  EMAIL_CONSENT_TEXT_VERSION,
  SMS_CONSENT_TEXT_VERSION,
  consentSource,
} from "../../lib/consent";
import { listUnsubscribeHeaders, marketingLinksFor } from "../../lib/marketingLinks";
import {
  clientIpFromRequest,
  turnstileConfigured,
  verifyTurnstileToken,
} from "../../lib/turnstile";
import {
  EMAIL_SUPPRESSED_MESSAGE,
  SMS_SUPPRESSED_MESSAGE,
  isEmailMarketingBlocked,
  isSmsMarketingBlocked,
} from "../../lib/marketingSuppression";

const headers = { "Content-Type": "application/json" };

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers });
}

export const POST: APIRoute = async ({ request }) => {
  try {
    const body = await request.json();
    const email = body?.email?.trim().toLowerCase();
    const smsOptIn = body?.smsOptIn === true;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const source = consentSource(body?.source, "footer_newsletter");
    const now = new Date().toISOString();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: "Please enter a valid email address." }, 400);
    }

    if (turnstileConfigured()) {
      const token =
        typeof body?.turnstileToken === "string" ? body.turnstileToken.trim() : "";
      if (!token) {
        return json(
          { error: "Please complete the security check and try again." },
          400,
        );
      }
      const verify = await verifyTurnstileToken(token, clientIpFromRequest(request));
      if (!verify.ok) {
        console.warn("Turnstile verification failed:", verify.errorCodes);
        return json(
          { error: "Security verification failed. Please try again." },
          403,
        );
      }
    }

    let phone: string | null = null;
    if (smsOptIn) {
      phone = normalizePhoneToE164(typeof body?.phone === "string" ? body.phone : "");
      if (!phone) {
        return json({ error: "Enter a valid mobile number to receive texts." }, 400);
      }
    }

    if (phone) {
      const { data: phoneOwner, error: phoneError } = await supabaseAdmin
        .from("newsletter_subscribers")
        .select("id, email")
        .eq("phone", phone)
        .maybeSingle();
      if (phoneError) {
        console.error("Phone lookup error:", phoneError);
        return json({ error: "Failed to subscribe. Please try again." }, 500);
      }
      if (phoneOwner && phoneOwner.email?.toLowerCase() !== email) {
        return json(
          { error: "That mobile number is already on another subscription." },
          409,
        );
      }
    }

    const { data: existing, error: existingError } = await supabaseAdmin
      .from("newsletter_subscribers")
      .select(
        "id, phone, sms_opt_in, email_opt_in, name, email_suppressed_at, sms_suppressed_at",
      )
      .eq("email", email)
      .maybeSingle();
    if (existingError) {
      console.error("Subscriber lookup error:", existingError);
      return json({ error: "Failed to subscribe. Please try again." }, 500);
    }

    const emailConsent = {
      email_opt_in: true,
      email_consent_at: now,
      email_consent_source: source,
      email_consent_text_version: EMAIL_CONSENT_TEXT_VERSION,
      email_unsubscribed_at: null,
    };
    const smsConsent = phone
      ? {
          phone,
          sms_opt_in: true,
          sms_consent_at: now,
          sms_consent_source: source,
          sms_consent_text_version: SMS_CONSENT_TEXT_VERSION,
          sms_unsubscribed_at: null,
        }
      : null;

    if (existing) {
      if (isEmailMarketingBlocked(existing)) {
        return json({ error: EMAIL_SUPPRESSED_MESSAGE }, 403);
      }
      if (smsConsent && isSmsMarketingBlocked(existing)) {
        return json({ error: SMS_SUPPRESSED_MESSAGE }, 403);
      }

      const addingSms = Boolean(smsConsent) && (existing.sms_opt_in !== true || existing.phone !== phone);
      const resubscribingEmail = existing.email_opt_in !== true;
      if (!addingSms && !resubscribingEmail) {
        return json({ error: "You are already subscribed!" }, 409);
      }

      const update: Record<string, unknown> = { ...emailConsent };
      if (smsConsent) Object.assign(update, smsConsent);
      if (name && !existing.name) update.name = name;

      const { error: updateError } = await supabaseAdmin
        .from("newsletter_subscribers")
        .update(update)
        .eq("id", existing.id);
      if (updateError) {
        console.error("Subscriber update error:", updateError);
        const message = updateError.code === "23505"
          ? "That mobile number is already on another subscription."
          : "Failed to subscribe. Please try again.";
        return json({ error: message }, updateError.code === "23505" ? 409 : 500);
      }

      return json({
        message: addingSms
          ? "You're subscribed, and we'll text this number too."
          : "You're subscribed again.",
      });
    }

    const insert: Record<string, unknown> = {
      email,
      sms_opt_in: false,
      ...emailConsent,
      ...(smsConsent ?? {}),
    };
    if (name) insert.name = name;

    const { data: created, error: insertError } = await supabaseAdmin
      .from("newsletter_subscribers")
      .insert(insert)
      .select("id, email")
      .single();
    if (insertError || !created) {
      console.error("Supabase insert error:", insertError);
      const message = insertError?.code === "23505"
        ? "That mobile number is already on another subscription."
        : "Failed to subscribe. Please try again.";
      return json({ error: message }, insertError?.code === "23505" ? 409 : 500);
    }

    try {
      const resend = getResend();
      if (resend) {
        const links = marketingLinksFor({ id: created.id, email: created.email });
        const replyTo = "info@jtapsbarandgrill.com";
        await resend.emails.send({
          from: "JTAPS Bar and Grill <no-reply@jtapsbarandgrill.com>",
          to: email,
          replyTo,
          subject: "Welcome to JTAPS Bar and Grill!",
          html: createEmailTemplate({
            content: "<h2>Welcome to JTAPS!</h2><p>Thanks for subscribing. Stay tuned for updates!</p>",
            preheader: "Welcome!",
            unsubscribeUrl: links?.unsubscribePage,
            preferencesUrl: links?.preferencesPage,
          }),
          ...(links
            ? { headers: listUnsubscribeHeaders(links.oneClick, replyTo) }
            : {}),
        });
      }
    } catch (emailErr) {
      console.error("Email failed:", emailErr);
    }

    return json({ message: "Successfully subscribed!" });
  } catch (err) {
    console.error("Subscribe error:", err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
};
