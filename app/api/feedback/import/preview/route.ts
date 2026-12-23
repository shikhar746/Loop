import { readCsvUpload } from "@/lib/csv-upload";
import { ANALYST_UP, requireRole } from "@/lib/guards";
import { json, withHandler } from "@/lib/http";
import { enforceAiLimit } from "@/lib/rate-limit";
import { previewFeedbackCsv } from "@/lib/services/feedback";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Reads the CSV and suggests which column is which. Saves nothing: the browser sends the file again to import it.
export const POST = withHandler(async (req) => {
  const ctx = await requireRole(...ANALYST_UP);
  const { file } = await readCsvUpload(req);
  return json(await previewFeedbackCsv(ctx.workspaceId, file, () => enforceAiLimit("columns", ctx)));
});
