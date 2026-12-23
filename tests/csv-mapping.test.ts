/** CSV column mapping: name matching, validation, preview fallbacks and the mapped import. Prisma and the AI are mocked. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => ({
  import: { findUnique: vi.fn(), create: vi.fn() },
  feedback: { findMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(),
}));
const aiMock = vi.hoisted(() => ({ suggestColumnMapping: vi.fn(), classifyFeedback: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/ai", () => aiMock);
vi.mock("@/lib/ai-batch", () => ({ BATCH_MAX_REVIEWS: 10 }));

import { columnMappingSchema, EXTRA_MAX_CHARS, extraFieldsFor, mappingProblem, matchKnownColumns } from "@/lib/csv-mapping";
import { importFeedbackCsv, previewFeedbackCsv } from "@/lib/services/feedback";
import { importOptionsSchema } from "@/lib/validators/feedback";

const csv = (text: string) => ({ name: "reviews.csv", bytes: new TextEncoder().encode(text) });
const map = (m: Partial<{ content: string; channel: string; customer_label: string; created_at: string }>) => ({
  content: "", channel: null, customer_label: null, created_at: null, ...m,
});
const savedRows = () => dbMock.feedback.createMany.mock.calls[0][0].data;

beforeEach(() => {
  vi.resetAllMocks();
  dbMock.import.findUnique.mockResolvedValue(null);
  dbMock.feedback.findMany.mockResolvedValue([]);
  dbMock.$transaction.mockResolvedValue([{}, { count: 1 }]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("matchKnownColumns", () => {
  it("matches the usual names whatever their case and spacing", () => {
    for (const h of ["content", "Contents", "REVIEW", "comment", "Review Text"]) expect(matchKnownColumns([h, "x"]).content).toBe(h);
    expect(matchKnownColumns(["Created At", "Customer-Label"])).toMatchObject({ created_at: "Created At", customer_label: "Customer-Label" });
  });

  it("prefers the exact name, and doesn't guess between two synonyms", () => {
    expect(matchKnownColumns(["review", "content"]).content).toBe("content");
    expect(matchKnownColumns(["review", "comment"]).content).toBeNull();
  });
});

describe("mapping validation", () => {
  it("rejects columns that aren't in the file or are used twice", () => {
    expect(mappingProblem(map({ content: "nope" }), ["a", "b"])).toMatch(/no column named "nope"/);
    expect(mappingProblem(map({ content: "a", channel: "a" }), ["a", "b"])).toMatch(/more than once/);
    expect(mappingProblem(map({ content: "a", channel: "b" }), ["a", "b"])).toBeNull();
    expect(columnMappingSchema.safeParse(map({ content: "a", channel: "a" })).success).toBe(false);
  });

  it("parses the multipart JSON field; bad JSON is a validation error, not a crash", () => {
    expect(importOptionsSchema.parse({ mapping: JSON.stringify(map({ content: "a" })) }).mapping?.content).toBe("a");
    expect(importOptionsSchema.safeParse({ mapping: "{oops" }).success).toBe(false);
    expect(importOptionsSchema.safeParse({ mapping: "null" }).success).toBe(false);
    expect(importOptionsSchema.parse({})).toEqual({});
  });
});

describe("previewFeedbackCsv", () => {
  it("makes no AI call when the feedback column is known", async () => {
    const p = await previewFeedbackCsv("ws1", csv("review,stars\nGreat,5\n"));
    expect(p).toMatchObject({ source: "known", rowCount: 1, headers: ["review", "stars"], mapping: { content: "review" } });
    expect(aiMock.suggestColumnMapping).not.toHaveBeenCalled();
  });

  it("asks the AI once, with at most 3 shortened sample rows", async () => {
    aiMock.suggestColumnMapping.mockResolvedValue(map({ content: "contexts" }));
    const p = await previewFeedbackCsv("ws1", csv(`contexts,id\n${"x".repeat(900)},1\nb,2\nc,3\nd,4\n`));
    expect(p).toMatchObject({ source: "ai", mapping: { content: "contexts" }, rowCount: 4 });
    expect(aiMock.suggestColumnMapping).toHaveBeenCalledTimes(1);
    const samples = aiMock.suggestColumnMapping.mock.calls[0][1];
    expect(samples).toHaveLength(3);
    expect(samples[0].contexts).toHaveLength(200);
  });

  it("falls back to manual mapping when the AI fails or finds nothing, keeping what matched by name", async () => {
    aiMock.suggestColumnMapping.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(map({ content: undefined }));
    for (let i = 0; i < 2; i++) {
      expect(await previewFeedbackCsv("ws1", csv("contexts,date\nhi,2026-09-01\n"))).toMatchObject({
        source: "manual",
        mapping: { content: null, created_at: "date" },
      });
    }
  });

  it("falls back to manual mapping when the AI is too slow", async () => {
    vi.useFakeTimers();
    try {
      aiMock.suggestColumnMapping.mockReturnValue(new Promise(() => {}));
      const pending = previewFeedbackCsv("ws1", csv("contexts\nhi\n"));
      await vi.advanceTimersByTimeAsync(20_000);
      expect((await pending).source).toBe("manual");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an already imported file before calling the AI", async () => {
    dbMock.import.findUnique.mockResolvedValue({ fileName: "old.csv", createdAt: new Date() });
    await expect(previewFeedbackCsv("ws1", csv("contexts\nhi\n"))).rejects.toMatchObject({ status: 409 });
    expect(aiMock.suggestColumnMapping).not.toHaveBeenCalled();
  });

  it("leaves out unnamed columns such as trailing commas", async () => {
    expect((await previewFeedbackCsv("ws1", csv("content,,\nhi,,\n"))).headers).toEqual(["content"]);
  });
});

describe("importFeedbackCsv with a mapping", () => {
  it("imports a contexts column, applies the file's channel and keeps the other columns", async () => {
    const mapping = map({ content: "contexts", customer_label: "Who", created_at: "When" });
    await importFeedbackCsv("ws1", "u1", csv("contexts,Who,When,Stars,Blank\nToo slow,Ann,2026-09-01,2,\n"), { mapping, defaultChannel: "APP_REVIEW" });
    expect(savedRows()).toEqual([
      expect.objectContaining({
        workspaceId: "ws1", content: "Too slow", customerLabel: "Ann", channel: "APP_REVIEW",
        createdAt: new Date("2026-09-01"), extraFields: { Stars: "2" },
      }),
    ]);
  });

  it("checks the browser's mapping against the real file", async () => {
    await expect(importFeedbackCsv("ws1", "u1", csv("a,b\nhi,x\n"), { mapping: map({ content: "zzz" }) })).rejects.toMatchObject({ status: 400 });
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it("without a mapping, still reads only the exact names", async () => {
    await importFeedbackCsv("ws1", "u1", csv("Content,Channel,date\nhi,NPS,not a date\n"));
    expect(savedRows()[0]).toMatchObject({ content: "hi", channel: "NPS_SURVEY", extraFields: { date: "not a date" } });
    await expect(importFeedbackCsv("ws1", "u1", csv("review\nhi\n"))).rejects.toMatchObject({ status: 400 });
  });

  it("caps the size of extra fields", () => {
    const headers = ["a", ...Array.from({ length: 80 }, (_, i) => `c${i}`)];
    const extra = extraFieldsFor(Object.fromEntries(headers.map((h) => [h, "y".repeat(2000)])), map({ content: "a" }), headers)!;
    expect(Object.keys(extra)).toHaveLength(50);
    expect(extra.c0).toHaveLength(EXTRA_MAX_CHARS);
  });
});
