import "server-only";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider, { type GoogleProfile } from "next-auth/providers/google";
import bcrypt from "bcryptjs";
import { db } from "./db";
import { env, googleAuthEnabled } from "./env";
import { AppError } from "./http";
import { EMAIL_NOT_VERIFIED, TOO_MANY_ATTEMPTS, loginSchema } from "./validators/auth";
import { clientIp, enforceLimit } from "./rate-limit";

export const BCRYPT_COST = 10;

// Compared against when the email doesn't exist, so response time doesn't reveal which emails are registered.
let dummyHash: string | undefined;
async function getDummyHash() {
  dummyHash ??= await bcrypt.hash("loop-timing-equalizer", BCRYPT_COST);
  return dummyHash;
}

export const authOptions: NextAuthOptions = {
  secret: env.NEXTAUTH_SECRET,
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 7 },
  pages: { signIn: "/login" },
  providers: [
    CredentialsProvider({
      name: "Email and password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const ip = clientIp((name) => req.headers?.[name] as string | undefined);
        try {
          await enforceLimit("loginIp", ip);
          // Per address AND network, so a stranger can't lock someone out of their own account.
          await enforceLimit("login", `${parsed.data.email}|${ip}`);
        } catch (err) {
          if (err instanceof AppError && err.code === "RATE_LIMITED") throw new Error(TOO_MANY_ATTEMPTS);
          throw err;
        }

        const user = await db.user.findUnique({ where: { email: parsed.data.email } });
        if (!user) {
          await bcrypt.compare(parsed.data.password, await getDummyHash());
          return null;
        }
        const ok = await bcrypt.compare(parsed.data.password, user.passwordHash);
        if (!ok) return null;
        // Only after the password matched, so this doesn't reveal which emails are registered.
        if (user.mustVerifyEmail && !user.emailVerifiedAt) throw new Error(EMAIL_NOT_VERIFIED);

        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          workspaceId: user.workspaceId,
          sessionVersion: user.sessionVersion,
        };
      },
    }),
    // Optional: enabled when GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are set.
    ...(googleAuthEnabled
      ? [
          GoogleProvider({
            clientId: env.GOOGLE_CLIENT_ID!,
            clientSecret: env.GOOGLE_CLIENT_SECRET!,
            // role/workspaceId are filled from the LOOP user in the jwt callback below.
            profile: (p: GoogleProfile) => ({
              id: p.sub,
              name: p.name,
              email: p.email,
              image: p.picture,
              role: "VIEWER" as const,
              workspaceId: "",
              sessionVersion: 0,
            }),
          }),
        ]
      : []),
  ],
  callbacks: {
    async signIn({ account, profile }) {
      if (account?.provider !== "google") return true;
      // Only verified Google addresses may sign in or claim an existing LOOP account with that email.
      const google = profile as GoogleProfile | undefined;
      if (!google?.email || !google.email_verified) return "/login?error=GoogleEmailUnverified";
      return true;
    },
    async jwt({ token, user, account, profile }) {
      if (account?.provider === "google") {
        // Map the Google identity onto a LOOP user (existing account by email, or a new workspace).
        const google = profile as GoogleProfile;
        const { findOrCreateGoogleUser } = await import("./services/members");
        const loopUser = await findOrCreateGoogleUser({ email: google.email, name: google.name ?? null });
        token.id = loopUser.id;
        token.sub = loopUser.id;
        token.role = loopUser.role;
        token.workspaceId = loopUser.workspaceId;
        token.sessionVersion = loopUser.sessionVersion;
        return token;
      }
      // `user` is only present on sign-in; afterwards the token carries these claims.
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.workspaceId = user.workspaceId;
        token.sessionVersion = user.sessionVersion;
      }
      return token;
    },
    async session({ session, token }) {
      if (token.id && token.role && token.workspaceId) {
        session.user.id = token.id;
        session.user.role = token.role;
        session.user.workspaceId = token.workspaceId;
        session.user.sessionVersion = token.sessionVersion ?? 0; // sessions from before this field existed
      }
      return session;
    },
  },
};
