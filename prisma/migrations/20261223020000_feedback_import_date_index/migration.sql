-- Lets a query limited to some files and dates find its rows directly. Column order: the two equality filters, then the range.
CREATE INDEX "Feedback_workspaceId_importId_createdAt_idx" ON "Feedback"("workspaceId", "importId", "createdAt");
