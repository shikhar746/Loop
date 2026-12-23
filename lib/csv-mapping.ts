import { z } from "zod";

/**
 * Which CSV column feeds which LOOP field. Shared by the server and the import dialog, so no server imports here.
 * Keys match importRowSchema; values are the file's own header names.
 */
export const IMPORT_FIELDS = ["content", "channel", "customer_label", "created_at"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

const column = z.string().min(1).max(1000);

export const columnMappingSchema = z
  .object({
    content: column,
    channel: column.nullable(),
    customer_label: column.nullable(),
    created_at: column.nullable(),
  })
  .refine((m) => repeatedColumn(m) === null, { message: "Each column can be used only once." });
export type ColumnMapping = z.infer<typeof columnMappingSchema>;

/** A mapping still being worked out: `content` may be unknown until the analyst picks it. */
export type DraftMapping = Record<ImportField, string | null>;

export const EMPTY_MAPPING: DraftMapping = { content: null, channel: null, customer_label: null, created_at: null };

/** What POST /api/feedback/import/preview returns. */
export type ImportPreview = {
  headers: string[];
  rowCount: number;
  /** First few rows, with long cells shortened. */
  sampleRows: Record<string, string>[];
  mapping: DraftMapping;
  /** known: matched by name. ai: suggested by the LLM. manual: the analyst has to choose. */
  source: "known" | "ai" | "manual";
};

export function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

const ALIASES: Record<ImportField, readonly string[]> = {
  content: [
    "contents", "review", "reviews", "review_text", "review_content", "review_body", "comment", "comments",
    "comment_text", "feedback", "feedback_text", "message", "text", "body",
  ],
  channel: ["feedback_channel"],
  customer_label: ["customer", "customer_name", "user", "username", "user_name", "account", "company"],
  created_at: ["created", "created_date", "date", "timestamp", "submitted_at", "posted_at", "review_date"],
};

/** Exact field names only ("Created At" counts). This is what an import without a mapping uses. */
export function matchExactColumns(headers: string[]): DraftMapping {
  const mapping = { ...EMPTY_MAPPING };
  for (const field of IMPORT_FIELDS) mapping[field] = headers.find((h) => normalizeHeader(h) === field) ?? null;
  return mapping;
}

/** Exact names first, then well-known synonyms. Two synonyms for one field is a guess, so that field stays null. */
export function matchKnownColumns(headers: string[]): DraftMapping {
  const mapping = matchExactColumns(headers);
  for (const field of IMPORT_FIELDS) {
    if (mapping[field]) continue;
    const matches = headers.filter((h) => ALIASES[field].includes(normalizeHeader(h)));
    if (matches.length === 1) mapping[field] = matches[0];
  }
  return mapping;
}

function repeatedColumn(mapping: DraftMapping): string | null {
  const used = IMPORT_FIELDS.flatMap((f) => mapping[f] ?? []);
  return used.find((c, i) => used.indexOf(c) !== i) ?? null;
}

/** Why this mapping can't be used with this file, or null when it's fine. */
export function mappingProblem(mapping: DraftMapping, headers: string[]): string | null {
  for (const field of IMPORT_FIELDS) {
    const name = mapping[field];
    if (name !== null && !headers.includes(name)) return `The file has no column named "${name}".`;
  }
  const repeated = repeatedColumn(mapping);
  return repeated === null ? null : `Column "${repeated}" is used more than once.`;
}

/** One CSV row in the shape importRowSchema expects. */
export function applyMapping(
  raw: Record<string, string>,
  mapping: DraftMapping,
  defaultChannel?: string,
): Partial<Record<ImportField, string>> {
  const pick = (field: ImportField) => {
    const name = mapping[field];
    return name === null ? undefined : raw[name];
  };
  return {
    content: pick("content") ?? "",
    channel: mapping.channel === null ? defaultChannel : pick("channel"),
    customer_label: pick("customer_label"),
    created_at: pick("created_at"),
  };
}

export const EXTRA_MAX_COLUMNS = 50;
export const EXTRA_MAX_CHARS = 500;

/** Columns LOOP has no field for, e.g. a star rating. Blank cells are dropped, and size is capped per row. */
export function extraFieldsFor(
  raw: Record<string, string>,
  mapping: DraftMapping,
  headers: string[],
): Record<string, string> | undefined {
  const used = new Set(Object.values(mapping));
  const entries = headers
    .filter((h) => !used.has(h) && raw[h]?.trim())
    .slice(0, EXTRA_MAX_COLUMNS)
    .map((h) => [h, raw[h].trim().slice(0, EXTRA_MAX_CHARS)] as const);
  return entries.length ? Object.fromEntries(entries) : undefined;
}
