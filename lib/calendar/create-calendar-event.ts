import "server-only";

import type { Prisma, User } from "@prisma/client";

import { prisma } from "@/lib/db/prisma";
import type { CalendarEventInput } from "@/lib/validators/calendar";

type Tx = Prisma.TransactionClient;

/** Shared persistence shape after validating the owner's category. */
export function calendarEntryFields(userId: string, values: CalendarEventInput) {
  const recurring = values.repeat !== "NONE";
  return {
    userId,
    title: values.title.trim(),
    location: values.location?.trim() || null,
    note: values.note?.trim() || null,
    categoryId: values.categoryId ?? null,
    repeatRule: values.repeat,
    repeatUntil: recurring && values.repeatUntil ? new Date(values.repeatUntil) : null,
    recurrenceGroupId: recurring ? crypto.randomUUID() : null,
    isRecurrenceMaster: recurring,
    startAt: new Date(values.startAt),
    endAt: new Date(values.endAt),
  } satisfies Prisma.CalendarEntryCreateManyInput;
}

/**
 * Creates one logical calendar event. Repeats are stored as one series master
 * and expanded only for the requested read window.
 */
export async function createCalendarEventForUser(
  user: Pick<User, "id">,
  values: CalendarEventInput,
  tx: Tx = prisma,
): Promise<number> {
  const requestedCompanionIds = [...new Set(values.withUserIds ?? [])];

  const activeConnections = requestedCompanionIds.length
    ? await tx.connection.findMany({
        where: {
          status: "ACTIVE",
          OR: [
            { userAId: user.id, userBId: { in: requestedCompanionIds } },
            { userBId: user.id, userAId: { in: requestedCompanionIds } },
          ],
        },
        include: {
          userA: { select: { id: true, nickname: true, username: true } },
          userB: { select: { id: true, nickname: true, username: true } },
        },
      })
    : [];

  const companions = activeConnections.map((connection) => {
    const other = connection.userAId === user.id ? connection.userB : connection.userA;
    return {
      userId: other.id,
      displayName: other.nickname ?? other.username,
    };
  });

  if (companions.length !== requestedCompanionIds.length) {
    throw new Error("INVALID_COMPANIONS");
  }

  const categoryId: string | null = values.categoryId ?? null;
  if (categoryId) {
    const cat = await tx.userCalendarCategory.findFirst({
      where: { id: categoryId, userId: user.id },
      select: { id: true },
    });
    if (!cat) {
      throw new Error("INVALID_CATEGORY");
    }
  }

  await tx.calendarEntry.create({
    data: {
      ...calendarEntryFields(user.id, values),
      companions: companions.length
        ? {
            create: companions,
          }
        : undefined,
    },
  });

  return 1;
}
