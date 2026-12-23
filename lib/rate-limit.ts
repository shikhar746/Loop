import "server-only";
import { createHash } from "node:crypto";
import { db } from "./db";
import { rateLimited } from "./http";
import type { SessionContext } from "./guards";

/*
 * Request limits, counted in Postgres: on Vercel, requests hit different instances, so counting in memory wouldn't work.
 * Each key has one row that a single SQL statement increases, so parallel requests can't slip past the limit.
 */

type Rule = { max: number; windowSeconds: number };
const MINUTE = 60;
const HOUR = 3600;

const LIMITS = {
  login: { max: 10, windowSeconds: 15 * MINUTE },
  loginIp: { max: 50, windowSeconds: 15 * MINUTE },
  signup: { max: 10, windowSeconds: HOUR },
  verifyEmail: { max: 10, windowSeconds: 15 * MINUTE },
  resendEmail: { max: 5, windowSeconds: HOUR },
  resendIp: { max: 20, windowSeconds: HOUR },
} satisfies Record<string, Rule>;

/** AI calls: one limit per person, and one for the whole workspace. */
const AI_LIMITS = {
  ask: { what: "questions", windowSeconds: HOUR, user: 30, workspace: 150 },
  report: { what: "reports", windowSeconds: HOUR, user: 10, workspace: 30 },
  /** Adding one review or tagging it again. */
  tagOne: { what: "reviews tagged one at a time", windowSeconds: HOUR, user: 60, workspace: 300 },
  /** One batch of 10. The browser waits and carries on, so a big import slows down instead of failing. */
  tagBatch: { what: "tagging batches", windowSeconds: 10 * MINUTE, user: 60, workspace: 60 },
  columns: { what: "column suggestions", windowSeconds: HOUR, user: 20, workspace: 60 },
} as const;
export type AiAction = keyof typeof AI_LIMITS;

/** Counters older than this are finished with, whatever their window. */
const KEEP_HOURS = 24;

/** Counts one request. Returns 0 if it is allowed, otherwise the seconds until the window ends. */
async function hit(key: string, { max, windowSeconds }: Rule): Promise<number> {
  const rows = await db.$queryRaw<{ count: number; retryAfter: number }[]>`
    INSERT INTO "RateLimit" AS r ("key", "count", "windowStart")
    VALUES (${key}, 1, NOW() AT TIME ZONE 'UTC')
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN r."windowStart" <= EXCLUDED."windowStart" - make_interval(secs => ${windowSeconds}::float8)
                     THEN 1 ELSE r."count" + 1 END,
      "windowStart" = CASE WHEN r."windowStart" <= EXCLUDED."windowStart" - make_interval(secs => ${windowSeconds}::float8)
                           THEN EXCLUDED."windowStart" ELSE r."windowStart" END
    RETURNING r."count",
              CEIL(EXTRACT(EPOCH FROM r."windowStart" + make_interval(secs => ${windowSeconds}::float8) - (NOW() AT TIME ZONE 'UTC')))::int
                AS "retryAfter"`;
  // Clear out old counters now and then; no scheduled job needed.
  if (Math.random() < 0.01) {
    await db.$executeRaw`DELETE FROM "RateLimit" WHERE "windowStart" < (NOW() AT TIME ZONE 'UTC') - make_interval(hours => ${KEEP_HOURS}::int)`;
  }
  const { count, retryAfter } = rows[0];
  return count > max ? Math.max(1, retryAfter) : 0;
}

export function waitText(seconds: number): string {
  if (seconds < 60) return "in under a minute";
  const minutes = Math.ceil(seconds / 60);
  return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** Limits by email or IP address, for people who aren't signed in. The subject is hashed before it is stored. */
export async function enforceLimit(name: keyof typeof LIMITS, subject: string): Promise<void> {
  const wait = await hit(`${name}:${createHash("sha256").update(subject).digest("hex")}`, LIMITS[name]);
  if (wait) throw rateLimited(`Too many attempts. Try again ${waitText(wait)}.`, wait);
}

export async function enforceAiLimit(action: AiAction, ctx: Pick<SessionContext, "userId" | "workspaceId">): Promise<void> {
  const { what, windowSeconds, user, workspace } = AI_LIMITS[action];
  const userWait = await hit(`${action}:user:${ctx.userId}`, { max: user, windowSeconds });
  if (userWait) throw rateLimited(`You've reached the limit for ${what}. Try again ${waitText(userWait)}.`, userWait);
  const workspaceWait = await hit(`${action}:workspace:${ctx.workspaceId}`, { max: workspace, windowSeconds });
  if (workspaceWait) {
    throw rateLimited(`Your workspace has reached the limit for ${what}. Try again ${waitText(workspaceWait)}.`, workspaceWait);
  }
}

/** The caller's address as set by Vercel's proxy, which overwrites anything the client sends. */
export function clientIp(header: (name: string) => string | null | undefined): string {
  return header("x-forwarded-for")?.split(",")[0].trim() || "unknown";
}
