# LOOP improvement plan

Status: steps 1 to 4 are done (one timing test is open in step 4), the rest is planned. Tick a box only when the change is merged and tested.

## How LOOP works today

One review, "I was billed twice", from upload to answer:

1. **Save**: the row goes into the `Feedback` table as `PENDING`.
2. **Tag**: the LLM returns a sentiment, 1 to 3 themes, a feature area and a reason. Zod validates it, with one retry.
3. **Embed**: Voyage turns the original review text into 1,024 numbers, stored in the `Embedding` table.
4. **Done**: `DONE` if both AI steps worked, otherwise `FAILED` and retried later.

The team then gets:

- **Trends**: counts by theme, with spike detection
- **Reports**: numbers from SQL, words from the LLM
- **Ask LOOP**: embed the question, fetch up to 12 similar reviews, answer from those with citations (RAG)

## Decisions

| Question | Decision | Why |
|---|---|---|
| One table per CSV? | No. One `Feedback` table with an `importId` | Every CSV holds the same kind of thing. Separate tables make trends and migrations painful. |
| One database per company? | Not now. Shared tables, filtered by `workspaceId` | Dedicated databases give stronger isolation, but each needs its own hosting, backups and migrations. |
| B-tree or HNSW? | Both, chosen by selected row count | Small selections can be searched exactly. Large ones need an approximate index. |
| One review per LLM call? | Move to about 10 per call | 500 reviews take 50 calls instead of 500. Only after accuracy can be measured. |

## Build order

### 1. Green tests and CI

- [x] In `tests/api-contract.test.ts`, sort routes static, then dynamic, then catch-all, as Next.js does. 8 tests fail today because `/api/feedback/import` is matched against `[id]`.
- [x] Give Vitest dummy env vars so `tests/backend-rules.test.ts` can load on a clean clone.
- [x] Add a GitHub Actions workflow that runs `npm run check` on every push.

**Done when:** a fresh clone passes `npm run check`, and CI is green.

### 2. Track, de-duplicate and undo CSV imports

- [x] Add an `Import` table: `workspaceId`, `fileName`, `fileHash`, `uploadedById`, `createdAt`.
- [x] Add to `Feedback`: an optional `importId` (cascade on delete) and an `extraFields` JSON column.
- [x] Make `(workspaceId, fileHash)` unique, so the same file can't be imported twice.
- [x] Create the `Import` row and its feedback rows in one transaction.
- [x] Warn about repeated rows across different files, but don't block them: two customers can both write "Great app".
- [x] Add an imports list with an undo button.

**Watch out:** create the migration with `--create-only` and delete the generated `DROP INDEX "Embedding_vector_hnsw_idx"` line.

**Done when:** uploading a file twice is refused, and undo removes its reviews, theme links and embeddings.

### 3. Accept CSVs with different column names

- [x] Match known names first (`content`, `contents`, `review`, `comment`), with no LLM call.
- [x] If still unsure, make one LLM call per file with the headers and 3 sample rows. Example: `{ "content": "contexts", "customer_label": "user", "created_at": null }`.
- [x] Validate the result: every column named must exist in the file, and none may be used twice.
- [x] Show the mapping for the analyst to confirm before importing.
- [x] Keep unmapped columns, such as a star rating, in `extraFields`.
- [x] If the LLM is unavailable, let the analyst map the columns by hand.

**Done when:** a file with a `contexts` column imports correctly after confirmation.

### 4. Choose which files and dates to analyse

- [x] Add a file picker and date range to Ask LOOP, then to trends and reports.
- [x] Add a B-tree index on `Feedback ("workspaceId", "importId", "createdAt")`.
- [x] Count the selected rows, then choose the search:
  - **Up to about 10,000 rows:** filter first, then compare every selected embedding. Exact. Select the rows in a `MATERIALIZED` CTE so Postgres doesn't use HNSW.
  - **More than that:** HNSW with pgvector iterative scan (0.8+), so the filter doesn't leave too few results.
- [ ] Time both routes and adjust the 10,000 starting value. Exact search took about 70 ms on 5,000 rows locally. At that size Postgres skips the HNSW index by itself, so the limit still needs a test on a larger dataset.
- [x] Keep the `workspaceId` filter on every query, including file selection.

**Done when:** a question limited to 3 files never cites a review from another file.

### 5. Measure AI quality, then cut LLM calls

- [ ] Hand-label 150 reviews (drafts are in `eval/reviews.csv`; a person must check them). Report sentiment accuracy, and precision and recall for themes.
- [ ] Write 20 questions with known matching reviews (drafts are in `eval/questions.csv`). Report how many of those reviews the search finds.
- [ ] Send about 10 reviews per LLM call. Check that every `id` comes back, and retry only the missing ones. Built and
  tested in `lib/ai-batch.ts`; the app still sends 1 until the labels are checked.
- [ ] Compare 1 per call with 10 per call on the labelled set before switching.

**Done when:** the README shows measured numbers and how to reproduce them.

### 6. Limits and account safety

- [x] Limit AI calls per user and per workspace, and return 429 above the limit.
- [x] Limit sign-up and sign-in attempts, and make large imports wait at a limit instead of stopping.
- [x] Verify email addresses at sign-up. Off until `RESEND_API_KEY` and `EMAIL_FROM` are set.

## Later, if needed

- Background job queue, so tagging continues after the tab closes, with row locking so no review is processed twice
- Manual theme editing, for when the LLM picks the wrong one
- Send "how many" questions to a SQL count instead of RAG
- Reviews with several problems: allow 5 themes and embed each problem separately
- Combine keyword and meaning search, if the 20 test questions show misses
- Postgres Row-Level Security as a second layer of workspace isolation
- `Membership` table, so one user can belong to several workspaces

## Not doing now

- A dedicated database per workspace
- Kubernetes, Kafka or a separate vector database
