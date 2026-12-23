import { readCsvUpload } from "@/lib/csv-upload";
import { ANALYST_UP, requireRole } from "@/lib/guards";
import { json, withHandler } from "@/lib/http";
import { importFeedbackCsv } from "@/lib/services/feedback";
import { importOptionsSchema } from "@/lib/validators/feedback";

export const dynamic = "force-dynamic";

// multipart/form-data: "file" (the CSV), optional "mapping" (JSON, see lib/csv-mapping.ts) and "defaultChannel".
export const POST = withHandler(async (req) => {
  const ctx = await requireRole(...ANALYST_UP);
  const { form, file } = await readCsvUpload(req);
  const options = importOptionsSchema.parse({
    mapping: form.get("mapping") ?? undefined,
    defaultChannel: form.get("defaultChannel") ?? undefined,
  });
  return json(await importFeedbackCsv(ctx.workspaceId, ctx.userId, file, options));
});
