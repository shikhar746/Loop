/**
 * Times both routes of Ask LOOP's search on random vectors, to choose EXACT_SEARCH_MAX_ROWS in lib/search.ts.
 * On small sizes Postgres may answer the "approximate" query with a plain sort instead of the HNSW index. 100% the same
 * results on random vectors is a sign of that: check with EXPLAIN before moving the limit.
 * It writes thousands of rows to a throwaway workspace and deletes them, so it only runs on a local database.
 *
 *   npx tsx --conditions=react-server --env-file=.env scripts/bench-search.ts 1000 5000 10000
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { searchApproximate, searchExact } from "@/lib/search";

const DIMENSIONS = 1024;
const RUNS = 5;
const LIMIT = 12;

const randomVector = () => Array.from({ length: DIMENSIONS }, () => Math.random() - 0.5);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function timed<T>(run: () => Promise<T>): Promise<[number, T]> {
  const start = performance.now();
  const result = await run();
  return [performance.now() - start, result];
}

/** Random vectors are made in SQL: sending thousands of them over the wire would take most of the run. */
async function addRows(workspaceId: string, count: number) {
  await db.$executeRaw(Prisma.sql`
    WITH new_rows AS (
      INSERT INTO "Feedback" ("id", "workspaceId", "content", "channel", "updatedAt")
      SELECT gen_random_uuid()::text, ${workspaceId}, 'bench ' || i, 'OTHER', now() FROM generate_series(1, ${count}::int) i
      RETURNING "id"
    )
    INSERT INTO "Embedding" ("id", "feedbackId", "workspaceId", "model", "vector")
    SELECT gen_random_uuid()::text, n."id", ${workspaceId}, 'bench',
           (SELECT array_agg(random() - 0.5) FROM generate_series(1, ${DIMENSIONS}::int) d WHERE n."id" IS NOT NULL)::vector
    FROM new_rows n`);
}

async function main() {
  const host = new URL(process.env.DATABASE_URL ?? "").hostname;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("Point DATABASE_URL at a local database first.");
  const sizes = process.argv.slice(2).map(Number).sort((a, b) => a - b);
  if (sizes.length === 0 || sizes.some((n) => !Number.isInteger(n) || n < 1)) throw new Error("Pass row counts, e.g. 1000 5000 10000");

  const id = randomUUID();
  await db.workspace.create({ data: { id, name: "Search benchmark" } });
  try {
    let rows = 0;
    console.log("rows    exact (ms)  approximate (ms)  same top results");
    for (const size of sizes) {
      while (rows < size) {
        const batch = Math.min(250, size - rows);
        await addRows(id, batch);
        rows += batch;
      }
      await db.$executeRaw`ANALYZE "Embedding"`;
      const exactMs: number[] = [];
      const approximateMs: number[] = [];
      let shared = 0;
      for (let i = 0; i < RUNS; i++) {
        const query = randomVector();
        const [a, exact] = await timed(() => searchExact(id, query, {}, LIMIT));
        const [b, approximate] = await timed(() => searchApproximate(id, query, {}, LIMIT));
        exactMs.push(a);
        approximateMs.push(b);
        const ids = new Set(exact.map((r) => r.id));
        shared += approximate.filter((r) => ids.has(r.id)).length;
      }
      const overlap = `${Math.round((shared / (RUNS * LIMIT)) * 100)}%`;
      console.log(`${String(size).padEnd(8)}${median(exactMs).toFixed(0).padEnd(12)}${median(approximateMs).toFixed(0).padEnd(18)}${overlap}`);
    }
  } finally {
    await db.workspace.delete({ where: { id } });
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
