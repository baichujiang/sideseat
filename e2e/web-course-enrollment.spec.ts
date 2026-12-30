import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { getCurrentSemesterLabel } from "../lib/constants/semester";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const courses = "/api/v1/courses";
const manual = courses + "/manual";
const dialog = (page: Page) => page.getByRole("dialog");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, name: string) => page.locator("article.sw-course-row").filter({ hasText: name });
const search = (page: Page) => page.getByRole("textbox", { name: "搜索课程" });
async function open(page: Page) {
  await page.goto("/web/me");
  await button(page, "我的课程").click();
  await expect(search(page)).toBeVisible();
}
async function find(page: Page, query: string) {
  await button(page, "查找课程").click();
  await search(page).fill(query);
  await button(page, "搜索").click();
}
async function add(page: Page, name: string) {
  await button(page, "手动添加").click();
  await dialog(page).locator("input[name=name]").fill(name);
  await button(page, "添加并加入").click();
}

type CourseTest = {
  db: PrismaClient;
  owner: string;
  name: string;
  code: string;
  courseId: string;
  enrollment: string;
  anotherDeviceEnrolls: () => Promise<void>;
  writes: { method: string; path: string; key: string }[];
};
const test = base.extend<{ course: CourseTest }>({
  course: async ({ baseURL, page, context }, provide) => {
    assertLocalTestDatabase();
    const dbUrl = new URL(process.env.DATABASE_URL!);
    const origin = new URL(baseURL!);
    expect(["127.0.0.1", "localhost"]).toContain(origin.hostname);
    expect(["postgres:", "postgresql:"]).toContain(dbUrl.protocol);
    expect(dbUrl.pathname).toMatch(/_test$/);
    expect([...dbUrl.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort("blockedbyclient"));
    const db = new PrismaClient();
    const users: string[] = [], seeded: string[] = [];
    try {
      const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
      const username = "qa_course_" + suffix;
      const result = await page.request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "课程测试", school: "TUM",
        studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const owner = (await result.json()).data.userId as string;
      expect(owner).toMatch(/^[a-z0-9_-]+$/i);
      users.push(owner);
      await db.user.update({ where: { id: owner, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      const name = "Robotics " + suffix, code = "QA" + suffix.toUpperCase();
      const fingerprint = "Lecture " + suffix;
      const { id: courseId } = await db.course.create({ data: {
        name, code, school: "TUM", semesterLabel: getCurrentSemesterLabel(),
        officialScheduleVariants: { create: [{
          label: "Lecture", fingerprint,
          sessions: { create: { weekday: "TUE", startMinute: 600, endMinute: 690, location: "Room N1" } },
        }, {
          label: "Seminar", fingerprint: "Seminar " + suffix,
          sessions: { create: { weekday: "THU", startMinute: 840, endMinute: 900, location: "Room N2" } },
        }] },
      } });
      seeded.push(courseId);
      const enrollment = courses + "/" + courseId + "/enrollment";
      const anotherDeviceEnrolls = async () => {
        const joined = await page.request.post(enrollment, { headers: { "Idempotency-Key": randomUUID() } });
        expect(joined.status()).toBe(200);
        const scheduled = await page.request.patch(courses + "/" + courseId + "/schedule", {
          headers: { "Idempotency-Key": randomUUID() }, data: { variantFingerprint: fingerprint },
        });
        expect(scheduled.status()).toBe(200);
      };
      const writes: CourseTest["writes"] = [];
      page.on("request", r => {
        const path = new URL(r.url()).pathname;
        if (path.startsWith(courses + "/") && r.method() !== "GET") {
          expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
          const key = r.headers()["idempotency-key"];
          expect(key).toBeTruthy();
          writes.push({ path, method: r.method(), key });
        }
      });
      await provide({ db, owner, name, code, courseId, enrollment, anotherDeviceEnrolls, writes });
    } finally {
      try {
        await db.course.deleteMany({ where: { OR: [{ id: { in: seeded } }, { submittedById: { in: users } }] } });
        await db.user.deleteMany({ where: { id: { in: users } } });
      } finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

test("UC07.3 a lost leave receipt cannot remove a new membership and its official timetable", async ({ page, course }) => {
  const { db, owner, name, courseId, enrollment, anotherDeviceEnrolls, writes } = course;
  await anotherDeviceEnrolls();
  await open(page);
  await expect(row(page, name)).toContainText("周二 10:00");
  await row(page, name).getByRole("button", { name: "退出课程" }).click();
  await page.route("**" + enrollment, async route => {
    expect((await route.fetch()).status()).toBe(200);
    await anotherDeviceEnrolls();
    await route.abort("failed");
  }, { times: 1 });
  await button(page, "确认退出").click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  const where = { userId_courseId: { userId: owner, courseId } };
  const replaced = await db.userCourse.findUniqueOrThrow({ where, include: { sessions: true } });
  expect(replaced.sessions).toHaveLength(1);
  await dialog(page).getByRole("button", { name: /确认退出|重新核对/ }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await db.userCourse.findUnique({ where, include: { sessions: true } })).toEqual(replaced);
  expect(new Set(writes.map(r => r.key)).size).toBe(1);
  await expect(row(page, name)).toContainText("周二 10:00");
});

test("UC07.3 manual creation reveals the new course even after searching for a different code", async ({ page, course }) => {
  const { name, code, db, owner } = course;
  await open(page);
  await find(page, code);
  await expect(row(page, name)).toBeVisible();
  const newlyAdded = "Laboratory " + code.slice(2);
  await add(page, newlyAdded);
  await expect(dialog(page)).toHaveCount(0);
  expect(await db.userCourse.count({ where: { userId: owner, course: { name: newlyAdded } } })).toBe(1);
  await expect(search(page)).toHaveValue("");
  await expect(row(page, newlyAdded).getByRole("button", { name: "退出课程" })).toBeVisible();
  await row(page, newlyAdded).getByRole("button", { name: "设置课表" }).click();
  await expect(dialog(page).getByText(/暂无官方上课时间/)).toBeVisible();
  await expect(dialog(page).getByRole("button", { name: "采用所选时间" })).toHaveCount(0);
  expect(course.writes).toHaveLength(1);
});

test("UC07.3 a lost manual enrollment receipt cannot rejoin a course left on another device", async ({ page, course }) => {
  const { db, owner, code, writes } = course;
  await open(page);
  const addedName = "Laboratory " + code.slice(2);
  await page.route("**" + manual, async route => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    const id = (await saved.json()).data.courseId;
    const left = await page.request.delete(courses + "/" + id + "/enrollment",
      { headers: { "Idempotency-Key": randomUUID() } });
    expect(left.status()).toBe(200);
    await route.abort("failed");
  }, { times: 1 });
  await add(page, addedName);
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await dialog(page).getByRole("button", { name: /添加并加入|重新核对/ }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await db.userCourse.count({ where: { userId: owner, course: { name: addedName } } })).toBe(0);
  expect(new Set(writes.map(r => r.key)).size).toBe(1);
  await expect(row(page, addedName)).toHaveCount(0);
});

test("UC07.3 choosing an official time is explicit and leaving removes the personal schedule", async ({ page, course }) => {
  const { db, owner, name, courseId, code, writes } = course;
  await open(page);
  await find(page, code);
  const target = row(page, name);
  await target.getByRole("button", { name: "加入课程" }).click();
  await target.getByRole("button", { name: "设置课表" }).click();
  const pick = dialog(page).getByRole("radio", { name: /Lecture/ });
  await expect(pick).not.toBeChecked();
  const apply = button(page, "采用所选时间");
  await expect(apply).toBeDisabled();
  await expect(dialog(page)).toContainText("周二 10:00–11:30 · Room N1");
  await pick.check();
  const where = { userCourse: { userId: owner, courseId } };
  expect(writes.map(r => r.method)).toEqual(["POST"]);
  expect(await db.courseSession.count({ where })).toBe(0);
  const scheduled = page.waitForRequest(r => r.method() === "PATCH" && r.url().endsWith("/schedule"));
  await apply.click();
  expect((await scheduled).headers()["x-course-revision"]).toBeTruthy();
  await expect(dialog(page)).toHaveCount(0);
  await expect(target).toContainText("周二 10:00–11:30 · Room N1");
  expect(await db.courseSession.count({ where })).toBe(1);
  await target.getByRole("button", { name: "退出课程" }).click();
  const left = page.waitForRequest(r => r.method() === "DELETE" && r.url().endsWith("/enrollment"));
  await button(page, "确认退出").click();
  expect((await left).headers()["x-course-revision"]).toBeTruthy();
  await expect(target.getByRole("button", { name: "加入课程" })).toBeVisible();
  expect(await db.courseSession.count({ where })).toBe(0);
  expect(await db.userCourse.count({ where: { userId: owner, courseId } })).toBe(0);
  expect(writes.map(r => r.method)).toEqual(["POST", "PATCH", "DELETE"]);
});

for (const action of ["leave", "reschedule"]) {
  test("UC07.3 a late first " + action + " cannot change the replacement enrollment", async ({ page, course }) => {
    const { db, owner, name, courseId, enrollment, anotherDeviceEnrolls } = course;
    await anotherDeviceEnrolls();
    await open(page);
    const leave = action === "leave";
    const path = leave ? enrollment : courses + "/" + courseId + "/schedule";
    await row(page, name).getByRole("button", { name: leave ? "退出课程" : "设置课表" }).click();
    if (!leave) await dialog(page).getByRole("radio", { name: /Seminar/ }).check();
    await page.route("**" + path, async route => {
      const left = await page.request.delete(enrollment, { headers: { "Idempotency-Key": randomUUID() } });
      expect(left.status()).toBe(200);
      await anotherDeviceEnrolls();
      await route.continue();
    }, { times: 1 });
    const answer = page.waitForResponse(r => new URL(r.url()).pathname === path);
    await button(page, leave ? "确认退出" : "采用所选时间").click();
    const response = await answer;
    expect(response.status()).toBe(409);
    expect(response.request().headers()["x-course-revision"]).toBeTruthy();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByText(/选课或课表已变化/)).toBeVisible();
    await expect(row(page, name)).toContainText("周二 10:00–11:30 · Room N1");
    const current = await db.courseSession.findMany({ where: { userCourse: { userId: owner, courseId } } });
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ weekday: "TUE", startMinute: 600, endMinute: 690 });
  });
}

test("UC07.3 a confirmed join cannot be submitted twice while the refreshed list is unavailable", async ({ page, course }) => {
  const { code, name, writes } = course;
  await open(page);
  await find(page, code);
  const target = row(page, name);
  await expect(target).toBeVisible();
  const listing = "**" + courses + "?**";
  await page.route(listing, route => route.abort("failed"));
  await target.getByRole("button", { name: "加入课程" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(target.getByRole("button", { name: "加入课程" })).toHaveCount(0);
  await page.unroute(listing);
  await page.getByRole("alert").getByRole("button", { name: "重试" }).click();
  await expect(target.getByRole("button", { name: "退出课程" })).toBeVisible();
  expect(writes.map(r => r.method)).toEqual(["POST"]);
});

test("UC07.3 a conflicting course code or name requires checking the catalog before joining", async ({ page, course }) => {
  const { db, owner, name, code, writes } = course;
  await open(page);
  for (const [field, title, submittedCode, query, message] of [
    ["code", "Physics " + code, code, code, "该课程编号对应其他名称"],
    ["name", name, code + "Z", name, "该课程名称对应其他编号"],
  ]) {
    await button(page, "手动添加").click();
    const modal = dialog(page);
    const titleInput = modal.locator("input[name=name]");
    const codeInput = modal.locator("input[name=code]");
    await titleInput.fill(title);
    await codeInput.fill(submittedCode);
    const response = page.waitForResponse(r => new URL(r.url()).pathname === manual);
    await button(page, "添加并加入").click();
    const rejected = await response;
    expect(rejected.status()).toBe(409);
    expect((await rejected.json()).error.field).toBe(field);
    await expect(modal.getByRole("alert")).toContainText(message);
    await expect(titleInput).toHaveValue(title);
    await expect(codeInput).toHaveValue(submittedCode);
    await button(page, "查看已有课程").click();
    await expect(search(page)).toHaveValue(query);
    await expect(row(page, name).getByRole("button", { name: "加入课程" })).toBeVisible();
    expect(await db.userCourse.count({ where: { userId: owner } })).toBe(0);
    expect(await db.course.count({ where: { submittedById: owner } })).toBe(0);
  }
  expect(writes.map(r => r.path)).toEqual([manual, manual]);
});

test("UC07.3 a delayed join locks conflicting actions and a lost receipt never re-enrolls after another device leaves", async ({ page, course }) => {
  const { db, owner, name, code, enrollment, writes } = course;
  await open(page);
  await find(page, code);
  const join = row(page, name).getByRole("button", { name: "加入课程" });
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + enrollment, async route => {
    await pause;
    expect((await route.fetch()).status()).toBe(200);
    const left = await page.request.delete(enrollment, { headers: { "Idempotency-Key": randomUUID() } });
    expect(left.status()).toBe(200);
    await route.abort("failed");
  }, { times: 1 });
  const started = page.waitForRequest(r => new URL(r.url()).pathname === enrollment);
  await join.click();
  await started;
  try {
    await expect(join).toBeDisabled();
    await expect(button(page, "手动添加")).toBeDisabled();
  } finally { release(); }
  await expect(page.getByRole("alert").filter({ hasText: "未收到操作确认" })).toHaveCount(1);
  await button(page, "重新核对").click();
  await expect(join).toBeEnabled();
  expect(await db.userCourse.count({ where: { userId: owner } })).toBe(0);
  expect(writes.map(r => r.method)).toEqual(["POST"]);
});

test("UC07.3 the calendar includes both lecture boundaries and omits the surrounding Tuesdays", async ({ page, course }) => {
  await course.anotherDeviceEnrolls();
  // Four Tuesdays in one Berlin month. Keep the actual enrollment, location,
  // weekday and time, overriding only the lecture period for this course.
  await page.clock.setFixedTime(new Date("2027-01-19T11:00:00Z"));
  await page.route("**/api/v1/home/schedule?**", async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const payload = await response.json();
    const blocks = payload.data.classBlocks.filter((item: { courseId: string }) => item.courseId === course.courseId);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ weekday: "TUE", startMinute: 600, endMinute: 690, location: "Room N1" });
    Object.assign(blocks[0], { lectureStartDate: "2027-01-12", lectureEndDate: "2027-01-19" });
    await route.fulfill({ response, json: payload });
  });
  await page.goto("/web/calendar");
  const monthly = page.locator(".sw-month-grid");
  await expect(monthly.getByText(course.name, { exact: true })).toHaveCount(2);
  for (const [day, count] of [["05", 0], ["12", 1], ["19", 1], ["26", 0]]) {
    await expect(button(page, "2027-01-" + day + "，" + count + " 项安排")).toBeVisible();
  }
  await button(page, "周").click();
  const weekly = page.locator(".sw-week-event").filter({ hasText: course.name });
  await expect(weekly).toHaveCount(1);
  await button(page, "下一段日期").click();
  await expect(weekly).toHaveCount(0);
  await button(page, "上一段日期").click();
  await button(page, "上一段日期").click();
  await expect(weekly).toHaveCount(1);
  await button(page, "上一段日期").click();
  await expect(weekly).toHaveCount(0);
  expect(course.writes).toHaveLength(0);
});
