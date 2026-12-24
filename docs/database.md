# Database

Postgres on Supabase, used through Prisma. The schema is in [prisma/schema.prisma](../prisma/schema.prisma).

## Tables

```mermaid
erDiagram
  Workspace ||--o{ User : has
  Workspace ||--o{ Import : has
  Workspace ||--o{ Feedback : has
  Workspace ||--o{ Theme : has
  Workspace ||--o{ Report : has
  Import |o--o{ Feedback : contains
  Feedback ||--o| Embedding : has
  Feedback ||--o{ FeedbackTheme : tagged
  Theme ||--o{ FeedbackTheme : used
  User ||--o{ EmailVerification : confirms
  User |o--o{ Import : uploaded
  User |o--o{ Report : generated
```

| Table | Holds | Worth knowing |
|---|---|---|
| `Workspace` | One company | Deleting it deletes everything in it |
| `User` | Account, role, password hash | One workspace each. Raising `sessionVersion` signs the person out everywhere |
| `Feedback` | One review, its tags and status | `importId` is null for items added by hand. `extraFields` keeps unmapped CSV columns |
| `Import` | One uploaded CSV | `fileHash` is unique per workspace. The file itself isn't stored |
| `Theme` | A topic such as Billing | Name is unique per workspace, and case-sensitive |
| `FeedbackTheme` | Links feedback to themes | Has the AI's `confidence`, 0 to 1 |
| `Embedding` | 1,024 numbers per review | Prisma can't read the vector type, so only raw SQL uses it |
| `Report` | A saved report | `contentJson` is a snapshot. It doesn't change when feedback does |
| `EmailVerification` | Pending confirmation links | Stores a hash of the link, never the link |
| `RateLimit` | Request counters | Keys hold ids or hashes, never raw emails or IP addresses |

Removing a member keeps the files they imported and the reports they made.

## Two different statuses

- `classificationStatus` is the AI's progress: `PENDING`, `DONE` or `FAILED`.
- `status` is the team's progress: `NEW`, `REVIEWED` or `ACTIONED`.

## Main indexes

| Index | Used for |
|---|---|
| `Feedback (workspaceId, createdAt)` | Inbox, dashboard and trends |
| `Feedback (workspaceId, importId, createdAt)` | Some files and dates only |
| `Feedback (workspaceId, classificationStatus)` | Finding the next items to tag |
| `Feedback` GIN on `to_tsvector('english', content)` | Inbox text search |
| `Embedding` HNSW on `vector` | Ask LOOP on more than 10,000 reviews |
| `Import (workspaceId, fileHash)` unique | Refusing the same file twice |

The GIN and HNSW indexes are written by hand in `prisma/migrations/20261003000200_search_indexes`, because Prisma's schema can't
describe them.

## Row-level security

Supabase gives each project a public web API that can read any table without row-level security (RLS). RLS is on for every
table, with no policies, so that API returns nothing.

**RLS does not separate workspaces here.** LOOP connects as the table owner, which RLS doesn't restrict. The `workspaceId` filter
in each query is what keeps workspaces apart.

## Changing the schema

1. Edit `prisma/schema.prisma`.
2. Create the migration without applying it:
   ```bash
   npm run db:migrate:dev -- --create-only --name describe_the_change
   ```
3. Open the new SQL file and **delete this line** if it is there. Prisma adds it because it doesn't know about the index:
   ```sql
   DROP INDEX "Embedding_vector_hnsw_idx";
   ```
4. For a new table, add `ALTER TABLE "Name" ENABLE ROW LEVEL SECURITY;`.
5. Apply it and run the checks. They fail if step 3 or 4 was missed:
   ```bash
   npm run db:migrate
   npm run check
   ```
