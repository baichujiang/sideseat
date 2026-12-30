import "server-only";
import { Prisma } from "@prisma/client";

import { loadCalendarEntryOccurrences, type CalendarEntryOccurrence } from "@/lib/calendar/load-calendar-entry-occurrences";
import { scheduleDateKeyInBerlin } from "@/lib/calendar/schedule-berlin";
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

type ReminderClaim = { current: CalendarEntryOccurrence; receiptId?: string };

async function claimRecurringReminder(
  candidate: Pick<CalendarEntryOccurrence, "seriesMasterId" | "originalStartAt" | "userId">,
  now: Date, startAtMin: Date, startAtMax: Date,
): Promise<ReminderClaim | null> {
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
    // A series-wide clock change remaps occurrence ids by their original
    // Berlin date. Never substitute another exception moved onto this date.
    const originalDay = scheduleDateKeyInBerlin(originalStartAt);
    const matching = fresh.filter(row => row.seriesMasterId === seriesMasterId && row.originalStartAt
      && scheduleDateKeyInBerlin(row.originalStartAt) === originalDay
      && row.startAt >= startAtMin && row.startAt <= startAtMax && row.endAt > now);
    if (matching.length > 1) return null;
    const [current] = matching;
    if (!current?.originalStartAt) {
      // Repetition was turned off after scanning. The stored first date
      // keeps the master id and is already locked in this transaction.
      const single = fresh.find(row => row.id === seriesMasterId && !row.seriesMasterId && row.repeatRule === "NONE");
      return single ? claimSingleReminder(tx, single, now, startAtMin, startAtMax) : null;
    }
    const [receipt] = await tx.calendarRecurrenceReminderReceipt.createManyAndReturn({
      data: [{ recurrenceMasterId: seriesMasterId, originalStartAt: current.originalStartAt, userId, sentAt: now }],
      skipDuplicates: true, select: { id: true },
    });
    return receipt ? { current, receiptId: receipt.id } : null;
  });
}

const utc = (instant: Date) => Prisma.sql`(${instant}::timestamptz AT TIME ZONE 'UTC')`;

async function claimSingleReminder(
  db: Prisma.TransactionClient, entry: CalendarEntryOccurrence, now: Date, startAtMin: Date, startAtMax: Date,
): Promise<ReminderClaim | null> {
  // The actual claimed start can differ from the scan while still in the
  // window. Read it atomically, so two workers with the same cron timestamp
  // cannot mistake a later re-schedule for their own one-off claim.
  const [claimed] = await db.$queryRaw<{ startAt: Date }[]>`
    UPDATE "CalendarEntry" SET "reminder15mSentAt" = ${utc(now)}
    WHERE id = ${entry.id} AND "userId" = ${entry.userId}
      AND "projectionStatus" = 'ACTIVE' AND NOT "isRecurrenceMaster" AND "recurrenceMasterId" IS NULL
      AND "reminder15mSentAt" IS NULL AND "endAt" > ${utc(now)}
      AND "startAt" BETWEEN ${utc(startAtMin)} AND ${utc(startAtMax)}
    RETURNING "startAt"
  `;
  return claimed ? { current: { ...entry, startAt: claimed.startAt } } : null;
}

async function claimReminder(
  entry: CalendarEntryOccurrence, now: Date, startAtMin: Date, startAtMax: Date,
): Promise<ReminderClaim | null> {
  if (entry.seriesMasterId && entry.originalStartAt) {
    return claimRecurringReminder(entry, now, startAtMin, startAtMax);
  }
  if (entry.reminder15mSentAt) return null;
  const claim = await claimSingleReminder(prisma, entry, now, startAtMin, startAtMax);
  if (claim) return claim;
  // Only a lost one-off claim needs this check. A newly repeating first
  // date must use its own series receipt, even on the last eligible tick.
  const promoted = await prisma.calendarEntry.findFirst({
    where: {
      id: entry.id, userId: entry.userId, projectionStatus: "ACTIVE", isRecurrenceMaster: true,
      startAt: { gte: startAtMin, lte: startAtMax }, endAt: { gt: now },
    },
    select: { startAt: true },
  });
  if (!promoted) return null;
  return claimRecurringReminder({
    userId: entry.userId, seriesMasterId: entry.id, originalStartAt: promoted.startAt,
  }, now, startAtMin, startAtMax);
}

// A claim may precede an edit, cancellation, future split or repetition
// toggle. Recheck that exact claim in one bounded statement per subscribed
// reminder, without loading the entire calendar again or locking during I/O.
async function messageForClaim(entry: CalendarEntryOccurrence, now: Date, receiptId?: string) {
  const { startAtMin, startAtMax } = reminderWindow(now);
  const sentAt = utc(now);
  // A transferred receipt retains its id. A one-off promoted after claim
  // instead transfers its sent timestamp into the first occurrence receipt.
  const key = receiptId ? Prisma.sql`r.id = ${receiptId}` : Prisma.sql`
    r."recurrenceMasterId" = ${entry.id} AND r."originalStartAt" = m."startAt"`;
  const [current] = await prisma.$queryRaw<Array<Parameters<typeof calendarReminderMessage>[0]>>`
    WITH claimed AS (
      SELECT e."startAt", e.title, e.location, e."planCommitmentId"
      FROM "CalendarEntry" e
      WHERE e.id = ${entry.seriesMasterId ?? entry.id} AND e."userId" = ${entry.userId}
        AND e."projectionStatus" = 'ACTIVE' AND NOT e."isRecurrenceMaster"
        AND e."recurrenceMasterId" IS NULL AND e."reminder15mSentAt" = ${sentAt}
      UNION ALL
      SELECT COALESCE(o."startAt", r."originalStartAt"), COALESCE(o.title, m.title),
        CASE WHEN o.id IS NULL THEN m.location ELSE o.location END,
        COALESCE(o."planCommitmentId", m."planCommitmentId")
      FROM "CalendarRecurrenceReminderReceipt" r
      JOIN "CalendarEntry" m ON m.id = r."recurrenceMasterId" AND m."userId" = r."userId"
      LEFT JOIN "CalendarEntry" o ON o."recurrenceMasterId" = m.id
        AND o."recurrenceOriginalStartAt" = r."originalStartAt"
      WHERE ${key} AND r."userId" = ${entry.userId} AND r."sentAt" = ${sentAt}
        AND m."projectionStatus" = 'ACTIVE' AND m."repeatRule" <> 'NONE'
        AND (o.id IS NULL OR (o."userId" = r."userId" AND o."projectionStatus" = 'ACTIVE'))
        AND NOT EXISTS (
          SELECT 1 FROM "CalendarRecurrenceCancellation" c
          WHERE c."recurrenceMasterId" = m.id AND c."originalStartAt" = r."originalStartAt"
        )
    )
    SELECT e."startAt",
      CASE WHEN p."safetyRestrictedAt" IS NULL THEN e.title ELSE 'Shared plan' END AS title,
      CASE WHEN p."safetyRestrictedAt" IS NULL THEN e.location ELSE NULL END AS location
    FROM claimed e LEFT JOIN "PlanCommitment" p ON p.id = e."planCommitmentId"
  `;
  if (!current || current.startAt < startAtMin || current.startAt > startAtMax) return null;
  if (+current.startAt !== +entry.startAt) return null;
  return calendarReminderMessage(current);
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
          OR: [{ repeatUntil: null }, { repeatUntil: { gte: startAtMin } }],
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
    const claim = await claimReminder(entry, now, startAtMin, startAtMax);
    if (!claim) continue;
    claimed += 1;

    // Native iOS reminders are scheduled locally during calendar sync. Keep
    // this scan browser-only so enabling a recovery cron cannot notify twice.
    await notifyUserWebPush(entry.userId, async () => {
      const current = await messageForClaim(claim.current, now, claim.receiptId);
      if (current) return current;
      // A move into the last eligible minutes can miss the next cron tick.
      // Reclaim this same event at most once, still inside this window. A
      // cancellation, another worker's claim or an out-of-window move wins.
      const replacement = await claimReminder(claim.current, now, startAtMin, startAtMax);
      return replacement ? messageForClaim(replacement.current, now, replacement.receiptId) : null;
    });
  }

  return { claimed };
}
