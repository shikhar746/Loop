# Architecture

How LOOP is put together, and why. For setup and running it in production, see [deployment.md](deployment.md).

## Overview

LOOP is one Next.js 14 app on Vercel. The pages, the REST API and the business logic live in the same project.

```mermaid
flowchart LR
  B[Browser] -->|HTTPS + session cookie| R[Route handlers<br/>app/api]
  R --> S[Services<br/>lib/services]
  S -->|Prisma and raw SQL| P[(Supabase Postgres<br/>+ pgvector)]
  S -->|tagging, answers, reports,<br/>column mapping| L[Gemini or Claude]
  S -->|embeddings| V[Voyage AI]
  S -.->|optional| E[Resend<br/>verification emails]
```

| Layer | Where | Job |
|---|---|---|
| Pages | `app/(app)`, `app/(auth)`, `app/(print)`, `components/` | What the user sees |
| Middleware | `middleware.ts` | Sends signed-out visitors to `/login`. Runs on the Edge, so it never touches the database |
| Route handlers | `app/api/**/route.ts` | Validate input, check the role, check the limit, call a service |
| Services | `lib/services/*` | All business logic. Functions on workspace data take `workspaceId` first |
| AI | `lib/ai.ts`, `lib/ai-batch.ts` | Prompts and AI calls, for either provider |
| Search | `lib/search.ts` | Embeddings and vector search |

Handlers are wrapped in `withHandler` (`lib/http.ts`), which turns any error into the same JSON shape. See [api.md](api.md#errors).

## Workspaces and roles

Every company shares the same tables, and each workspace-owned row has a `workspaceId`.

- `requireSession` (`lib/guards.ts`) re-reads the user from the database on every API request, so a role change or removal
  takes effect at once, even though the session cookie lasts 7 days.
- The `workspaceId` always comes from that user, never from the request.
- Another workspace's id returns 404, not 403, so it doesn't reveal that the row exists.

Row-level security is also on, but it does a different job. See [database.md](database.md#row-level-security).

## Importing a CSV

```mermaid
sequenceDiagram
  participant U as Analyst
  participant A as API
  participant L as LLM
  participant D as Postgres
  U->>A: POST /api/feedback/import/preview (file)
  A->>D: same file already imported? (SHA-256)
  A->>A: match known column names
  opt no known text column
    A->>L: headers + 3 sample rows
    L-->>A: suggested mapping
  end
  A-->>U: suggested mapping, nothing saved
  U->>A: POST /api/feedback/import (file + confirmed mapping)
  A->>D: one transaction: Import + rows as PENDING
  loop until remaining = 0
    U->>A: POST /api/feedback/process-pending
    A->>L: tag up to 10 reviews
    A->>D: save tags and embeddings, mark DONE or FAILED
  end
```

- If the AI is down, slow or over its limit, the analyst maps the columns by hand.
- Columns LOOP has no field for are kept in `Feedback.extraFields`. The app doesn't show them yet.
- Repeated text from another file is reported as a warning, not refused.
- Undoing an import deletes its feedback, theme links and embeddings. Themes it created stay.

## Tagging

Each review gets a sentiment, a score from -1 to 1, one to three themes, a feature area and a one-line reason.

1. The model must answer through one function call, and the arguments are checked with Zod. A bad answer gets one retry.
2. Bulk items share a call: up to 10 reviews or 12,000 characters (`planBatches`).
3. Each result is checked on its own. One more call asks only for the missing ones.
4. An item is `DONE` only if both tagging and embedding worked. Otherwise it is `FAILED`, and tried again after 2 minutes.
5. An item that failed before is retried alone, so one bad review can't block nine others.

**The browser drives the loop** (`lib/hooks/use-classify-loop.ts`). A Vercel function ends with its response, so there is no
background worker. Closing the tab pauses tagging; the rows stay `PENDING`. `npm run backfill` does the same from a terminal.

## Ask LOOP

1. Embed the question.
2. Count the reviews in the chosen files and dates, then search:

   | Selected reviews | Search | Result |
   |---|---|---|
   | Up to 10,000 | Filter first, then compare every row | Exact |
   | More | HNSW index with an iterative scan | Approximate, but fast |

3. Keep up to 12 matches with a similarity of at least 0.3. If none are left, say so without calling the LLM.
4. The LLM answers only from those reviews, citing them as `[F1]`, `[F2]` and so on.
5. Remove any citation that LOOP didn't supply.

The 10,000 limit comes from `scripts/bench-search.ts`. The timings are in [plan.md](../plan.md).

## Trends and reports

- A theme is **spiking** when it has at least 5 items and is up at least 50% on the previous period of the same length, or up
  from zero. If the chosen files have nothing from before, nothing is flagged.
- In a report, SQL computes every number. The LLM only writes the text, and any theme or quote it names must be one it was
  given.
- Days are counted in UTC.

## Main decisions

| Decision | Why | Cost |
|---|---|---|
| Shared tables with `workspaceId` | One database to run and migrate | A forgotten filter could leak data |
| One `Feedback` table, not one per CSV | Trends stay one query; migrations run once | Unusual columns go into JSON |
| pgvector, not a separate vector database | One query joins and filters; deletes cascade | Postgres does the vector work too |
| Two LLM providers behind one function | The demo can use a free tier | Two adapters to maintain |
| Limits counted in Postgres, not Redis | No extra service | One or two extra writes per AI call |
| Browser-driven tagging, not a queue | No extra service | Stops when the tab closes |

## Known limits

- **Two tabs can tag the same rows,** because rows aren't claimed first. This wastes AI calls.
- **Citation markers can open the wrong card** when the model lists citations in a different order from the text. The API
  should return each citation's label.
- **"How many" questions** aren't counted. Ask LOOP only sees 12 reviews.
- **Themes can't be corrected by hand.** Only the AI can tag an item again.
- **Shared report links** don't expire and can't be revoked, except by deleting the report.
- **One person belongs to one workspace.**
