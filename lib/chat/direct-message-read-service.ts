import { ConnectionStatus, type PrismaClient } from "@prisma/client";
import { z } from "zod";

import { prisma } from "@/lib/db/prisma";

type DirectMessageReadClient = Pick<PrismaClient, "connection" | "message">;

const readInput = z.object({
  lastReadMessageId: z.string().min(1).max(128).regex(/^\S+$/),
}).strict();
const emptyReceipt = z.object({
  lastReadMessageId: z.string().trim().length(0).optional(),
}).strict();

export async function parseDirectRead(request: Request) {
  const raw = await request.text();
  let body: unknown;
  try {
    body = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    body = null;
  }
  const input = readInput.safeParse(body);
  if (input.success) return input;
  const zh = /^zh/i.test(request.headers.get("accept-language") ?? "");
  return {
    success: false,
    error: emptyReceipt.safeParse(body).success ? {
      code: "CLIENT_UPDATE_REQUIRED" as const,
      message: zh
        ? "请更新 SideSeat 或刷新网页以同步已读状态。消息仍可正常收发。"
        : "Update SideSeat or refresh this page to sync read status. You can still send and receive messages.",
    } : {
      code: "INVALID_REQUEST" as const,
      message: zh ? "已读回执格式有误。" : "Invalid read receipt.",
    },
  } as const;
}

export async function markDirectConversationRead(
  connectionId: string,
  userId: string,
  lastReadMessageId: string,
  client: DirectMessageReadClient = prisma,
) {
  if (!lastReadMessageId?.trim()) return null;
  const where = {
    id: connectionId,
    status: ConnectionStatus.ACTIVE,
    OR: [{ userAId: userId }, { userBId: userId }],
  };
  const select = { userAId: true, readByAAt: true, readByBAt: true };
  const connection = await client.connection.findFirst({ where, select });
  if (!connection) return null;
  const asA = connection.userAId === userId;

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
