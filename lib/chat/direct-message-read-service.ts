import { ConnectionStatus, type PrismaClient } from "@prisma/client";

import { prisma } from "@/lib/db/prisma";

type DirectMessageReadClient = Pick<PrismaClient, "connection">;

export async function markDirectConversationRead(
  connectionId: string,
  userId: string,
  client: DirectMessageReadClient = prisma,
) {
  const connection = await client.connection.findFirst({
    where: {
      id: connectionId,
      status: ConnectionStatus.ACTIVE,
      OR: [{ userAId: userId }, { userBId: userId }],
    },
    select: { id: true, userAId: true },
  });
  if (!connection) return null;

  const readAt = new Date();
  // A block or account deletion can complete while the receipt is in flight.
  // Recheck the participant and status in the write, just as on initial lookup.
  const asA = connection.userAId === userId;
  const { count } = await client.connection.updateMany({
    where: {
      id: connection.id,
      status: ConnectionStatus.ACTIVE,
      ...(asA ? { userAId: userId } : { userBId: userId }),
    },
    data: asA ? { readByAAt: readAt } : { readByBAt: readAt },
  });
  return count ? { readAt } : null;
}
