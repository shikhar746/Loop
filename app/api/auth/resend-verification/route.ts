import { json, parseJson, withHandler } from "@/lib/http";
import { clientIp, enforceLimit } from "@/lib/rate-limit";
import { resendVerification } from "@/lib/services/verification";
import { resendVerificationSchema } from "@/lib/validators/auth";

export const dynamic = "force-dynamic";

// Always the same answer, so it can't be used to find out which emails have accounts.
export const POST = withHandler(async (req) => {
  const { email } = await parseJson(req, resendVerificationSchema);
  await enforceLimit("resendIp", clientIp((name) => req.headers.get(name)));
  await enforceLimit("resendEmail", email);
  await resendVerification(email);
  return json({ ok: true });
});
