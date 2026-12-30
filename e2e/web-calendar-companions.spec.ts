import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const path = "/api/v1/calendar/events";
const dialog = (page: Page) => page.getByRole("dialog");
const button = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true });
const title = (page: Page) => dialog(page).locator("input[name=title]");
const scope = (page: Page) => dialog(page).getByLabel("此次修改范围");
const repeat = (page: Page) => dialog(page).getByRole("combobox", { name: "重复", exact: true });
const at = (day: number, hour = 10) => new Date(Date.UTC(2027, 0, day, hour));
const original = { title: "Winter lab", startAt: at(19), endAt: at(19, 11) };
const series = () => ({ ...original, repeatRule: "WEEKLY" as const, repeatUntil: at(26, 19),
  isRecurrenceMaster: true, recurrenceGroupId: randomUUID() });
async function open(page: Page) {
  await page.goto("/web/calendar");
  await page.locator(".sw-day-agenda").filter({ hasText: original.title }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(title(page)).toHaveValue(original.title);
}
async function addToSelectedDay(page: Page) {
  const add = page.getByRole("button", { name: "在所选日期添加日程", exact: true });
  await expect(add).toBeEnabled();
  await add.click();
  await expect(dialog(page)).toBeVisible();
  await expect(title(page)).toBeEditable();
}
async function create(page: Page) {
  const loaded = page.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/home/schedule");
  await page.goto("/web/calendar");
  expect((await loaded).status()).toBe(200);
  await addToSelectedDay(page);
  await title(page).fill(original.title);
}
async function save(page: Page) {
  await button(page, "保存日程").click();
  await expect(dialog(page)).toHaveCount(0);
}
type Write = { method: string; path: string; key: string; check: boolean; data: unknown };
type Calendar = {
  db: PrismaClient;
  owner: string;
  peer: (active?: boolean) => Promise<{ id: string; username: string }>;
  writes: Write[];
};
const test = base.extend<{ calendar: Calendar }>({
  calendar: async ({ baseURL, page, context }, provide) => {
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
    const users: string[] = [];
    const unique = () => "qa_diary_" + randomUUID().replaceAll("-", "").slice(0, 10);
    try {
      const username = unique();
      const signup = await page.request.post("/api/auth/signup", { data: {
        username, displayName: "个人日程", password: "QA-" + randomUUID() + "!",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(signup.status()).toBe(201);
      const owner: string = (await signup.json()).data.userId;
      users.push(owner);
      await db.user.update({ where: { id: owner, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      const peer = async (active = true) => {
        const { id, username } = await db.user.create({ data: {
          username: unique(), hashedPassword: "isolated", nickname: "小林", school: "TUM", onboardingComplete: true,
        } });
        users.push(id);
        if (active) {
          const [userAId, userBId] = [owner, id].sort();
          await db.connection.create({ data: { userAId, userBId } });
        }
        return { id, username };
      };
      const writes: Write[] = [];
      page.on("request", r => {
        const url = new URL(r.url());
        if (!url.pathname.startsWith(path) || r.method() === "GET") return;
        expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
        const key = r.headers()["idempotency-key"];
        expect(key).toBeTruthy();
        writes.push({ key, method: r.method(), path: url.pathname + url.search,
          check: r.headers()["idempotency-replay-only"] === "true", data: r.postDataJSON() });
      });
      await page.clock.setFixedTime(at(19, 12));
      await provide({ db, owner, peer, writes });
    } finally {
      try { await db.user.deleteMany({ where: { id: { in: users } } }); }
      finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  timezoneId: "Europe/Berlin", locale: "zh-CN", viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });

test("UC07.4 renaming preserves a deleted contact's private display note", async ({ page, calendar }) => {
  const { db, owner } = calendar;
  const event = await db.calendarEntry.create({ data: { userId: owner, ...original,
    companions: { create: [{ displayName: "旧友", userId: null }] } } });
  await open(page);
  await title(page).fill("New lab");
  await save(page);
  expect(await db.calendarEntry.findUniqueOrThrow({ where: { id: event.id }, include: { companions: true } }))
    .toMatchObject({ title: "New lab", companions: [{ userId: null, displayName: "旧友" }] });
});

test("UC07.4 same-name contacts are distinguishable and the selected name stays private", async ({ page, calendar }) => {
  const { db, owner, peer } = calendar;
  const a = await peer(), b = await peer();
  await create(page);
  await dialog(page).locator("summary").filter({ hasText: "一起的人" }).click();
  await expect(dialog(page).getByRole("checkbox", { name: new RegExp("@" + a.username) })).toBeVisible();
  await dialog(page).getByRole("checkbox", { name: new RegExp("@" + b.username) }).check();
  await save(page);
  expect(await db.calendarEntry.findMany({ where: { userId: { in: [owner, a.id, b.id] } }, include: { companions: true } }))
    .toMatchObject([{ userId: owner, companions: [{ userId: b.id, displayName: "小林" }] }]);
  const peers = [a.id, b.id];
  expect(await db.notificationOutbox.count({ where: { recipientId: { in: peers } } })).toBe(0);
  expect(await db.invitation.count({ where: { receiverId: { in: peers } } })).toBe(0);
  expect(await db.timePollInvitation.count({ where: { userId: { in: peers } } })).toBe(0);
});

test("UC07.9 changing the rule needs an explicit series scope", async ({ page, calendar }) => {
  const { db, owner, writes } = calendar;
  const master = await db.calendarEntry.create({ data: { userId: owner, ...series() } });
  await open(page);
  await repeat(page).selectOption("BIWEEKLY");
  await button(page, "保存日程").click();
  await expect(dialog(page).getByRole("alert")).toContainText("这次及之后");
  expect(writes).toHaveLength(0);
  await scope(page).selectOption("all");
  await save(page);
  expect(await db.calendarEntry.findMany({ where: { userId: owner } }))
    .toMatchObject([{ id: master.id, repeatRule: "BIWEEKLY", repeatUntil: at(26, 19) }]);
});

test("UC07.9 moving one date beyond the end preserves the series and private contacts", async ({ page, calendar }) => {
  const { db, owner, peer } = calendar;
  const former = await peer(false);
  const master = await db.calendarEntry.create({ data: { userId: owner, ...series(),
    companions: { create: [{ displayName: "老同学", userId: former.id }] } } });
  await open(page);
  await dialog(page).locator("[name=start]").fill("2027-01-28T15:00");
  await dialog(page).locator("[name=end]").fill("2027-01-28T16:00");
  await save(page);
  const events = await db.calendarEntry.findMany({ where: { userId: owner },
    orderBy: { startAt: "asc" }, include: { companions: true } });
  const companions = [{ displayName: "老同学", userId: former.id }];
  expect(events).toMatchObject([
    { id: master.id, repeatRule: "WEEKLY", repeatUntil: at(26, 19), companions },
    { recurrenceMasterId: master.id, recurrenceOriginalStartAt: at(19), startAt: at(28, 14), endAt: at(28, 15), companions },
  ]);
});

test("UC07.9 stale delete cannot erase a newer edit", async ({ page, calendar }) => {
  const { db, owner, writes } = calendar;
  const event = await db.calendarEntry.create({ data: { userId: owner, ...original } });
  await open(page);
  await button(page, "删除").click();
  await db.calendarEntry.update({ where: { id: event.id }, data: { title: "Other device" } });
  const conflict = page.waitForResponse(r => r.request().method() === "DELETE");
  await button(page, "确认删除").click();
  expect((await conflict).status()).toBe(409);
  expect(writes[0].path).toMatch(/editRevision=[0-9a-f]{64}/);
  await expect(dialog(page).getByRole("alert")).toContainText("请重新打开日程");
  expect((await db.calendarEntry.findUniqueOrThrow({ where: { id: event.id } })).title).toBe("Other device");
});

for (const method of ["POST", "PATCH", "DELETE"] as const) {
  test("UC07.9 lost " + method + " receipt is checked without another write", async ({ page, calendar }) => {
    const { db, owner, writes } = calendar;
    const deleting = method === "DELETE";
    if (method === "POST") await create(page);
    else {
      await db.calendarEntry.create({ data: { userId: owner, ...series() } });
      await open(page);
      if (deleting) await button(page, "删除").click();
      else {
        await scope(page).selectOption("all");
        await title(page).fill("New lab");
      }
    }
    const label = deleting ? "确认删除" : "保存日程";
    const origin = new URL(page.url()).origin;
    await page.route(url => url.origin === origin && (url.pathname === path || url.pathname.startsWith(path + "/")), async route => {
      expect(route.request().method()).toBe(method);
      expect((await route.fetch()).status()).toBe(method === "POST" ? 201 : 200);
      await route.abort("failed");
    }, { times: 1 });
    const lost = page.waitForEvent("requestfailed", r => r.method() === method && new URL(r.url()).pathname.startsWith(path));
    await button(page, label).click();
    await lost;
    await expect(dialog(page).getByRole("alert")).toBeVisible();
    const read = async () => ({
      entries: await db.calendarEntry.findMany({ where: { userId: owner } }),
      cancelled: await db.calendarRecurrenceCancellation.findMany({ where: { userId: owner } }),
    });
    const before = await read();
    expect(before.entries).toMatchObject([{ title: method === "PATCH" ? "New lab" : original.title }]);
    expect(before.cancelled).toHaveLength(deleting ? 1 : 0);
    const checked = page.waitForResponse(r => r.request().method() === method && new URL(r.url()).pathname.startsWith(path));
    await dialog(page).getByRole("button", { name: new RegExp("^(" + label + "|核对.*结果)$") }).click();
    const response = await checked;
    await expect(dialog(page)).toHaveCount(0);
    expect(response.headers()["idempotency-replayed"]).toBe("true");
    expect(await read()).toEqual(before);
    expect(writes).toEqual([writes[0], { ...writes[0], check: true }]);
  });
}

test("UC07.4 removing one unavailable contact keeps the other note and selected active contact", async ({ page, calendar }) => {
  const { db, owner, peer, writes } = calendar;
  const former = await peer(false), active = await peer();
  const event = await db.calendarEntry.create({ data: { userId: owner, ...original, companions: { create: [
    { displayName: "旧友", userId: null }, { displayName: "老同学", userId: former.id },
    { displayName: "小林", userId: active.id },
  ] } } });
  await open(page);
  await dialog(page).locator("summary").filter({ hasText: "一起的人" }).click();
  await expect(dialog(page).getByText("旧友", { exact: false })).toBeVisible();
  await dialog(page).getByRole("checkbox", { name: /老同学/ }).click();
  await expect(dialog(page).getByRole("checkbox", { name: /老同学/ })).toHaveCount(0);
  await expect(dialog(page).getByRole("checkbox", { name: new RegExp("@" + active.username) })).toBeChecked();
  await save(page);
  expect(writes[0].data).toMatchObject({ withUserIds: [active.id] });
  const retained = await db.calendarEntryCompanion.findMany({
    where: { calendarEntryId: event.id }, select: { displayName: true, userId: true },
  });
  expect(retained).toHaveLength(2);
  expect(retained).toContainEqual({ displayName: "旧友", userId: null });
  expect(retained).toContainEqual({ displayName: "小林", userId: active.id });
});

test("UC07.9 only an explicit missing receipt permits a confirmed retry of the original draft", async ({ page, calendar }) => {
  const { db, owner, writes } = calendar;
  await create(page);
  await page.route("**" + path, route => route.abort("failed"), { times: 1 });
  await button(page, "保存日程").click();
  const verify = button(page, "核对保存结果"), confirm = button(page, "确认重新保存");
  await expect(verify).toBeVisible();
  await expect(title(page)).toBeDisabled();
  await page.route("**" + path, route => route.fulfill({
    status: 404, json: { success: false,
      error: { code: "NOT_FOUND", field: "Idempotency-Key", retryable: true } },
  }), { times: 1 });
  const inconclusive = page.waitForResponse(r => r.url().endsWith(path));
  await verify.click();
  expect((await inconclusive).status()).toBe(404);
  await expect(verify).toBeEnabled();
  await expect(confirm).toHaveCount(0);
  await verify.click();
  await expect(confirm).toBeVisible();
  expect(writes.map(r => r.check)).toEqual([false, true, true]);
  expect(await db.calendarEntry.count({ where: { userId: owner } })).toBe(0);
  await confirm.click();
  await expect(dialog(page)).toHaveCount(0);
  expect(writes).toEqual([writes[0], { ...writes[0], check: true }, { ...writes[0], check: true }, writes[0]]);
  expect(await db.calendarEntry.count({ where: { userId: owner } })).toBe(1);
});

test("UC07.9 closing then reloading after a lost response still recovers by session and exact content", async ({ page, calendar }) => {
  const { db, owner, writes, peer } = calendar;
  const a = await peer(), b = await peer();
  async function draft(order: string[]) {
    await create(page);
    await dialog(page).locator("summary").filter({ hasText: "一起的人" }).click();
    for (const username of order) await dialog(page).getByRole("checkbox", { name: new RegExp("@" + username) }).check();
  }
  await draft([a.username, b.username]);
  await page.route("**" + path, async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("failed");
  }, { times: 1 });
  await button(page, "保存日程").click();
  await expect(button(page, "核对保存结果")).toBeVisible();
  const stored = await page.evaluate(() => Object.entries(sessionStorage).filter(([key]) => key.startsWith("sideseat:event:")));
  expect(stored).toEqual([[expect.stringMatching(/^sideseat:event:v1:[0-9a-f]{64}$/), writes[0].key]]);
  await button(page, "取消").click();
  await draft([b.username, a.username]);
  await save(page);
  expect(writes).toEqual([writes[0], { ...writes[0], check: true }]);
  expect(await db.calendarEntry.count({ where: { userId: owner } })).toBe(1);
  await draft([a.username, b.username]);
  await save(page);
  expect(writes[2].key).not.toBe(writes[0].key);
  expect(writes[2].check).toBe(false);
  expect(await db.calendarEntry.count({ where: { userId: owner } })).toBe(2);
});

test("UC07.9 a future split from a moved date preserves private notes and cancellations during slow save", async ({ page, calendar }) => {
  const { db, owner, peer, writes } = calendar;
  const former = await peer(false);
  const master = await db.calendarEntry.create({ data: {
    ...series(), userId: owner, startAt: at(12), endAt: at(12, 11),
    companions: { create: [{ displayName: "旧友", userId: null }] },
  } });
  const special = await db.calendarEntry.create({ data: {
    userId: owner, ...original, startAt: at(19, 13), endAt: at(19, 14), location: "B",
    recurrenceMasterId: master.id, recurrenceOriginalStartAt: at(19),
    companions: { create: [{ userId: former.id, displayName: "另一人" }] },
  } });
  await db.calendarRecurrenceCancellation.create({ data: {
    userId: owner, recurrenceMasterId: master.id, originalStartAt: at(26),
  } });
  await open(page);
  await title(page).fill("New lab");
  await scope(page).selectOption("future");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + path + "/**", async route => {
    await wait;
    await route.continue();
  }, { times: 1 });
  const request = page.waitForRequest(r => r.method() === "PATCH" && new URL(r.url()).pathname.startsWith(path));
  await button(page, "保存日程").click();
  await request;
  try {
    await expect(title(page)).toBeDisabled();
    await expect(scope(page)).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeVisible();
  } finally { release(); }
  await expect(dialog(page)).toHaveCount(0);
  expect(writes).toHaveLength(1);
  const rows = await db.calendarEntry.findMany({ where: { userId: owner },
    orderBy: { startAt: "asc" }, include: { companions: true } });
  const notes = [{ displayName: "旧友", userId: null }];
  expect(rows).toMatchObject([
    { id: master.id, title: original.title, startAt: at(12), companions: notes },
    { title: "New lab", startAt: at(19), companions: notes, isRecurrenceMaster: true },
    { id: special.id, title: "New lab", startAt: at(19, 13), location: "B",
      recurrenceMasterId: rows[1].id, companions: [{ userId: former.id, displayName: "另一人" }] },
  ]);
  expect(await db.calendarRecurrenceCancellation.findMany({ where: { userId: owner } }))
    .toMatchObject([{ recurrenceMasterId: rows[1].id, originalStartAt: at(26) }]);
});

test("UC07.4 add controls become interactive only after the schedule is available", async ({ page, calendar }) => {
  const person = await calendar.peer();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/home/schedule?*", async route => {
    await wait;
    await route.continue();
  });
  const requested = page.waitForRequest(r => new URL(r.url()).pathname === "/api/v1/home/schedule");
  try {
    await page.goto("/web/calendar");
    await requested;
    await expect(page.getByRole("button", { name: "在所选日期添加日程", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "添加日程", exact: true })).toBeDisabled();
    await expect(page.getByText("今天没有安排。也许，可以约个人见面。")).toHaveCount(0);
  } finally { release(); }
  await addToSelectedDay(page);
  await dialog(page).locator("summary").filter({ hasText: "一起的人" }).click();
  await expect(dialog(page).getByRole("checkbox", { name: new RegExp("@" + person.username) })).toBeVisible();
  expect(calendar.writes).toHaveLength(0);
});
