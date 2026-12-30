import { randomUUID } from "node:crypto";
import { expect, test as base, type APIRequestContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

import { getCurrentSemesterLabel } from "../lib/constants/semester";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

type Course = {
  db: PrismaClient;
  userId: string;
  courseId: string;
  url: string;
  revision: () => Promise<string>;
  adopt: (variant: string, revision?: string, key?: string) => ReturnType<APIRequestContext["patch"]>;
};

function headers(revision?: string, key: string = randomUUID()) {
  return { "Idempotency-Key": key, ...(revision ? { "X-Course-Revision": revision } : {}) };
}

const test = base.extend<{ course: Course }>({
  course: async ({ request, baseURL }, provide) => {
    assertLocalTestDatabase();
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    expect(new URL(process.env.DATABASE_URL!).pathname).toMatch(/_test$/);
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    const db = new PrismaClient();
    const suffix = randomUUID().slice(0, 8);
    const username = "qa_rev_" + suffix;
    const ids: string[] = [];
    try {
      const result = await request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "Course Test", school: "TUM",
        studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const userId = (await result.json()).data.userId as string;
      expect(userId).toBeTruthy();
      await db.user.update({ where: { id: userId, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      const { id: courseId } = await db.course.create({ data: {
        name: "Course " + suffix, school: "TUM", code: "QR" + suffix.toUpperCase(),
        semesterLabel: getCurrentSemesterLabel(),
        officialScheduleVariants: { create: ["one", "two"].map((fingerprint, i) => ({
          label: fingerprint, fingerprint,
          sessions: { create: { weekday: "MON" as const, startMinute: 540 + i * 120, endMinute: 600 + i * 120 } },
        })) },
      } });
      ids.push(courseId);
      const url = "/api/v1/courses/" + courseId;
      expect((await request.post(url + "/enrollment", { headers: headers() })).status()).toBe(200);
      await provide({
        db, userId, courseId, url,
        revision: async () => {
          const detail = await request.get(url);
          expect(detail.status()).toBe(200);
          const revision = (await detail.json()).data.course.viewer.enrollmentRevision;
          expect(revision).toMatch(/^[a-f0-9]{64}$/);
          return revision;
        },
        adopt: (variantFingerprint, revision, key) => request.patch(url + "/schedule", {
          data: { variantFingerprint }, headers: headers(revision, key),
        }),
      });
    } finally {
      try {
        await db.course.deleteMany({ where: { id: { in: ids } } });
        await db.user.deleteMany({ where: { username } });
      } finally { await db.$disconnect(); }
    }
  },
});

test("expired enrollment cannot be revived by a delayed timetable or erased by an old leave", async ({ course, request }) => {
  const { db, courseId, userId, url, adopt } = course;
  expect((await adopt("one")).status()).toBe(200);
  const where = { userId_courseId: { userId, courseId } };
  const archived = await db.userCourse.update({
    where, data: { activeUntil: new Date("2020-01-01") }, include: { sessions: true },
  });
  expect.soft((await adopt("two")).status()).toBe(409);
  expect.soft((await request.delete(url + "/enrollment", { headers: headers() })).status()).toBe(409);
  expect(await db.userCourse.findUnique({ where, include: { sessions: true } })).toEqual(archived);
  const list = await request.get("/api/v1/courses?scope=archived");
  const revision = (await list.json()).data.courses[0].viewer.enrollmentRevision;
  expect(revision).toBeTruthy();
  await db.userCourse.update({ where, data: { activeUntil: new Date("2020-02-01") } });
  expect((await request.delete(url + "/archive", { headers: headers(revision) })).status()).toBe(409);
  expect(await db.userCourse.count({ where: { userId, courseId } })).toBe(1);
});

test("only one timetable from the same revision wins and a replay never clobbers the next choice", async ({ course, request }) => {
  const { db, courseId, userId, url, adopt, revision } = course;
  const before = await revision();
  const keys = [randomUUID(), randomUUID()];
  const variants = ["one", "two"];
  const results = await Promise.all(variants.map((variant, i) => adopt(variant, before, keys[i])));
  expect(results.map(r => r.status()).sort()).toEqual([200, 409]);
  const winner = results.findIndex(r => r.status() === 200);
  const after = await revision();
  expect(after).not.toBe(before);
  const list = await request.get("/api/v1/courses?scope=enrolled");
  expect((await list.json()).data.courses[0].viewer.enrollmentRevision).toBe(after);
  expect((await request.delete(url + "/enrollment", { headers: headers(before) })).status()).toBe(409);
  expect((await adopt(variants[1 - winner], after)).status()).toBe(200);
  const current = await revision();
  expect((await adopt(variants[winner], before, keys[winner])).headers()["idempotency-replayed"]).toBe("true");
  expect((await adopt(variants[winner], current, keys[winner])).status()).toBe(409);
  expect(await revision()).toBe(current);
  const rows = await db.courseSession.findMany({ where: { userCourse: { userId, courseId } } });
  expect(rows.map(row => row.startMinute)).toEqual([540 + (1 - winner) * 120]);
});

test("a delayed withdrawal cannot remove a re-enrollment even when both timetables are empty", async ({ course, request }) => {
  const { revision, url } = course;
  const old = await revision();
  const key = randomUUID();
  const leave = (id: string) => request.delete(url + "/enrollment", { headers: headers(old, id) });
  expect((await leave(key)).status()).toBe(200);
  expect((await request.post(url + "/enrollment", { headers: headers() })).status()).toBe(200);
  const current = await revision();
  expect(current).not.toBe(old);
  expect((await leave(key)).headers()["idempotency-replayed"]).toBe("true");
  expect((await leave(randomUUID())).status()).toBe(409);
  expect(await revision()).toBe(current);
});

test("replacing or leaving a timetable clears only that student's exact generated mirror rows", async ({ course, request }) => {
  const { url, db, userId, courseId, adopt } = course;
  const entry = {
    userId, title: "Course lab", source: "course_mirror", startAt: new Date("2027-01-11T08:00:00Z"),
    endAt: new Date("2027-01-11T09:00:00Z"),
  };
  const mirror = (minute: number) => ({ ...entry, courseScheduleMirrorKey: courseId + "_MON_" + minute });
  expect((await adopt("one")).status()).toBe(200);
  await db.calendarEntry.createMany({ data: [
    mirror(540), { ...entry, courseScheduleMirrorKey: courseId + "x_MON_540" }, { ...entry, source: "manual" },
  ] });
  expect((await adopt("bogus")).status()).toBe(422);
  const count = () => db.calendarEntry.count({ where: { userId } });
  expect(await count()).toBe(3);
  expect((await adopt("two")).status()).toBe(200);
  expect.soft(await count()).toBe(2);
  await db.calendarEntry.create({ data: mirror(660) });
  expect((await request.delete(url + "/enrollment", { headers: headers() })).status()).toBe(200);
  expect(await count()).toBe(2);
  expect(await db.calendarEntry.count({ where: { userId, source: "manual" } })).toBe(1);
});

test("a single course date moved elsewhere survives stale changes and choosing the same weekly timetable", async ({ course, request }) => {
  const { url, db, userId, courseId, adopt, revision } = course;
  expect((await adopt("one")).status()).toBe(200);
  const row = await db.calendarEntry.create({ data: {
    userId, title: "Course", source: "course_mirror", courseScheduleMirrorKey: courseId + "_MON_540",
    startAt: new Date("2027-01-11T08:00:00Z"), endAt: new Date("2027-01-11T09:00:00Z"),
  } });
  const before = await revision();
  const moved = await db.calendarEntry.update({ where: { id: row.id }, data: {
    startAt: new Date("2027-01-12T08:00:00Z"), endAt: new Date("2027-01-12T09:00:00Z"),
  } });
  const current = await revision();
  expect.soft(current).not.toBe(before);
  expect.soft((await adopt("two", before)).status()).toBe(409);
  expect.soft((await request.delete(url + "/enrollment", { headers: headers(before) })).status()).toBe(409);
  expect((await adopt("one", current)).status()).toBe(200);
  expect(await db.calendarEntry.findUnique({ where: { id: row.id } })).toEqual(moved);
});

test("a second device cannot undo a completed semester review but the original receipt is replayable", async ({ course, request }) => {
  const { db, userId, courseId } = course;
  const where = { userId_courseId: { userId, courseId } };
  const expired = new Date("2020-01-01");
  await db.userCourse.update({ where, data: { activeUntil: expired } });
  const route = "/api/v1/courses/semester-review";
  const review = async () => (await (await request.get(route)).json()).data;
  expect((await review()).required).toBe(true);
  const submit = (courseIds: string[], key: string = randomUUID()) => request.post(route, {
    headers: headers(undefined, key), data: { courseIds },
  });
  const first = randomUUID();
  expect((await submit([], first)).status()).toBe(200);
  expect((await review()).required).toBe(false);
  expect((await submit([], first)).headers()["idempotency-replayed"]).toBe("true");
  expect((await submit([courseId])).status()).toBe(409);
  expect((await db.userCourse.findUniqueOrThrow({ where })).activeUntil).toEqual(expired);
});

test("editing only a companion invalidates a withdrawal, and changing another slot preserves that date", async ({ course, request }) => {
  const { url, courseId, userId, db, revision, adopt } = course;
  for (const [fingerprint, weekday] of [["one", "WED"], ["two", "THU"]] as const) {
    const variant = await db.courseOfficialScheduleVariant.findUniqueOrThrow({
      where: { courseId_fingerprint: { courseId, fingerprint } },
    });
    await db.courseOfficialScheduleVariant.update({
      where: { id: variant.id },
      data: { sessions: { create: { weekday, startMinute: 840, endMinute: 900 } } },
    });
  }
  // Both variants share the same Monday lecture.
  await db.courseOfficialScheduleVariant.update({
    where: { courseId_fingerprint: { courseId, fingerprint: "two" } },
    data: { sessions: { updateMany: {
      where: { weekday: "MON" }, data: { startMinute: 540, endMinute: 600 },
    } } },
  });
  expect((await adopt("one")).status()).toBe(200);
  const base = {
    userId, title: "Course", source: "course_mirror", note: "Meet at the library",
    startAt: new Date("2027-01-12T08:00:00Z"), endAt: new Date("2027-01-12T09:00:00Z"),
  };
  const moved = await db.calendarEntry.create({ data: { ...base, courseScheduleMirrorKey: courseId + "_MON_540" } });
  await db.calendarEntry.create({ data: { ...base, courseScheduleMirrorKey: courseId + "_WED_840" } });
  const old = await revision();
  const buddy = await db.calendarEntryCompanion.create({ data: { calendarEntryId: moved.id, displayName: "Alex" } });
  const current = await revision();
  expect(current).not.toBe(old);
  expect((await request.delete(url + "/enrollment", { headers: headers(old) })).status()).toBe(409);
  expect((await adopt("two", current)).status()).toBe(200);
  expect(await db.calendarEntry.findMany({ where: { userId } })).toEqual([moved]);
  expect(await db.calendarEntryCompanion.findUnique({ where: { id: buddy.id } })).toEqual(buddy);
});

test("an empty submission from an old term cannot silently archive the new semester", async ({ course, request }) => {
  const { db, userId, courseId } = course;
  await db.userCourse.update({
    where: { userId_courseId: { userId, courseId } }, data: { activeUntil: new Date("2020-01-01") },
  });
  const route = "/api/v1/courses/semester-review";
  const key = randomUUID();
  const review = async () => (await (await request.get(route)).json()).data;
  const submit = (expectedSemesterLabel: string) => request.post(route, {
    headers: headers(undefined, key), data: { courseIds: [], expectedSemesterLabel },
  });
  expect((await submit("SS 2020")).status()).toBe(409);
  const current = await review();
  expect(current.required).toBe(true);
  expect((await submit(current.semesterLabel)).status()).toBe(200);
  expect((await submit(current.semesterLabel)).headers()["idempotency-replayed"]).toBe("true");
  expect((await review()).required).toBe(false);
});

test("the fifth manual receipt stays readable and simultaneous submissions cannot exceed five", async ({ course, request }) => {
  const { db, userId } = course;
  const code = "QA" + randomUUID().slice(0, 7).toUpperCase();
  await db.course.createMany({ data: [1, 2, 3, 4].map(i => ({
    name: code + i, code: code + i, school: "TUM", semesterLabel: getCurrentSemesterLabel(), submittedById: userId,
  })) });
  const keys = [randomUUID(), randomUUID()];
  const add = (i: number) => request.post("/api/v1/courses/manual", {
    headers: headers(undefined, keys[i]), data: { name: code + "class" + i, code: code + "C" + i },
  });
  try {
    const results = await Promise.all([add(0), add(1)]);
    expect.soft(results.map(response => response.status()).sort()).toEqual([201, 429]);
    const receipt = await add(results.findIndex(response => response.status() === 201));
    expect(receipt.status()).toBe(201);
    expect(receipt.headers()["idempotency-replayed"]).toBe("true");
    expect(await db.course.count({ where: { submittedById: userId } })).toBe(5);
  } finally {
    await db.course.deleteMany({ where: { submittedById: userId } });
  }
});
