import { z } from "zod";

const email = z.string().trim().toLowerCase().pipe(z.email("must be a valid email address"));

export const signupSchema = z.object({
  name: z.string().trim().min(1, "is required").max(80),
  email,
  password: z.string().min(8, "must be at least 8 characters").max(128),
  workspaceName: z.string().trim().min(1, "is required").max(80),
});
export type SignupInput = z.infer<typeof signupSchema>;

/** Error codes the credentials sign-in returns to the login form. */
export const EMAIL_NOT_VERIFIED = "EmailNotVerified";
export const TOO_MANY_ATTEMPTS = "TooManyAttempts";

/** The password is asked for again so that opening a stranger's sign-up link can't activate their account. */
export const verifyEmailSchema = z.object({
  token: z.string().min(20).max(100),
  password: z.string().min(1, "is required").max(128),
});
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

export const resendVerificationSchema = z.object({ email });
export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;
