import "server-only";
import { createHash, randomUUID } from "node:crypto";
import Papa from "papaparse";
import { Prisma, type ClassificationStatus } from "@prisma/client";
import { db } from "../db";
import { env } from "../env";
import { classifyFeedback, suggestColumnMapping, type Classification } from "../ai";
import { BATCH_MAX_REVIEWS, classifyFeedbackBatch, planBatches } from "../ai-batch";
import {
  applyMapping,
  extraFieldsFor,
  mappingProblem,
  matchExactColumns,
  matchKnownColumns,
  type ImportPreview,
} from "../csv-mapping";
import { scopeConditions } from "../scope-sql";
import { embedTexts, storeEmbedding } from "../search";
import { AppError, aiUnavailable, badRequest, conflict, notFound } from "../http";
import { paginated } from "../validators/common";
import {
  IMPORT_MAX_ROWS,
  importRowSchema,
  type CreateFeedbackInput,
  type FeedbackFilters,
  type FeedbackListQuery,
  type ImportOptions,
  type ImportResult,
  type SimulateFeedbackInput,
  type UpdateFeedbackInput,
} from "../validators/feedback";
import { generateFeedback } from "../simulator/templates";
import { resolveThemes, themeLinkWrites } from "./themes";
import { feedbackInclude, toFeedbackDto, type FeedbackDto } from "./feedback-dto";

/** One request tags this many items: usually a single LLM call. */
export const PROCESS_BATCH_SIZE = BATCH_MAX_REVIEWS;
/** A FAILED item is retried by process-pending only after this cool-down, so a client loop always terminates. */
export const FAILED_RETRY_COOLDOWN_MS = 2 * 60_000;

// ---- Filters (shared with analytics) ----

/** WHERE clause for "Feedback" f. Always scoped to the workspace first. */
export function feedbackWhereSql(workspaceId: string, filters: FeedbackFilters): Prisma.Sql {
  const conds: Prisma.Sql[] = [Prisma.sql`f."workspaceId" = ${workspaceId}`];
  if (filters.q) {
    conds.push(Prisma.sql`to_tsvector('english', f."content") @@ websearch_to_tsquery('english', ${filters.q})`);
  }
  if (filters.channel) conds.push(Prisma.sql`f."channel" = ${filters.channel}::"Channel"`);
  if (filters.sentiment) conds.push(Prisma.sql`f."sentiment" = ${filters.sentiment}::"Sentiment"`);
  if (filters.status) conds.push(Prisma.sql`f."status" = ${filters.status}::"FeedbackStatus"`);
  if (filters.themeId) {
    conds.push(
      Prisma.sql`EXISTS (SELECT 1 FROM "FeedbackTheme" ft WHERE ft."feedbackId" = f."id" AND ft."themeId" = ${filters.themeId})`,
    );
  }
  conds.push(...scopeConditions(filters));
  return Prisma.join(conds, " AND ");
}

// ---- Reads ----

export async function listFeedback(workspaceId: string, query: FeedbackListQuery) {
  const where = feedbackWhereSql(workspaceId, query);
  const order =
    query.sort === "oldest"
      ? Prisma.sql`f."createdAt" ASC, f."id" ASC`
      : query.sort === "most_negative"
        ? Prisma.sql`f."sentimentScore" ASC NULLS LAST, f."createdAt" DESC, f."id" DESC`
        : Prisma.sql`f."createdAt" DESC, f."id" DESC`;
  const offset = (query.page - 1) * query.pageSize;

  const [countRows, idRows] = await Promise.all([
    db.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS "total" FROM "Feedback" f WHERE ${where}`,
    db.$queryRaw<{ id: string }[]>`
      SELECT f."id" FROM "Feedback" f WHERE ${where} ORDER BY ${order} LIMIT ${query.pageSize} OFFSET ${offset}`,
  ]);

  const ids = idRows.map((r) => r.id);
  const rows = ids.length
    ? await db.feedback.findMany({ where: { id: { in: ids }, workspaceId }, include: feedbackInclude })
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [toFeedbackDto(row)] : [];
  });

  return paginated(items, query.page, query.pageSize, countRows[0]?.total ?? 0);
}

async function findFeedback(workspaceId: string, id: string) {
  const row = await db.feedback.findFirst({ where: { id, workspaceId }, include: feedbackInclude });
  if (!row) throw notFound("Feedback");
  return row;
}

export async function getFeedback(workspaceId: string, id: string): Promise<FeedbackDto> {
  return toFeedbackDto(await findFeedback(workspaceId, id));
}

// ---- Writes ----

export async function createFeedback(workspaceId: string, input: CreateFeedbackInput): Promise<FeedbackDto> {
  const created = await db.feedback.create({
    data: {
      workspaceId,
      content: input.content,
      channel: input.channel,
      customerLabel: input.customerLabel,
      sourceRef: input.sourceRef,
    },
    select: { id: true, content: true },
  });
  // Classify + embed inline. If AI fails the row is kept as FAILED and picked up by process-pending.
  await processItems(workspaceId, [created]);
  return getFeedback(workspaceId, created.id);
}

export async function updateFeedback(workspaceId: string, id: string, input: UpdateFeedbackInput): Promise<FeedbackDto> {
  const existing = await findFeedback(workspaceId, id);
  const updated = await db.feedback.update({
    where: { id: existing.id },
    data: { status: input.status, customerLabel: input.customerLabel },
    include: feedbackInclude,
  });
  return toFeedbackDto(updated);
}

export async function deleteFeedback(workspaceId: string, id: string): Promise<void> {
  const existing = await findFeedback(workspaceId, id);
  await db.feedback.delete({ where: { id: existing.id } }); // theme links + embedding cascade
}

// ---- CSV import ----

const importDateFmt = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

async function findImportByHash(workspaceId: string, fileHash: string) {
  return db.import.findUnique({
    where: { workspaceId_fileHash: { workspaceId, fileHash } },
    select: { fileName: true, createdAt: true },
  });
}

function alreadyImported(existing: { fileName: string; createdAt: Date } | null): AppError {
  const when = existing ? ` as "${existing.fileName}" on ${importDateFmt.format(existing.createdAt)}` : "";
  return conflict(`This file was already imported${when}. To import it again, undo that import first.`);
}

/** How many of these texts match feedback already in the workspace. Different customers can write the same words, so this only warns. */
async function countExistingContent(workspaceId: string, contents: string[]): Promise<number> {
  const existing = await db.feedback.findMany({
    where: { workspaceId, content: { in: [...new Set(contents)] } },
    distinct: ["content"],
    select: { content: true },
  });
  const known = new Set(existing.map((e) => e.content));
  return contents.filter((c) => known.has(c)).length;
}

type CsvFile = { name: string; bytes: Uint8Array };

const hashOf = (file: CsvFile) => createHash("sha256").update(file.bytes).digest("hex");

/** Parses the file and applies the row limits. Headers keep their original names. */
function readCsv(file: CsvFile) {
  const csvText = new TextDecoder().decode(file.bytes);
  const parsed = Papa.parse<Record<string, string>>(csvText.replace(/^\uFEFF/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
  });
  // Unnamed columns (often a trailing comma) can't be mapped. Papa renames repeats of them to "_1", "_2"...
  const renamed: Record<string, string> = parsed.meta.renamedHeaders ?? {};
  const headers = (parsed.meta.fields ?? []).filter((h) => h !== "" && renamed[h] !== "");

  if (headers.length === 0) throw badRequest("CSV must have a header row.");
  if (parsed.data.length === 0) throw badRequest("CSV has no data rows.");
  if (parsed.data.length > IMPORT_MAX_ROWS) {
    throw badRequest(`CSV has ${parsed.data.length} rows; the limit is ${IMPORT_MAX_ROWS} per import.`);
  }

  const rowErrors = new Map<number, string>();
  for (const e of parsed.errors) {
    if (typeof e.row === "number") rowErrors.set(e.row, `could not parse row: ${e.message}`);
  }
  return { headers, rows: parsed.data, rowErrors };
}

const PREVIEW_ROWS = 3;
const PREVIEW_CELL_CHARS = 200;
/** The analyst is waiting, so a slow AI falls back to choosing by hand. */
const SUGGEST_TIMEOUT_MS = 20_000;

/**
 * Reads the file and suggests a column mapping: known names first, then one AI suggestion. Saves nothing.
 * `beforeAi` runs only if the AI is needed; if it throws (AI limit reached), the analyst maps by hand.
 */
export async function previewFeedbackCsv(
  workspaceId: string,
  file: CsvFile,
  beforeAi?: () => Promise<void>,
): Promise<ImportPreview> {
  const previous = await findImportByHash(workspaceId, hashOf(file));
  if (previous) throw alreadyImported(previous);

  const { headers, rows, rowErrors } = readCsv(file);
  const sampleRows = rows
    .filter((_, i) => !rowErrors.has(i))
    .slice(0, PREVIEW_ROWS)
    .map((row) => Object.fromEntries(headers.map((h) => [h, (row[h] ?? "").trim().slice(0, PREVIEW_CELL_CHARS)])));
  const base = { headers, rowCount: rows.length, sampleRows };

  const known = matchKnownColumns(headers);
  if (known.content) return { ...base, mapping: known, source: "known" };

  let timer: NodeJS.Timeout | undefined;
  try {
    await beforeAi?.();
    const suggested = await Promise.race([
      suggestColumnMapping(headers, sampleRows),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), SUGGEST_TIMEOUT_MS);
      }),
    ]);
    if (suggested.content) return { ...base, mapping: suggested, source: "ai" };
  } catch (err) {
    console.error("[import] no AI column suggestion:", err instanceof Error ? err.message : "unknown error");
  } finally {
    clearTimeout(timer);
  }
  return { ...base, mapping: known, source: "manual" };
}

/** Without a mapping, only the exact column names (content, channel, customer_label, created_at) are read. */
export async function importFeedbackCsv(
  workspaceId: string,
  uploadedById: string,
  file: CsvFile,
  options: ImportOptions = {},
): Promise<ImportResult> {
  const fileHash = hashOf(file);
  const previous = await findImportByHash(workspaceId, fileHash);
  if (previous) throw alreadyImported(previous);

  const { headers, rows, rowErrors } = readCsv(file);
  const mapping = options.mapping ?? matchExactColumns(headers);
  // The browser can send anything, so the mapping is checked against the real file again.
  const problem = mappingProblem(mapping, headers);
  if (problem) throw badRequest(problem);
  if (!mapping.content) {
    throw badRequest('CSV must have a "content" column, or a mapping that says which column holds the feedback text.');
  }

  const errors: ImportResult["errors"] = [];
  const valid: Prisma.FeedbackCreateManyInput[] = [];
  const importId = randomUUID();

  rows.forEach((raw, index) => {
    const row = index + 2; // +1 for the header line, +1 for 1-based numbering
    const parseError = rowErrors.get(index);
    if (parseError) {
      errors.push({ row, message: parseError });
      return;
    }
    const result = importRowSchema.safeParse(applyMapping(raw, mapping, options.defaultChannel));
    if (!result.success) {
      errors.push({ row, message: result.error.issues.map((i) => i.message).join("; ") });
      return;
    }
    valid.push({
      workspaceId,
      importId,
      content: result.data.content,
      channel: result.data.channel,
      customerLabel: result.data.customer_label,
      extraFields: extraFieldsFor(raw, mapping, headers),
      ...(result.data.created_at ? { createdAt: result.data.created_at } : {}),
      classificationStatus: "PENDING",
    });
  });

  // Nothing usable: don't record the import, so the file isn't blocked from a second try.
  if (valid.length === 0) return { importId: null, imported: 0, duplicates: 0, failed: errors.length, errors };

  const duplicates = await countExistingContent(workspaceId, valid.map((v) => v.content));
  try {
    // Batch transaction (not interactive): the import and its rows land together or not at all.
    const [, created] = await db.$transaction([
      db.import.create({ data: { id: importId, workspaceId, uploadedById, fileName: file.name.slice(0, 255), fileHash } }),
      db.feedback.createMany({ data: valid }),
    ]);
    return { importId, imported: created.count, duplicates, failed: errors.length, errors };
  } catch (err) {
    // Two uploads of the same file racing: the unique index lets only one through.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw alreadyImported(await findImportByHash(workspaceId, fileHash));
    }
    throw err;
  }
}

// ---- Simulator ----

export async function simulateFeedback(workspaceId: string, input: SimulateFeedbackInput) {
  const now = Date.now();
  const data: Prisma.FeedbackCreateManyInput[] = Array.from({ length: input.count }, () => {
    const g = generateFeedback(Math.random, { channel: input.channel });
    return {
      workspaceId,
      content: g.content,
      channel: g.channel,
      customerLabel: g.customerLabel,
      sourceRef: g.sourceRef,
      // spread across the last ~6 hours so the feed looks live
      createdAt: new Date(now - Math.floor(Math.random() * 6 * 3_600_000)),
      classificationStatus: "PENDING",
    };
  });
  const created = await db.feedback.createManyAndReturn({ data, select: { id: true } });
  return { created: created.length, ids: created.map((c) => c.id) };
}

// ---- Classification + embedding pipeline ----

async function saveClassification(workspaceId: string, feedbackId: string, result: Classification): Promise<void> {
  // Sequential per item: resolveThemes may create themes, and parallel creates could race.
  const links = await resolveThemes(workspaceId, result.themes);
  const linkWrites = await themeLinkWrites(workspaceId, feedbackId, links);
  await db.$transaction([
    ...linkWrites,
    db.feedback.update({
      where: { id: feedbackId },
      data: {
        sentiment: result.sentiment,
        sentimentScore: result.sentimentScore,
        featureArea: result.featureArea,
        aiRationale: result.rationale,
      },
    }),
  ]);
}

export type ProcessOutcome = { succeeded: string[]; failed: string[] };

/** The row was deleted (e.g. its import was undone) while the AI was working on it. */
function isRowGone(err: unknown): boolean {
  if (err instanceof AppError) return err.code === "NOT_FOUND";
  // P2025: the update found no row. P2003: a theme link points at a feedback row that no longer exists.
  return err instanceof Prisma.PrismaClientKnownRequestError && (err.code === "P2025" || err.code === "P2003");
}

/** Promise.allSettled with at most `limit` calls in flight (free-tier LLMs have low per-minute quotas). */
async function settledWithLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

type ItemToProcess = { id: string; content: string; classificationStatus?: ClassificationStatus };

/**
 * One result per item, in order; null means the AI gave no usable answer. Items share an LLM call, except those that
 * failed before: one review the AI refuses can fail its whole call, so a retry goes alone and can't hold others back.
 */
async function classifyItems(items: ItemToProcess[], themeNames: string[]): Promise<(Classification | null)[]> {
  const retries = items.filter((i) => i.classificationStatus === "FAILED");
  const calls = [...planBatches(items.filter((i) => i.classificationStatus !== "FAILED")), ...retries.map((i) => [i])];
  const settled = await settledWithLimit(calls, env.AI_CONCURRENCY, async (call) =>
    call.length === 1
      ? [await classifyFeedback(call[0].content, themeNames)]
      : classifyFeedbackBatch(call.map((i) => i.content), themeNames),
  );
  const byId = new Map<string, Classification | null>();
  settled.forEach((result, c) => {
    if (result.status === "fulfilled") calls[c].forEach((item, i) => byId.set(item.id, result.value[i]));
  });
  return items.map((i) => byId.get(i.id) ?? null);
}

/**
 * Classifies (about 10 items per LLM call) then embeds (one batched Voyage call). An item is DONE only
 * when both steps succeed; otherwise FAILED, keeping any earlier classification it had. Items deleted
 * while this runs are skipped: they count as neither.
 */
export async function processItems(workspaceId: string, items: ItemToProcess[]): Promise<ProcessOutcome> {
  if (items.length === 0) return { succeeded: [], failed: [] };

  const themeNames = (
    await db.theme.findMany({ where: { workspaceId }, select: { name: true }, orderBy: { name: "asc" } })
  ).map((t) => t.name);

  const results = await classifyItems(items, themeNames);

  const failed: string[] = [];
  const classified: { id: string; content: string }[] = [];
  for (let i = 0; i < items.length; i++) {
    const result = results[i];
    if (!result) {
      failed.push(items[i].id);
      continue;
    }
    try {
      await saveClassification(workspaceId, items[i].id, result);
      classified.push(items[i]);
    } catch (err) {
      if (isRowGone(err)) continue;
      console.error("[classify] failed to save classification", err instanceof Error ? err.message : err);
      failed.push(items[i].id);
    }
  }

  const succeeded: string[] = [];
  if (classified.length) {
    try {
      const vectors = await embedTexts(classified.map((c) => c.content), "document");
      for (let i = 0; i < classified.length; i++) {
        const ok = await storeEmbedding(workspaceId, classified[i].id, vectors[i]);
        if (ok) succeeded.push(classified[i].id); // false: the row was deleted meanwhile
      }
    } catch {
      failed.push(...classified.map((c) => c.id));
    }
  }

  const now = new Date();
  if (succeeded.length) {
    await db.feedback.updateMany({
      where: { id: { in: succeeded }, workspaceId },
      data: { classificationStatus: "DONE", classifiedAt: now },
    });
  }
  if (failed.length) {
    await db.feedback.updateMany({ where: { id: { in: failed }, workspaceId }, data: { classificationStatus: "FAILED" } });
  }
  return { succeeded, failed };
}

/** POST /api/feedback/[id]/classify: re-run classification + embedding now; replaces theme links. */
export async function reclassifyFeedback(workspaceId: string, id: string): Promise<FeedbackDto> {
  const item = await findFeedback(workspaceId, id);
  const outcome = await processItems(workspaceId, [{ id: item.id, content: item.content }]);
  if (outcome.failed.length) {
    throw aiUnavailable("Classification failed because the AI service is unavailable. The item is marked FAILED and will be retried.");
  }
  return getFeedback(workspaceId, id);
}

function pendingWhere(workspaceId: string, failedBefore: Date): Prisma.FeedbackWhereInput {
  return {
    workspaceId,
    OR: [{ classificationStatus: "PENDING" }, { classificationStatus: "FAILED", updatedAt: { lt: failedBefore } }],
  };
}

/**
 * Processes the next batch of PENDING (and cooled-down FAILED) items.
 * `failedBefore` lets the backfill script retry each FAILED item once per run.
 */
export async function processPending(
  workspaceId: string,
  failedBefore: Date = new Date(Date.now() - FAILED_RETRY_COOLDOWN_MS),
) {
  const items = await db.feedback.findMany({
    where: pendingWhere(workspaceId, failedBefore),
    orderBy: [{ classificationStatus: "asc" }, { createdAt: "asc" }], // enum order PENDING < DONE < FAILED
    take: PROCESS_BATCH_SIZE,
    select: { id: true, content: true, classificationStatus: true },
  });
  const outcome = await processItems(workspaceId, items);
  const remaining = await db.feedback.count({ where: pendingWhere(workspaceId, failedBefore) });
  return { processed: outcome.succeeded.length, failed: outcome.failed.length, remaining };
}
