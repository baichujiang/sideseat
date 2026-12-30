import { requireV1User } from "@/lib/api/v1/auth";
import { v1Error } from "@/lib/api/v1/http";
import { requireV1Cuid } from "@/lib/api/v1/ids";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import {
  CalendarSubscriptionNotFoundError,
  revokeCalendarSubscription,
} from "@/lib/calendar/calendar-subscription-service";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ linkId: string }> },
) {
  const auth = await requireV1User(request);
  if (!auth.ok) return auth.response;
  const { linkId } = await params;
  const idCheck = requireV1Cuid(request, linkId, "linkId");
  if (!idCheck.ok) return idCheck.response;
  const check = request.headers.get("Idempotency-Replay-Only");
  if (check !== null && check !== "true") {
    return v1Error(request, { code: "INVALID_REQUEST", field: "Idempotency-Replay-Only",
      message: "Only true is valid for Idempotency-Replay-Only.", status: 422 });
  }

  try {
    return await runTransactionalV1Mutation({
      request,
      actorId: auth.user.id,
      scope: `native-calendar-subscription-revoke:${linkId}`,
      requestBody: { linkId },
      status: 200,
      replayOnly: check === "true",
      execute: tx => revokeCalendarSubscription(tx, { ownerUserId: auth.user.id, linkId }),
    });
  } catch (cause) {
    if (cause instanceof CalendarSubscriptionNotFoundError) {
      return v1Error(request, {
        code: "NOT_FOUND",
        field: "linkId",
        message: cause.message,
        status: 404,
      });
    }
    console.error("DELETE /api/v1/calendar/subscriptions/[linkId]", cause);
    return v1Error(request, {
      code: "INTERNAL_ERROR",
      message: "The calendar connection could not be revoked.",
      status: 500,
      retryable: true,
    });
  }
}
