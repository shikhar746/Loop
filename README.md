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

## AI quality

Measured on 150 made-up reviews and 20 questions (`gemini-3.5-flash-lite` and `voyage-3.5-lite`, 23 December 2026). An
AI drafted the labels, and a person read and approved them.

| Tagging | 1 review per call | 10 per call (used by the app) |
|---|:-:|:-:|
| Sentiment accuracy | 92.7% | 96.0% |
| Theme precision | 81.1% | 86.1% |
| Theme recall | 98.2% | 97.0% |

**Search:** Ask LOOP's search found 81 of the 100 matching reviews.

These are small samples, so a gap of a few points can be chance. To score the saved answers again, run `npm run eval`.
To ask the AI again, run `npm run eval -- classify 10 --fresh`. Details are in [eval/README.md](eval/README.md).

## Documentation

| Page | Read it for |
|---|---|
| [Architecture](docs/architecture.md) | How the parts fit together, the main flows, decisions and known limits |
| [API reference](docs/api.md) | Every endpoint, who may call it, errors and limits |
| [Database](docs/database.md) | Tables, indexes, row-level security and safe migrations |
| [Setup and deployment](docs/deployment.md) | Settings, Vercel, commands and troubleshooting |
| [AI evaluation](eval/README.md) | How the AI's quality is measured |

## Project layout

- `app/api/**`: thin route handlers (validate → check role → call service)
- `lib/services/*`: all business logic, always scoped to a workspace
- `lib/ai.ts`: prompts and AI calls (Claude or Gemini), validated with Zod
- `prisma/`: schema, migrations, seed data
