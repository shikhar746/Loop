import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getActiveSession } from "@/lib/guards";
import { googleAuthEnabled } from "@/lib/env";
import { safeCallbackUrl } from "@/lib/safe-redirect";
import { LoginForm } from "@/components/auth/login-form";
import { AnalystIllustration } from "@/components/auth/analyst-illustration";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: { callbackUrl?: string; error?: string } }) {
  const callbackUrl = safeCallbackUrl(searchParams.callbackUrl);
  // Checks the database, not just the cookie: a revoked session must see this form, not bounce back to the app.
  if (await getActiveSession()) redirect(callbackUrl);
  return (
    <div className="grid w-full max-w-6xl items-center gap-12 lg:grid-cols-2">
      <div className="flex justify-center">
        <LoginForm callbackUrl={callbackUrl} googleEnabled={googleAuthEnabled} oauthError={searchParams.error} />
      </div>
      <div className="hidden justify-center lg:flex">
        <AnalystIllustration className="h-auto w-full max-w-lg" />
      </div>
    </div>
  );
}
