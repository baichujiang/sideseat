import "server-only";
import { ReportReason } from "@prisma/client";
import { z } from "zod";

import { hashIdempotencyRequest } from "@/lib/api/v1/idempotency";
import { runV1Mutation } from "@/lib/api/v1/mutation";
import { installPairPeerBlock } from "@/lib/api/v1/pair-block-transaction";
import { hasPlanningBlock } from "@/lib/time-polls/planning";
import { userConnectionSafetyLocks } from "@/lib/v2/action-coordination/db-locks";

export const pollSafetySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("BLOCK") }).strict(),
  z.object({
    action: z.literal("REPORT"), reason: z.nativeEnum(ReportReason),
    details: z.string().trim().max(500).optional(),
  }).strict(),
]);

// Resolve the organizer from the visible link on the server. No supplied
// account ID, private URL, raw token or message text belongs in an API replay.
export async function performPollSafetyAction(
  actorId: string, token: string, input: z.infer<typeof pollSafetySchema>, key: string,
) {
  return runV1Mutation({
    actorId, scope: "time-poll-safety", key,
    requestHash: hashIdempotencyRequest({ token, input }),
    execute: async tx => {
      const poll = await tx.timePoll.findUnique({ where: { token }, select: { id: true, creatorId: true } });
      if (!poll || poll.creatorId === actorId) return null;
      const pair = [actorId, poll.creatorId];
      await userConnectionSafetyLocks(tx, pair);
      if (await hasPlanningBlock(tx, pair)) return null;
      const visible = await tx.timePoll.findFirst({
        where: { id: poll.id, token, creatorId: poll.creatorId }, select: { id: true },
      });
      if (!visible) return null;

      if (input.action === "REPORT") {
        const details = input.details?.replace(/(?:https?:\/\/|sideseat:\/\/|\/time-polls\/|#recover=)\S+/giu, "[link]")
          .replaceAll(token, "[link]");
        await tx.report.create({
          data: { reporterId: actorId, reportedUserId: poll.creatorId, reason: input.reason,
            details: ["[SideSeat plan " + poll.id + "]", details].filter(Boolean).join("\n") },
          select: { id: true },
        });
      } else {
        const result = await installPairPeerBlock(tx, {
          userId: actorId, blockedId: poll.creatorId, endedAt: new Date(),
        });
        if (result.kind !== "blocked") return null;
        await tx.mutualOpportunity.updateMany({
          where: {
            OR: [{ userAId: actorId, userBId: poll.creatorId }, { userAId: poll.creatorId, userBId: actorId }],
            status: { in: ["PENDING", "DRAFT", "MUTUAL"] },
          },
          data: { status: "UNAVAILABLE", terminalAt: new Date(), version: { increment: 1 } },
        });
      }
      return { status: 201, body: { action: input.action } };
    },
  });
}
