# LOOP implementation plan

How to build [plan.md](plan.md), step by step, against the current code. `plan.md` says what and why; this file says
where and in what order. Tick the boxes in `plan.md` when a step is merged and tested.

## Working rules

- Commit directly to `main`, one commit per numbered task below. Run `npm run check` before every push.
- Every new endpoint needs: a Zod schema, a role guard, an `api-client` function, a type in `lib/types.ts`, an entry in
  `UI_CALLS` (`tests/api-contract.test.ts`), an assertion in `tests/contract.types.ts` and a request in `requests.http`.
- Every new query filters on `workspaceId`. Every new tenant table gets a cross-workspace check in `scripts/smoke.ts`.
- Create migrations with `--create-only`, and delete the generated `DROP INDEX "Embedding_vector_hnsw_idx"` line.
- Apply a migration to the database before pushing the code that needs it.

## Order and dependencies

```
1 Tests + CI ──> 2 Track imports ──> 3 Column mapping
                        └──────────> 4 File + date filters
1 Tests + CI ──> 5 Measure AI ──> batching
1 Tests + CI ──> 6 Limits + email verification
```

Steps 3 and 4 both need `importId` from step 2. Steps 5 and 6 only need step 1.

| Step | Migration | New dependency | Needs from you |
|---|---|---|---|
| 1 | No | No | Nothing |
| 2 | `Import` table, 2 `Feedback` columns | No | Nothing |
| 3 | No | No | Nothing |
| 4 | 1 index | No | pgvector 0.8+ on Supabase |
| 5 | No | No | 150 reviews and 20 questions labelled by hand |
| 6 | Usage table, verification table and column | Maybe an email SDK | An email provider and sender domain |

---

## Step 1: Green tests and CI

**What is wrong today.** Both problems were reproduced on 23 December 2026:

- `routeFor` in `tests/api-contract.test.ts` takes the first matching route, in the order the disk lists folders. Windows
  lists `import` before `[id]`, so the tests pass there. With `[id]` first, exactly 8 tests fail.
- `tests/backend-rules.test.ts` imports `lib/env.ts`, which throws when there is no `.env`. The whole file then fails to load.

**Tasks**

1. In `loadRoutes()`, sort routes segment by segment: static, then `:id`, then `*`. Add a test that
   `/api/feedback/import` and `/api/auth/signup` resolve to their static routes when the input order is reversed.
2. Add dummy values under `test.env` in `vitest.config.mts` for `DATABASE_URL`, `DIRECT_URL`, `NEXTAUTH_SECRET`,
   `VOYAGE_API_KEY`, `AI_PROVIDER` and `GEMINI_API_KEY`. This also stops tests from using real keys in a local `.env`.
3. Add `.github/workflows/check.yml`: on push and pull request, Node 24, `npm ci`, `npm run check`.
   `next-env.d.ts` isn't in git, so confirm that typecheck passes without it.

**Test:** the CI run is the clean clone. It must be green on Linux, where the folder order can differ.

---

## Step 2: Track, de-duplicate and undo CSV imports

**Schema**

```prisma
model Import {
  id           String     @id @default(cuid())
  workspaceId  String
  workspace    Workspace  @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  fileName     String
  fileHash     String     // SHA-256 of the uploaded bytes
  uploadedById String?    // nullable, so removing a member keeps their imports
  uploadedBy   User?      @relation(fields: [uploadedById], references: [id], onDelete: SetNull)
  createdAt    DateTime   @default(now())
  feedback     Feedback[]

  @@unique([workspaceId, fileHash])
  @@index([workspaceId, createdAt])
}
```

On `Feedback`, add `importId String?` (relation with `onDelete: Cascade`), `extraFields Json?` and `@@index([importId])`.
Existing, manual and simulated rows keep `importId = null`.

**Tasks**

1. Write the migration.
2. Change `importFeedbackCsv` in `lib/services/feedback.ts` to take the user id, file name and hash. The route hashes the
   raw bytes.
3. Generate the import id in code, then run `import.create` and `feedback.createMany` in one batch
   `db.$transaction([...])`. This avoids an interactive transaction on the Supabase pooler, as `themeLinkWrites` already does.
4. Turn a unique violation on `fileHash` into a 409 that names the earlier import and its date.
5. If no row is valid, don't create an `Import`, so the file isn't blocked.
6. Count rows whose content already exists in the workspace and return `duplicates` in `ImportResult`. Show it as a warning.
7. Add `lib/services/imports.ts`, `GET /api/imports` (session) and `DELETE /api/imports/[id]` (analyst and up).
8. Add an imports list to the inbox, with an undo button. The confirmation states how many reviews will be deleted,
   including any already marked reviewed or actioned.

**Behaviour to keep in mind**

- A corrected file has a new hash. If the first upload was partly imported, its good rows would be added twice. The
  duplicate warning should suggest undoing the first import.
- Undo leaves behind themes the AI created, and saved reports keep the quotes they already copied.
- Undo can run while tagging is in progress. `processItems` must treat a missing row as skipped, not crash.

**Test:** second upload returns 409; the same file in another workspace works; undo removes reviews, theme links and
embeddings; undo then re-upload works; another workspace gets 404 on undo.

---

## Step 3: Accept CSVs with different column names

**Flow:** choose file → preview → confirm mapping → import. The server stores nothing between calls, so the browser
sends the file again with the confirmed mapping.

**Tasks**

1. Add `lib/csv-mapping.ts` with no server imports: `matchKnownColumns(headers)` and `applyMapping(row, mapping)`.
   Move the header normalising out of `importFeedbackCsv`, and reject headers that become identical after it.
2. Define `columnMappingSchema`: `content` required; `channel`, `customer_label` and `created_at` nullable. Check that
   every column exists in the file and none is used twice.
3. Add `suggestColumnMapping` to `lib/ai.ts` using `callForcedTool`. Send the headers and 3 sample rows with long cells
   cut short. State that cells are data, not instructions.
4. Add `POST /api/feedback/import/preview` (analyst and up). It returns headers, sample rows, the suggested mapping and
   its source: `known`, `ai` or `manual`. An AI failure returns `manual`, not an error.
5. Accept `mapping` in the import request. Validate it again, because the browser can send anything.
6. Store unmapped, non-empty columns in `extraFields`, with a size limit per row.
7. Add the mapping screen to `components/inbox/import-csv-dialog.tsx`: one dropdown per field and a live sample.
8. Add a channel to use for the whole file when there is no channel column. Today those rows all become `OTHER`.

**Test:** known names make no AI call; a `contexts` column imports after confirmation; invented or repeated columns are
rejected; the flow works with the AI turned off; files that import today still import.

---

## Step 4: Choose which files and dates to analyse

**An existing problem this step fixes.** `searchSimilarFeedback` filters by workspace, but HNSW picks its nearest rows
from every workspace first and filters afterwards. As other workspaces grow, a small one can get too few results.

**Tasks**

1. Check the version on Supabase: `SELECT extversion FROM pg_extension WHERE extname = 'vector'`. If it is below 0.8,
   upgrade before starting task 4.
2. Add the index `Feedback (workspaceId, importId, createdAt)`.
3. Add `importIds` to `feedbackFiltersSchema`, plus an option for reviews not from a file. Apply it in
   `feedbackWhereSql`, so the inbox and dashboard get it too.
4. In `lib/search.ts`, count the selected rows, then choose:
   - **Up to `EXACT_SEARCH_MAX_ROWS` (10,000):** select the rows in a `MATERIALIZED` CTE and sort by distance.
   - **Above that:** `SET LOCAL hnsw.iterative_scan = strict_order` and the search, in one batch transaction. A plain
     `SET` would leak to other requests on the pooler.
5. Add optional `importIds`, `from` and `to` to Ask LOOP, then trends, then reports.
6. Build one `components/app/import-filter.tsx` and use it on all three pages, beside the existing date picker.
7. Save the chosen files in the report's `contentJson`, as an optional field so older reports still open.
8. Add `scripts/bench-search.ts` to time both routes and adjust the 10,000 limit.

**Decision:** spike detection compares a period with the one before it. When files are selected, both periods use the same
files. If the earlier period has no data from them, show "no earlier data" instead of a spike.

**Test:** a question limited to 3 files cites only those files; an import id from another workspace returns nothing; both
search routes return the same top results on a small dataset.

---

## Step 5: Measure AI quality, then cut LLM calls

**Tasks**

1. Add `eval/reviews.json` (150 reviews: expected sentiment and themes) and `eval/questions.json` (20 questions with
   matching review ids). Label them by hand. Labels written by the same model would only measure its agreement with itself.
   Include mixed reviews, very short ones, other languages, and text that tries to give the AI instructions.
2. Add `scripts/eval.ts` and `npm run eval`. Report sentiment accuracy, theme precision and recall, and the share of
   known matching reviews found in the top 12. Save the model name and date with the results.
3. Use a fixed theme list during the eval, so results don't depend on the order of reviews.
4. Record the baseline at 1 review per call.
5. Add `classifyFeedbackBatch` to `lib/ai.ts`. Give each review a short label such as `R1`, and validate each result
   separately so one bad item doesn't fail the batch. Retry only missing or invalid ones.
6. Cap a batch by total characters as well as count: one review can be 5,000 characters.
7. Compare 1 and 10 per call. Switch `processItems` and `PROCESS_BATCH_SIZE` only if accuracy drops by 2 points or less.
8. Put the numbers and the command in the README.

**Watch out:** in a batch, text in one review can influence the labels of others. Check this case separately. The whole
request must also stay inside the 60-second route limit.

---

## Step 6: Limits and account safety

**Rate limits**

1. Add an `AiUsage` table with a counter per workspace, user and time window, increased in a single SQL statement.
   Counting in memory doesn't work on Vercel, where requests hit different instances.
2. Add `RATE_LIMITED` to `ErrorCode` and return 429 with `Retry-After`.
3. Apply it to Ask LOOP, reports, re-classify, process-pending, single feedback creation and the import preview.
4. Make `useClassifyLoop` wait and continue on 429. Today any error ends the loop, so large imports would stop partway.
5. Limit sign-up and login attempts by IP address and email.

**Email verification**

6. Add `emailVerifiedAt` to `User`, and a table of hashed, expiring, single-use tokens. Mark existing users as verified
   in the migration so nobody is locked out.
7. Send the link on sign-up and add a resend button. Block sign-in until the address is verified.
8. Mark Google sign-ups as verified, and link Google only to accounts whose email is already verified.
9. Decide how members added by an admin are verified. Recommended: send them the same link.

**Test:** the request above the limit returns 429; limits are separate per workspace; a used or expired link fails; a
large import finishes despite 429s.

---

## Decisions needed

| When | Decision | Recommendation |
|---|---|---|
| Before step 5 | Who labels the reviews | You, so the numbers mean something |
| Before step 6 | Email provider | Resend through `fetch`, like the Voyage calls, so no new package |
| Before step 6 | AI limits | Start at 30 questions per user per hour and adjust from real usage |
