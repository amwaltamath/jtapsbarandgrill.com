import type { APIRoute } from "astro";
import { getSupabaseAdmin } from "../../../lib/supabase";
import { requireFullAdmin } from "../../../lib/adminAuth";
import { csvCell } from "../../../lib/csvCell";

const PAGE_SIZE = 1000;

/** Columns from public.newsletter_subscribers (no derived fields). */
const EXPORT_COLUMNS = [
  "id",
  "email",
  "name",
  "phone",
  "email_opt_in",
  "sms_opt_in",
  "subscribed_at",
  "created_at",
  "email_consent_at",
  "email_consent_source",
  "email_consent_text_version",
  "email_unsubscribed_at",
  "email_suppressed_at",
  "email_suppression_reason",
  "sms_consent_at",
  "sms_consent_source",
  "sms_consent_text_version",
  "sms_unsubscribed_at",
  "sms_suppressed_at",
  "sms_suppression_reason",
  "pos_card_number",
  "birthday",
  "address",
  "city",
  "state",
  "zip",
  "gender",
  "pos_register_date",
  "pos_last_visit",
] as const;

type ExportRow = Record<(typeof EXPORT_COLUMNS)[number], string | number | boolean | null>;

export const GET: APIRoute = async ({ request }) => {
  const adminResult = await requireFullAdmin(request);
  if ("error" in adminResult) {
    return new Response(JSON.stringify({ error: adminResult.error }), {
      status: adminResult.status,
      headers: { "Content-Type": "application/json" },
    });
  }

  const db = getSupabaseAdmin();
  if (!db) {
    return new Response(JSON.stringify({ error: "Supabase not configured" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const selectList = EXPORT_COLUMNS.join(", ");
  const rows: ExportRow[] = [];
  let from = 0;

  for (;;) {
    const { data, error } = await db
      .from("newsletter_subscribers")
      .select(selectList)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) {
      console.error("Subscriber export query error:", error);
      return new Response(JSON.stringify({ error: "Failed to load subscribers." }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const page = (data ?? []) as unknown as ExportRow[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }

  const header = EXPORT_COLUMNS.join(",");
  const bodyLines = rows.map((row) =>
    EXPORT_COLUMNS.map((col) => csvCell(row[col])).join(","),
  );
  const csv = `\uFEFF${[header, ...bodyLines].join("\r\n")}`;

  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `jtaps-newsletter-subscribers-${stamp}.csv`;

  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
};