import "server-only";

import type { Prisma, User } from "@prisma/client";

import { calendarEntryFields, createCalendarEventForUser } from "@/lib/calendar/create-calendar-event";
import type { CalendarEventInput } from "@/lib/validators/calendar";

type CalendarBatchEventInput = Omit<CalendarEventInput, "repeat" | "withUserIds"> &
  Partial<Pick<CalendarEventInput, "repeat" | "withUserIds">>;

export function normalizeCalendarEventsBatch(events: CalendarBatchEventInput[]): CalendarEventInput[] {
  return events.map((event) => ({
    ...event,
    repeat: event.repeat ?? "NONE",
    withUserIds: event.withUserIds ?? [],
  }));
}

export async function createCalendarEventsBatchForUser(
  user: Pick<User, "id">,
  events: CalendarBatchEventInput[],
  tx: Prisma.TransactionClient,
) {
  const normalizedEvents = normalizeCalendarEventsBatch(events);
  // Smart input creates private events. Validate all chosen lists in one
  // read, then persist those drafts together inside the receipt transaction.
  const plain = normalizedEvents.filter(event => !event.withUserIds.length);
  const categoryIds = [...new Set(plain.flatMap(event => event.categoryId ? [event.categoryId] : []))];
  if (categoryIds.length) {
    const owned = await tx.userCalendarCategory.count({
      where: { userId: user.id, id: { in: categoryIds } },
    });
    if (owned !== categoryIds.length) throw new Error("INVALID_CATEGORY");
  }
  let count = 0;
  if (plain.length) {
    const result = await tx.calendarEntry.createMany({
      data: plain.map(event => calendarEntryFields(user.id, event)),
    });
    count = result.count;
  }
  // Keep the existing connection checks and the nested companion writes
  // together. Do not assign companions based on database return order.
  for (const event of normalizedEvents) {
    if (!event.withUserIds.length) continue;
    count += await createCalendarEventForUser(user, event, tx);
  }
  if (count !== normalizedEvents.length) throw new Error("INCOMPLETE_CALENDAR_BATCH");
  return { count, events: normalizedEvents.length };
}
