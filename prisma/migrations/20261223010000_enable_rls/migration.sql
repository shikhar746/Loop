-- Row-level security: Supabase exposes the "public" schema through its Data API, where the "anon" role can read
-- any table without RLS. With RLS on and no policies, that API returns nothing.
-- LOOP is unaffected: it connects as the table owner, which RLS doesn't restrict. Workspace isolation still comes
-- from the "workspaceId" filter in every query.
ALTER TABLE "Workspace" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Feedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Import" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Theme" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FeedbackTheme" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Embedding" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Report" ENABLE ROW LEVEL SECURITY;

-- Prisma's own table. It doesn't exist in the shadow database that `migrate dev` uses, hence the check.
DO $$
BEGIN
  IF to_regclass('public."_prisma_migrations"') IS NOT NULL THEN
    ALTER TABLE public."_prisma_migrations" ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;
