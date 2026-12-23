/**
 * Times both routes of Ask LOOP's search, to choose EXACT_SEARCH_MAX_ROWS in lib/search.ts.
 * The vectors are made up but clustered by topic, as real reviews are: with plain random ones every row is about as far
 * away as any other, and "nearest" means little. "index used" says whether Postgres chose HNSW for the approximate
 * query: on small tables it prefers a plain sort, and then both columns time the same thing.
 * It drops and rebuilds the HNSW index and writes thousands of rows to a throwaway workspace, so it only runs on a
 * local database.
 *
 *   npx tsx --conditions=react-server --env-file=.env scripts/bench-search.ts 5000 10000 20000
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { searchApproximate, searchExact } from "@/lib/search";

const DIMENSIONS = 1024;
const TOPICS = 40;
const RUNS = 15;
const LIMIT = 12;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
/** A topic's centre plus noise. addRows uses the same formula in SQL. */
const topicVector = (topic: number) =>
  Array.from({ length: DIMENSIONS }, (_, d) => Math.sin(topic * 12.9898 + (d + 1) * (topic + 1) * 0.78233) + 2 * (Math.random() - 0.5));

async function timed<T>(run: () => Promise<T>): Promise<[number, T]> {
  const start = performance.now();
  const result = await run();
  return [performance.now() - start, result];
}

/** The vectors are made in SQL: sending thousands of them over the wire would take most of the run. */
async function addRows(workspaceId: string, from: number, to: number) {
  await db.$executeRaw(Prisma.sql`
    WITH new_rows AS (
      INSERT INTO "Feedback" ("id", "workspaceId", "content", "channel", "updatedAt")
      SELECT ${workspaceId} || '-' || i, ${workspaceId}, 'bench ' || i, 'OTHER', now() FROM generate_series(${from}::int, ${to}::int) i
      RETURNING "id", split_part("content", ' ', 2)::int % ${TOPICS}::int AS "topic"
    )
    INSERT INTO "Embedding" ("id", "feedbackId", "workspaceId", "model", "vector")
    SELECT n."id", n."id", ${workspaceId}, 'bench',
           (SELECT array_agg(sin(n."topic" * 12.9898 + d * (n."topic" + 1) * 0.78233) + 2 * (random() - 0.5) ORDER BY d)
            FROM generate_series(1, ${DIMENSIONS}::int) d)::vector
    FROM new_rows n`);
}

/** Same shape as searchApproximate's query. */
async function usesIndex(workspaceId: string, vector: number[]): Promise<boolean> {
  const vec = `[${vector.join(",")}]`;
  const plan = await db.$queryRaw<unknown[]>(Prisma.sql`
    EXPLAIN SELECT f."id" FROM "Embedding" e JOIN "Feedback" f ON f."id" = e."feedbackId"
    WHERE f."workspaceId" = ${workspaceId} AND e."workspaceId" = ${workspaceId}
    ORDER BY e."vector" <=> ${vec}::vector LIMIT ${LIMIT}`);
  return JSON.stringify(plan).includes("Embedding_vector_hnsw_idx");
}

const dropIndex = () => db.$executeRaw`DROP INDEX IF EXISTS "Embedding_vector_hnsw_idx"`;
const buildIndex = () =>
  db.$executeRaw`CREATE INDEX IF NOT EXISTS "Embedding_vector_hnsw_idx" ON "Embedding" USING hnsw ("vector" vector_cosine_ops)`;

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "").hostname;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("Point DATABASE_URL at a local database first.");
  const sizes = process.argv.slice(2).map(Number).sort((a, b) => a - b);
  if (sizes.length === 0 || sizes.some((n) => !Number.isInteger(n) || n < 1)) throw new Error("Pass row counts, e.g. 5000 10000 20000");

  const id = randomUUID();
  await db.workspace.create({ data: { id, name: "Search benchmark" } });
  // The default 64 MB holds about 14,000 vectors; past that, building the index becomes many times slower.
  await db.$executeRaw`SET maintenance_work_mem = '512MB'`;
  try {
    let rows = 0;
    console.log("rows    exact (ms)  approximate (ms)  index used  same top results  index build (s)");
    for (const size of sizes) {
      await dropIndex(); // adding rows is far quicker without it
      while (rows < size) {
        const to = Math.min(rows + 250, size);
        await addRows(id, rows + 1, to);
        rows = to;
      }
      const [buildMs] = await timed(buildIndex);
      await db.$executeRaw`ANALYZE "Feedback"`;
      await db.$executeRaw`ANALYZE "Embedding"`;

      const exactMs: number[] = [];
      const approximateMs: number[] = [];
      let shared = 0;
      for (let i = 0; i <= RUNS; i++) {
        const query = topicVector(i % TOPICS);
        const [a, exact] = await timed(() => searchExact(id, query, {}, LIMIT));
        const [b, approximate] = await timed(() => searchApproximate(id, query, {}, LIMIT));
        if (i === 0) continue; // warm-up
        exactMs.push(a);
        approximateMs.push(b);
        const ids = new Set(exact.map((r) => r.id));
        shared += approximate.filter((r) => ids.has(r.id)).length;
      }
      const index = (await usesIndex(id, topicVector(0))) ? "yes" : "no";
      const overlap = `${Math.round((shared / (RUNS * LIMIT)) * 100)}%`;
      console.log(
        [String(size).padEnd(8), median(exactMs).toFixed(0).padEnd(12), median(approximateMs).toFixed(0).padEnd(18), index.padEnd(12), overlap.padEnd(18), (buildMs / 1000).toFixed(0)].join(""),
      );
    }
  } finally {
    await db.workspace.delete({ where: { id } });
    await buildIndex();
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
