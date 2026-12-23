import { ANALYST_UP, requireRole } from "@/lib/guards";
import { parseParams, withHandler } from "@/lib/http";
import { undoImport } from "@/lib/services/imports";
import { idParamSchema } from "@/lib/validators/common";

export const dynamic = "force-dynamic";

// Undo: deletes the import and every feedback item it added.
export const DELETE = withHandler<{ id: string }>(async (_req, { params }) => {
  const ctx = await requireRole(...ANALYST_UP);
  const { id } = parseParams(params, idParamSchema);
  await undoImport(ctx.workspaceId, id);
  return new Response(null, { status: 204 });
});
