import "server-only";

import { cronMonitorUrlFor } from "@/lib/ops/cron-monitor-config";

export type ObservedCronJob =
  | "calendar-reminders"
  | "weekly-plans"
  | "plus-reconcile"
  | "chat-realtime-retention"
  | "student-verification-retention"
  | "product-funnel-retention"
  | "social-group-expiration"
  | "lmu-course-catalog"
  | "tum-course-catalog";

type CronMonitorPayload = {
  job: ObservedCronJob;
  status: "succeeded" | "failed";
  durationMs: number;
  occurredAt: string;
  error?: "CRON_FAILED";
};

const MONITOR_TIMEOUT_MS = 5_000;

async function reportCronResult(payload: CronMonitorPayload) {
  try {
    const monitorUrl = cronMonitorUrlFor(payload.job, payload.status);
    if (!monitorUrl) {
      console.error(`[cron-monitor] No monitor endpoint configured for ${payload.job}.`);
      return;
    }
    const response = await fetch(monitorUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(MONITOR_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[cron-monitor] ${payload.job} report returned ${response.status}.`);
    }
  } catch {
    console.error(`[cron-monitor] ${payload.job} report failed.`);
  }
}

export async function runObservedCron<T>(
  job: ObservedCronJob,
  operation: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await operation();
    await reportCronResult({
      job,
      status: "succeeded",
      durationMs: Date.now() - startedAt,
      occurredAt: new Date().toISOString(),
    });
    return result;
  } catch (cause) {
    await reportCronResult({
      job,
      status: "failed",
      durationMs: Date.now() - startedAt,
      occurredAt: new Date().toISOString(),
      error: "CRON_FAILED",
    });
    throw cause;
  }
}
