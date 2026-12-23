/** How processItems shares LLM calls between items, and what happens when some of them fail. Prisma, AI and Voyage are mocked. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => ({
  feedback: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  theme: { findMany: vi.fn(), count: vi.fn() },
  feedbackTheme: { deleteMany: vi.fn(), createMany: vi.fn() },
  $transaction: vi.fn(),
}));
const single = vi.hoisted(() => vi.fn());
const batch = vi.hoisted(() => vi.fn());
const searchMock = vi.hoisted(() => ({ embedTexts: vi.fn(), storeEmbedding: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/ai", async (original) => ({ ...(await original<object>()), classifyFeedback: single }));
vi.mock("@/lib/ai-batch", async (original) => ({ ...(await original<object>()), classifyFeedbackBatch: batch }));
vi.mock("@/lib/search", () => searchMock);

import { processItems, processPending } from "@/lib/services/feedback";

const item = (n: number, classificationStatus: "PENDING" | "FAILED" = "PENDING") => ({ id: `f${n}`, content: `review ${n}`, classificationStatus });
const items = (count: number) => Array.from({ length: count }, (_, i) => item(i + 1));
const answer = (content: string) => ({
  sentiment: "NEG", sentimentScore: -0.5, themes: [{ name: "Billing", confidence: 1 }], featureArea: "Billing", rationale: content,
});

beforeEach(() => {
  vi.resetAllMocks();
  dbMock.theme.findMany.mockResolvedValue([{ id: "t1", name: "Billing" }]);
  dbMock.theme.count.mockResolvedValue(1);
  dbMock.feedback.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }));
  single.mockImplementation(async (content: string) => answer(content));
  batch.mockImplementation(async (contents: string[]) => contents.map(answer));
  searchMock.embedTexts.mockImplementation(async (texts: string[]) => texts.map(() => [0]));
  searchMock.storeEmbedding.mockResolvedValue(true);
});

describe("processItems", () => {
  it("tags 10 reviews in one LLM call and saves each answer on its own review", async () => {
    const r = await processItems("ws1", items(10));
    expect(r.succeeded).toHaveLength(10);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(single).not.toHaveBeenCalled();
    for (const [arg] of dbMock.feedback.update.mock.calls) {
      expect(arg.data.aiRationale).toBe(`review ${arg.where.id.slice(1)}`);
    }
  });

  it("fails only the review the AI left out", async () => {
    batch.mockImplementation(async (contents: string[]) => contents.map((c) => (c === "review 2" ? null : answer(c))));
    expect(await processItems("ws1", items(3))).toEqual({ succeeded: ["f1", "f3"], failed: ["f2"] });
  });

  it("sends reviews that failed before one by one, so a bad one can't block the others", async () => {
    single.mockImplementation(async (content: string) => {
      if (content === "review 2") throw new Error("refused");
      return answer(content);
    });
    const r = await processItems("ws1", [item(1), item(2, "FAILED"), item(3, "FAILED"), item(4)]);
    expect(batch.mock.calls.map(([contents]) => contents)).toEqual([["review 1", "review 4"]]);
    expect(single).toHaveBeenCalledTimes(2);
    expect(r).toEqual({ succeeded: ["f1", "f3", "f4"], failed: ["f2"] });
  });

  it("marks the whole batch as failed when the AI is down, without saving anything", async () => {
    batch.mockRejectedValue(new Error("down"));
    expect(await processItems("ws1", items(3))).toEqual({ succeeded: [], failed: ["f1", "f2", "f3"] });
    expect(dbMock.feedback.update).not.toHaveBeenCalled();
    expect(searchMock.embedTexts).not.toHaveBeenCalled();
  });
});

it("processPending takes 10 of the workspace's items and passes on which ones failed before", async () => {
  dbMock.feedback.findMany.mockResolvedValue([item(1, "FAILED"), item(2, "FAILED")]);
  dbMock.feedback.count.mockResolvedValue(0);
  await processPending("ws1");
  expect(dbMock.feedback.findMany.mock.calls[0][0]).toMatchObject({ where: { workspaceId: "ws1" }, take: 10 });
  expect(batch).not.toHaveBeenCalled();
  expect(single).toHaveBeenCalledTimes(2);
});
