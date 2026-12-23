import { ANALYST_UP, requireRole } from "@/lib/guards";
import { json, withHandler } from "@/lib/http";
import { enforceAiLimit } from "@/lib/rate-limit";
import { processPending } from "@/lib/services/feedback";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Processes up to 10 items per call; the client keeps calling until remaining === 0.
export const POST = withHandler(async () => {
  const ctx = await requireRole(...ANALYST_UP);
  await enforceAiLimit("tagBatch", ctx);
  return json(await processPending(ctx.workspaceId));
});
