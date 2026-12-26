import { z } from "zod";
import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { consumeV1RateLimit, rateLimitHeaders, rateLimitSubject } from "@/lib/api/v1/rate-limit";
import type { PurchaseStage } from "@/lib/membership/plus-alert";
import { purchaseFailure } from "@/lib/membership/plus-http";
import { accountToken, applyVerifiedCharge, purchaseMembership } from "@/lib/membership/plus-ledger";
import { verifyDevicePurchase } from "@/lib/membership/plus-storekit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ signedTransaction: z.string().min(1).max(65_536) }).strict();

export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;
  let stage: PurchaseStage = "request";
  try {
    const rate = await consumeV1RateLimit({
      scope: "membership-apple", subject: rateLimitSubject(userId), limit: 30, windowMs: 60_000,
    });
    if (!rate.allowed) return v1Error(request, {
      code: "RATE_LIMITED", message: "Too many purchase requests. Please retry shortly.",
      status: 429, retryable: true, headers: rateLimitHeaders(rate),
    });
    const parsed = await parseV1Json(request, schema);
    if (!parsed.ok) return parsed.response;
    stage = "deliver";
    const token = await accountToken(userId);
    stage = "verify";
    const charge = await verifyDevicePurchase(parsed.data.signedTransaction, token);
    stage = "deliver";
    await applyVerifiedCharge(charge, userId);
    return v1Success(await purchaseMembership(userId), { request });
  } catch (error) {
    return purchaseFailure(request, error, stage);
  }
}
