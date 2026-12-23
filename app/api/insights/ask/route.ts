import { requireSession } from "@/lib/guards";
import { json, parseJson, withHandler } from "@/lib/http";
import { enforceAiLimit } from "@/lib/rate-limit";
import { askLoop } from "@/lib/services/insights";
import { askSchema } from "@/lib/validators/insights";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Read-only for the workspace, so every role (including VIEWER) may ask.
export const POST = withHandler(async (req) => {
  const ctx = await requireSession();
  const input = await parseJson(req, askSchema);
  await enforceAiLimit("ask", ctx);
  return json(await askLoop(ctx.workspaceId, input));
});
