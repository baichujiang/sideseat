import { after } from "next/server";
import { requireV1User } from "@/lib/api/v1/auth";
import { requireV1Cuid } from "@/lib/api/v1/ids";
import { runDirectPlanMutation } from "@/lib/api/v1/direct-plan-mutation";
import { parseV1Json, v1Error } from "@/lib/api/v1/http";
import { cancelPlanInTransaction, cancellationPush, planCancellationSchema } from "@/lib/api/v1/plan-cancellations";
import { planRequestV1 } from "@/lib/api/v1/plans-dto";
import { PlansServiceError, mapPlansError } from "@/lib/api/v1/plans-service";
import { LegacyPlanTransitionConflictError } from "@/lib/plans/legacy-plan-commitment-compat";
import { isDirectChatNotificationDeliverable, notifyUserPush } from "@/lib/push/notify-user";
export const dynamic = "force-dynamic";
export async function POST(request: Request, { params }: { params: Promise<{ planId: string }> }) {
 const auth = await requireV1User(request); if (!auth.ok) return auth.response;
 const { planId } = await params;
 const check = requireV1Cuid(request, planId, "planId"); if (!check.ok) return check.response;
 const parsed = await parseV1Json(request, planCancellationSchema); if (!parsed.ok) return parsed.response;
 try {
  return await runDirectPlanMutation({
    request,
    actorId: auth.user.id,
    scope: "native-plan-cancel:" + planId,
    requestBody: parsed.data,
    status: 200,
    execute: async write => {
      const { notice, created } = await cancelPlanInTransaction(write.tx, auth.user.id, planId, parsed.data);
      if (created) {
        const { recipientId } = notice;
        const connectionId = notice.plan.connectionId;
        const payload = cancellationPush(notice);
        write.afterCommit(() => after(async () => {
          if (await isDirectChatNotificationDeliverable({ senderId: auth.user.id, connectionId, planId })) {
            await notifyUserPush(recipientId, payload);
          }
        }));
      }
      return { plan: planRequestV1(notice.plan, auth.user.id) };
    },
  });
 } catch (cause) {
  if (cause instanceof PlansServiceError) return v1Error(request, mapPlansError(cause));
  if (cause instanceof LegacyPlanTransitionConflictError) return v1Error(request, {code:"STATE_CONFLICT", message:cause.message, status:409});
  console.error("Cancel plan failed", cause);
  return v1Error(request, {code:"INTERNAL_ERROR", message:"The plan could not be canceled.", status:500, retryable:true});
 }
}
