import { requireV1User } from "@/lib/api/v1/auth";
import { parseV1Json, v1Error, v1Success } from "@/lib/api/v1/http";
import { runTransactionalV1Mutation } from "@/lib/api/v1/transactional-mutation";
import { createTimePoll, listTimePolls, replayCreatedTimePoll, timePollFailure } from "@/lib/api/v1/time-poll-service";
import { requestAppOrigin } from "@/lib/http/request-app-origin";
import { createTimePollSchema } from "@/lib/time-polls/domain";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await requireV1User(request); if (!auth.ok) return auth.response;
  try { return v1Success(await listTimePolls(auth.user.id, requestAppOrigin(request)), { request }); }
  catch (cause) { return timePollFailure(request, cause); }
}

export async function POST(request: Request) {
  const auth = await requireV1User(request); if (!auth.ok) return auth.response;
  const parsed = await parseV1Json(request, createTimePollSchema); if (!parsed.ok) return parsed.response;
  const replayOnly = request.headers.get("Idempotency-Replay-Only");
  if (replayOnly !== null && replayOnly !== "true") return v1Error(request, {
    code: "INVALID_REQUEST", field: "Idempotency-Replay-Only", status: 422,
    message: "Only true is valid for Idempotency-Replay-Only.",
  });
  try {
    const userId = auth.user.id;
    const origin = requestAppOrigin(request);
    return await runTransactionalV1Mutation({
      request, actorId: userId, scope: "native-time-poll", requestBody: parsed.data, status: 201,
      replayOnly: replayOnly === "true",
      execute: tx => createTimePoll(userId, parsed.data, origin, tx),
      projectReceipt: poll => ({ pollId: poll.supportReference }),
      onReplay: body => replayCreatedTimePoll(userId, body, origin),
    });
  } catch (cause) { return timePollFailure(request, cause); }
}
