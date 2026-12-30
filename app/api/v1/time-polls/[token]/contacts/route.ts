import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json } from "@/lib/api/v1/http";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import { timePollFailure } from "@/lib/api/v1/time-poll-service";
import { notifyPollContactShare, replayPollContactShare, writePollContactShare } from "@/lib/api/v1/time-poll-contact-service";
import { sharePollContactsSchema } from "@/lib/time-polls/domain";
import { requestAppOrigin } from "@/lib/http/request-app-origin";

export const dynamic = "force-dynamic";
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const auth = await requireV1User(request); if (!auth.ok) return auth.response;
  const parsed = await parseV1Json(request, sharePollContactsSchema); if (!parsed.ok) return parsed.response;
  const { token } = await context.params;
  try {
    const userId = auth.user.id;
    const origin = requestAppOrigin(request);
    return await runTransactionalV1Mutation({
      request, actorId: userId, scope: `plan-contacts:${token}`, requestBody: parsed.data, status: 201,
      execute: tx => writePollContactShare(tx, token, userId, parsed.data, origin),
      projectReceipt: result => ({ pollId: result.poll.supportReference, deliveries: result.deliveries }),
      onReplay: body => replayPollContactShare(token, userId, parsed.data, origin, body),
      afterCommit: async result => notifyPollContactShare(userId, result),
    });
  } catch (cause) { return timePollFailure(request, cause); }
}
