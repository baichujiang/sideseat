import "server-only";
import { consumeV1RateLimit } from "@/lib/api/v1/rate-limit";
import { plusAlertUrl } from "./plus-alert-url.mjs";

type FailureCategory = "APPLE_VERIFICATION_UNAVAILABLE" | "ENTITLEMENT_DELIVERY_FAILED";
export type PurchaseStage = "request" | "verify" | "deliver";

const COOLDOWN = 15 * 60_000;
const nextAttempt = new Map<FailureCategory, number>();

async function allowed(category: FailureCategory, now: number) {
  // Reserve locally before awaiting anything, even when the database is down.
  if ((nextAttempt.get(category) ?? 0) > now) return false;
  nextAttempt.set(category, now + COOLDOWN);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const permit = await Promise.race([
      consumeV1RateLimit({ scope: "plus-alert", subject: category, limit: 1, windowMs: COOLDOWN }, new Date(now)),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 750); }),
    ]);
    return permit?.allowed ?? true;
  } catch {
    // When the shared limiter is unavailable, the local cap still protects
    // this instance. A database incident must not silently disable all alerts.
    return true;
  } finally {
    clearTimeout(timer);
  }
}

export async function alertPurchaseFailure(stage: PurchaseStage, status: number) {
  // Invalid receipts, account conflicts, user cancellation and malformed
  // requests are client outcomes, not pages for the on-call operator.
  if (stage === "request" || status < 500) return;
  const endpoint = plusAlertUrl(process.env.STOREKIT_PLUS_ALERT_URL);
  if (!endpoint) return;
  const category: FailureCategory = stage === "verify" ? "APPLE_VERIFICATION_UNAVAILABLE" : "ENTITLEMENT_DELIVERY_FAILED";
  try {
    if (!await allowed(category, Date.now())) return;
    const result = await fetch(endpoint, {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(2_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "plus.purchase.failure", category }),
    });
    if (!result.ok) console.error("plus.alert.rejected", { category });
  } catch {
    console.error("plus.alert.unavailable", { category });
  }
}
