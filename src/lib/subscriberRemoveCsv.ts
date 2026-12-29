/** Parse admin CSV uploads to remove/suppress newsletter subscribers. */

export type SubscriberRemoveInputRow = {
  line: number;
  id: number | null;
  email: string | null;
};

export type SubscriberRemoveParseResult = {
  rows: SubscriberRemoveInputRow[];
  parseErrors: string[];
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Split one CSV line into fields (handles quoted commas). */
export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (const ch of line) {
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields.map((f) => f.trim().replace(/^"(.*)"$/, "$1"));
}

function colIndex(headers: string[], names: string[]): number {
  for (const n of names) {
    const idx = headers.indexOf(n.toLowerCase());
    if (idx !== -1) return idx;
  }
  return -1;
}

function parseId(raw: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function parseEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return null;
  return email;
}

/**
 * Accept any CSV with `id` and/or `email` columns, or a plain email-only CSV
 * (one address per line, optional header row "email").
 */
export function parseSubscriberRemoveCsv(text: string): SubscriberRemoveParseResult {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const parseErrors: string[] = [];
  if (lines.length === 0) {
    return { rows: [], parseErrors: ["CSV is empty."] };
  }

  const firstFields = splitCsvLine(lines[0]);
  const headers = firstFields.map((h) => h.trim().toLowerCase());

  let idIdx = colIndex(headers, ["id"]);
  let emailIdx = colIndex(headers, ["email", "e-mail"]);

  let startRow = 1;
  const singleCol = firstFields.length === 1;
  const firstLooksLikeEmail = singleCol && parseEmail(firstFields[0]) !== null;

  if (singleCol && (headers[0] === "email" || headers[0] === "e-mail")) {
    emailIdx = 0;
    idIdx = -1;
  } else if (firstLooksLikeEmail && idIdx === -1 && emailIdx === -1) {
    startRow = 0;
    emailIdx = 0;
    idIdx = -1;
  } else if (idIdx === -1 && emailIdx === -1) {
    return {
      rows: [],
      parseErrors: ['CSV must include an "id" and/or "email" column, or be a plain email-only list.'],
    };
  }

  const rows: SubscriberRemoveInputRow[] = [];
  const seen = new Set<string>();

  for (let i = startRow; i < lines.length; i++) {
    const lineNum = i + 1;
    const fields = splitCsvLine(lines[i]);
    const idRaw = idIdx >= 0 && idIdx < fields.length ? fields[idIdx] : "";
    const emailRaw = emailIdx >= 0 && emailIdx < fields.length ? fields[emailIdx] : "";

    const id = parseId(idRaw);
    const email = parseEmail(emailRaw);

    if (!id && !email) {
      parseErrors.push(`Line ${lineNum}: need a valid subscriber id and/or email.`);
      continue;
    }
    if (idRaw.trim() && !id) {
      parseErrors.push(`Line ${lineNum}: invalid id "${idRaw.trim()}".`);
      continue;
    }
    if (emailRaw.trim() && !email) {
      parseErrors.push(`Line ${lineNum}: invalid email "${emailRaw.trim()}".`);
      continue;
    }

    const key = id ? `id:${id}` : `email:${email}`;
    if (seen.has(key)) continue;
    seen.add(key);

    rows.push({ line: lineNum, id, email });
  }

  if (rows.length === 0 && parseErrors.length === 0) {
    parseErrors.push("No valid subscriber rows found in CSV.");
  }

  return { rows, parseErrors };
}

export function notFoundRowsToCsv(
  rows: { line: number; id: number | null; email: string | null }[],
): string {
  const header = "line,id,email";
  const body = rows.map((r) => `${r.line},${r.id ?? ""},${r.email ?? ""}`).join("\r\n");
  return `\uFEFF${header}\r\n${body}`;
}