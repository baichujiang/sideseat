-- Retry only the devices still pending for this series and occurrence.
ALTER TABLE "WeeklyPlan" ADD COLUMN "pendingPushIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
