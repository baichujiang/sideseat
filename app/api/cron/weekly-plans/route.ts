import { finishWeeklyReminder, prepareDueWeeklyPlan, weeklyReminderCurrent } from "@/lib/api/v1/weekly-plan-service";
import { prisma } from "@/lib/db/prisma";
import { error, ok } from "@/lib/http";
import { runObservedCron } from "@/lib/ops/cron-observability";
import { notifyPendingUserPush } from "@/lib/push/notify-user";
import { weeklyPlanReminder } from "@/lib/push/weekly-plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function prepareWeeklyDrafts() {
  const now = new Date();
  let checked = 0, prepared = 0, failed = 0;
  let previous: string | undefined;
  while (true) {
    const rows = await prisma.weeklyPlan.findMany({
      where: { status: "ACTIVE", nextRunAt: { lte: now }, sourceId: { gt: previous } },
      select: { sourceId: true }, orderBy: { sourceId: "asc" }, take: 100,
    });
    if (rows.length === 0) break;
    checked += rows.length;
    previous = rows[rows.length - 1].sourceId;
    for (let index = 0; index < rows.length; index += 5) {
      const results = await Promise.allSettled(rows.slice(index, index + 5).map(async row => {
        const claim = await prepareDueWeeklyPlan(row.sourceId, now);
        if (!claim) return;
        if (!claim.retry) prepared++;
        if (!claim.pendingPushIds.length) return;
        const payload = weeklyPlanReminder(claim.userId, claim.sourceId, claim.occurrenceDate);
        const pending = await notifyPendingUserPush(claim.userId, payload, claim.pendingPushIds, () => weeklyReminderCurrent(claim));
        await finishWeeklyReminder(claim, pending);
        if (pending.length) throw new Error("Weekly reminder delivery failed.");
      }));
      failed += results.filter(result => result.status === "rejected").length;
    }
  }
  if (failed) throw new Error(`${failed} weekly draft jobs failed out of ${checked}.`);
  return { checked, prepared };
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return error("Unauthorized.", 401);
  try { return ok(await runObservedCron("weekly-plans", prepareWeeklyDrafts)); }
  catch { return error("Weekly draft processing failed.", 500); }
}
