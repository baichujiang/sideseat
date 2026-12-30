import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db/prisma";

/**
 * Per-connection: messages from others after the viewer last opened the thread.
 * Excludes tombstoned rows.
 */
export async function inboxDirectUnreadCounts(
  userId: string,
  connectionIds: readonly string[],
): Promise<Map<string, number>> {
  if (connectionIds.length === 0) return new Map();

  const rows = await prisma.$queryRaw<Array<{ connectionId: string; cnt: bigint }>>(
    Prisma.sql`
      SELECT c."id" AS "connectionId", COUNT(m."id")::bigint AS cnt
      FROM "Connection" c
      JOIN "Message" m ON m."connectionId" = c."id"
      WHERE c."id" IN (${Prisma.join(connectionIds)})
        AND m."senderId" <> ${userId}
        AND m."deletedAt" IS NULL
        AND m."type" <> 'ACTION_INTEREST_CARD'
        AND m."type" <> 'MUTUAL_OPPORTUNITY_CARD'
        AND CASE
          WHEN c."userAId" = ${userId} THEN c."readByAAt" IS NULL OR
            (m."createdAt", m."id") > (c."readByAAt", c."readByAMessageId")
          WHEN c."userBId" = ${userId} THEN c."readByBAt" IS NULL OR
            (m."createdAt", m."id") > (c."readByBAt", c."readByBMessageId")
          ELSE FALSE
        END
      GROUP BY c."id"
    `,
  );

  return new Map(rows.map((r) => [r.connectionId, Number(r.cnt)]));
}

// Shared by course preview and unread queries. As in hiddenCommunityChatSenderIds,
// roster visibility does not hide a message the student chose to send.
export function visibleCourseSenderSql(viewerId: string) {
  return Prisma.sql`(
    NOT EXISTS (
      SELECT 1 FROM "Block" b
      WHERE b."blockerId" = ${viewerId} AND b."blockedId" = m."senderId"
    )
    AND NOT EXISTS (
      SELECT 1 FROM "Block" b
      WHERE b."blockerId" = m."senderId" AND b."blockedId" = ${viewerId}
    )
    AND NOT EXISTS (
      SELECT 1 FROM "ModerationBlock" mb
      WHERE mb."userId" = m."senderId" AND mb."isActive"
    )
  )`;
}

/** Same read-cursor semantics as direct chat, for course room timelines. */
export async function inboxCourseUnreadCounts(
  userId: string,
  courseIds: readonly string[],
): Promise<Map<string, number>> {
  if (courseIds.length === 0) return new Map();

  const rows = await prisma.$queryRaw<Array<{ courseId: string; cnt: bigint }>>(
    Prisma.sql`
      SELECT m."courseId", COUNT(m."id")::bigint AS cnt
      FROM "CourseRoomMessage" m
      JOIN "UserCourse" uc
        ON uc."courseId" = m."courseId"
       AND uc."userId" = ${userId}
      WHERE m."courseId" IN (${Prisma.join(courseIds)})
        AND m."senderId" <> ${userId}
        AND m."deletedAt" IS NULL
        AND (uc."courseChatReadAt" IS NULL OR m."createdAt" > uc."courseChatReadAt")
        AND ${visibleCourseSenderSql(userId)}
      GROUP BY m."courseId"
    `,
  );

  return new Map(rows.map((r) => [r.courseId, Number(r.cnt)]));
}

/** Same last-read semantics for ad-hoc group chats. */
export async function inboxGroupUnreadCounts(
  userId: string,
  groupChatIds: readonly string[],
): Promise<Map<string, number>> {
  if (groupChatIds.length === 0) return new Map();

  const rows = await prisma.$queryRaw<Array<{ groupChatId: string; cnt: bigint }>>(
    Prisma.sql`
      SELECT m."groupChatId", COUNT(m."id")::bigint AS cnt
      FROM "GroupChatMessage" m
      JOIN "GroupChatParticipant" p
        ON p."groupChatId" = m."groupChatId"
       AND p."userId" = ${userId}
      WHERE m."groupChatId" IN (${Prisma.join(groupChatIds)})
        AND m."senderId" <> ${userId}
        AND m."deletedAt" IS NULL
        AND m."createdAt" > COALESCE(p."lastReadAt", to_timestamp(0))
      GROUP BY m."groupChatId"
    `,
  );

  return new Map(rows.map((r) => [r.groupChatId, Number(r.cnt)]));
}
