-- Only milestones observed after deployment. No backfill using inferred timestamps.
ALTER TABLE "TimePoll"
    ADD COLUMN "firstSharedAt" TIMESTAMP(3),
    ADD COLUMN "firstWeeklyPreviewAt" TIMESTAMP(3);

CREATE INDEX "TimePoll_firstSharedAt_idx" ON "TimePoll"("firstSharedAt");
