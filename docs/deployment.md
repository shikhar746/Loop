# Setup, deployment and troubleshooting

The quick start is in the [README](../README.md#getting-started). This page covers the settings, production and common problems.

## Settings

Copy `.env.example` to `.env`. LOOP won't start while a required value is missing or still a placeholder, and it lists every
problem at once.

| Variable | Needed | What it is |
|---|---|---|
| `DATABASE_URL` | Yes | Supabase transaction pooler, port 6543. Used by the running app |
| `DIRECT_URL` | Yes | Supabase session pooler, port 5432. Used by migrations |
| `NEXTAUTH_SECRET` | Yes | 32 or more random characters: `openssl rand -base64 32` |
| `NEXTAUTH_URL` | Yes for sign-in outside Vercel | The app's address, such as `http://localhost:3000` |
| `AI_PROVIDER` | No | `gemini` or `anthropic`. Defaults to `anthropic` |
| `GEMINI_API_KEY` | If using Gemini | Google AI Studio key |
| `ANTHROPIC_API_KEY` | If using Claude | Starts with `sk-ant-` |
| `GEMINI_MODEL`, `ANTHROPIC_MODEL` | No | Default to `gemini-3.5-flash-lite` and `claude-sonnet-4-6` |
| `AI_CONCURRENCY` | No | AI calls at once, 1 to 8. Defaults to 8; use 2 on Gemini's free tier |
| `VOYAGE_API_KEY` | Yes | For embeddings |
| `EMBEDDING_MODEL` | No | Defaults to `voyage-3.5-lite` |
| `EMBEDDING_DIMENSIONS` | No | Must be 1024 |
| `RESEND_API_KEY`, `EMAIL_FROM` | No | Set both to require email verification |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | No | Set both to show "Continue with Google" |
| `SEED_DEMO_PASSWORD` | For `npm run seed` | Password for the demo accounts |

## Deploying to Vercel

1. Import the GitHub repository in Vercel.
2. Add the settings above. Set `NEXTAUTH_URL` to the production address.
3. Apply the migrations from your computer, with `.env` pointing at the production database:
   ```bash
   npm run db:migrate
   ```
4. Deploy, then open `/api/health`. It should say `"status": "ok"`.
5. For Google sign-in, add `<NEXTAUTH_URL>/api/auth/callback/google` as a redirect URI in Google Cloud Console.

**For every later change: apply new migrations before the code that needs them goes live.** Otherwise the new code looks for tables
that don't exist yet.

Email verification only affects accounts created after it is turned on. Older accounts can still sign in.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app locally |
| `npm run check` | Type check, lint and unit tests. Needs no database. GitHub Actions runs it on every push |
| `npm run db:migrate` | Applies migrations |
| `npm run seed` | Resets the demo workspaces |
| `npm run backfill` | Tags everything waiting, in every workspace |
| `npm run smoke` | End-to-end checks against a running, seeded app |
| `npm run eval` | Scores the AI. See [eval/README.md](../eval/README.md) |

**Careful:** `npm run seed` first deletes every workspace named "Acme Analytics" or "Globex", even one a real customer made. Don't
run it on a database with real customers.

`npm run smoke` adds and deletes data. To run it against another address:

```bash
SMOKE_BASE_URL=https://your-app.example npm run smoke
```

## Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| "LOOP cannot start: invalid environment configuration" | A setting is missing or still a placeholder | Fix each one the message lists |
| Errors about a missing table or column | Migrations weren't applied | `npm run db:migrate` |
| Items stay `PENDING` | The tab that was tagging them was closed | Click **Classify pending** in the inbox, or run `npm run backfill` |
| Items stay `FAILED` | AI key or quota problem | Check the keys, wait 2 minutes, then try again |
| "Free-tier rate limit was reached" | Gemini's per-minute quota | Set `AI_CONCURRENCY=2`, or use a paid key |
| "This file was already imported" | The same file was uploaded before | Undo that import first |
| Everything is slow locally | The database is far away, and port 6543 with one connection queues queries | Use a nearer region, or point the local `DATABASE_URL` at port 5432 |
| Google button is missing | Only one of the two Google settings is set | Set both |
| Verification email never arrives | Key, or sender domain not verified in Resend | Check Resend, then ask for another link on the sign-in page |

The API logs status codes and error types, never customer text or keys. On Vercel, they are in the project's logs.

## Undoing a bad release

- **Code:** in Vercel, promote the previous deployment.
- **Database:** migrations have no automatic undo. Write a new migration that reverses the change. The December 2026 migrations only
  add things, so the older code still runs with them.
