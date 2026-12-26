import { z } from "zod";
import { parseV1Json, v1Success } from "@/lib/api/v1/http";
import type { PurchaseStage } from "@/lib/membership/plus-alert";
import { purchaseFailure } from "@/lib/membership/plus-http";
import { applyVerifiedCharge } from "@/lib/membership/plus-ledger";
import { verifyStoreNotification } from "@/lib/membership/plus-storekit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ signedPayload: z.string().min(1).max(131_072) }).strict();

// Apple authenticates this V2 endpoint with the signed payload, never a user session.
export async function POST(request: Request) {
  let stage: PurchaseStage = "request";
  try {
    const parsed = await parseV1Json(request, schema);
    if (!parsed.ok) return parsed.response;
    stage = "verify";
    const charge = await verifyStoreNotification(parsed.data.signedPayload);
    stage = "deliver";
    if (charge) await applyVerifiedCharge(charge);
    return v1Success({ received: true }, { request });
  } catch (error) {
    return purchaseFailure(request, error, stage);
  }
}
