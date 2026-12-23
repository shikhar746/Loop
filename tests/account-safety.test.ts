/** Google account linking, email verification and rate limits. No database or network: Prisma and fetch are mocked. */
import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
  workspace: { create: vi.fn(), delete: vi.fn() },
  emailVerification: { findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: dbMock }));
vi.mock("@/lib/auth", () => ({ BCRYPT_COST: 4 }));
vi.mock("@/lib/env", async (original) => {
  const real = await original<typeof import("@/lib/env")>();
  return { ...real, env: { ...real.env, NEXTAUTH_URL: "https://loop.test/" }, emailVerificationEnabled: true };
});

import { ApiError } from "@/lib/api-client";
import { toErrorResponse } from "@/lib/http";
import { clientIp, enforceAiLimit, enforceLimit, waitText } from "@/lib/rate-limit";
import { createMember, findOrCreateGoogleUser, signUp } from "@/lib/services/members";
import { resendVerification, verifyEmail } from "@/lib/services/verification";

let emails: { to: string[]; text: string }[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  emails = [];
  dbMock.$transaction.mockImplementation(async (arg: unknown) => (typeof arg === "function" ? arg(dbMock) : Promise.all(arg as Promise<unknown>[])));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
    emails.push(JSON.parse(init.body));
    return Response.json({ id: "e1" });
  }));
});

describe("Google sign-in to an existing account", () => {
  const account = { id: "u1", role: "ADMIN", workspaceId: "w1", sessionVersion: 3 };

  it("nobody proved they own the address: old password stops working and old sessions end", async () => {
    dbMock.user.findUnique.mockResolvedValue({ ...account, emailVerifiedAt: null });
    dbMock.user.update.mockResolvedValue({ ...account, sessionVersion: 4 });
    expect(await findOrCreateGoogleUser({ email: "Owner@X.io", name: null })).toMatchObject({ id: "u1", sessionVersion: 4, isNew: false });
    const { data } = dbMock.user.update.mock.calls[0][0];
    expect(data.sessionVersion).toEqual({ increment: 1 });
    expect(data.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(data.emailVerifiedAt).toBeInstanceOf(Date);
    expect(data.emailVerifications).toEqual({ deleteMany: {} });
  });

  it("already verified: nothing changes", async () => {
    dbMock.user.findUnique.mockResolvedValue({ ...account, emailVerifiedAt: new Date() });
    expect(await findOrCreateGoogleUser({ email: "owner@x.io", name: null })).toEqual({ ...account, isNew: false });
    expect(dbMock.user.update).not.toHaveBeenCalled();
  });
});

describe("sign-up with email verification on", () => {
  const input = { name: "Ada", email: "ada@x.io", password: "longpassword", workspaceName: "Acme" };
  const pending = { workspaceId: "old", role: "ADMIN", mustVerifyEmail: true, emailVerifiedAt: null };

  beforeEach(() => {
    dbMock.workspace.create.mockResolvedValue({ id: "w1", name: "Acme" });
    dbMock.user.create.mockResolvedValue({ id: "u1", email: input.email });
  });

  it("blocks the account until confirmed, and emails a link whose token is stored only as a hash", async () => {
    dbMock.user.findUnique.mockResolvedValue(null);
    expect((await signUp(input)).verificationRequired).toBe(true);
    expect(dbMock.user.create.mock.calls[0][0].data.mustVerifyEmail).toBe(true);
    const token = /token=([\w-]+)/.exec(emails[0].text)![1];
    expect(emails[0].text).toContain("https://loop.test/verify-email?token=");
    expect(emails[0].text).not.toContain("Ada"); // the sender controls their name, so it stays out of the email
    expect(JSON.stringify(dbMock.emailVerification.create.mock.calls[0][0])).not.toContain(token);
  });

  it("still creates the account when the email can't be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    dbMock.user.findUnique.mockResolvedValue(null);
    await expect(signUp(input)).resolves.toMatchObject({ verificationRequired: true });
  });

  it("replaces an unconfirmed sign-up, but never a confirmed, older or shared account", async () => {
    dbMock.user.findUnique.mockResolvedValue(pending);
    dbMock.user.count.mockResolvedValue(1);
    await signUp(input);
    expect(dbMock.workspace.delete).toHaveBeenCalledWith({ where: { id: "old" } });

    dbMock.workspace.delete.mockClear();
    for (const [existing, members] of [
      [{ ...pending, emailVerifiedAt: new Date() }, 1],
      [{ ...pending, mustVerifyEmail: false }, 1],
      [{ ...pending, role: "VIEWER" }, 1],
      [pending, 2],
    ] as const) {
      dbMock.user.findUnique.mockResolvedValue(existing);
      dbMock.user.count.mockResolvedValue(members);
      await expect(signUp(input)).rejects.toMatchObject({ code: "CONFLICT" });
    }
    expect(dbMock.workspace.delete).not.toHaveBeenCalled();
  });

  it("people added by an admin get a link too", async () => {
    await expect(createMember("w1", { name: "Bo", email: "ada@x.io", role: "VIEWER", tempPassword: "temporary1" })).resolves.toMatchObject({ verificationRequired: true });
    expect(emails).toHaveLength(1);
  });

  it("resend only emails addresses that are waiting", async () => {
    for (const user of [null, { ...pending, emailVerifiedAt: new Date() }, { ...pending, mustVerifyEmail: false }]) {
      dbMock.user.findUnique.mockResolvedValue(user);
      await resendVerification("ada@x.io");
    }
    expect(emails).toHaveLength(0);
    dbMock.user.findUnique.mockResolvedValue({ ...pending, id: "u1", email: "ada@x.io" });
    await resendVerification("ada@x.io");
    expect(emails[0].to).toEqual(["ada@x.io"]);
  });
});

describe("verifyEmail", () => {
  const token = "t".repeat(43);
  const row = (expiresInMs: number) => ({
    expiresAt: new Date(Date.now() + expiresInMs),
    user: { id: "u1", email: "ada@x.io", passwordHash: bcrypt.hashSync("longpassword", 4) },
  });

  it("confirms with the right password and uses up the link", async () => {
    dbMock.emailVerification.findUnique.mockResolvedValue(row(1000));
    await expect(verifyEmail({ token, password: "longpassword" })).resolves.toEqual({ email: "ada@x.io" });
    expect(dbMock.user.update.mock.calls[0][0].data.emailVerifiedAt).toBeInstanceOf(Date);
    expect(dbMock.emailVerification.deleteMany).toHaveBeenCalledWith({ where: { userId: "u1" } });
  });

  it("refuses an expired or unknown link, and a wrong password", async () => {
    for (const [found, password] of [[row(-1), "longpassword"], [null, "longpassword"], [row(1000), "wrong"]] as const) {
      dbMock.emailVerification.findUnique.mockResolvedValue(found);
      await expect(verifyEmail({ token, password })).rejects.toMatchObject({ status: 400 });
    }
    expect(dbMock.user.update).not.toHaveBeenCalled();
  });
});

describe("rate limits", () => {
  const ctx = { userId: "u1", workspaceId: "w1" };
  const counts = (...n: number[]) => n.forEach((count) => dbMock.$queryRaw.mockResolvedValueOnce([{ count, retryAfter: 90 }]));

  it("allows the last request inside the limit and refuses the next, per user and per workspace", async () => {
    counts(30, 150);
    await expect(enforceAiLimit("ask", ctx)).resolves.toBeUndefined();
    counts(31);
    await expect(enforceAiLimit("ask", ctx)).rejects.toThrow("You've reached the limit for questions. Try again in 2 minutes.");
    counts(1, 151);
    await expect(enforceAiLimit("ask", ctx)).rejects.toThrow(/Your workspace has reached/);
  });

  it("the browser learns how long to wait", async () => {
    counts(31);
    const err = await enforceAiLimit("ask", ctx).catch((e: unknown) => e);
    const res = toErrorResponse(err);
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("90");
    const { error } = await res.json();
    expect(new ApiError(429, error.code, error.message, error.details).retryAfterSeconds).toBe(90);
    expect(new ApiError(502, "AI_UNAVAILABLE", "").retryAfterSeconds).toBeNull();
  });

  it("never stores a raw email or IP address", async () => {
    counts(1);
    await enforceLimit("login", "ada@x.io|1.2.3.4");
    expect(JSON.stringify(dbMock.$queryRaw.mock.calls)).not.toMatch(/ada@x\.io|1\.2\.3\.4/);
  });

  it("reads the caller's address and words the wait plainly", () => {
    expect(clientIp((n) => (n === "x-forwarded-for" ? "1.2.3.4, 10.0.0.1" : null))).toBe("1.2.3.4");
    expect(clientIp(() => undefined)).toBe("unknown");
    expect([waitText(5), waitText(60), waitText(61)]).toEqual(["in under a minute", "in 1 minute", "in 2 minutes"]);
  });
});
