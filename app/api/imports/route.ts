import { requireSession } from "@/lib/guards";
import { json, parseQuery, withHandler } from "@/lib/http";
import { listImports } from "@/lib/services/imports";
import { paginationSchema } from "@/lib/validators/common";

export const dynamic = "force-dynamic";

export const GET = withHandler(async (req) => {
  const ctx = await requireSession();
  const { page, pageSize } = parseQuery(req, paginationSchema);
  return json(await listImports(ctx.workspaceId, page, pageSize));
});
