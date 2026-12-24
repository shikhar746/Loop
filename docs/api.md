# API reference

All paths are under `/api`. Requests and responses are JSON, except CSV uploads. [requests.http](../requests.http) has a
ready-made example for each endpoint.

## Signing in

NextAuth handles sign-in at `/api/auth/*` and sets an HTTP-only session cookie that lasts 7 days. Send that cookie with every
request. There are no API keys.

**Who may call** in the tables below: *Anyone* needs no sign-in, *Viewer+* is any signed-in user, *Analyst+* is an Analyst or
Admin.

## Errors

Every error has the same shape:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Some fields are invalid.", "details": [{ "path": "question", "message": "must be at least 3 characters" }] } }
```

| Status | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad input. `details` lists the fields, when known |
| 401 | `UNAUTHENTICATED` | Not signed in, or the session was ended |
| 403 | `FORBIDDEN` | Your role can't do this |
| 404 | `NOT_FOUND` | Doesn't exist, or belongs to another workspace |
| 409 | `CONFLICT` | Already exists (such as a file imported before), or breaks a rule such as "keep one admin" |
| 429 | `RATE_LIMITED` | Over a limit. `Retry-After` and `details.retryAfterSeconds` say how long to wait |
| 502 | `AI_UNAVAILABLE` | The AI or embedding service failed. Try again |
| 500 | `INTERNAL` | Something else went wrong |

## Lists, dates and files

- **Paging:** `?page=1&pageSize=25` (100 at most). Responses have `items`, `page`, `pageSize`, `total` and `totalPages`.
- **Dates:** ISO, such as `2026-12-01`. A bare end date includes that whole day, in UTC.
- **Files:** `importIds` limits results to some CSV files, 50 at most. Use `none` for feedback that didn't come from a file.
  It is comma-separated in a query string, and an array in a JSON body.

## Accounts

| Endpoint | Who | What it does |
|---|---|---|
| `POST /auth/signup` | Anyone | Creates a workspace and its first Admin. Body: `name`, `email`, `password` (8+), `workspaceName` |
| `POST /auth/verify-email` | Anyone | Confirms an address. Body: `token`, `password` |
| `POST /auth/resend-verification` | Anyone | Sends another link. Always returns `{ "ok": true }` |
| `GET /me` | Viewer+ | The signed-in user and workspace |
| `GET /members` | Admin | Lists members |
| `POST /members` | Admin | Adds a member. Body: `name`, `email`, `role`, `tempPassword` (8+) |
| `PATCH /members/[id]` | Admin | Changes a `role`. Not your own |
| `DELETE /members/[id]` | Admin | Removes a member. Not yourself |

## Feedback

| Endpoint | Who | What it does |
|---|---|---|
| `GET /feedback` | Viewer+ | Lists feedback. Filters: `q`, `channel`, `sentiment`, `themeId`, `status`, `from`, `to`, `importIds`. `sort`: `newest`, `oldest`, `most_negative` |
| `POST /feedback` | Analyst+ | Adds one item and tags it. Body: `content`, `channel`, optional `customerLabel`, `sourceRef` |
| `GET /feedback/[id]` | Viewer+ | One item |
| `PATCH /feedback/[id]` | Analyst+ | Changes `status` or `customerLabel` |
| `DELETE /feedback/[id]` | Analyst+ | Deletes one item |
| `POST /feedback/[id]/classify` | Analyst+ | Tags one item again |
| `POST /feedback/process-pending` | Analyst+ | Tags the next 10 waiting items. Call it until `remaining` is 0 |
| `POST /feedback/simulate` | Analyst+ | Adds sample items. Body: `channel`, `count` (5–25) |

Values:

- `channel`: `SUPPORT_TICKET`, `APP_REVIEW`, `NPS_SURVEY`, `SALES_NOTE`, `COMMUNITY`, `OTHER`
- `sentiment`: `POS`, `NEU`, `NEG`
- `status`: `NEW`, `REVIEWED`, `ACTIONED`

If the AI fails, `POST /feedback` still returns 201. The item is saved as `FAILED` and tagged later.

## CSV imports

| Endpoint | Who | What it does |
|---|---|---|
| `POST /feedback/import/preview` | Analyst+ | Reads the file and suggests a mapping. Saves nothing |
| `POST /feedback/import` | Analyst+ | Imports the file |
| `GET /imports` | Viewer+ | Lists imported files |
| `DELETE /imports/[id]` | Analyst+ | Undoes an import and deletes its feedback |

Both uploads are `multipart/form-data` with a `file` field: 2 MB and 1,000 rows at most. The import also takes:

- `mapping`: JSON saying which column is which. Without it, only the exact names below are read.
- `defaultChannel`: used for every row when no column is mapped to `channel`.

```bash
curl -b cookies.txt http://localhost:3000/api/feedback/import \
  -F file=@reviews.csv \
  -F 'mapping={"content":"contexts","channel":null,"customer_label":"user","created_at":null}' \
  -F defaultChannel=APP_REVIEW
```

```json
{ "importId": "…", "imported": 498, "duplicates": 3, "failed": 2, "errors": [{ "row": 17, "message": "content is required" }] }
```

`duplicates` counts imported rows whose text was already in the workspace. It is only a warning. `row` matches the spreadsheet,
counting the header as row 1.

## Themes and analytics

| Endpoint | Who | What it does |
|---|---|---|
| `GET /themes` | Viewer+ | Lists themes with counts. Optional `from`, `to` |
| `POST /themes` | Analyst+ | Creates a theme. Body: `name` (40 characters at most), optional `description`, `color` |
| `GET /themes/[id]` | Viewer+ | One theme, its sentiment mix and its latest 20 items |
| `PATCH /themes/[id]` | Analyst+ | Changes `name`, `description` or `color` |
| `DELETE /themes/[id]` | Admin | Deletes a theme. Its feedback stays |
| `GET /themes/trends` | Viewer+ | Counts per theme over time. `period`: `7d`, `30d`, `90d`, or both `from` and `to`. `bucket`: `day`, `week`. Optional `importIds` |
| `GET /analytics` | Viewer+ | Dashboard numbers. Takes the same filters as `GET /feedback` |

## Ask LOOP

`POST /insights/ask` (Viewer+). Only `question` is required.

```json
{ "question": "Why are customers unhappy with billing?", "importIds": ["…"], "from": "2026-05-01", "to": "2026-06-30" }
```

```json
{
  "answer": "Most complaints are about being charged twice [F1][F3].",
  "citations": [
    { "id": "…", "content": "I was billed twice", "channel": "APP_REVIEW", "customerLabel": "Riya", "createdAt": "2026-05-14T00:00:00.000Z", "similarity": 0.712 }
  ],
  "insufficientEvidence": false
}
```

`citations` are in the order the model listed them, without their `[F1]` labels.

## Reports

| Endpoint | Who | What it does |
|---|---|---|
| `GET /reports` | Viewer+ | Lists reports |
| `POST /reports` | Analyst+ | Creates a report. Body: `periodStart`, `periodEnd` (one year at most), optional `title`, `importIds` |
| `GET /reports/[id]` | Viewer+ | One report |
| `DELETE /reports/[id]` | Admin | Deletes a report and its shared link |
| `POST /reports/[id]/share` | Analyst+ | Returns `shareToken` and `sharePath`. Anyone with the link can read the report |

## Health

`GET /health` (Anyone) returns 200 if the database answers, and 503 if it doesn't.

## Limits

| Action | Per person | Per workspace |
|---|---|---|
| Ask LOOP | 30 an hour | 150 an hour |
| Create a report | 10 an hour | 30 an hour |
| Add or re-tag one item | 60 an hour | 300 an hour |
| `process-pending` | 60 per 10 minutes | 60 per 10 minutes |
| AI column suggestion | 20 an hour | 60 an hour |

| Account action | Limit |
|---|---|
| Sign in | 10 per email and network, and 50 per network, every 15 minutes |
| Sign up | 10 per network an hour |
| Confirm an email | 10 tries per link every 15 minutes |
| Resend a link | 5 per email and 20 per network an hour |

An AI column suggestion that hits its limit doesn't fail the preview: the analyst maps the columns by hand. The numbers are at
the top of `lib/rate-limit.ts`.
