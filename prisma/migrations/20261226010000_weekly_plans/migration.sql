CREATE TABLE "WeeklyPlan" (
  "sourceId" TEXT PRIMARY KEY REFERENCES "TimePoll"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "status" TEXT NOT NULL CHECK ("status" IN ('ACTIVE', 'PAUSED', 'STOPPED')),
  "occurrenceDate" TEXT NOT NULL,
  "readyAt" TIMESTAMP(3),
  "nextRunAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "WeeklyPlan_status_nextRunAt_idx" ON "WeeklyPlan"("status", "nextRunAt");

CREATE TABLE "WeeklyPlanOccurrence" (
  "sourceId" TEXT NOT NULL REFERENCES "WeeklyPlan"("sourceId") ON DELETE CASCADE ON UPDATE CASCADE,
  "occurrenceDate" TEXT NOT NULL,
  "action" TEXT NOT NULL CHECK ("action" IN ('CONFIRM', 'SKIP')),
  "createdPollId" TEXT REFERENCES "TimePoll"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("sourceId", "occurrenceDate")
);
CREATE UNIQUE INDEX "WeeklyPlanOccurrence_createdPollId_key" ON "WeeklyPlanOccurrence"("createdPollId");
