import "server-only";

import { loadCalendarEntryOccurrences, type CalendarEntryOccurrence } from "@/lib/calendar/load-calendar-entry-occurrences";
import { prisma } from "@/lib/db/prisma";
import { calendarReminderMessage } from "@/lib/push/calendar-reminder-message";
import { notifyUserWebPush } from "@/lib/push/notify-user";

/** Minutes before `startAt` when we try to fire the reminder. */
const LEAD_MINUTES = 15;
/** Half-width of the `startAt` window (minutes). Cron should run at least this often. */
const WINDOW_HALF_MINUTES = 6;

function reminderWindow(now: Date) {
  const ms = 60 * 1000;
  const center = now.getTime() + LEAD_MINUTES * ms;
  const half = WINDOW_HALF_MINUTES * ms;
  return { startAtMin: new Date(center - half), startAtMax: new Date(center + half) };
}

async function claimRecurringReminder(
  candidate: CalendarEntryOccurrence, now: Date, startAtMin: Date, startAtMax: Date,
) {
  const { seriesMasterId, originalStartAt, userId } = candidate;
  if (!seriesMasterId || !originalStartAt) return null;
  const key = { recurrenceMasterId: seriesMasterId, originalStartAt };
  // Avoid expanding an already notified series on every overlapping scan.
  if (await prisma.calendarRecurrenceReminderReceipt.findUnique({
    where: { recurrenceMasterId_originalStartAt: key }, select: { id: true },
  })) return null;
  return prisma.$transaction(async tx => {
    // Use the same lock as scoped edits and cancellations. The scan is only
    // a hint. A move can change the start without changing the occurrence ID.
    const [master] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "CalendarEntry"
      WHERE id = ${seriesMasterId} AND "userId" = ${userId} FOR UPDATE`;
    if (!master) return null;
    const fresh = await loadCalendarEntryOccurrences(tx, {
      userId, windowStart: startAtMin, windowEnd: new Date(+startAtMax + 1),
    });
    const current = fresh.find(row => row.id === candidate.id && row.seriesMasterId === seriesMasterId
      && row.startAt >= startAtMin && row.startAt <= startAtMax && row.endAt > now);
    if (!current) return null;
    const result = await tx.calendarRecurrenceReminderReceipt.createMany({
      data: [{ ...key, userId, sentAt: now }], skipDuplicates: true,
    });
    return result.count === 1 ? current : null;
  });
}

/** Claim each due event before sending. Never hold a calendar lock during Web Push. */
export async function runCalendarReminderCron(now = new Date()): Promise<{ claimed: number }> {
  const { startAtMin, startAtMax } = reminderWindow(now);

  await prisma.calendarRecurrenceReminderReceipt.deleteMany({
    where: { sentAt: { lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
  });

  const candidateOwners = await prisma.calendarEntry.findMany({
    where: {
      projectionStatus: "ACTIVE",
      OR: [
        {
          isRecurrenceMaster: false,
          recurrenceMasterId: null,
          reminder15mSentAt: null,
          startAt: { gte: startAtMin, lte: startAtMax },
          endAt: { gt: now },
        },
        {
          // A moved exception may be due outside the master series' date range.
          // The occurrence loader checks its master and cancellation state.
          isRecurrenceMaster: false,
          recurrenceMasterId: { not: null },
          startAt: { gte: startAtMin, lte: startAtMax },
          endAt: { gt: now },
        },
        {
          isRecurrenceMaster: true,
          startAt: { lte: startAtMax },
          OR: [{ repeatUntil: null }, { repeatUntil: { gte: startAtMin } }],
        },
        {
          isRecurrenceMaster: false,
          recurrenceMasterId: null,
          recurrenceGroupId: { not: null },
          repeatRule: { not: "NONE" },
          startAt: { lte: startAtMax },
          repeatUntil: { gte: startAtMin },
        },
      ],
    },
    distinct: ["userId"],
    select: { userId: true },
  });

  const candidates = (
    await Promise.all(
      candidateOwners.map((owner) =>
        loadCalendarEntryOccurrences(prisma, {
          userId: owner.userId,
          windowStart: startAtMin,
          windowEnd: new Date(startAtMax.getTime() + 1),
        }),
      ),
    )
  ).flat();

  let claimed = 0;
  for (const entry of candidates) {
    if (entry.startAt < startAtMin || entry.startAt > startAtMax || entry.endAt <= now) continue;
    let reminder = entry;
    if (entry.seriesMasterId && entry.originalStartAt) {
      const current = await claimRecurringReminder(entry, now, startAtMin, startAtMax);
      if (!current) continue;
      reminder = current;
    } else {
      const updated = await prisma.calendarEntry.updateMany({
        where: {
          id: entry.id,
          projectionStatus: "ACTIVE",
          reminder15mSentAt: null,
          startAt: { gte: startAtMin, lte: startAtMax },
        },
        data: { reminder15mSentAt: now },
      });
      if (updated.count === 0) continue;
    }
    claimed += 1;

    // Native iOS reminders are scheduled locally during calendar sync. Keep
    // this scan browser-only so enabling a recovery cron cannot notify twice.
    await notifyUserWebPush(reminder.userId, calendarReminderMessage(reminder));
  }

  return { claimed };
}
