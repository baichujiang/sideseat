-- Existing schedules begin at zero. Reminder delivery leaves this value alone.
ALTER TABLE "WeeklyPlan" ADD COLUMN "decisionVersion" INTEGER NOT NULL DEFAULT 0;
