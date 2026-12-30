import { randomUUID } from "node:crypto";
import { expect, test as base, type Page, type Route } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const subscriptions = "/api/v1/home/schedule/ics-subscriptions";
const categories = "/api/v1/calendar/categories";
const source = (name: string) => "https://calendar.example.invalid/qa/" + name + ".ics";
type Feed = { id: string; icsSubscriptionUrl: string };
const entry = (feed: Feed, title: string, month = 1) => {
  const start = Date.UTC(2027, month - 1, 19, 13);
  return {
    id: "icsfeed:" + feed.id + ":" + start + ":0", title, categoryId: feed.id, categoryName: "Campus",
    categoryColor: "#223366", startISO: new Date(start).toISOString(),
    endISO: new Date(start + 3600000).toISOString(), location: "Hall", note: "Bring books",
    repeatRule: "NONE", eventParticipants: [], withLabel: null, repeatUntilISO: null,
  };
};
const show = (route: Route, sources: Feed[], events: ReturnType<typeof entry>[], failed: string[] = [], changed = false) =>
  route.fulfill({ json: { success: true,
    data: { sources, studyEntries: events, failedCategoryIds: failed, sourceChangeDetected: changed } } });
const open = (page: Page) => page.goto("/web/calendar");
const item = (page: Page, title: string) => page.locator(".sw-day-agenda").filter({ hasText: title });
const refresh = (page: Page) => page.getByRole("button", { name: "刷新订阅", exact: true });
const retry = (page: Page) => page.getByRole("button", { name: "重试订阅", exact: true });
const modal = (page: Page) => page.getByRole("dialog");
const close = (page: Page) => modal(page).getByRole("button", { name: "关闭", exact: true });
const today = new Date("2027-01-19T10:00:00Z");
type Calendar = {
  db: PrismaClient;
  owner: string;
  add: (name: string) => Promise<Feed>;
  read: (route: Route) => Promise<void>;
  calls: URL[];
  writes: { key: string; check: boolean; data: unknown }[];
};
const test = base.extend<{ calendar: Calendar }>({
  calendar: async ({ baseURL, page, context }, runCase) => {
    assertLocalTestDatabase();
    const dbUrl = new URL(process.env.DATABASE_URL!);
    const origin = new URL(baseURL!).origin;
    expect(["127.0.0.1", "localhost"]).toContain(new URL(origin).hostname);
    expect(["postgres:", "postgresql:"]).toContain(dbUrl.protocol);
    expect(dbUrl.pathname).toMatch(/_test$/);
    expect([...dbUrl.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    const db = new PrismaClient();
    const username = "qa_feed_" + randomUUID().replaceAll("-", "").slice(0, 10);
    const users: string[] = [];
    try {
      const signup = await page.request.post("/api/auth/signup", { data: {
        username, displayName: "日历订阅", password: "QA-" + randomUUID() + "!",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      }, maxRedirects: 0 });
      expect(signup.status()).toBe(201);
      const owner: string = (await signup.json()).data.userId;
      users.push(owner);
      await db.user.update({ where: { id: owner, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      const calendar: Calendar = {
        db, owner, calls: [], writes: [],
        add: async name => {
          const icsSubscriptionUrl = source(name);
          const { id } = await db.userCalendarCategory.create({ data: {
            userId: owner, name, icsSubscriptionUrl, color: "#223366",
          } });
          return { id, icsSubscriptionUrl };
        },
        read: route => show(route, [], []),
      };
      // Only the local workspace, session and category rows are real. No feed
      // request, including an unexpected retry, can ever reach a provider.
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort("blockedbyclient");
        if (url.pathname === subscriptions) {
          calendar.calls.push(url);
          return calendar.read(route);
        }
        return route.continue();
      });
      page.on("request", r => {
        if (r.method() === "POST" && new URL(r.url()).pathname === categories) {
          expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
          expect(r.headers()["idempotency-key"]).toBeTruthy();
          calendar.writes.push({ key: r.headers()["idempotency-key"],
            check: r.headers()["idempotency-replay-only"] === "true", data: r.postDataJSON() });
        }
      });
      await page.clock.setFixedTime(today);
      await runCase(calendar);
    } finally {
      try { await db.user.deleteMany({ where: { id: { in: users }, username } }); }
      finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  timezoneId: "Europe/Berlin", locale: "zh-CN", viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });

test("UC07.2 an external entry appears in the calendar as read-only and follows filters", async ({ page, calendar }) => {
  const a = await calendar.add("Campus");
  calendar.read = route => show(route, [a], [entry(a, "Biology")]);
  await open(page);
  await expect(item(page, "Biology")).toBeVisible();
  expect(calendar.calls[0].searchParams.get("windowStart")).toBe("2026-12-27T23:00:00.000Z");
  await item(page, "Biology").click();
  await expect(modal(page)).toContainText("只读");
  await expect(modal(page)).toContainText("2027-01-19 14:00");
  await expect(modal(page)).toContainText("Bring books");
  await expect(modal(page).getByRole("button", { name: /保存日程|删除/ })).toHaveCount(0);
  await close(page).click();
  const checkbox = page.getByRole("checkbox", { name: "Campus" });
  await checkbox.uncheck();
  await expect(item(page, "Biology")).toHaveCount(0);
  await checkbox.check();
  await page.getByRole("textbox", { name: "搜索日程" }).fill("Hall");
  await expect(item(page, "Biology")).toBeVisible();
  for (const [view, selector] of [["周", ".sw-week-event"], ["日程", ".sw-agenda-row"]]) {
    await page.getByRole("button", { name: view, exact: true }).click();
    await page.locator(selector).filter({ hasText: "Biology" }).click();
    await expect(modal(page)).toContainText("只读");
    await expect(modal(page).getByRole("button", { name: /保存日程|删除/ })).toHaveCount(0);
    await close(page).click();
  }
  expect(await calendar.db.calendarEntry.count({ where: { userId: calendar.owner } })).toBe(0);
  await expect(page.locator("body")).not.toContainText(a.icsSubscriptionUrl);
});

test("UC07.2 partial failure retains only the failed source and successful empty feeds really clear", async ({ page, calendar }) => {
  const a = await calendar.add("Campus"), b = await calendar.add("City");
  calendar.read = route => show(route, [a, b], [entry(a, "Biology"), entry(b, "Workshop")]);
  await open(page);
  await expect(item(page, "Biology")).toBeVisible();
  await expect(item(page, "Workshop")).toBeVisible();
  calendar.read = route => show(route, [a, b], [], [a.id]);
  await refresh(page).click();
  await expect(retry(page)).toBeVisible();
  await expect(item(page, "Biology")).toBeVisible();
  await expect(item(page, "Workshop")).toHaveCount(0);
  calendar.read = route => show(route, [a, b], [entry(a, "Chemistry")]);
  await retry(page).click();
  await expect(item(page, "Chemistry")).toBeVisible();
  await expect(item(page, "Biology")).toHaveCount(0);
  await expect(retry(page)).toHaveCount(0);
});

test("UC07.2 a slow subscription never blocks personal events or overwrites a newer month", async ({ page, calendar }) => {
  const a = await calendar.add("Campus");
  await calendar.db.calendarEntry.create({ data: { userId: calendar.owner, title: "Doctor",
    startAt: today, endAt: new Date(today.getTime() + 1800000) } });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  calendar.read = async route => {
    if (new URL(route.request().url()).searchParams.get("windowStart")!.startsWith("2026-12")) {
      await wait;
      await show(route, [a], [entry(a, "January")]);
    } else await show(route, [a], [entry(a, "February", 2)]);
  };
  try {
    await open(page);
    await expect(item(page, "Doctor")).toBeVisible();
    await expect(page.getByText("正在加载订阅日程…").first()).toBeVisible();
    await item(page, "Doctor").click();
    await expect(modal(page).locator("input[name=title]")).toHaveValue("Doctor");
    await close(page).click();
    await page.getByRole("button", { name: "下一段日期" }).click();
    await expect(item(page, "February")).toBeVisible();
  } finally { release(); }
  await expect(item(page, "January")).toHaveCount(0);
  await expect(item(page, "February")).toBeVisible();
});

test("UC07.2 a changed or removed subscription cannot reuse an old result, even in an open dialog", async ({ page, calendar }) => {
  const a = await calendar.add("Campus");
  calendar.read = route => show(route, [a], [entry(a, "Biology")]);
  await open(page);
  await item(page, "Biology").click();
  const replacement = { ...a, icsSubscriptionUrl: source("Replacement") };
  await calendar.db.userCalendarCategory.update({ where: { id: a.id }, data: {
    icsSubscriptionUrl: replacement.icsSubscriptionUrl,
  } });
  calendar.read = route => show(route, [], [entry(a, "Biology")], [a.id], true);
  await page.evaluate(() => window.dispatchEvent(new Event("sideseat:web-refresh")));
  await expect(modal(page)).toContainText("已失效");
  await expect(modal(page)).not.toContainText("Biology");
  await close(page).click();
  await expect(retry(page)).toBeVisible();
  await expect(item(page, "Biology")).toHaveCount(0);
  calendar.read = route => show(route, [replacement], [entry(replacement, "Chemistry")]);
  await retry(page).click();
  await expect(item(page, "Chemistry")).toBeVisible();
  calendar.read = route => show(route, [], [], [a.id], true);
  await refresh(page).click();
  await expect(retry(page)).toBeVisible();
  await expect(item(page, "Chemistry")).toHaveCount(0);
});

test("UC07.2 failed refresh retains the last matching feed until a successful empty retry", async ({ page, calendar }) => {
  const a = await calendar.add("Campus");
  calendar.read = route => show(route, [a], [entry(a, "Biology")]);
  await open(page);
  await expect(item(page, "Biology")).toBeVisible();
  calendar.read = route => route.abort("failed");
  await refresh(page).click();
  await expect(retry(page)).toBeVisible();
  await expect(item(page, "Biology")).toBeVisible();
  calendar.read = route => show(route, [a], []);
  await retry(page).click();
  await expect(refresh(page)).toBeVisible();
  await expect(item(page, "Biology")).toHaveCount(0);
});

const action = (page: Page, name: string) => modal(page).getByRole("button", { name, exact: true });
async function categoryDraft(page: Page, url = source("Campus")) {
  await page.getByRole("button", { name: "日历设置" }).click();
  await modal(page).locator("summary").filter({ hasText: "添加日历分类或订阅" }).click();
  await modal(page).locator("input[name=name]").fill("Campus");
  await modal(page).locator("input[name=url]").fill(url);
}

async function loseAddition(page: Page, commit: boolean) {
  const origin = new URL(page.url()).origin;
  await page.route(origin + categories, async route => {
    if (commit) expect((await route.fetch({ maxRedirects: 0 })).status()).toBe(201);
    await route.abort("failed");
  }, { times: 1 });
  await action(page, "添加日历").click();
  await expect(modal(page).getByRole("alert")).toBeVisible();
}

test("UC07.2 an unconfirmed addition survives reopening and a normalized webcal URL without duplicating", async ({ page, calendar }) => {
  const { db, owner, writes } = calendar;
  await open(page);
  await categoryDraft(page, source("Campus").replace("https:", "webcal:"));
  await loseAddition(page, true);
  const added = await db.userCalendarCategory.findFirstOrThrow({ where: { userId: owner, name: "Campus" } });
  expect(added.icsSubscriptionUrl).toBe(source("Campus"));
  const feed = { id: added.id, icsSubscriptionUrl: source("Campus") };
  calendar.read = route => show(route, [feed], [entry(feed, "Biology")]);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  expect(stored).not.toContain("calendar.example.invalid");
  await close(page).click();
  await open(page);
  await categoryDraft(page);
  await action(page, "添加日历").click();
  await expect(modal(page).getByRole("status")).toContainText("未重复添加");
  expect(writes).toEqual([writes[0], { ...writes[0], check: true }]);
  expect(await db.userCalendarCategory.count({ where: { userId: owner, name: "Campus" } })).toBe(1);
  await expect(modal(page).locator("input[name=url]")).toHaveValue("");
  await close(page).click();
  await expect(item(page, "Biology")).toBeVisible();
});

test("UC07.2 a missing receipt waits for explicit confirmation using the original key", async ({ page, calendar }) => {
  await open(page);
  await categoryDraft(page);
  await loseAddition(page, false);
  await action(page, "核对添加结果").click();
  const confirm = action(page, "已核对，确认再次添加");
  await expect(confirm).toBeVisible();
  expect(await calendar.db.userCalendarCategory.count({ where: { userId: calendar.owner, name: "Campus" } })).toBe(0);
  await confirm.click();
  await expect(modal(page).getByRole("status")).toContainText("日历已添加");
  const { writes } = calendar;
  expect(writes).toEqual([writes[0], { ...writes[0], check: true }, writes[0]]);
  expect(await calendar.db.userCalendarCategory.count({ where: { userId: calendar.owner, name: "Campus" } })).toBe(1);
});

for (const removed of [false, true]) {
  test("UC07.2 receipt lookup respects a later " + (removed ? "deletion" : "source replacement"), async ({ page, calendar }) => {
    const { db, owner, writes } = calendar;
    await open(page);
    await categoryDraft(page);
    await loseAddition(page, true);
    const original = await db.userCalendarCategory.findFirstOrThrow({ where: { userId: owner, name: "Campus" } });
    if (removed) await db.userCalendarCategory.delete({ where: { id: original.id } });
    else await db.userCalendarCategory.update({ where: { id: original.id },
      data: { name: "Replacement", icsSubscriptionUrl: source("Replacement") } });
    await action(page, "核对添加结果").click();
    await expect(modal(page).getByRole("status")).toContainText(removed ? "已被删除" : "已变更");
    await expect(action(page, "已核对，确认再次添加")).toHaveCount(0);
    expect(await db.userCalendarCategory.count({ where: { userId: owner, name: "Campus" } })).toBe(0);
    expect(writes).toEqual([writes[0], { ...writes[0], check: true }]);
    if (!removed) {
      expect((await db.userCalendarCategory.findUniqueOrThrow({ where: { id: original.id } })).icsSubscriptionUrl)
        .toBe(source("Replacement"));
    }
  });
}

test("UC07.2 concurrent add clicks do not create or overwrite another draft", async ({ page, calendar }) => {
  await open(page);
  await categoryDraft(page);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route(new URL(page.url()).origin + categories, async route => {
    await wait;
    await route.continue();
  }, { times: 1 });
  const start = page.waitForRequest(r => new URL(r.url()).pathname === categories && r.method() === "POST");
  try {
    await action(page, "添加日历").click();
    await start;
    await expect(modal(page).locator("input[name=url]")).toBeDisabled();
    await expect(modal(page).locator("input[name=name]")).toBeDisabled();
    await expect(action(page, "添加日历")).toBeDisabled();
  } finally { release(); }
  await expect(modal(page).getByRole("status")).toContainText("日历已添加");
  await expect(modal(page).locator("input[name=name]")).toHaveValue("");
  expect(calendar.writes).toHaveLength(1);
});

test("UC07.2 removing and restoring the same source cannot revive entries from before removal", async ({ page, calendar }) => {
  const a = await calendar.add("Campus");
  calendar.read = route => show(route, [a], [entry(a, "Biology")]);
  await open(page);
  await expect(item(page, "Biology")).toBeVisible();
  await calendar.db.userCalendarCategory.update({ where: { id: a.id }, data: { icsSubscriptionUrl: null } });
  await page.evaluate(() => window.dispatchEvent(new Event("sideseat:web-refresh")));
  await expect(item(page, "Biology")).toHaveCount(0);
  await expect(refresh(page)).toHaveCount(0);
  calendar.read = route => show(route, [a], [], [a.id]);
  await calendar.db.userCalendarCategory.update({ where: { id: a.id }, data: { icsSubscriptionUrl: a.icsSubscriptionUrl } });
  await page.evaluate(() => window.dispatchEvent(new Event("sideseat:web-refresh")));
  await expect(retry(page)).toBeVisible();
  await expect(item(page, "Biology")).toHaveCount(0);
  await expect(page.getByText("今天没有安排。也许，可以约个人见面。")).toHaveCount(0);
});

for (const sameTitle of [false, true]) {
  test("UC07.2 an open detail cannot switch to a reused feed index " +
    (sameTitle ? "when only notes differ" : "after an earlier entry disappears"), async ({ page, calendar }) => {
    const feed = await calendar.add("Campus");
    const a = entry(feed, "Biology");
    const b = { ...a, id: a.id.replace(/:0$/, ":1"), title: sameTitle ? a.title : "Chemistry", note: "Bring slides" };
    calendar.read = route => show(route, [feed], [a, b]);
    await open(page);
    await expect(page.locator(".sw-day-agenda")).toHaveCount(2);
    await item(page, a.title).first().click();
    await expect(modal(page)).toContainText(a.note);
    // Browser focus refreshes the same source. The second event now has
    // the same category, start and array index that identified the first.
    calendar.read = route => show(route, [feed], [{ ...b, id: a.id }]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator(".sw-day-agenda")).toHaveCount(1);
    await expect(modal(page)).toContainText("重新打开");
    await expect(modal(page)).not.toContainText(a.note);
    await expect(modal(page)).not.toContainText(b.note);
    await close(page).click();
    await item(page, b.title).click();
    await expect(modal(page)).toContainText(b.note);
    await expect(modal(page)).not.toContainText(a.note);
  });
}

test("UC07.2 a truncated source displays its latest 400 entries and never falls back to its older rows", async ({ page, calendar }) => {
  const campus = await calendar.add("Campus"), city = await calendar.add("City");
  const sources = [campus, city];
  calendar.read = route => show(route, sources, [entry(campus, "Old lecture"), entry(city, "Workshop")]);
  await open(page);
  await expect(item(page, "Old lecture")).toBeVisible();
  const studyEntries = Array.from({ length: 400 }, (_, index) => {
    const start = Date.UTC(2027, 0, 19, 13) - (399 - index) * 3600000;
    return {
      ...entry(campus, "Lecture " + (index + 1)), id: "icsfeed:" + campus.id + ":" + start + ":" + index,
      startISO: new Date(start).toISOString(), endISO: new Date(start + 1800000).toISOString(),
    };
  });
  calendar.read = route => route.fulfill({ json: { data: {
    sources, studyEntries, failedCategoryIds: [city.id], truncatedCategoryIds: [campus.id],
  } } });
  await refresh(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "400" })).toContainText("不完整");
  await expect(item(page, "Lecture 400")).toBeVisible();
  await expect(item(page, "Old lecture")).toHaveCount(0);
  await expect(item(page, "Workshop")).toBeVisible();
  calendar.read = route => show(route, sources, [entry(campus, "Fresh lecture")]);
  await retry(page).click();
  await expect(item(page, "Fresh lecture")).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "400" })).toHaveCount(0);
});
