import { requireV1User } from "@/lib/api/v1/auth";
import { v1Error, v1Success } from "@/lib/api/v1/http";
import { purchaseMembership } from "@/lib/membership/plus-ledger";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  try {
    return v1Success(await purchaseMembership(auth.user.id), { request });
  } catch {
    console.error("GET /api/v1/me/membership failed");
    return v1Error(request, { code: "INTERNAL_ERROR", message: "Membership could not be loaded. Please try again.", status: 500, retryable: true });
  }
}
