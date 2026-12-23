import "server-only";
import { Prisma } from "@prisma/client";
import { NO_FILE } from "./validators/common";

/** Which feedback to analyse: some CSV files (NO_FILE = feedback not from a file) and a date range. Empty = everything. */
export type FeedbackScope = { importIds?: string[]; from?: Date; to?: Date };

/**
 * Conditions on "Feedback" f for a file selection. They only narrow a query: the caller must still filter on
 * "workspaceId", which is what makes another workspace's import id match nothing.
 */
export function importConditions(importIds: string[] | undefined): Prisma.Sql[] {
  if (!importIds?.length) return [];
  const files = importIds.filter((id) => id !== NO_FILE);
  const parts: Prisma.Sql[] = [];
  if (files.length) parts.push(Prisma.sql`f."importId" IN (${Prisma.join(files)})`);
  if (files.length < importIds.length) parts.push(Prisma.sql`f."importId" IS NULL`);
  return [Prisma.sql`(${Prisma.join(parts, " OR ")})`];
}

export function scopeConditions(scope: FeedbackScope): Prisma.Sql[] {
  const conds = importConditions(scope.importIds);
  if (scope.from) conds.push(Prisma.sql`f."createdAt" >= ${scope.from}`);
  if (scope.to) conds.push(Prisma.sql`f."createdAt" <= ${scope.to}`);
  return conds;
}

/** WHERE clause for "Feedback" f: the workspace first, then the scope. */
export function scopeWhereSql(workspaceId: string, scope: FeedbackScope): Prisma.Sql {
  return Prisma.join([Prisma.sql`f."workspaceId" = ${workspaceId}`, ...scopeConditions(scope)], " AND ");
}
