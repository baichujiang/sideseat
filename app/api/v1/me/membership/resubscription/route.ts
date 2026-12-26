import { z } from "zod";
import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { consumeV1RateLimit, rateLimitHeaders, rateLimitSubject } from "@/lib/api/v1/rate-limit";
import { plusSalesEnabled, PlusPurchaseError } from "@/lib/membership/plus-config";
import { purchaseFailure } from "@/lib/membership/plus-http";
import { checkResubscription } from "@/lib/membership/plus-resubscription";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.strictObject({ signedTransaction: z.string().min(1).max(65_536) }, {
  error: "Expected a signed transaction only.",
});

export async function POST(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;
  try {
    const rate = await consumeV1RateLimit({
      scope: "membership-resubscription", subject: rateLimitSubject(userId), limit: 6, windowMs: 60_000,
    });
    if (!rate.allowed) return v1Error(request, {
      code: "RATE_LIMITED", message: "Too many purchase requests. Please retry shortly.",
      status: 429, retryable: true, headers: rateLimitHeaders(rate),
    });
    const parsed = await parseV1Json(request, schema);
    if (!parsed.ok) return parsed.response;
    await checkResubscription(userId, parsed.data.signedTransaction);
    return v1Success({ canResubscribe: true }, { request });
  } catch (error) {
    const appleUnavailable = error instanceof PlusPurchaseError && error.status === 503 && plusSalesEnabled();
    return purchaseFailure(request, error, appleUnavailable ? "verify" : "request");
  }
}
