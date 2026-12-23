import "server-only";
import { env } from "./env";

/** Links are built from configuration, never from the request's Host header, which a caller can fake. */
function appUrl(): string {
  if (env.NEXTAUTH_URL) return env.NEXTAUTH_URL.replace(/\/+$/, "");
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (vercel) return `https://${vercel}`;
  throw new Error("NEXTAUTH_URL must be set to send verification emails");
}

/** Sends through Resend's REST API. Throws if the email wasn't accepted. */
export async function sendVerificationEmail(to: string, token: string, validHours: number): Promise<void> {
  const link = `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  // Plain wording and no user-supplied text: the name comes from the sign-up form, so a stranger could write anything in it.
  const ignore = "If you didn't create a LOOP account, ignore this email. Nothing will happen.";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [to],
      subject: "Confirm your email for LOOP",
      text: `Confirm your email address to start using LOOP:\n\n${link}\n\nThe link works for ${validHours} hours.\n\n${ignore}`,
      html:
        `<p>Confirm your email address to start using LOOP.</p><p><a href="${link}">Confirm email</a></p>` +
        `<p>The link works for ${validHours} hours.</p><p>${ignore}</p>`,
    }),
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Resend returned status=${res.status}`);
}
