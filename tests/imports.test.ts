/** CSV import tracking: duplicate files, atomic writes, undo, and rows deleted while the AI runs. Prisma and AI are mocked. */
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => ({
  import: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), delete: vi.fn() },
  feedback: {
    findMany: vi.fn(), findFirst: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), groupBy: vi.fn(),
  },
  theme: { findMany: vi.fn(), count: vi.fn() },
  feedbackTheme: { deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(),
}));
const aiMock = vi.hoisted(() => ({ classifyFeedback: vi.fn() }));
const batchMock = vi.hoisted(() => ({
  BATCH_MAX_REVIEWS: 10, planBatches: <T,>(items: T[]) => (items.length ? [items] : []), classifyFeedbackBatch: vi.fn(),
}));
const searchMock = vi.hoisted(() => ({ embedTexts: vi.fn(), storeEmbedding: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/ai", () => aiMock);
vi.mock("@/lib/ai-batch", () => batchMock);
vi.mock("@/lib/search", () => searchMock);

import { Prisma } from "@prisma/client";
import { importFeedbackCsv, processItems } from "@/lib/services/feedback";
import { listImports, undoImport } from "@/lib/services/imports";

const csv = (text: string, name = "reviews.csv") => ({ name, bytes: new TextEncoder().encode(text) });
const GOOD = "content,channel\nBilled twice,Support ticket\nLove it,NPS\n";
const uniqueViolation = () => new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });

beforeEach(() => {
  vi.resetAllMocks();
  dbMock.import.findUnique.mockResolvedValue(null);
  dbMock.feedback.findMany.mockResolvedValue([]);
  dbMock.$transaction.mockResolvedValue([{}, { count: 2 }]);
});

describe("importFeedbackCsv", () => {
  it("records the import and its rows in one transaction, all linked by importId", async () => {
    const r = await importFeedbackCsv("ws1", "u1", csv(GOOD));
    expect(r).toMatchObject({ imported: 2, duplicates: 0, failed: 0 });
    expect(dbMock.$transaction).toHaveBeenCalledTimes(1);
    expect(dbMock.import.create.mock.calls[0][0].data).toEqual({
      id: r.importId,
      workspaceId: "ws1",
      uploadedById: "u1",
      fileName: "reviews.csv",
      fileHash: createHash("sha256").update(GOOD).digest("hex"),
    });
    const rows = dbMock.feedback.createMany.mock.calls[0][0].data;
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatchObject({ workspaceId: "ws1", importId: r.importId });
  });

  it("refuses the same file twice, checking only the caller's workspace", async () => {
    dbMock.import.findUnique.mockResolvedValue({ fileName: "old.csv", createdAt: new Date("2026-12-01T00:00:00Z") });
    await expect(importFeedbackCsv("ws1", "u1", csv(GOOD))).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/"old\.csv" on Dec 1, 2026/),
    });
    expect(dbMock.import.findUnique.mock.calls[0][0].where.workspaceId_fileHash.workspaceId).toBe("ws1");
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it("turns a lost race on the unique index into the same 409", async () => {
    dbMock.$transaction.mockRejectedValue(uniqueViolation());
    await expect(importFeedbackCsv("ws1", "u1", csv(GOOD))).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("records nothing when no row is valid, so the file isn't blocked", async () => {
    const r = await importFeedbackCsv("ws1", "u1", csv("content,channel\nhi,carrier pigeon\n"));
    expect(r).toMatchObject({ importId: null, imported: 0, failed: 1 });
    expect(dbMock.$transaction).not.toHaveBeenCalled();
  });

  it("warns about text already in the workspace but still imports it", async () => {
    dbMock.feedback.findMany.mockResolvedValue([{ content: "Love it" }]);
    expect(await importFeedbackCsv("ws1", "u1", csv(GOOD))).toMatchObject({ imported: 2, duplicates: 1 });
    expect(dbMock.feedback.findMany.mock.calls[0][0].where.workspaceId).toBe("ws1");
  });
});

describe("imports list and undo", () => {
  it("undo looks the import up inside the workspace: another tenant's id is a 404", async () => {
    dbMock.import.findFirst.mockResolvedValue(null);
    await expect(undoImport("ws2", "imp1")).rejects.toMatchObject({ status: 404 });
    expect(dbMock.import.findFirst.mock.calls[0][0].where).toEqual({ id: "imp1", workspaceId: "ws2" });
    expect(dbMock.import.delete).not.toHaveBeenCalled();
  });

  it("list reports how many items remain and how many were triaged", async () => {
    dbMock.import.count.mockResolvedValue(1);
    dbMock.import.findMany.mockResolvedValue([
      { id: "imp1", fileName: "a.csv", createdAt: new Date(), uploadedBy: null, _count: { feedback: 5 } },
    ]);
    dbMock.feedback.groupBy.mockResolvedValue([{ importId: "imp1", _count: { _all: 2 } }]);
    const { items } = await listImports("ws1", 1, 10);
    expect(items[0]).toMatchObject({ id: "imp1", feedbackCount: 5, triagedCount: 2 });
    expect(items[0]).not.toHaveProperty("_count");
  });
});

describe("processItems when an import is undone mid-run", () => {
  const items = [{ id: "f1", content: "gone" }, { id: "f2", content: "here" }];

  beforeEach(() => {
    dbMock.theme.findMany.mockResolvedValue([{ id: "t1", name: "Billing" }]);
    dbMock.theme.count.mockResolvedValue(1);
    batchMock.classifyFeedbackBatch.mockImplementation(async (contents: string[]) => contents.map(() => ({
      sentiment: "NEG", sentimentScore: -0.5, themes: [{ name: "Billing", confidence: 1 }], featureArea: "Billing", rationale: "x",
    })));
    searchMock.embedTexts.mockImplementation(async (texts: string[]) => texts.map(() => [0]));
  });

  it("skips a row deleted before its classification is saved", async () => {
    dbMock.feedback.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => (where.id === "f1" ? null : { id: where.id }));
    searchMock.storeEmbedding.mockResolvedValue(true);
    expect(await processItems("ws1", items)).toEqual({ succeeded: ["f2"], failed: [] });
  });

  it("skips a row deleted before its embedding is stored", async () => {
    dbMock.feedback.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }));
    searchMock.storeEmbedding.mockImplementation(async (_ws: string, id: string) => id !== "f1");
    expect(await processItems("ws1", items)).toEqual({ succeeded: ["f2"], failed: [] });
  });
});
