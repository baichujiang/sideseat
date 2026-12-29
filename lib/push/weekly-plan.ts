import { createHash } from "node:crypto";
import type { UserPushPayload } from "./apns-payload";

/** Opaque correlation only. This never grants access to the organizer's plan. */
export function weeklyPlanWeekId(userId: string, sourceId: string, occurrenceDate: string) {
  return createHash("sha256").update(JSON.stringify([userId, sourceId, occurrenceDate])).digest("base64url").slice(0, 32);
}

/** A reminder is visible on the lock screen. Include no plan details or access tokens. */
export function weeklyPlanReminder(userId: string, sourceId: string, occurrenceDate: string) {
  const weekId = weeklyPlanWeekId(userId, sourceId, occurrenceDate);
  return {
    collapseId: weekId,
    title: "Your weekly draft is ready",
    body: "Review it in Plans before sharing.",
    url: `/web/plans?sourceId=${encodeURIComponent(sourceId)}&weekId=${weekId}`,
    category: "PLAN_UPDATE",
    data: { kind: "weekly_plan_ready", sourceId, weekId },
  } satisfies UserPushPayload;
}
