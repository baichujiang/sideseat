import "server-only";

import type { Prisma } from "@prisma/client";
import { getPlanRequest, PlansServiceError, type DirectPlanWrite } from "@/lib/api/v1/plans-service";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";

type PlanResponse = {
  plan: Awaited<ReturnType<typeof getPlanRequest>>;
  messageId?: string;
};

/** Reuse the identity of the write, never an old grant to display the conversation.
 * A counter proposal has its own id, distinct from the revision in the URL. */
async function replayPlan(actorId: string, receipt: Prisma.JsonValue): Promise<Prisma.JsonValue> {
  const cached = receipt && typeof receipt === "object" && !Array.isArray(receipt) ? receipt : null;
  const plan = cached?.plan;
  if (!plan || typeof plan !== "object" || Array.isArray(plan) || typeof plan.id !== "string") {
    throw new PlansServiceError("NOT_FOUND", "Plan request not found.");
  }
  const current = await getPlanRequest({ userId: actorId, planId: plan.id });
  return {
    plan: current,
    ...(typeof cached?.messageId === "string" ? { messageId: cached.messageId } : {}),
  };
}

export async function runDirectPlanMutation(options: {
  request: Request;
  actorId: string;
  scope: string;
  requestBody: unknown;
  status: 200 | 201;
  finalizeExpired?: () => Promise<void>;
  execute: (write: DirectPlanWrite) => Promise<PlanResponse>;
}) {
  const notifications: Array<() => void> = [];
  return runTransactionalV1Mutation({
    ...options,
    execute: tx => options.execute({ tx, afterCommit: job => notifications.push(job) }),
    onReplay: cached => replayPlan(options.actorId, cached),
    afterCommit: async () => {
      for (const schedule of notifications) {
        try {
          schedule();
        } catch {
          // A notification scheduling error cannot undo a committed calendar change.
          console.warn("plan.notification.schedule_failed");
        }
      }
    },
  });
}
