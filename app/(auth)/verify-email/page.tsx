import type { Metadata } from "next";
import { VerifyEmailForm } from "@/components/auth/verify-email-form";

// The address holds a secret token: keep it out of search engines and out of the Referer header.
export const metadata: Metadata = { title: "Confirm your email", robots: { index: false }, referrer: "no-referrer" };

export default function VerifyEmailPage({ searchParams }: { searchParams: { token?: string | string[] } }) {
  return <VerifyEmailForm token={typeof searchParams.token === "string" ? searchParams.token : ""} />;
}
