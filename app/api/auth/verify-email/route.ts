import { json, parseJson, withHandler } from "@/lib/http";
import { enforceLimit } from "@/lib/rate-limit";
import { verifyEmail } from "@/lib/services/verification";
import { verifyEmailSchema } from "@/lib/validators/auth";

export const dynamic = "force-dynamic";

export const POST = withHandler(async (req) => {
  const input = await parseJson(req, verifyEmailSchema);
  await enforceLimit("verifyEmail", input.token);
  return json(await verifyEmail(input));
});
