import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { completeSmartInputDrafts } from "../lib/calendar/smart-input-policy";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const parsePath = "/api/v1/calendar/parse-natural";
const savePath = "/api/v1/calendar/events/batch";
const dialog = (page: Page) => page.getByRole("dialog");
const input = (page: Page) => dialog(page).locator("textarea[name=text]");
const rows = (page: Page) => dialog(page).locator(".sw-parsed-event");
const row = (page: Page, index: number) => rows(page).nth(index);
const title = (page: Page, index: number) => row(page, index).getByRole("textbox", { name: "日程名称" });
const remove = (page: Page, index: number) => row(page, index).getByRole("button", { name: "移除此项" });
const submit = (page: Page) => dialog(page).getByRole("button", { name: /确认保存|核对保存结果/ });
const text = "明天上午10点取充电线；明天晚上7点开会；后天下午3点办事";
async function parse(page: Page, description = text, count = 3) {
  await input(page).fill(description);
  await expect(dialog(page).locator("[name=allowDashScope]")).not.toBeChecked();
  const response = page.waitForResponse(r => new URL(r.url()).pathname === parsePath);
  await dialog(page).getByRole("button", { name: "整理为日程" }).click();
  const parsed = await response;
  expect(parsed.status()).toBe(200);
  expect(parsed.request().postDataJSON().allowDashScope).toBe(false);
  await expect(rows(page)).toHaveCount(count);
}
async function lose(page: Page, committed: boolean) {
  await page.route("**" + savePath, async route => {
    if (committed) expect((await route.fetch()).status()).toBe(201);
    await route.abort("failed");
  }, { times: 1 });
  const failed = page.waitForEvent("requestfailed", r => new URL(r.url()).pathname === savePath);
  await submit(page).click();
  await failed;
  await expect(dialog(page).getByRole("alert")).toBeVisible();
}

type Event = { title: string; startAt: Date; endAt: Date; location: string | null; note: string | null };
type Smart = {
  writes: { key: string; check: boolean; body: unknown }[];
  entries: (userId?: string) => Promise<Event[]>;
  receipts: () => Promise<number>;
  signup: () => Promise<string>;
};
const test = base.extend<{ smart: Smart }>({
  smart: async ({ baseURL, page, context }, provide) => {
    assertLocalTestDatabase();
    const dbUrl = new URL(process.env.DATABASE_URL!);
    const origin = new URL(baseURL!);
    expect(["127.0.0.1", "localhost"]).toContain(origin.hostname);
    expect(["postgres:", "postgresql:"]).toContain(dbUrl.protocol);
    expect(dbUrl.pathname).toMatch(/_test$/);
    expect([...dbUrl.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin.origin) return route.abort("blockedbyclient");
      if (url.pathname === parsePath && request.postDataJSON()?.allowDashScope !== false) {
        return route.abort("blockedbyclient");
      }
      return route.continue();
    });
    const db = new PrismaClient();
    const users: string[] = [];
    async function signup() {
      const username = "qa_smart_" + randomUUID().replaceAll("-", "").slice(0, 10);
      const result = await page.request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "日程测试", school: "TUM",
        studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const userId = (await result.json()).data.userId as string;
      expect(userId).toMatch(/^[a-z0-9_-]+$/i);
      users.push(userId);
      await db.user.update({ where: { id: userId, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      return userId;
    }
    try {
      const owner = await signup();
      const writes: Smart["writes"] = [];
      page.on("request", r => {
        if (r.method() === "POST" && new URL(r.url()).pathname === savePath) {
          expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
          const key = r.headers()["idempotency-key"];
          expect(key).toBeTruthy();
          writes.push({ key, check: r.headers()["idempotency-replay-only"] === "true", body: r.postDataJSON() });
        }
      });
      const entries = (userId = owner) => db.calendarEntry.findMany({
        where: { userId }, select: { title: true, startAt: true, endAt: true, location: true, note: true },
        orderBy: { title: "asc" },
      });
      const receipts = () => db.apiIdempotencyRecord.count({
        where: { scope: "native-calendar-event-batch-create", owner: { userId: owner } },
      });
      await page.goto("/web/calendar");
      await page.getByRole("button", { name: "智能输入", exact: true }).click();
      await provide({ writes, entries, receipts, signup });
    } finally {
      try { await db.user.deleteMany({ where: { id: { in: users } } }); }
      finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", timezoneId: "America/Los_Angeles", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

test("UC07.5 a lost batch receipt cannot duplicate the corrected preview", async ({ page, smart }) => {
  await parse(page);
  await title(page, 1).fill("Briefing");
  await title(page, 2).fill("Workshop");
  await remove(page, 0).click();
  await expect(rows(page)).toHaveCount(2);
  await lose(page, true);
  const original = await smart.entries();
  expect(original.map(item => item.title)).toEqual(["Briefing", "Workshop"]);
  const checked = page.waitForResponse(r => new URL(r.url()).pathname === savePath);
  await submit(page).click();
  const response = await checked;
  await expect(dialog(page)).toHaveCount(0);
  expect(await smart.entries()).toEqual(original);
  expect(response.headers()["idempotency-replayed"]).toBe("true");
  expect(smart.writes).toEqual([smart.writes[0], { ...smart.writes[0], check: true }]);
  expect(await smart.receipts()).toBe(1);
});

test("UC07.5 a slow save locks the preview and source without losing corrections", async ({ page, smart }) => {
  await parse(page);
  await title(page, 1).fill("Late confirmation");
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + savePath, async route => {
    await wait;
    await route.continue();
  }, { times: 1 });
  const started = page.waitForRequest(r => new URL(r.url()).pathname === savePath);
  await submit(page).click();
  await started;
  try {
    await expect(input(page)).toBeDisabled();
    await expect(title(page, 1)).toBeDisabled();
    await expect(remove(page, 0)).toBeDisabled();
    await expect(row(page, 0).locator("input[name$=start]")).toBeDisabled();
  } finally { release(); }
  await expect(dialog(page)).toHaveCount(0);
  expect((await smart.entries()).map(item => item.title)).toContain("Late confirmation");
  expect(smart.writes).toHaveLength(1);
});

test("UC07.5 dates use Berlin time and invalid second rows are identified before saving", async ({ page, smart }) => {
  await parse(page);
  const start = row(page, 1).locator("input[name$=start]");
  const end = row(page, 1).locator("input[name$=end]");
  await start.fill("2027-01-19T13:30");
  await end.fill("2027-01-19T12:15");
  await submit(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("第 2 项");
  expect(smart.writes).toHaveLength(0);
  await end.fill("2027-01-19T14:15");
  await title(page, 1).fill("Berlin workshop");
  await row(page, 1).getByRole("textbox", { name: "地点" }).fill("Lab 12");
  await row(page, 1).getByRole("textbox", { name: "备注" }).fill("Bring notebook");
  await remove(page, 2).click();
  await remove(page, 0).click();
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await smart.entries()).toEqual([{ title: "Berlin workshop", location: "Lab 12", note: "Bring notebook",
    startAt: new Date("2027-01-19T12:30:00Z"), endAt: new Date("2027-01-19T13:15:00Z") }]);
});

test("UC07.5 a missing receipt needs explicit confirmation and a late first write still wins once", async ({ page, smart }) => {
  await parse(page, "明天下午三点开会", 1);
  await title(page, 0).fill("Single workshop");
  await lose(page, false);
  const resend = dialog(page).getByRole("button", { name: "已核对，重新保存" });
  await page.route("**" + savePath, route => route.fulfill({ status: 404,
    json: { error: { code: "NOT_FOUND", field: "Idempotency-Key", retryable: true } },
  }), { times: 1 });
  const uncertain = page.waitForResponse(r => new URL(r.url()).pathname === savePath);
  await submit(page).click();
  expect((await uncertain).status()).toBe(404);
  await expect(submit(page)).toBeEnabled();
  await expect(resend).toHaveCount(0);
  await submit(page).click();
  await expect(resend).toBeVisible();
  expect(await smart.entries()).toEqual([]);
  expect(smart.writes.map(w => w.check)).toEqual([false, true, true]);
  const original = smart.writes[0];
  const late = await page.request.post(savePath, { data: original.body as object, headers: { "Idempotency-Key": original.key } });
  expect(late.status()).toBe(201);
  await resend.click();
  await expect(dialog(page)).toHaveCount(0);
  expect(smart.writes[3]).toEqual(original);
  expect((await smart.entries()).map(item => item.title)).toEqual(["Single workshop"]);
  expect(await smart.receipts()).toBe(1);
});

test("UC07.5 inconsistent batch counts are uncertain even on a successful HTTP response", async ({ page, smart }) => {
  await parse(page);
  await page.route("**" + savePath, async route => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    const payload = await saved.json();
    expect(payload.data).toEqual({ count: 3, events: 3 });
    await route.fulfill({ response: saved, json: { ...payload, data: { count: 2, events: 3 } } });
  }, { times: 1 });
  await submit(page).click();
  await expect(dialog(page).getByRole("alert")).toBeVisible();
  await expect(submit(page)).toHaveText(/核对保存结果/);
  const original = await smart.entries();
  expect(original).toHaveLength(3);
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(smart.writes[1]).toEqual({ ...smart.writes[0], check: true });
  expect(await smart.entries()).toEqual(original);
  expect(await smart.receipts()).toBe(1);
});

test("UC07.5 Berlin gaps are blocked and the selected repeated minute survives a rename", async ({ page, smart }) => {
  await parse(page, "明天上午十点复习", 1);
  const start = row(page, 0).locator("input[name$=start]");
  const end = row(page, 0).locator("input[name$=end]");
  await start.fill("2027-03-28T02:30");
  await end.fill("2027-03-28T03:30");
  await submit(page).click();
  await expect(dialog(page).locator("[data-clock-gap]")).toBeFocused();
  expect(smart.writes).toHaveLength(0);
  await start.fill("2027-10-31T02:30");
  await end.fill("2027-10-31T03:30");
  const offset = row(page, 0).locator("select[name$=startInstant]");
  await expect(offset).toHaveValue("");
  await offset.selectOption("2027-10-31T01:30:00.000Z");
  await title(page, 0).fill("Berlin clocks");
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await smart.entries()).toMatchObject([{ title: "Berlin clocks",
    startAt: new Date("2027-10-31T01:30:00Z"), endAt: new Date("2027-10-31T02:30:00Z") }]);
});

async function fixedPreview(page: Page) {
  await parse(page, "2027-01-19 上午10点开会", 1);
  await title(page, 0).fill("Private workshop");
  await row(page, 0).locator("input[name$=start]").fill("2027-01-19T10:00");
  await row(page, 0).locator("input[name$=end]").fill("2027-01-19T11:00");
  await row(page, 0).getByRole("textbox", { name: "备注" }).fill("Private workbook");
}

test("UC07.5 a reloaded tab recovers the key for an identical batch without retaining private text", async ({ page, smart }) => {
  await fixedPreview(page);
  await lose(page, true);
  expect(await page.evaluate(() => [localStorage, sessionStorage].some(storage =>
    Object.entries(storage).some(([key, value]) => /Private workshop|Private workbook|上午10点开会/.test(key + value)),
  ))).toBe(false);
  await page.reload();
  await page.getByRole("button", { name: "智能输入", exact: true }).click();
  await fixedPreview(page);
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(smart.writes[1]).toEqual({ ...smart.writes[0], check: true });
  expect(await smart.receipts()).toBe(1);
  expect(await smart.entries()).toHaveLength(1);
});

test("UC07.5 a changed login cannot receive an old schedule or reuse another person's recovery key", async ({ page, smart }) => {
  await fixedPreview(page);
  await lose(page, true);
  const other = await smart.signup();
  const rejected = page.waitForResponse(r => new URL(r.url()).pathname === savePath);
  await submit(page).click();
  expect((await rejected).status()).toBe(401);
  await expect(page.getByTestId("workspace-closed")).toBeVisible();
  expect(await smart.entries(other)).toEqual([]);
  await page.goto("/web/calendar");
  await page.getByRole("button", { name: "智能输入", exact: true }).click();
  await fixedPreview(page);
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(smart.writes.map(w => w.check)).toEqual([false, true, false]);
  expect(smart.writes[2].key).not.toBe(smart.writes[0].key);
  expect(await smart.entries(other)).toHaveLength(1);
  expect(await smart.entries()).toHaveLength(1);
});

test("UC07.5 a rejected first save leaves a recurring preview editable and the next submission starts fresh", async ({ page, smart }) => {
  await fixedPreview(page);
  await row(page, 0).getByRole("combobox", { name: "重复", exact: true }).selectOption("WEEKLY");
  const until = row(page, 0).locator('input[type="date"]');
  await until.fill("2027-01-18");
  await submit(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("重复截止日期不能早于首次日程");
  expect(smart.writes).toHaveLength(0);
  await until.fill("2027-02-02");
  await page.route("**" + savePath, route => route.fulfill({
    status: 429, json: { error: { code: "RATE_LIMITED", message: "Too many calendar updates." } },
  }), { times: 1 });
  await submit(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("保存过于频繁");
  await expect(title(page, 0)).toBeEnabled();
  await expect(until).toHaveValue("2027-02-02");
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(smart.writes.map(w => w.check)).toEqual([false, false]);
  expect(smart.writes[1].key).not.toBe(smart.writes[0].key);
  expect(smart.writes[1].body).toMatchObject({ events: [{ repeat: "WEEKLY", repeatUntil: "2027-02-02T22:59:59.000Z" }] });
  expect(await smart.entries()).toHaveLength(1);
  expect(await smart.receipts()).toBe(1);
});

test("UC07.5 a reopened dialog recovers the original batch when tab storage is unavailable", async ({ page, smart }) => {
  await page.evaluate(() => {
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() { throw new DOMException("Tab storage unavailable", "SecurityError"); },
    });
  });
  await fixedPreview(page);
  await lose(page, true);
  const original = await smart.entries();
  expect(original).toHaveLength(1);
  await dialog(page).getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "智能输入", exact: true }).click();
  await fixedPreview(page);
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(smart.writes).toEqual([smart.writes[0], { ...smart.writes[0], check: true }]);
  expect(await smart.entries()).toEqual(original);
  expect(await smart.receipts()).toBe(1);
});

test("UC07.5 relative previews in one minute share exact timestamps and the same receipt", async ({ page, smart }) => {
  // Inject only the reference clock into the local parser. The browser,
  // save, receipt lookup and calendar entries still use their real paths.
  const times = ["2026-10-03T12:12:03.123Z", "2026-10-03T12:12:58.987Z"];
  const description = "一个半小时后学习45分钟";
  let calls = 0;
  await page.route("**" + parsePath, async route => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ text: description, allowDashScope: false });
    const data = completeSmartInputDrafts({
      text: body.text, referenceTime: new Date(times[calls++]), categories: [],
    });
    await route.fulfill({ status: 200, json: { data } });
  });
  await parse(page, description, 1);
  const firstPreview = await row(page, 0).locator("input[name$=start]").inputValue();
  await lose(page, true);
  const original = await smart.entries();
  expect(original).toHaveLength(1);
  expect(original[0].startAt.toISOString()).toMatch(/:00\.000Z$/);
  expect(original[0].endAt.toISOString()).toMatch(/:00\.000Z$/);
  expect(+original[0].endAt - +original[0].startAt).toBe(45 * 60_000);
  await dialog(page).getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: "智能输入", exact: true }).click();
  await parse(page, description, 1);
  await expect(row(page, 0).locator("input[name$=start]")).toHaveValue(firstPreview);
  await submit(page).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(calls).toBe(2);
  expect(smart.writes).toEqual([smart.writes[0], { ...smart.writes[0], check: true }]);
  expect(await smart.entries()).toEqual(original);
  expect(await smart.receipts()).toBe(1);
});
