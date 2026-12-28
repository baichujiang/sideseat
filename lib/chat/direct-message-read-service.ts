import { ConnectionStatus, type PrismaClient } from "@prisma/client";
import { z } from "zod";

import { prisma } from "@/lib/db/prisma";

type DirectMessageReadClient = Pick<PrismaClient, "connection" | "message">;

const readInput = z.object({
  lastReadMessageId: z.string().min(1).max(128).regex(/^\S+$/).optional(),
}).strict();

export async function parseDirectRead(request: Request) {
  const raw = await request.text();
  try {
    return readInput.safeParse(raw.length ? JSON.parse(raw) : {});
  } catch {
    return readInput.safeParse(null);
  }
}

/** An unanchored legacy receipt can only report the existing watermark. */
export async function markDirectConversationRead(
  connectionId: string,
  userId: string,
  lastReadMessageId?: string,
  client: DirectMessageReadClient = prisma,
) {
  const where = {
    id: connectionId,
    status: ConnectionStatus.ACTIVE,
    OR: [{ userAId: userId }, { userBId: userId }],
  };
  const select = { userAId: true, readByAAt: true, readByBAt: true };
  const connection = await client.connection.findFirst({ where, select });
  if (!connection) return null;
  const asA = connection.userAId === userId;
  if (!lastReadMessageId) {
    return { readAt: (asA ? connection.readByAAt : connection.readByBAt) ?? new Date(0) };
  }

  const message = await client.message.findFirst({
    where: { id: lastReadMessageId, connectionId },
    select: { id: true, createdAt: true },
  });
  if (!message) return null;
  const { createdAt: readAt, id } = message;

  // Compare in the write so concurrent receipts cannot roll the cursor back.
  // A legacy timestamp with no ID already includes every row at that time.
  const { count } = await client.connection.updateMany({
    where: {
      id: connectionId,
      status: ConnectionStatus.ACTIVE,
      ...(asA ? {
        userAId: userId,
        OR: [
          { readByAAt: null },
          { readByAAt: { lt: readAt } },
          { readByAAt: readAt, readByAMessageId: { lt: id } },
        ],
      } : {
        userBId: userId,
        OR: [
          { readByBAt: null },
          { readByBAt: { lt: readAt } },
          { readByBAt: readAt, readByBMessageId: { lt: id } },
        ],
      }),
    },
    data: asA ? { readByAAt: readAt, readByAMessageId: id } : { readByBAt: readAt, readByBMessageId: id },
  });
  if (count) return { readAt };
  // A newer receipt won, or the connection closed while this one was pending.
  const current = await client.connection.findFirst({ where, select });
  const retained = asA ? current?.readByAAt : current?.readByBAt;
  return retained ? { readAt: retained } : null;
}
