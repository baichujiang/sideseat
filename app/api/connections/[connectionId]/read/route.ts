import { requireConnection } from "@/lib/auth/guards";
import { markDirectConversationRead, parseDirectRead } from "@/lib/chat/direct-message-read-service";
import { ok, error } from "@/lib/http";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const { connectionId } = await params;
    const { connection, user } = await requireConnection(connectionId);
    const input = await parseDirectRead(request);
    if (!input.success) return error(input.error.message, 422, input.error.code);
    const result = await markDirectConversationRead(connection.id, user.id, input.data.lastReadMessageId);
    if (!result) return error("Conversation not found.", 404);
    return ok({ readAt: result.readAt.toISOString() });
  } catch (cause) {
    console.error(cause);
    return error("Unable to mark chat as read.");
  }
}
