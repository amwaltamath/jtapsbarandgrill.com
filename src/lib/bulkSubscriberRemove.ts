import type { SupabaseClient } from "@supabase/supabase-js";
import { csvCell } from "./csvCell";
import { notFoundRowsToCsv, type SubscriberRemoveInputRow } from "./subscriberRemoveCsv";

export const BOT_SPAM_SUPPRESSION_REASON = "bot_spam_cleanup";

const LOOKUP_CHUNK = 150;
const UPDATE_CHUNK = 200;

export type SubscriberRow = {
  id: number;
  email: string | null;
  email_opt_in: boolean | null;
  sms_opt_in: boolean | null;
  email_suppressed_at: string | null;
  sms_suppressed_at: string | null;
};

export type RemovePreviewStats = {
  totalInputRows: number;
  matched: number;
  notFound: number;
  alreadySuppressed: number;
  willAffect: number;
  sampleMatchedEmails: string[];
  notFoundCsv: string;
};

export type RemoveConfirmResult = {
  mode: "suppress" | "delete";
  suppressed?: number;
  deleted?: number;
  skippedAlreadySuppressed: number;
  notFound: number;
  errors: string[];
  notFoundCsv: string;
};

function isAlreadySuppressed(row: SubscriberRow): boolean {
  return Boolean(row.email_suppressed_at && row.sms_suppressed_at);
}

async function fetchByIds(db: SupabaseClient, ids: number[]): Promise<Map<number, SubscriberRow>> {
  const map = new Map<number, SubscriberRow>();
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    const slice = ids.slice(i, i + LOOKUP_CHUNK);
    const { data, error } = await db
      .from("newsletter_subscribers")
      .select("id, email, email_opt_in, sms_opt_in, email_suppressed_at, sms_suppressed_at")
      .in("id", slice);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      map.set(row.id, row as SubscriberRow);
    }
  }
  return map;
}

async function fetchByEmails(db: SupabaseClient, emails: string[]): Promise<Map<string, SubscriberRow>> {
  const map = new Map<string, SubscriberRow>();
  for (let i = 0; i < emails.length; i += LOOKUP_CHUNK) {
    const slice = emails.slice(i, i + LOOKUP_CHUNK);
    const { data, error } = await db
      .from("newsletter_subscribers")
      .select("id, email, email_opt_in, sms_opt_in, email_suppressed_at, sms_suppressed_at")
      .in("email", slice);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      const key = (row.email ?? "").toLowerCase();
      if (key && !map.has(key)) map.set(key, row as SubscriberRow);
    }
  }
  return map;
}

export type RowMatch =
  | { status: "matched"; subscriber: SubscriberRow }
  | { status: "not_found"; input: SubscriberRemoveInputRow };

export async function matchSubscriberRemoveRows(
  db: SupabaseClient,
  inputs: SubscriberRemoveInputRow[],
): Promise<RowMatch[]> {
  const idsToFetch = [...new Set(inputs.map((r) => r.id).filter((id): id is number => id !== null))];
  const emailsToFetch = [
    ...new Set(inputs.map((r) => r.email).filter((e): e is string => e !== null)),
  ];

  const [byId, byEmail] = await Promise.all([
    fetchByIds(db, idsToFetch),
    fetchByEmails(db, emailsToFetch),
  ]);

  const results: RowMatch[] = [];
  for (const input of inputs) {
    let subscriber: SubscriberRow | undefined;
    if (input.id !== null) subscriber = byId.get(input.id);
    if (!subscriber && input.email) subscriber = byEmail.get(input.email);
    if (subscriber) {
      results.push({ status: "matched", subscriber });
    } else {
      results.push({ status: "not_found", input });
    }
  }
  return results;
}

export async function buildRemovePreview(
  db: SupabaseClient,
  inputs: SubscriberRemoveInputRow[],
): Promise<RemovePreviewStats> {
  const matches = await matchSubscriberRemoveRows(db, inputs);
  const notFoundInputs: SubscriberRemoveInputRow[] = [];
  const matchedSubs: SubscriberRow[] = [];
  for (const m of matches) {
    if (m.status === "not_found") notFoundInputs.push(m.input);
    else matchedSubs.push(m.subscriber);
  }

  const uniqueMatched = new Map<number, SubscriberRow>();
  for (const s of matchedSubs) uniqueMatched.set(s.id, s);

  let alreadySuppressed = 0;
  const willAffectEmails: string[] = [];
  for (const sub of uniqueMatched.values()) {
    if (isAlreadySuppressed(sub)) {
      alreadySuppressed += 1;
    } else {
      if (sub.email) willAffectEmails.push(sub.email);
    }
  }

  const sampleMatchedEmails = willAffectEmails.slice(0, 10);

  return {
    totalInputRows: inputs.length,
    matched: uniqueMatched.size,
    notFound: notFoundInputs.length,
    alreadySuppressed,
    willAffect: uniqueMatched.size - alreadySuppressed,
    sampleMatchedEmails,
    notFoundCsv: notFoundRowsToCsv(notFoundInputs),
  };
}

export async function applySubscriberRemove(
  db: SupabaseClient,
  inputs: SubscriberRemoveInputRow[],
  mode: "suppress" | "delete",
): Promise<RemoveConfirmResult> {
  const matches = await matchSubscriberRemoveRows(db, inputs);
  const notFoundInputs: SubscriberRemoveInputRow[] = [];
  const uniqueToProcess = new Map<number, SubscriberRow>();

  for (const m of matches) {
    if (m.status === "not_found") {
      notFoundInputs.push(m.input);
      continue;
    }
    uniqueToProcess.set(m.subscriber.id, m.subscriber);
  }

  let skippedAlreadySuppressed = 0;
  const idsToSuppress: number[] = [];
  const idsToDelete: number[] = [];

  for (const sub of uniqueToProcess.values()) {
    if (isAlreadySuppressed(sub)) {
      skippedAlreadySuppressed += 1;
      if (mode === "delete") idsToDelete.push(sub.id);
      continue;
    }
    if (mode === "suppress") idsToSuppress.push(sub.id);
    else idsToDelete.push(sub.id);
  }

  const errors: string[] = [];
  const now = new Date().toISOString();
  const reason = BOT_SPAM_SUPPRESSION_REASON;

  if (mode === "suppress" && idsToSuppress.length > 0) {
    const patch = {
      email_opt_in: false,
      sms_opt_in: false,
      email_suppressed_at: now,
      email_suppression_reason: reason,
      sms_suppressed_at: now,
      sms_suppression_reason: reason,
    };
    for (let i = 0; i < idsToSuppress.length; i += UPDATE_CHUNK) {
      const slice = idsToSuppress.slice(i, i + UPDATE_CHUNK);
      const { error } = await db.from("newsletter_subscribers").update(patch).in("id", slice);
      if (error) errors.push(`Suppress batch failed: ${error.message}`);
    }
  }

  if (mode === "delete" && idsToDelete.length > 0) {
    for (let i = 0; i < idsToDelete.length; i += UPDATE_CHUNK) {
      const slice = idsToDelete.slice(i, i + UPDATE_CHUNK);
      const { error } = await db.from("newsletter_subscribers").delete().in("id", slice);
      if (error) errors.push(`Delete batch failed: ${error.message}`);
    }
  }

  return {
    mode,
    suppressed: mode === "suppress" ? idsToSuppress.length : undefined,
    deleted: mode === "delete" ? idsToDelete.length : undefined,
    skippedAlreadySuppressed,
    notFound: notFoundInputs.length,
    errors,
    notFoundCsv: notFoundRowsToCsv(notFoundInputs),
  };
}

/** Build downloadable CSV of not-found rows with optional error column. */
export function notFoundCsvWithErrors(
  inputs: SubscriberRemoveInputRow[],
  message: string,
): string {
  const header = "line,id,email,error";
  const body = inputs
    .map((r) => [r.line, r.id ?? "", r.email ?? "", csvCell(message)].join(","))
    .join("\r\n");
  return `\uFEFF${header}\r\n${body}`;
}