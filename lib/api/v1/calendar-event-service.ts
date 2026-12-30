import "server-only";
import { createHash } from "node:crypto";
import { fromZonedTime } from "date-fns-tz";
import { scheduleDateKeyInBerlin, SCHEDULE_DISPLAY_TZ } from "@/lib/calendar/schedule-berlin";

import type { Prisma, PrismaClient } from "@prisma/client";

import { isCalendarCourseMirrorRow } from "@/lib/calendar/calendar-course-mirror";
import { calendarEditRevision } from "@/lib/calendar/calendar-edit-revision";
import {
  calendarOccurrenceId,
  parseCalendarOccurrenceId,
} from "@/lib/calendar/calendar-occurrence-id";
import {
  calendarOccurrenceAtOrAfter,
  calendarOccurrenceBefore,
  expandCalendarRecurrenceInWindow,
} from "@/lib/calendar/calendar-recurrence";
import type { CalendarEventInput } from "@/lib/validators/calendar";

type CalendarDb = Prisma.TransactionClient | PrismaClient;

export class InvalidCalendarCompanionsError extends Error {}
export class InvalidCalendarCategoryError extends Error {}

const entrySelect = {
  id: true,
  userId: true,
  title: true,
  eventType: true,
  source: true,
  location: true,
  note: true,
  courseScheduleMirrorKey: true,
  repeatRule: true,
  repeatUntil: true,
  recurrenceGroupId: true,
  isRecurrenceMaster: true,
  recurrenceMasterId: true,
  recurrenceOriginalStartAt: true,
  startAt: true,
  endAt: true,
  categoryId: true,
  reminder15mSentAt: true,
  companions: { orderBy: { id: "asc" }, select: { userId: true, displayName: true } },
} satisfies Prisma.CalendarEntrySelect;

type ExistingCalendarEntry = Prisma.CalendarEntryGetPayload<{
  select: typeof entrySelect;
}>;

async function resolveCompanions(
  db: CalendarDb,
  userId: string,
  requestedIds: string[],
) {
  const userIds = [...new Set(requestedIds)];
  const activeConnections = userIds.length
    ? await db.connection.findMany({
        where: {
          status: "ACTIVE",
          OR: [
            { userAId: userId, userBId: { in: userIds } },
            { userBId: userId, userAId: { in: userIds } },
          ],
        },
        include: {
          userA: { select: { id: true, nickname: true, username: true } },
          userB: { select: { id: true, nickname: true, username: true } },
        },
      })
    : [];

  const companions = activeConnections.map((connection) => {
    const other = connection.userAId === userId ? connection.userB : connection.userA;
    return {
      userId: other.id,
      displayName: other.nickname ?? other.username,
    };
  });
  if (companions.length !== userIds.length) {
    throw new InvalidCalendarCompanionsError();
  }
  return companions;
}

async function resolveCategory(
  db: CalendarDb,
  userId: string,
  requestedCategoryId: string | null | undefined,
  mirrorCourse: boolean,
) {
  if (mirrorCourse) return null;
  const categoryId = requestedCategoryId ?? null;
  if (!categoryId) return null;
  const category = await db.userCalendarCategory.findFirst({
    where: { id: categoryId, userId },
    select: { id: true },
  });
  if (!category) throw new InvalidCalendarCategoryError();
  return categoryId;
}

function recurrenceSeed(entry: ExistingCalendarEntry) {
  return {
    startAt: entry.startAt,
    endAt: entry.endAt,
    repeat: entry.repeatRule,
    repeatUntil: entry.repeatUntil,
  } as const;
}

function isOccurrenceInSeries(master: ExistingCalendarEntry, originalStartAt: Date) {
  return expandCalendarRecurrenceInWindow(
    recurrenceSeed(master),
    new Date(originalStartAt.getTime() - 1),
    new Date(originalStartAt.getTime() + 1),
  ).some((occurrence) => occurrence.startAt.getTime() === originalStartAt.getTime());
}

/**
 * Converts a legacy materialized group only when it is edited. Missing rows in
 * the old materialized range become cancellation tombstones, so an old delete
 * or detached edit is never resurrected by the new windowed generator.
 */
async function promoteLegacySeries(
  db: CalendarDb,
  userId: string,
  selected: ExistingCalendarEntry,
): Promise<ExistingCalendarEntry> {
  if (selected.isRecurrenceMaster) return selected;
  if (!selected.recurrenceGroupId) {
    return db.calendarEntry.update({
      where: { id: selected.id },
      data: { isRecurrenceMaster: true },
      select: entrySelect,
    });
  }

  const group = await db.calendarEntry.findMany({
    where: {
      userId,
      projectionStatus: "ACTIVE",
      recurrenceGroupId: selected.recurrenceGroupId,
      recurrenceMasterId: null,
    },
    orderBy: [{ startAt: "asc" }, { id: "asc" }],
    select: entrySelect,
  });
  const anchor = group[0];
  const last = group[group.length - 1];
  if (!anchor || !last) return selected;

  const actualStarts = new Set(group.map((entry) => entry.startAt.getTime()));
  const expected = expandCalendarRecurrenceInWindow(
    recurrenceSeed(anchor),
    new Date(anchor.startAt.getTime() - 1),
    new Date(last.startAt.getTime() + 1),
  );
  const missing = expected.filter(
    (occurrence) => !actualStarts.has(occurrence.startAt.getTime()),
  );

  // Legacy groups can contain independently edited rows. Never drop one
  // whose original occurrence cannot be identified without guessing.
  const expectedStarts = new Set(expected.map(row => +row.startAt));
  const unknown = group.filter(row => !expectedStarts.has(+row.startAt));
  if (unknown.length || group.length !== actualStarts.size) {
    throw new CalendarSeriesConflict((unknown.length ? unknown : group).map(row => row.startAt));
  }

  const promoted = await db.calendarEntry.update({
    where: { id: anchor.id },
    data: { isRecurrenceMaster: true },
    select: entrySelect,
  });
  if (missing.length > 0) {
    await db.calendarRecurrenceCancellation.createMany({
      data: missing.map((occurrence) => ({
        userId,
        recurrenceMasterId: anchor.id,
        originalStartAt: occurrence.startAt,
      })),
      skipDuplicates: true,
    });
  }
  const duplicates: string[] = [];
  for (const row of group.slice(1)) {
    if (row.title === anchor.title && row.location === anchor.location && row.note === anchor.note &&
        row.categoryId === anchor.categoryId && sameCompanions(row.companions, anchor.companions) &&
        +row.endAt - +row.startAt === +anchor.endAt - +anchor.startAt) {
      duplicates.push(row.id);
    } else {
      await db.calendarEntry.update({
        where: { id: row.id },
        data: { recurrenceMasterId: anchor.id, recurrenceOriginalStartAt: row.startAt,
          recurrenceGroupId: null, repeatRule: "NONE", repeatUntil: null },
      });
    }
  }
  const sent = group.flatMap(row => row.reminder15mSentAt ? [{
    recurrenceMasterId: anchor.id, userId, originalStartAt: row.startAt, sentAt: row.reminder15mSentAt,
  }] : []);
  if (sent.length) await db.calendarRecurrenceReminderReceipt.createMany({ data: sent, skipDuplicates: true });
  if (duplicates.length) await db.calendarEntry.deleteMany({ where: { userId, id: { in: duplicates } } });
  return promoted;
}

type ResolvedTarget =
  | { kind: "single"; entry: ExistingCalendarEntry }
  | {
      kind: "series";
      master: ExistingCalendarEntry;
      originalStartAt: Date;
    };

async function resolveTarget(
  db: CalendarDb,
  userId: string,
  eventId: string,
): Promise<ResolvedTarget | null> {
  const occurrenceReference = parseCalendarOccurrenceId(eventId);
  // Serialize updates and deletes to the same series before reading its exceptions.
  const targetID = occurrenceReference?.seriesId ?? eventId;
  await db.$queryRaw`SELECT id FROM "CalendarEntry"
    WHERE "userId" = ${userId} AND id = (
      SELECT COALESCE("recurrenceMasterId", id) FROM "CalendarEntry"
      WHERE id = ${targetID} AND "userId" = ${userId}
    ) FOR UPDATE`;
  if (occurrenceReference) {
    const rawSeries = await db.calendarEntry.findFirst({
      where: {
        id: occurrenceReference.seriesId,
        userId,
        timePollId: null,
        recurrenceMasterId: null,
        repeatRule: { not: "NONE" },
        projectionStatus: "ACTIVE",
      },
      select: entrySelect,
    });
    if (!rawSeries) return null;
    const master = rawSeries.isRecurrenceMaster
      ? rawSeries
      : await promoteLegacySeries(db, userId, rawSeries);
    if (!isOccurrenceInSeries(master, occurrenceReference.originalStartAt)) return null;
    return {
      kind: "series",
      master,
      originalStartAt: occurrenceReference.originalStartAt,
    };
  }

  const entry = await db.calendarEntry.findFirst({
    where: { id: eventId, userId, timePollId: null, projectionStatus: "ACTIVE" },
    select: entrySelect,
  });
  if (!entry) return null;
  if (entry.recurrenceMasterId && entry.recurrenceOriginalStartAt) {
    const master = await db.calendarEntry.findFirst({
      where: {
        id: entry.recurrenceMasterId,
        userId,
        projectionStatus: "ACTIVE",
        isRecurrenceMaster: true,
      },
      select: entrySelect,
    });
    return master
      ? { kind: "series", master, originalStartAt: entry.recurrenceOriginalStartAt }
      : null;
  }
  if (entry.isRecurrenceMaster || entry.repeatRule !== "NONE" || entry.recurrenceGroupId) {
    const master = entry.isRecurrenceMaster
      ? entry
      : await promoteLegacySeries(db, userId, entry);
    return { kind: "series", master, originalStartAt: entry.startAt };
  }
  return { kind: "single", entry };
}

function sameCompanions(
  left: { userId: string | null; displayName: string }[],
  right: { userId: string | null; displayName: string }[],
) {
  const identities = (people: typeof left) => people.map(p => p.userId ?? "guest:" + p.displayName).sort();
  return JSON.stringify(identities(left)) === JSON.stringify(identities(right));
}

export type CalendarExceptionChoice = { mode: "review" } | { mode: "detach"; revision: string };

export class CalendarSeriesConflict extends Error {
  readonly dates: string[];
  constructor(affected: Date[], readonly review?: {
    revision: string; separate: string[]; cancelled: string[];
  }, readonly stale = false) {
    super("This change would remove exceptions from the series.");
    this.dates = affected.map(scheduleDateKeyInBerlin).sort();
  }

  description(language: string | null) {
    if (this.stale) {
      if (language?.startsWith("zh")) return "日程已更改，未保存。请重新打开日程，核对最新内容后再确认。";
      if (language?.startsWith("de")) return "Der Termin hat sich geändert. Nichts gespeichert. Öffne ihn erneut und prüfe die Änderungen vor der Bestätigung.";
      return "The event changed. Nothing was saved. Reopen it and review the latest changes before confirming.";
    }
    if (this.review) {
      const { separate, cancelled } = this.review;
      const changes = separate.join(", ") || "—";
      const skipped = cancelled.join(", ") || "—";
      if (language?.startsWith("zh")) return `新规则无法覆盖以下原定日期。另存为独立日程（${separate.length}）：${changes}。保留取消（${cancelled.length}）：${skipped}。独立日程保留原内容、时间和提醒，之后不随系列更新。取消操作将保留原系列。`;
      if (language?.startsWith("de")) return `Diese ursprünglichen Termine entfallen. Als einzelne Termine behalten (${separate.length}): ${changes}. Abgesagt lassen (${cancelled.length}): ${skipped}. Einzeltermine behalten Inhalt, Zeit und Erinnerung und folgen der Serie nicht mehr. Bei Abbruch bleibt die Serie unverändert.`;
      return `The new schedule excludes these original dates. Keep as separate events (${separate.length}): ${changes}. Keep cancelled (${cancelled.length}): ${skipped}. Separate events keep their details, time and reminders and will no longer follow the series. Cancel to leave the series unchanged.`;
    }
    const dates = this.dates.slice(0, 5).join(", ") + (this.dates.length > 5 ? "…" : "");
    const count = this.dates.length;
    if (language?.startsWith("zh")) return `修改将影响 ${count} 次已单独调整或取消的日程（${dates}）。未保存，请保留原重复规则或仅改这一次。`;
    if (language?.startsWith("de")) return `${count} Ausnahmen betroffen (${dates}). Nicht gespeichert. Behalte das Wiederholungsmuster oder ändere nur diesen Termin.`;
    return `${count} exceptions affected (${dates}). Changes not saved. Keep the repeat schedule or edit only this event.`;
  }
}

function normalizedRepeatUntil(values: CalendarEventInput) {
  return values.repeat !== "NONE" && values.repeatUntil
    ? new Date(values.repeatUntil)
    : null;
}

export async function updateCalendarEventForUser(
  db: CalendarDb,
  options: {
    eventId: string;
    userId: string;
    values: CalendarEventInput;
    scope: CalendarUpdateScope;
    editRevision?: string;
    exceptions?: CalendarExceptionChoice;
  },
) {
  const target = await resolveTarget(db, options.userId, options.eventId);
  if (!target) return null;
  const base = target.kind === "series" ? target.master : target.entry;
  // Compare under the same row lock as the write, before inferring which
  // fields the editor changed. A stale full form could otherwise move every
  // occurrence even when the editor only typed a new title.
  const checkRevision = (override?: ExistingCalendarEntry | null) => {
    if (!options.editRevision) return;
    const startAt = target.kind === "series" ? target.originalStartAt : base.startAt;
    const timing = override ?? { startAt, endAt: new Date(+startAt + (+base.endAt - +base.startAt)) };
    if (options.editRevision !== calendarEditRevision(options.eventId, override ?? base, timing, base)) {
      throw new CalendarSeriesConflict([startAt], undefined, true);
    }
  };
  const mirrorCourse = isCalendarCourseMirrorRow(base);
  const values: CalendarEventInput = mirrorCourse
    ? { ...options.values, repeat: "NONE", repeatUntil: "" }
    : options.values;
  const [companions, categoryId] = await Promise.all([
    resolveCompanions(db, options.userId, values.withUserIds ?? []),
    resolveCategory(db, options.userId, values.categoryId, mirrorCourse),
  ]);

  if (target.kind === "single") {
    checkRevision();
    if (options.exceptions?.mode === "detach") throw new CalendarSeriesConflict([target.entry.startAt], undefined, true);
    const recurring = values.repeat !== "NONE";
    const nextStart = new Date(values.startAt);
    // A series that was stopped may still own cancellation tombstones.
    // Re-enabling it must not resurrect one at a different clock time.
    const cancelled = await db.calendarRecurrenceCancellation.findMany({
      where: { userId: options.userId, recurrenceMasterId: target.entry.id },
    });
    for (const row of cancelled) {
      const day = scheduleDateKeyInBerlin(row.originalStartAt);
      if (day === scheduleDateKeyInBerlin(nextStart)) throw new CalendarSeriesConflict([row.originalStartAt]);
      if (!recurring) continue;
      const match = calendarOccurrenceAtOrAfter({
        startAt: nextStart, endAt: new Date(values.endAt), repeat: values.repeat,
        repeatUntil: normalizedRepeatUntil(values),
      }, fromZonedTime(day + "T00:00:00", SCHEDULE_DISPLAY_TZ));
      if (match && scheduleDateKeyInBerlin(match.startAt) === day && +row.originalStartAt !== +match.startAt) {
        await db.calendarRecurrenceCancellation.update({
          where: { id: row.id }, data: { originalStartAt: match.startAt },
        });
      }
    }
    const alreadySent = +nextStart === +target.entry.startAt ? target.entry.reminder15mSentAt : null;
    const updated = await db.calendarEntry.update({
      where: { id: target.entry.id },
      data: {
        title: values.title.trim(),
        location: values.location?.trim() || null,
        note: values.note?.trim() || null,
        categoryId,
        repeatRule: values.repeat,
        repeatUntil: normalizedRepeatUntil(values),
        recurrenceGroupId: recurring ? crypto.randomUUID() : null,
        isRecurrenceMaster: recurring,
        startAt: nextStart,
        endAt: new Date(values.endAt),
        reminder15mSentAt: recurring ? null : alreadySent,
        companions: { deleteMany: {}, create: companions },
      },
      select: { id: true },
    });
    if (recurring && alreadySent) {
      await db.calendarRecurrenceReminderReceipt.createMany({
        data: [{ userId: options.userId, recurrenceMasterId: updated.id, originalStartAt: nextStart, sentAt: alreadySent }],
        skipDuplicates: true,
      });
    }
    return {
      id: updated.id,
      scope: options.scope,
      updated: 1,
      created: 0,
      deleted: 0,
    };
  }

  const { master, originalStartAt } = target;
  if (options.scope === "this") {
    // Another client may already have cancelled this occurrence while the
    // editor was open. A stale PATCH must not undo the deletion.
    const cancelled = await db.calendarRecurrenceCancellation.findUnique({
      where: { recurrenceMasterId_originalStartAt: { recurrenceMasterId: master.id, originalStartAt } },
      select: { id: true },
    });
    if (cancelled) return null;
    const existingOverride = await db.calendarEntry.findFirst({
      where: {
        recurrenceMasterId: master.id,
        recurrenceOriginalStartAt: originalStartAt,
        projectionStatus: "ACTIVE",
      },
      select: entrySelect,
    });
    checkRevision(existingOverride);
    const nextStart = new Date(values.startAt);
    const timeChanged = +nextStart !== +(existingOverride?.startAt ?? originalStartAt);
    const override = existingOverride
      ? await db.calendarEntry.update({
          where: { id: existingOverride.id },
          data: {
            title: values.title.trim(),
            location: values.location?.trim() || null,
            note: values.note?.trim() || null,
            categoryId,
            startAt: nextStart,
            endAt: new Date(values.endAt),
            ...(timeChanged ? { reminder15mSentAt: null } : {}),
            companions: { deleteMany: {}, create: companions },
          },
          select: { id: true },
        })
      : await db.calendarEntry.create({
          data: {
            userId: options.userId,
            title: values.title.trim(),
            eventType: master.eventType,
            source: master.source,
            location: values.location?.trim() || null,
            note: values.note?.trim() || null,
            categoryId,
            startAt: nextStart,
            endAt: new Date(values.endAt),
            recurrenceMasterId: master.id,
            recurrenceOriginalStartAt: originalStartAt,
            companions: companions.length ? { create: companions } : undefined,
          },
          select: { id: true },
        });
    if (timeChanged) {
      // The reminder claim is keyed by the original occurrence, even when
      // its actual time moves. A title, location or end-only edit keeps it.
      await db.calendarRecurrenceReminderReceipt.deleteMany({
        where: { userId: options.userId, recurrenceMasterId: master.id, originalStartAt },
      });
    }
    return {
      id: calendarOccurrenceId(master.id, originalStartAt),
      scope: options.scope,
      updated: existingOverride ? 1 : 0,
      created: existingOverride ? 0 : 1,
      deleted: 0,
      overrideId: override.id,
    };
  }

  // A full form is a snapshot of the *displayed* occurrence. Unchanged
  // occurrence-only values must never become defaults for the entire series.
  const split = options.scope === "future" && originalStartAt > master.startAt;
  const previous = split && calendarOccurrenceBefore(recurrenceSeed(master), originalStartAt);
  if (split && !previous) return null;
  const where = { userId: options.userId, recurrenceMasterId: master.id };
  const lowerBound = split ? { gte: originalStartAt } : undefined;
  const [overrides, cancellations, receipts] = await Promise.all([
    db.calendarEntry.findMany({
      where: { ...where, recurrenceOriginalStartAt: lowerBound },
      orderBy: { id: "asc" }, select: entrySelect,
    }),
    db.calendarRecurrenceCancellation.findMany({
      where: { ...where, originalStartAt: lowerBound }, orderBy: { originalStartAt: "asc" },
    }),
    db.calendarRecurrenceReminderReceipt.findMany({ where: { ...where, originalStartAt: lowerBound } }),
  ]);
  if (cancellations.some(row => +row.originalStartAt === +originalStartAt)) return null;
  const selected = overrides.find(row => Number(row.recurrenceOriginalStartAt) === +originalStartAt);
  checkRevision(selected);
  const local = selected ?? master;
  const oldDuration = +master.endAt - +master.startAt;
  const requestedStart = new Date(values.startAt);
  const requestedEnd = new Date(values.endAt);
  const moved = +requestedStart !== +(selected?.startAt ?? originalStartAt);
  // An old client has no baseline to distinguish a stale exception from a
  // deliberate series-wide time edit. Allow renames and edits from a regular
  // date, but do not promote ambiguous timing from an exception.
  if (!options.editRevision && selected && (moved || +requestedEnd !== +selected.endAt)) {
    throw new CalendarSeriesConflict([originalStartAt], undefined, true);
  }
  const duration = moved || +requestedEnd !== (selected ? +selected.endAt : +originalStartAt + oldDuration)
    ? +requestedEnd - +requestedStart : oldDuration;
  const anchor = split ? originalStartAt : master.startAt;
  const startAt = moved ? new Date(+anchor + +requestedStart - +originalStartAt) : anchor;
  const endAt = new Date(+startAt + duration);
  const repeatUntil = normalizedRepeatUntil(values);
  const recurring = values.repeat !== "NONE";
  const seed = { startAt, endAt, repeat: values.repeat, repeatUntil };
  const sameSchedule = !split && !moved && values.repeat === master.repeatRule &&
    Number(repeatUntil) === Number(master.repeatUntil);

  // Match by the original Berlin day, never by a nearest date or by the
  // position in a potentially different rule. Refuse ambiguous losses atomically.
  const remap = (date: Date) => {
    if (!recurring) return null;
    if (sameSchedule) return date;
    const day = scheduleDateKeyInBerlin(date);
    const midnight = fromZonedTime(day + "T00:00:00", SCHEDULE_DISPLAY_TZ);
    const match = calendarOccurrenceAtOrAfter(seed, midnight);
    return match && scheduleDateKeyInBerlin(match.startAt) === day ? match.startAt : null;
  };
  const detached = overrides.filter(row => !remap(row.recurrenceOriginalStartAt!));
  const skipped = cancellations.filter(row => !remap(row.originalStartAt));
  const conflicts = [...detached.map(row => row.recurrenceOriginalStartAt!), ...skipped.map(row => row.originalStartAt)];
  const choice = options.exceptions;
  if (conflicts.length) {
    // A detached event must not duplicate a new occurrence or reintroduce a
    // cancelled first event when turning repetition off.
    const sameDayAsSingle = (date: Date) => !recurring &&
      scheduleDateKeyInBerlin(date) === scheduleDateKeyInBerlin(startAt);
    const ambiguous = skipped.some(row => sameDayAsSingle(row.originalStartAt)) ||
      detached.some(row => sameDayAsSingle(row.recurrenceOriginalStartAt!) || sameDayAsSingle(row.startAt) ||
        Number(remap(row.startAt)) === +row.startAt);
    if (!choice || ambiguous) throw new CalendarSeriesConflict(conflicts);
    // Bind consent to both the exact form and the state reviewed under the
    // series lock. Generated IDs from a rolled-back legacy promotion are omitted.
    const revision = createHash("sha256").update(JSON.stringify({
      eventId: options.eventId, scope: options.scope, values, master, overrides,
      cancelled: cancellations.map(row => row.originalStartAt),
    })).digest("hex");
    if (choice.mode === "review") {
      throw new CalendarSeriesConflict(conflicts, {
        revision, separate: detached.map(row => scheduleDateKeyInBerlin(row.recurrenceOriginalStartAt!)).sort(),
        cancelled: skipped.map(row => scheduleDateKeyInBerlin(row.originalStartAt)),
      });
    }
    if (choice.revision !== revision) throw new CalendarSeriesConflict(conflicts, undefined, true);
  } else if (choice?.mode === "detach") {
    throw new CalendarSeriesConflict([originalStartAt], undefined, true);
  }
  const sent = new Map(receipts.map(row => [+row.originalStartAt, row.sentAt]));

  const incoming = {
    title: values.title.trim(),
    location: values.location?.trim() || null,
    note: values.note?.trim() || null,
    categoryId,
  };
  const fields = {
    title: incoming.title === local.title ? master.title : incoming.title,
    location: incoming.location === local.location ? master.location : incoming.location,
    note: incoming.note === local.note ? master.note : incoming.note,
    categoryId: categoryId === local.categoryId ? master.categoryId : categoryId,
  };
  const changedCompanions = !sameCompanions(companions, local.companions);
  const nextCompanions = changedCompanions ? companions : master.companions;
  const data = {
    ...fields, startAt, endAt, repeatRule: values.repeat, repeatUntil,
    recurrenceGroupId: recurring ? (split ? crypto.randomUUID() : master.recurrenceGroupId ?? crypto.randomUUID()) : null,
    isRecurrenceMaster: recurring,
    ...(!recurring ? { reminder15mSentAt: sent.get(+startAt) ?? null } : {}),
  };
  let newID = master.id;
  if (previous) {
    await db.calendarEntry.update({ where: { id: master.id }, data: { repeatUntil: previous } });
    const tail = await db.calendarEntry.create({
      data: { ...data, userId: master.userId, source: master.source, eventType: master.eventType,
        companions: { create: nextCompanions } },
      select: { id: true },
    });
    newID = tail.id;
  } else {
    await db.calendarEntry.update({
      where: { id: master.id },
      data: { ...data, ...(moved ? { reminder15mSentAt: null } : {}),
        ...(changedCompanions ? { companions: { deleteMany: {}, create: companions } } : {}) },
    });
  }

  for (const row of overrides) {
    const original = row.recurrenceOriginalStartAt!;
    const mapped = remap(original);
    if (!mapped) {
      // Detach the existing row in place: keep notes, companions, the actual
      // start/end and the reminder claim. Suppress this original date if a
      // later edit expands the series again.
      await db.calendarEntry.update({
        where: { id: row.id },
        data: { recurrenceMasterId: null, recurrenceOriginalStartAt: null, recurrenceGroupId: null,
          isRecurrenceMaster: false, repeatRule: "NONE", repeatUntil: null,
          reminder15mSentAt: sent.get(+original) ?? row.reminder15mSentAt },
      });
      await db.calendarRecurrenceCancellation.create({
        data: { userId: master.userId, recurrenceMasterId: newID, originalStartAt: original },
      });
      continue;
    }
    const inheritsTime = +row.startAt === +original;
    const rowStart = inheritsTime ? mapped : row.startAt;
    const rowDuration = +row.endAt - +row.startAt;
    const rowEnd = new Date(+rowStart + (rowDuration === oldDuration ? duration : rowDuration));
    await db.calendarEntry.update({
      where: { id: row.id },
      data: {
        recurrenceMasterId: newID, recurrenceOriginalStartAt: mapped,
        title: row.title === master.title ? fields.title : row.title,
        location: row.location === master.location ? fields.location : row.location,
        note: row.note === master.note ? fields.note : row.note,
        categoryId: row.categoryId === master.categoryId ? fields.categoryId : row.categoryId,
        startAt: rowStart, endAt: rowEnd,
        ...(+rowStart !== +row.startAt ? { reminder15mSentAt: null } : {}),
        ...(changedCompanions && sameCompanions(row.companions, master.companions)
          ? { companions: { deleteMany: {}, create: companions } } : {}),
      },
    });
  }
  if (!sameSchedule) {
    for (const row of cancellations) {
      await db.calendarRecurrenceCancellation.update({
        where: { id: row.id }, data: { recurrenceMasterId: newID, originalStartAt: remap(row.originalStartAt) ?? row.originalStartAt },
      });
    }
    for (const row of receipts) {
      const mapped = remap(row.originalStartAt);
      const independentTime = overrides.some(item => Number(item.recurrenceOriginalStartAt) === +row.originalStartAt &&
        +item.startAt !== +row.originalStartAt);
      if (mapped && (+mapped === +row.originalStartAt || independentTime)) {
        if (split || +mapped !== +row.originalStartAt) await db.calendarRecurrenceReminderReceipt.update({
          where: { id: row.id }, data: { recurrenceMasterId: newID, originalStartAt: mapped },
        });
      } else {
        await db.calendarRecurrenceReminderReceipt.delete({ where: { id: row.id } });
      }
    }
  }
  return { id: newID, scope: options.scope, updated: 1, created: split ? 1 : 0, deleted: 0 };
}

export type CalendarUpdateScope = "this" | "future" | "all";
export type CalendarDeleteScope = "this" | "future" | "all";

export async function deleteCalendarEventForUser(
  db: CalendarDb,
  options: {
    eventId: string;
    userId: string;
    scope: CalendarDeleteScope;
  },
) {
  const target = await resolveTarget(db, options.userId, options.eventId);
  if (!target) return null;
  if (target.kind === "single") {
    await db.calendarEntry.delete({ where: { id: target.entry.id } });
    return { deleted: 1 };
  }

  const { master, originalStartAt } = target;
  if (options.scope === "this") {
    const removedOverride = await db.calendarEntry.deleteMany({
      where: {
        recurrenceMasterId: master.id,
        recurrenceOriginalStartAt: originalStartAt,
      },
    });
    await db.calendarRecurrenceCancellation.upsert({
      where: {
        recurrenceMasterId_originalStartAt: {
          recurrenceMasterId: master.id,
          originalStartAt,
        },
      },
      create: {
        userId: options.userId,
        recurrenceMasterId: master.id,
        originalStartAt,
      },
      update: {},
    });
    return { deleted: Math.max(1, removedOverride.count) };
  }

  if (options.scope === "future" && originalStartAt > master.startAt) {
    const previous = calendarOccurrenceBefore(recurrenceSeed(master), originalStartAt);
    if (!previous) return null;
    await db.calendarEntry.update({
      where: { id: master.id },
      data: { repeatUntil: previous, reminder15mSentAt: null },
    });
    const [overrides, cancellations] = await Promise.all([
      db.calendarEntry.deleteMany({
        where: {
          recurrenceMasterId: master.id,
          recurrenceOriginalStartAt: { gte: originalStartAt },
        },
      }),
      db.calendarRecurrenceCancellation.deleteMany({
        where: { recurrenceMasterId: master.id, originalStartAt: { gte: originalStartAt } },
      }),
      db.calendarRecurrenceReminderReceipt.deleteMany({
        where: { recurrenceMasterId: master.id, originalStartAt: { gte: originalStartAt } },
      }),
    ]);
    return { deleted: Math.max(1, overrides.count + cancellations.count) };
  }

  const result = await db.calendarEntry.delete({
    where: { id: master.id },
    select: { id: true },
  });
  return { deleted: result ? 1 : 0 };
}
