import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { loadHomeSchedulePayload } from "../../lib/home/load-home-schedule-payload";
import { getAvailabilityDaysForUser, isUserAvailableForRange, rangeFitsAvailability } from "../../lib/queries/chat-planning";
import { collectInternalScheduleBlocks } from "../../lib/schedule-share/build-schedule-share-snapshot";

const userId = "student";
const winter = {
  activeUntil: null,
  course: { id: "winter", school: "TUM", code: "W", name: "Winter", semesterLabel: "WS 2026/27" },
  sessions: [{ weekday: "MON", startMinute: 540, endMinute: 600, location: "W" }],
};
const summer = {
  activeUntil: null,
  course: { id: "summer", school: "LMU", code: "S", name: "Summer", semesterLabel: "SS 2027" },
  sessions: [{ weekday: "MON", startMinute: 660, endMinute: 720, location: "S" }],
};

// No network, Prisma client or database. Feed the same read models into all
// three consumers, including a mirror whose actual date lies outside the query.
function fixture(memberships = [winter, summer], mirror = false) {
  const empty = async () => [];
  return {
    $queryRaw: empty,
    user: { findUnique: async () => ({ calendarCategoriesInitializedAt: new Date(0) }) },
    userCourse: { findMany: async () => memberships },
    userCalendarCategory: { findMany: empty },
    calendarEntry: {
      async findMany({ where }: { where: { courseScheduleMirrorKey?: unknown } }) {
        return mirror && where.courseScheduleMirrorKey ? [{ courseScheduleMirrorKey: "winter_MON_540" }] : [];
      },
    },
    calendarRecurrenceCancellation: { findMany: empty },
    connection: { findMany: empty },
  } as unknown as PrismaClient;
}

const home = (prisma: PrismaClient, start: string, end: string) => loadHomeSchedulePayload({
  prisma, userId, windowStart: new Date(start), windowEnd: new Date(end),
});

test("UC07.3 paging far away keeps every current course for reminders with its own lecture dates", async () => {
  const db = fixture();
  const january = await home(db, "2026-12-31T23:00Z", "2027-01-31T23:00Z");
  assert.deepEqual(january.classBlocks.map(row => [row.courseId, row.lectureStartDate, row.lectureEndDate]), [
    ["winter", "2026-10-12", "2027-02-05"], ["summer", "2027-04-12", "2027-07-16"],
  ]);
  const distant = await home(db, "2036-07-01T22:00Z", "2036-07-31T22:00Z");
  assert.deepEqual(distant.classBlocks, january.classBlocks);
  const afterLeave = await home(fixture([]), "2026-12-31T23:00Z", "2027-01-31T23:00Z");
  assert.deepEqual(afterLeave.classBlocks, []);
});

test("UC07.3 shared schedules respect each term and Berlin times across the autumn clock change", async () => {
  const blocks = await collectInternalScheduleBlocks(fixture(), userId, new Date("2026-10-04T22:00Z"), new Date("2026-11-01T23:00Z"));
  assert.deepEqual(blocks.map(row => [row.location, row.start.toISOString(), row.end.toISOString()]), [
    ["W", "2026-10-12T07:00:00.000Z", "2026-10-12T08:00:00.000Z"],
    ["W", "2026-10-19T07:00:00.000Z", "2026-10-19T08:00:00.000Z"],
    ["W", "2026-10-26T08:00:00.000Z", "2026-10-26T09:00:00.000Z"],
  ]);
});

test("UC07.3 a moved mirror no longer blocks the former course hour in any calendar surface", async () => {
  const db = fixture([winter], true);
  const start = "2027-01-04T08:00Z", end = "2027-01-04T10:00Z";
  assert.deepEqual((await home(db, start, end)).classBlocks, []);
  assert.deepEqual(await collectInternalScheduleBlocks(db, userId, new Date(start), new Date(end)), []);
  assert.equal(await isUserAvailableForRange(db, userId, new Date(start), new Date(end)), true);
});

test("UC07.3 switching official slots releases the previous hour and leaving releases the new one", async () => {
  const changed = { ...winter, sessions: [{ ...winter.sessions[0], location: "B", startMinute: 660, endMinute: 720 }] };
  const start = "2027-01-03T23:00Z", end = "2027-01-04T23:00Z";
  const oldTime = [new Date("2027-01-04T08:00Z"), new Date("2027-01-04T09:00Z")] as const;
  const newTime = [new Date("2027-01-04T10:00Z"), new Date("2027-01-04T11:00Z")] as const;
  for (const [member, oldFree, newFree] of [[winter, false, true], [changed, true, false], [null, true, true]] as const) {
    const db = fixture(member ? [member] : []);
    const detail = await home(db, start, end);
    const shared = await collectInternalScheduleBlocks(db, userId, new Date(start), new Date(end));
    const locations = member ? [member.sessions[0].location] : [];
    assert.deepEqual(detail.classBlocks.map(row => row.location), locations);
    assert.deepEqual(shared.map(row => row.location), locations);
    const days = await getAvailabilityDaysForUser(db, userId, new Date(start), new Date(end));
    assert.equal(rangeFitsAvailability(days, ...oldTime), oldFree);
    assert.equal(rangeFitsAvailability(days, ...newTime), newFree);
  }
});

test("UC07.3 a class in the last lecture week blocks proposals only within its actual hour", async () => {
  const db = fixture([winter]);
  const free = (start: string, end: string) => isUserAvailableForRange(db, userId, new Date(start), new Date(end));
  assert.equal(await free("2027-02-01T08:00Z", "2027-02-01T09:00Z"), false);
  assert.equal(await free("2027-02-01T09:00Z", "2027-02-01T10:00Z"), true);
  assert.equal(await free("2027-02-08T08:00Z", "2027-02-08T10:00Z"), true);
  const days = await getAvailabilityDaysForUser(db, userId, new Date("2027-01-31T23:00Z"), new Date("2027-02-01T23:00Z"));
  assert.deepEqual(days.map(d => d.date), ["2027-02-01"]);
  assert.deepEqual(days[0].slots.map(s => [s.startTime.toISOString(), s.endTime.toISOString()]), [
    ["2027-02-01T07:00:00.000Z", "2027-02-01T08:00:00.000Z"],
    ["2027-02-01T09:00:00.000Z", "2027-02-01T21:00:00.000Z"],
  ]);
});
