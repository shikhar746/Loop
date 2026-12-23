import "server-only";
import { db } from "../db";
import { notFound } from "../http";
import { paginated } from "../validators/common";

/** CSV uploads, newest first, with how many of their items remain and how many someone already triaged. */
export async function listImports(workspaceId: string, page: number, pageSize: number) {
  const [total, rows] = await Promise.all([
    db.import.count({ where: { workspaceId } }),
    db.import.findMany({
      where: { workspaceId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        fileName: true,
        createdAt: true,
        uploadedBy: { select: { id: true, name: true } },
        _count: { select: { feedback: true } },
      },
    }),
  ]);

  const triaged = rows.length
    ? await db.feedback.groupBy({
        by: ["importId"],
        where: { workspaceId, importId: { in: rows.map((r) => r.id) }, status: { not: "NEW" } },
        _count: { _all: true },
      })
    : [];
  const triagedById = new Map(triaged.map((t) => [t.importId, t._count._all]));

  const items = rows.map(({ _count, ...r }) => ({
    ...r,
    feedbackCount: _count.feedback,
    triagedCount: triagedById.get(r.id) ?? 0,
  }));
  return paginated(items, page, pageSize, total);
}

/** Deletes an import. Its feedback, theme links and embeddings cascade, and the file can be uploaded again. */
export async function undoImport(workspaceId: string, id: string): Promise<void> {
  const existing = await db.import.findFirst({ where: { id, workspaceId }, select: { id: true } });
  if (!existing) throw notFound("Import");
  await db.import.delete({ where: { id: existing.id } });
}
