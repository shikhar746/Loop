import "server-only";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { sendVerificationEmail } from "../email";
import { AppError, badRequest } from "../http";
import type { VerifyEmailInput } from "../validators/auth";

const VALID_HOURS = 24;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Emails a new link and cancels any earlier one. A failed send is logged, not thrown: the account exists, and the
 * person can ask for another link.
 */
export async function sendVerification(user: { id: string; email: string }): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  try {
    await db.$transaction([
      db.emailVerification.deleteMany({ where: { userId: user.id } }),
      db.emailVerification.create({
        data: { tokenHash: hashToken(token), userId: user.id, expiresAt: new Date(Date.now() + VALID_HOURS * 3_600_000) },
      }),
    ]);
    await sendVerificationEmail(user.email, token, VALID_HOURS);
  } catch (err) {
    console.error("[email] verification email not sent:", err instanceof Error ? err.message : "unknown error");
  }
}

/** Sends another link if this address is waiting for one. The caller can't tell whether it was. */
export async function resendVerification(email: string): Promise<void> {
  const user = await db.user.findUnique({
    where: { email },
    select: { id: true, email: true, mustVerifyEmail: true, emailVerifiedAt: true },
  });
  if (user?.mustVerifyEmail && !user.emailVerifiedAt) await sendVerification(user);
}

/**
 * Confirms an address using the emailed token plus the account's password. Both are needed: the link proves who owns
 * the address, the password proves they are the person who created the account.
 */
export async function verifyEmail(input: VerifyEmailInput): Promise<{ email: string }> {
  const pending = await db.emailVerification.findUnique({
    where: { tokenHash: hashToken(input.token) },
    select: { expiresAt: true, user: { select: { id: true, email: true, passwordHash: true } } },
  });
  if (!pending || pending.expiresAt <= new Date()) {
    throw badRequest("This link has expired or was already used. Sign in to get a new one.");
  }
  if (!(await bcrypt.compare(input.password, pending.user.passwordHash))) {
    throw new AppError(400, "VALIDATION_ERROR", "Some fields are invalid.", [
      { path: "password", message: "That isn't the password for this account." },
    ]);
  }
  await db.$transaction([
    db.user.update({ where: { id: pending.user.id }, data: { emailVerifiedAt: new Date() } }),
    db.emailVerification.deleteMany({ where: { userId: pending.user.id } }),
  ]);
  return { email: pending.user.email };
}
