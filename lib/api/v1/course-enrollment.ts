import "server-only";

import { Prisma, type CourseSession, type UserCourse } from "@prisma/client";
import { hashIdempotencyRequest } from "@/lib/api/v1/idempotency";
import { v1Error } from "@/lib/api/v1/http";
import { courseScheduleMirrorKey } from "@/lib/calendar/course-schedule-mirror";
import { schoolIdentityChanged } from "@/lib/profile/school-change";

type Enrollment = Pick<UserCourse, "id" | "activeUntil"> & { sessions: CourseSession[] };

// Chat read markers, pins and inbox changes also touch UserCourse.updatedAt.
// Only the membership lifetime and the actual private timetable govern edits.
export function enrollmentRevision(row: Enrollment) {
  return hashIdempotencyRequest({
    id: row.id,
    until: row.activeUntil?.toISOString() ?? null,
    sessions: row.sessions.map(({ id, weekday, startMinute, endMinute, location }) =>
      ({ id, weekday, startMinute, endMinute, location })).sort((a, b) => a.id.localeCompare(b.id)),
  });
}

type Mirror = {
  id: string;
  courseId: string;
  slot: string;
  title: string;
  location: string | null;
  note: string | null;
  startAt: Date;
  endAt: Date;
  companions: { userId: string | null; displayName: string }[];
};

// A moved individual occurrence is editable independently of CourseSession.
// Read the page in one query. Before replacing it, lock the same rows the
// calendar editor locks. Match the literal course id, never a LIKE prefix.
async function mirrorsFor(
  db: Prisma.TransactionClient, userId: string, ids: string[], lock = false,
) {
  const grouped = new Map<string, Mirror[]>();
  if (!ids.length) return grouped;
  const rows = await db.$queryRaw<Omit<Mirror, "companions">[]>`
    SELECT id, split_part("courseScheduleMirrorKey", '_', 1) AS "courseId",
           "courseScheduleMirrorKey" AS slot, title, location, note, "startAt", "endAt"
    FROM "CalendarEntry"
    WHERE "userId" = ${userId} AND source = 'course_mirror'
      AND "courseScheduleMirrorKey" IS NOT NULL
      AND split_part("courseScheduleMirrorKey", '_', 1) IN (${Prisma.join(ids)})
      AND position('_' in "courseScheduleMirrorKey") > 0
    ORDER BY id ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `;
  if (!rows.length) return grouped;
  // The calendar editor locks the parent before replacing these children.
  const companions = await db.calendarEntryCompanion.findMany({
    where: { calendarEntryId: { in: rows.map(row => row.id) } },
    select: { calendarEntryId: true, userId: true, displayName: true },
    orderBy: { id: "asc" },
  });
  const byEntry = new Map<string, Mirror["companions"]>();
  for (const { calendarEntryId, userId, displayName } of companions) {
    const list = byEntry.get(calendarEntryId) ?? [];
    list.push({ userId, displayName });
    byEntry.set(calendarEntryId, list);
  }
  for (const row of rows) {
    const list = grouped.get(row.courseId) ?? [];
    list.push({ ...row, companions: byEntry.get(row.id) ?? [] });
    grouped.set(row.courseId, list);
  }
  return grouped;
}

function withMirrors(base: string, rows: Mirror[] | undefined) {
  if (!rows?.length) return base;
  const dates = rows.map(row => ({ ...row, startAt: +row.startAt, endAt: +row.endAt }));
  return hashIdempotencyRequest({ base, dates });
}

export async function includeMirrorRevisions(
  db: Prisma.TransactionClient, userId: string,
  courses: { id: string; viewer: { enrollmentRevision?: string } }[],
) {
  const selected = courses.filter(row => row.viewer.enrollmentRevision);
  const mirrors = await mirrorsFor(db, userId, selected.map(row => row.id));
  for (const { id, viewer } of selected) {
    if (viewer.enrollmentRevision) viewer.enrollmentRevision = withMirrors(viewer.enrollmentRevision, mirrors.get(id));
  }
}

export class CourseStateChanged extends Error {}

export function courseConflict(request: Request) {
  return v1Error(request, {
    code: "INVALID_REQUEST",
    message: "Your enrollment has changed. Refresh the course before making another change.",
    status: 409,
  });
}

export function courseRequestHash(request: Request, body: object) {
  const revision = request.headers.get("X-Course-Revision");
  return hashIdempotencyRequest(revision === null ? body : { ...body, revision });
}

// Lock the person first, including when no UserCourse exists yet. Distinct
// catalog rows of the same course and semester review share this write order.
export async function lockCourseOwner(tx: Prisma.TransactionClient, user: { id: string; school: string | null }) {
  const [current] = await tx.$queryRaw<{ school: string | null }[]>`
    SELECT "school" FROM "User" WHERE "id" = ${user.id} FOR NO KEY UPDATE
  `;
  if (!current || schoolIdentityChanged(user.school, current.school)) throw new CourseStateChanged();
}

export async function readEnrollmentForChange(
  tx: Prisma.TransactionClient, userId: string, courseId: string, request: Request,
) {
  const membership = await tx.userCourse.findUnique({
    where: { userId_courseId: { userId, courseId } },
    include: { sessions: true },
  });
  const expected = request.headers.get("X-Course-Revision");
  const mirrors = membership ? (await mirrorsFor(tx, userId, [courseId], true)).get(courseId) : undefined;
  if (expected !== null && (!membership || withMirrors(enrollmentRevision(membership), mirrors) !== expected)) {
    throw new CourseStateChanged();
  }
  return membership && { ...membership, mirrors: mirrors?.map(({ id, slot }) => ({ id, slot })) ?? [] };
}

type SessionTime = Pick<CourseSession, "weekday" | "startMinute" | "endMinute" | "location">;

export async function clearCourseMirrors(
  tx: Prisma.TransactionClient, userId: string,
  membership: { courseId: string; sessions: CourseSession[]; mirrors: { id: string; slot: string }[] },
  replacement: SessionTime[] = [],
) {
  const keep = new Set<string>();
  for (const old of membership.sessions) {
    if (replacement.some(next => next.weekday === old.weekday && next.startMinute === old.startMinute &&
        next.endMinute === old.endMinute && next.location === old.location)) {
      keep.add(courseScheduleMirrorKey(membership.courseId, old.weekday, old.startMinute));
    }
  }
  const ids = membership.mirrors.filter(row => !keep.has(row.slot)).map(row => row.id);
  if (ids.length) {
    await tx.calendarEntry.deleteMany({ where: { id: { in: ids }, userId, source: "course_mirror" } });
  }
}

export function sameTimetable(previous: CourseSession[], next: SessionTime[]) {
  const keys = (rows: typeof next) => rows.map(({ weekday, startMinute, endMinute, location }) =>
    JSON.stringify([weekday, startMinute, endMinute, location])).sort();
  const expected = keys(next);
  return previous.length === next.length && keys(previous).every((key, i) => key === expected[i]);
}
