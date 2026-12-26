import { createHash } from "node:crypto";
import type { UserPushPayload } from "./apns-payload";

/** A reminder is visible on the lock screen. Include no plan details or access tokens. */
export function weeklyPlanReminder(sourceId: string, occurrenceDate: string) {
  return {
    collapseId: createHash("sha256").update(sourceId + ":" + occurrenceDate).digest("base64url").slice(0, 32),
    title: "Your weekly draft is ready",
    body: "Review it in Plans before sharing.",
    url: `/web/plans?sourceId=${encodeURIComponent(sourceId)}`,
    category: "PLAN_UPDATE",
    data: { kind: "weekly_plan_ready", sourceId },
  } satisfies UserPushPayload;
}
