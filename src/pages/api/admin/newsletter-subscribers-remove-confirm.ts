import type { APIRoute } from "astro";
import { getSupabaseAdmin } from "../../../lib/supabase";
import { requireFullAdmin } from "../../../lib/adminAuth";
import { applySubscriberRemove } from "../../../lib/bulkSubscriberRemove";
import { parseSubscriberRemoveCsv } from "../../../lib/subscriberRemoveCsv";

export const maxDuration = 60;

const JSON_HEADERS = { "Content-Type": "application/json" };

export const POST: APIRoute = async ({ request }) => {
  const adminResult = await requireFullAdmin(request);
  if ("error" in adminResult) {
    return new Response(JSON.stringify({ error: adminResult.error }), {
      status: adminResult.status,
      headers: JSON_HEADERS,
    });
  }

  const db = getSupabaseAdmin();
  if (!db) {
    return new Response(JSON.stringify({ error: "Supabase not configured" }), {
      status: 500,
      headers: JSON_HEADERS,
    });
  }

  let body: { csvText?: string; mode?: string; confirmPermanentDelete?: boolean };
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body." }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  const csvText = typeof body.csvText === "string" ? body.csvText : "";
  const mode = body.mode === "delete" ? "delete" : body.mode === "suppress" ? "suppress" : null;

  if (!csvText.trim()) {
    return new Response(JSON.stringify({ error: "csvText is required." }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }
  if (!mode) {
    return new Response(JSON.stringify({ error: 'mode must be "suppress" or "delete".' }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }
  if (mode === "delete" && body.confirmPermanentDelete !== true) {
    return new Response(
      JSON.stringify({
        error: "Permanent delete requires confirmPermanentDelete: true after reviewing the preview.",
      }),
      { status: 400, headers: JSON_HEADERS },
    );
  }

  if (csvText.length > 2_000_000) {
    return new Response(JSON.stringify({ error: "CSV is too large (max 2MB)." }), {
      status: 400,
      headers: JSON_HEADERS,
    });
  }

  const parsed = parseSubscriberRemoveCsv(csvText);
  if (parsed.parseErrors.length > 0 && parsed.rows.length === 0) {
    return new Response(
      JSON.stringify({ error: "CSV validation failed.", details: parsed.parseErrors }),
      { status: 400, headers: JSON_HEADERS },
    );
  }

  try {
    const result = await applySubscriberRemove(db, parsed.rows, mode);
    const status = result.errors.length > 0 ? 207 : 200;
    return new Response(
      JSON.stringify({
        ...result,
        rowWarnings: parsed.parseErrors,
      }),
      { status, headers: JSON_HEADERS },
    );
  } catch (err) {
    console.error("Subscriber remove confirm failed:", err);
    return new Response(JSON.stringify({ error: "Failed to remove subscribers." }), {
      status: 500,
      headers: JSON_HEADERS,
    });
  }
};