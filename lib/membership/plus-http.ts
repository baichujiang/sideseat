import "server-only";

import { v1Error } from "@/lib/api/v1/http";
import { alertPurchaseFailure, type PurchaseStage } from "./plus-alert";
import { PlusPurchaseError } from "./plus-config";

export async function purchaseFailure(request: Request, error: unknown, stage: PurchaseStage) {
  // Apple payloads, account tokens, environment credentials, and Prisma arguments
  // are intentionally excluded from response bodies and structured log events.
  const status = error instanceof PlusPurchaseError ? error.status : 500;
  if (status >= 500) console.error("plus.purchase.failure", { stage, status });
  await alertPurchaseFailure(stage, status);
  return v1Error(request, {
    status,
    code: status === 409 ? "STATE_CONFLICT" : status === 422 ? "INVALID_REQUEST" :
      status === 503 ? "FEATURE_UNAVAILABLE" : "INTERNAL_ERROR",
    message: error instanceof PlusPurchaseError ? error.message : "The purchase could not be processed. Please retry.",
    retryable: status >= 500,
  });
}
