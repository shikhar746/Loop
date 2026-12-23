# LOOP: AI customer-feedback intelligence

LOOP collects customer feedback (support tickets, app reviews, NPS, sales notes, community posts) and uses AI to
make sense of it:

- **Auto-classification:** sentiment, themes and feature area for every item
- **Themes & trends:** growing themes, with alerts when one spikes
- **Ask LOOP:** plain-English questions answered with citations to the exact feedback
- **Choose what to analyse:** limit Ask LOOP, trends and reports to some CSV files and dates
- **Voice-of-Customer reports:** leadership-ready summaries you can print or share by link

Each company gets its own isolated workspace, with Admin, Analyst and Viewer roles.

**Stack:** Next.js 14 (App Router) · TypeScript · Tailwind · Prisma + Supabase Postgres (pgvector) · NextAuth ·
Claude or Gemini · Voyage AI embeddings · Vercel

> The Claude integration is fully built. The live demo runs on Gemini's free tier because Anthropic API credits
> are paid. To switch back, set `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`.

## Getting started

```bash
npm install
cp .env.example .env      # fill in every value; the app won't start with placeholders left in
npm run db:migrate        # tables, pgvector, search indexes
npm run seed              # demo workspaces with sample feedback
npm run backfill          # classify + embed the sample feedback
npm run dev               # http://localhost:3000
```

Demo logins: `admin@loop.demo`, `analyst@loop.demo`, `viewer@loop.demo`, all using the password you set in
`SEED_DEMO_PASSWORD`.

**Google sign-in (optional):** create an OAuth client in Google Cloud Console with the redirect URI
`<NEXTAUTH_URL>/api/auth/callback/google`, then set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

**Email verification (optional):** create an API key at resend.com and verify your sending domain there, then set
`RESEND_API_KEY` and `EMAIL_FROM`. New password accounts must then confirm their address before signing in. Without
both values, people can sign up without confirming.

## Roles

| | Viewer | Analyst | Admin |
|---|:-:|:-:|:-:|
| View dashboards, Ask LOOP | ✓ | ✓ | ✓ |
| Add/edit feedback, manage themes, create and share reports | | ✓ | ✓ |
| Manage members, delete themes and reports | | | ✓ |

## Security

- **Workspace isolation:** every query filters on the caller's `workspaceId`, and other workspaces' ids return 404.
- **Row-level security (RLS):** Supabase gives each project a public web API that can read any table without RLS.
  RLS is on for every LOOP table with no policies, so that API returns nothing. The app isn't affected, because it
  connects to Postgres directly as the table owner.
- **New tables need RLS too:** add `ALTER TABLE "Name" ENABLE ROW LEVEL SECURITY;` to the migration that creates one.
  `npm run check` fails if it's missing.

- **Limits:** AI calls are limited per person and per workspace, and sign-in attempts per email and network. Above a
  limit the API returns 429 with `Retry-After`. The numbers are at the top of `lib/rate-limit.ts`.

## Checks

```bash
npm run check   # typecheck + lint + unit tests (no DB or network needed)
npm run smoke   # end-to-end checks against a running, seeded server
npm run eval    # score the AI's tagging and search against labelled reviews (see eval/README.md)
```

## Project layout

- `app/api/**`: thin route handlers (validate → check role → call service)
- `lib/services/*`: all business logic, always scoped to a workspace
- `lib/ai.ts`: prompts and AI calls (Claude or Gemini), validated with Zod
- `prisma/`: schema, migrations, seed data
