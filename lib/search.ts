import "server-only";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "./db";
import { env } from "./env";
import { aiUnavailable } from "./http";
import { scopeWhereSql, type FeedbackScope } from "./scope-sql";

const VOYAGE_URL = "https://api.voyageai.com/v1/embeddings";
/** Matches the tagging batch, so tagging one batch needs one Voyage call. */
export const EMBED_BATCH_SIZE = 10;
/** Matches below this cosine similarity are treated as unrelated to the question. */
export const MIN_SIMILARITY = 0.3;
export const ASK_TOP_K = 12;
/**
 * Up to this many selected rows, compare the question with every one. Above it, use the HNSW index.
 * Exact search time grows with the rows (about 60 ms here, 120 ms at 20,000): see scripts/bench-search.ts.
 */
export const EXACT_SEARCH_MAX_ROWS = 10_000;

const voyageResponseSchema = z.object({
  data: z.array(z.object({ embedding: z.array(z.number()), index: z.number().int() })),
});

type InputType = "document" | "query";

async function embedBatch(texts: string[], inputType: InputType): Promise<number[][]> {
  let res: Response;
  try {
    res = await fetch(VOYAGE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.VOYAGE_API_KEY}` },
      body: JSON.stringify({
        model: env.EMBEDDING_MODEL,
        input: texts,
        input_type: inputType,
        output_dimension: env.EMBEDDING_DIMENSIONS,
      }),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch (err) {
    console.error("[embeddings] Voyage request failed:", err instanceof Error ? err.message : "unknown error");
    throw aiUnavailable("The embedding service is unavailable right now. Please try again shortly.");
  }
  if (!res.ok) {
    console.error(`[embeddings] Voyage returned status=${res.status}`);
    throw aiUnavailable("The embedding service is unavailable right now. Please try again shortly.");
  }
  const parsed = voyageResponseSchema.safeParse(await res.json());
  if (!parsed.success || parsed.data.data.length !== texts.length) {
    console.error("[embeddings] unexpected Voyage response shape");
    throw aiUnavailable("The embedding service returned an unexpected response.");
  }
  const vectors = [...parsed.data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  if (vectors.some((v) => v.length !== env.EMBEDDING_DIMENSIONS)) {
    console.error("[embeddings] dimension mismatch from Voyage");
    throw aiUnavailable("The embedding service returned vectors of the wrong size.");
  }
  return vectors;
}

/** Embeds texts in batches of up to EMBED_BATCH_SIZE per Voyage call. */
export async function embedTexts(texts: string[], inputType: InputType): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    out.push(...(await embedBatch(texts.slice(i, i + EMBED_BATCH_SIZE), inputType)));
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const [vector] = await embedBatch([text], "query");
  return vector;
}

function toVectorLiteral(vector: number[]): string {
  return `[${vector.map((n) => (Number.isFinite(n) ? n : 0)).join(",")}]`;
}

/**
 * Upserts the embedding for one feedback row. The INSERT ... SELECT only matches a feedback row
 * inside the given workspace, so a foreign id writes nothing.
 */
export async function storeEmbedding(workspaceId: string, feedbackId: string, vector: number[]): Promise<boolean> {
  const written = await db.$executeRaw`
    INSERT INTO "Embedding" ("id", "feedbackId", "workspaceId", "vector", "model", "createdAt")
    SELECT gen_random_uuid()::text, f."id", f."workspaceId", ${toVectorLiteral(vector)}::vector, ${env.EMBEDDING_MODEL}, NOW()
    FROM "Feedback" f
    WHERE f."id" = ${feedbackId} AND f."workspaceId" = ${workspaceId}
    ON CONFLICT ("feedbackId") DO UPDATE
      SET "vector" = EXCLUDED."vector", "model" = EXCLUDED."model", "createdAt" = NOW()`;
  return written > 0;
}

export type SimilarFeedback = {
  id: string;
  content: string;
  channel: string;
  customerLabel: string | null;
  createdAt: Date;
  similarity: number;
};

/** Rows with an embedding in the selection, counted only as far as the exact-search limit. */
async function isSmallSelection(workspaceId: string, scope: FeedbackScope): Promise<boolean> {
  const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT COUNT(*)::int AS "n" FROM (
      SELECT 1 FROM "Feedback" f JOIN "Embedding" e ON e."feedbackId" = f."id"
      WHERE ${scopeWhereSql(workspaceId, scope)} AND e."workspaceId" = ${workspaceId}
      LIMIT ${EXACT_SEARCH_MAX_ROWS + 1}
    ) selected`);
  return (rows[0]?.n ?? 0) <= EXACT_SEARCH_MAX_ROWS;
}

/**
 * Exact: filter first, then measure every selected row. MATERIALIZED stops Postgres from folding the filter into
 * an HNSW scan, which looks at the nearest rows of every workspace and can filter most of them away.
 */
export async function searchExact(
  workspaceId: string,
  queryVector: number[],
  scope: FeedbackScope,
  limit: number,
): Promise<SimilarFeedback[]> {
  const vec = toVectorLiteral(queryVector);
  return db.$queryRaw<SimilarFeedback[]>(Prisma.sql`
    WITH scored AS MATERIALIZED (
      SELECT f."id", e."vector" <=> ${vec}::vector AS "distance"
      FROM "Feedback" f
      JOIN "Embedding" e ON e."feedbackId" = f."id"
      WHERE ${scopeWhereSql(workspaceId, scope)} AND e."workspaceId" = ${workspaceId}
    ), nearest AS (
      SELECT "id", "distance" FROM scored ORDER BY "distance" LIMIT ${limit}
    )
    SELECT f."id", f."content", f."channel"::text AS "channel", f."customerLabel", f."createdAt",
           (1 - n."distance")::float8 AS "similarity"
    FROM nearest n
    JOIN "Feedback" f ON f."id" = n."id" AND f."workspaceId" = ${workspaceId}
    ORDER BY n."distance"`);
}

/**
 * Approximate: HNSW, for large selections. The iterative scan (pgvector 0.8+) keeps reading the index until enough
 * rows pass the filter. SET LOCAL ends with the transaction, so it can't leak to other requests on the pooler.
 */
export async function searchApproximate(
  workspaceId: string,
  queryVector: number[],
  scope: FeedbackScope,
  limit: number,
): Promise<SimilarFeedback[]> {
  const vec = toVectorLiteral(queryVector);
  const [, rows] = await db.$transaction([
    db.$executeRaw`SET LOCAL hnsw.iterative_scan = strict_order`,
    db.$queryRaw<SimilarFeedback[]>(Prisma.sql`
      SELECT f."id", f."content", f."channel"::text AS "channel", f."customerLabel", f."createdAt",
             (1 - (e."vector" <=> ${vec}::vector))::float8 AS "similarity"
      FROM "Embedding" e
      JOIN "Feedback" f ON f."id" = e."feedbackId"
      WHERE ${scopeWhereSql(workspaceId, scope)} AND e."workspaceId" = ${workspaceId}
      ORDER BY e."vector" <=> ${vec}::vector
      LIMIT ${limit}`),
  ]);
  return rows;
}

/** Nearest feedback to a question within one workspace and scope, dropping weak matches. */
export async function searchSimilarFeedback(
  workspaceId: string,
  queryVector: number[],
  scope: FeedbackScope = {},
  limit = ASK_TOP_K,
  minSimilarity = MIN_SIMILARITY,
): Promise<SimilarFeedback[]> {
  const search = (await isSmallSelection(workspaceId, scope)) ? searchExact : searchApproximate;
  const rows = await search(workspaceId, queryVector, scope, limit);
  return rows.filter((r) => r.similarity >= minSimilarity);
}
