/** Every table must have row-level security on, or Supabase's public Data API can read it. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PRISMA = join(process.cwd(), "prisma");
const DIR = join(PRISMA, "migrations");
const sql = readdirSync(DIR)
  .filter((name) => statSync(join(DIR, name)).isDirectory())
  .sort()
  .map((name) => readFileSync(join(DIR, name, "migration.sql"), "utf8"))
  .join("\n");
const models = [...readFileSync(join(PRISMA, "schema.prisma"), "utf8").matchAll(/^model (\w+) \{/gm)].map((m) => m[1]);

describe("row-level security", () => {
  it("found the models (guards against a vacuous pass)", () => expect(models).toContain("User"));

  it.each(models)("%s has RLS enabled in a migration", (model) => {
    expect(sql).toContain(`ALTER TABLE "${model}" ENABLE ROW LEVEL SECURITY;`);
  });

  it("no migration turns RLS off or drops the vector index", () => {
    expect(sql).not.toMatch(/DISABLE ROW LEVEL SECURITY/i);
    expect(sql).not.toMatch(/DROP INDEX[^;]*Embedding_vector_hnsw_idx/i);
  });
});
