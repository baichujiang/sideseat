import { cleanupChatRealtimeEvents } from "@/lib/api/v1/chat-realtime-retention";
import { prisma } from "@/lib/db/prisma";
import { error, ok } from "@/lib/http";
import { runObservedCron } from "@/lib/ops/cron-observability";
import { cleanupExpiredPushAddresses } from "@/lib/push/retention";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || authorization !== `Bearer ${secret}`) {
    return error("Unauthorized.", 401);
  }

  try {
    return ok(
      await runObservedCron("chat-realtime-retention", async () => {
        const summary = await cleanupChatRealtimeEvents();
        const expired = await prisma.apiIdempotencyRecord.deleteMany({ where: { expiresAt: { lte: new Date() } } });
        const push = await cleanupExpiredPushAddresses();
        return { ...summary, expiredReceipts: expired.count, ...push };
      }),
    );
  } catch (cause) {
    console.error("GET /api/cron/chat-realtime-retention", cause instanceof Error ? cause.name : "UnknownError");
    return error("Realtime retention cleanup failed.", 500);
  }
}
