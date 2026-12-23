/** File and date selection: parsing, the SQL it becomes, and what each analysis does with it. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
  theme: { findMany: vi.fn() },
  report: { findUnique: vi.fn(), findFirst: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ db: dbMock }));

import { importFilterLabel } from "@/components/app/import-filter";
import { scopeWhereSql } from "@/lib/scope-sql";
import { EXACT_SEARCH_MAX_ROWS, searchSimilarFeedback } from "@/lib/search";
import { getThemeTrends } from "@/lib/services/themes";
import { feedbackFiltersSchema } from "@/lib/validators/feedback";
import { askSchema } from "@/lib/validators/insights";
import { trendsQuerySchema } from "@/lib/validators/themes";

beforeEach(() => vi.resetAllMocks());

describe("parsing", () => {
  it("query strings take comma-separated ids, without blanks or repeats", () => {
    expect(feedbackFiltersSchema.parse({ importIds: "a, b,,a,none" }).importIds).toEqual(["a", "b", "none"]);
    expect(feedbackFiltersSchema.safeParse({ importIds: "," }).success).toBe(false);
    expect(feedbackFiltersSchema.safeParse({ importIds: Array.from({ length: 51 }, (_, i) => i).join(",") }).success).toBe(false);
  });

  it("trends need both dates, in order, and at most a year", () => {
    const ok = (q: object) => trendsQuerySchema.safeParse(q).success;
    expect(ok({ from: "2026-01-01", to: "2026-12-31" })).toBe(true);
    expect(ok({ from: "2026-01-01" })).toBe(false);
    expect(ok({ from: "2026-02-01", to: "2026-01-01" })).toBe(false);
    expect(ok({ from: "2024-01-01", to: "2026-01-01" })).toBe(false);
  });

  it("Ask LOOP still works without a selection and rejects an empty one", () => {
    expect(askSchema.parse({ question: "Why?!" })).toEqual({ question: "Why?!" });
    expect(askSchema.safeParse({ question: "Why?!", importIds: [] }).success).toBe(false);
  });
});

describe("scopeWhereSql", () => {
  it("always filters on the workspace, and passes ids as parameters", () => {
    const sql = scopeWhereSql("ws1", { importIds: ["a", "b", "none"] });
    expect(sql.sql).toBe('f."workspaceId" = ? AND (f."importId" IN (?,?) OR f."importId" IS NULL)');
    expect(sql.values).toEqual(["ws1", "a", "b"]);
    expect(scopeWhereSql("ws1", {}).sql).toBe('f."workspaceId" = ?');
  });
});

describe("search route", () => {
  it("compares every row up to the limit, and uses the index above it", async () => {
    dbMock.$queryRaw.mockResolvedValueOnce([{ n: EXACT_SEARCH_MAX_ROWS }]).mockResolvedValue([]);
    await searchSimilarFeedback("ws1", [1]);
    expect(dbMock.$transaction).not.toHaveBeenCalled();

    dbMock.$queryRaw.mockResolvedValueOnce([{ n: EXACT_SEARCH_MAX_ROWS + 1 }]);
    dbMock.$transaction.mockResolvedValue([0, []]);
    await searchSimilarFeedback("ws1", [1]);
    expect(dbMock.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe("trends", () => {
  const run = async (importIds: string[] | undefined, previous: number) => {
    const total = 20 + previous;
    dbMock.theme.findMany.mockResolvedValue([{ id: "t1", name: "Billing", color: "#fff" }]);
    dbMock.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ themeId: "t1", current: 20, previous, total }])
      .mockResolvedValueOnce([{ found: previous > 0 }]);
    return getThemeTrends("ws1", { ...trendsQuerySchema.parse({}), importIds });
  };

  it("a file with no earlier data isn't a spike; with earlier data it is", async () => {
    const fresh = await run(["a"], 0);
    expect(fresh.comparable).toBe(false);
    expect(fresh.themes[0].isSpiking).toBe(false);
    const compared = await run(["a"], 2);
    expect(compared.comparable).toBe(true);
    expect(compared.themes[0].isSpiking).toBe(true);
  });

  it("without a selection, a theme that appears from nothing still counts as a spike", async () => {
    expect((await run(undefined, 0)).themes[0].isSpiking).toBe(true);
  });
});

describe("importFilterLabel", () => {
  it("names one file and counts several", () => {
    expect(importFilterLabel([])).toBe("All feedback");
    expect(importFilterLabel(["a"], [{ id: "a", fileName: "sept.csv" }])).toBe("sept.csv");
    expect(importFilterLabel(["none"])).toBe("Not from a file");
    expect(importFilterLabel(["a", "b", "none"])).toBe("2 files + not from a file");
  });
});
