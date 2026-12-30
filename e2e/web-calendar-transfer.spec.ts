import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const importPath = "/api/v1/calendar/import";
const exportPath = "/api/v1/calendar/export";
const settings = (page: Page) => page.getByRole("dialog");
const fileInput = (page: Page) => settings(page).locator('input[type="file"]');
const open = (page: Page) => page.getByRole("button", { name: "日历设置" }).click();
const year = new Date().getUTCFullYear() + 1;
function calendar(title: string, eventYear = year) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:event-1", "SUMMARY:" + title,
    "DTSTART:" + eventYear + "0115T120000Z", "DTEND:" + eventYear + "0115T130000Z",
    "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
}
function selectFile(page: Page, ics: string, name = "calendar.ics") {
  return fileInput(page).setInputFiles({ name, mimeType: "text/calendar", buffer: Buffer.from(ics) });
}
async function upload(page: Page, ics: string, name?: string) {
  const response = page.waitForResponse(r => new URL(r.url()).pathname === importPath);
  await selectFile(page, ics, name);
  const result = await response;
  expect(result.status()).toBe(201);
  await expect(settings(page).getByRole("status")).toContainText("已导入 1 项，跳过 0 项");
  return result;
}
async function loseReceipt(page: Page, ics: string) {
  await page.route("**" + importPath, async route => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    expect((await saved.json()).data).toEqual({ imported: 1, skipped: 0 });
    await route.abort("failed");
  }, { times: 1 });
  const failed = page.waitForEvent("requestfailed", r => new URL(r.url()).pathname === importPath);
  await selectFile(page, ics);
  await failed;
  await expect(settings(page).getByRole("alert")).toBeVisible();
}

type Transfer = {
  keys: string[];
  checks: boolean[];
  entries: (userId?: string) => Promise<string[]>;
  receipts: () => Promise<number>;
  clearReceipt: () => Promise<void>;
  signup: () => Promise<string>;
};
const test = base.extend<{ transfer: Transfer }>({
  transfer: async ({ baseURL, page, context }, provide) => {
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
    async function signup() {
      const username = "qa_ics_" + randomUUID().replaceAll("-", "").slice(0, 10);
      const result = await page.request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "日历测试", school: "TUM",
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
      const keys: string[] = [];
      const checks: boolean[] = [];
      page.on("request", r => {
        if (r.method() === "POST" && new URL(r.url()).pathname === importPath) {
          expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
          expect(r.headers()["idempotency-key"]).toBeTruthy();
          keys.push(r.headers()["idempotency-key"]);
          checks.push(r.headers()["idempotency-replay-only"] === "true");
        }
      });
      const entries = async (userId = owner) => (await db.calendarEntry.findMany({
        where: { userId, source: "ical" }, select: { title: true }, orderBy: { title: "asc" },
      })).map(entry => entry.title);
      const where = { scope: "native-calendar-import", owner: { userId: owner } };
      const receipts = () => db.apiIdempotencyRecord.count({ where });
      const clearReceipt = async () => {
        expect((await db.apiIdempotencyRecord.deleteMany({ where })).count).toBe(1);
      };
      await page.goto("/web/calendar");
      await open(page);
      await provide({ keys, entries, receipts, signup, checks, clearReceipt });
    } finally {
      try { await db.user.deleteMany({ where: { id: { in: users } } }); }
      finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

test("UC07.1 a lost import receipt and a renamed retry write the same file only once", async ({ page, transfer }) => {
  const ics = calendar("Robotics");
  await loseReceipt(page, ics);
  expect(await transfer.entries()).toEqual(["Robotics"]);
  await settings(page).getByRole("button", { name: "关闭" }).click();
  await open(page);
  const replay = await upload(page, ics, "renamed.ics");
  expect(await transfer.entries()).toEqual(["Robotics"]);
  expect(transfer.keys).toEqual([transfer.keys[0], transfer.keys[0]]);
  expect(transfer.checks).toEqual([false, true]);
  expect(replay.headers()["idempotency-replayed"]).toBe("true");
  expect(await transfer.receipts()).toBe(1);
});

test("UC07.7 the selected calendar year controls the downloaded file", async ({ page, transfer }) => {
  await upload(page, calendar("Robotics"));
  await upload(page, calendar("OutOfRange", year - 1));
  expect(await transfer.entries()).toEqual(["OutOfRange", "Robotics"]);
  const picker = settings(page).getByRole("combobox", { name: "导出年份" });
  await expect(picker).toHaveValue(String(await page.evaluate(() => new Date().getFullYear())));
  await picker.selectOption(String(year));
  const download = page.waitForEvent("download");
  const response = page.waitForResponse(r => new URL(r.url()).pathname === exportPath);
  await settings(page).getByRole("button", { name: "导出日历", exact: true }).click();
  expect(new URL((await response).url()).searchParams.get("year")).toBe(String(year));
  const file = await download;
  expect(file.suggestedFilename()).toBe("sideseat-schedule-" + year + ".ics");
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  expect(text).toContain("BEGIN:VCALENDAR");
  expect(text).toContain("SUMMARY:Robotics");
  expect(text).not.toContain("OutOfRange");
});

test("UC07.1 pending A survives another file B and a reload, while confirmed A starts a new intent", async ({ page, transfer }) => {
  const first = calendar("Robotics"), second = calendar("Painting");
  expect(Buffer.byteLength(first)).toBe(Buffer.byteLength(second));
  await loseReceipt(page, first);
  const leaked = await page.evaluate(() => [localStorage, sessionStorage].some(storage =>
    Object.entries(storage).some(([key, value]) => /Robotics|BEGIN:VCALENDAR|calendar\.ics/.test(key + value))));
  expect(leaked).toBe(false);
  await upload(page, second);
  await page.reload();
  await open(page);
  const replay = await upload(page, first);
  expect(replay.headers()["idempotency-replayed"]).toBe("true");
  expect(transfer.keys[1]).not.toBe(transfer.keys[0]);
  expect(transfer.keys[2]).toBe(transfer.keys[0]);
  expect(await transfer.entries()).toEqual(["Painting", "Robotics"]);
  expect(await transfer.receipts()).toBe(2);

  // Observe the next intentional import without writing an extra event.
  await page.route("**" + importPath, route => route.abort("failed"), { times: 1 });
  await selectFile(page, first);
  await expect(settings(page).getByRole("alert")).toBeVisible();
  expect(transfer.keys).toHaveLength(4);
  expect(transfer.keys[3]).not.toBe(transfer.keys[0]);
  expect(transfer.checks).toEqual([false, false, true, false]);
});

test("UC07.1 invalid bytes, empty and oversized files never upload and the same picker can recover", async ({ page, transfer }) => {
  const error = settings(page).getByRole("alert");
  await selectFile(page, "");
  await expect(error).toContainText("文件为空");
  await fileInput(page).setInputFiles({ name: "calendar.ics", mimeType: "text/calendar",
    buffer: Buffer.concat([Buffer.from(calendar("Broken")), Buffer.from([0xff])]) });
  await expect(error).toContainText("UTF-8");
  await selectFile(page, "x".repeat(512 * 1024 + 1));
  await expect(error).toContainText("512 KB");
  await selectFile(page, "this is not a calendar");
  await expect(error).toContainText("有效的 ICS 文件");
  expect(transfer.keys).toHaveLength(0);

  const cancelled = calendar("Cancelled").replace("END:VEVENT", "STATUS:CANCELLED\r\nEND:VEVENT");
  for (const name of ["calendar.ics", "renamed.ics"]) {
    const rejected = page.waitForResponse(r => new URL(r.url()).pathname === importPath);
    await selectFile(page, cancelled, name);
    expect((await rejected).status()).toBe(422);
    await expect(error).toContainText("没有可导入的日程");
  }
  expect(transfer.checks).toEqual([false, false]);
  expect(transfer.keys[1]).not.toBe(transfer.keys[0]);
  expect(await transfer.entries()).toEqual([]);
  await upload(page, calendar("Recovered"));
  await expect(error).toHaveCount(0);
  expect(await transfer.entries()).toEqual(["Recovered"]);
  expect(await transfer.receipts()).toBe(1);
});

test("UC07.1 a changed login cannot receive an old file or reuse its prior receipt", async ({ page, transfer }) => {
  const ics = calendar("Robotics");
  await loseReceipt(page, ics);
  const other = await transfer.signup();
  const rejected = page.waitForResponse(r => new URL(r.url()).pathname === importPath);
  await selectFile(page, ics);
  expect((await rejected).status()).toBe(401);
  await expect(page.getByTestId("workspace-closed")).toBeVisible();
  expect(await transfer.entries(other)).toEqual([]);
  expect(await transfer.entries()).toEqual(["Robotics"]);
  await page.goto("/web/calendar");
  await open(page);
  const accepted = await upload(page, ics);
  expect(accepted.headers()["idempotency-replayed"]).toBeUndefined();
  expect(transfer.keys[2]).not.toBe(transfer.keys[0]);
  expect(transfer.checks).toEqual([false, true, false]);
  expect(await transfer.entries(other)).toEqual(["Robotics"]);
  expect(await transfer.entries()).toEqual(["Robotics"]);
});

test("UC07.1 a purged receipt never silently imports an already committed file again", async ({ page, transfer }) => {
  const ics = calendar("Robotics");
  await loseReceipt(page, ics);
  await transfer.clearReceipt();
  await page.reload();
  await open(page);
  const response = page.waitForResponse(r => new URL(r.url()).pathname === importPath);
  await selectFile(page, ics);
  expect((await response).status()).toBe(404);
  await expect(settings(page).getByRole("alert")).toContainText("未找到上次导入的回执");
  expect(await transfer.entries()).toEqual(["Robotics"]);
  expect(await transfer.receipts()).toBe(0);
  expect(transfer.keys).toEqual([transfer.keys[0], transfer.keys[0]]);
  expect(transfer.checks).toEqual([false, true]);
});

test("UC07.1 only a missing receipt allows a confirmed retry, retaining the key if the first write arrives late", async ({ page, transfer }) => {
  const ics = calendar("Robotics");
  const errors = [
    { field: "calendar", retryable: false },
    { field: "Idempotency-Key", retryable: true },
    { field: "Idempotency-Key" },
  ];
  let step = 0;
  await page.route("**" + importPath, route => {
    step += 1;
    if (step === 1) return route.abort("failed");
    const error = errors[step - 2];
    if (!error) return route.continue();
    return route.fulfill({
      status: 404, json: { error: { code: "NOT_FOUND", message: "Calendar unavailable.", ...error } },
    });
  });
  await selectFile(page, ics);
  await expect(settings(page).getByRole("alert")).toContainText("未收到导入确认");
  const confirm = settings(page).getByRole("button", { name: "已核对日历，允许重新导入" });
  for (const error of errors) {
    const unknown = page.waitForResponse(r => new URL(r.url()).pathname === importPath);
    await selectFile(page, ics);
    const result = await unknown;
    expect(result.status()).toBe(404);
    expect((await result.json()).error).toEqual({ code: "NOT_FOUND", message: "Calendar unavailable.", ...error });
    await expect(settings(page).getByRole("alert")).toContainText("未收到导入确认");
    await expect(confirm).toHaveCount(0);
  }
  await selectFile(page, ics);
  await expect(settings(page).getByRole("alert")).toContainText("未找到上次导入的回执");
  expect(await transfer.entries()).toEqual([]);
  await confirm.click();
  expect(transfer.keys).toHaveLength(5);
  const late = await page.request.post(importPath, {
    headers: { "Idempotency-Key": transfer.keys[0] }, data: { ics },
  });
  expect(late.status()).toBe(201);
  const retried = await upload(page, ics);
  expect(retried.headers()["idempotency-replayed"]).toBe("true");
  expect(transfer.keys).toEqual(Array(6).fill(transfer.keys[0]));
  expect(transfer.checks).toEqual([false, true, true, true, true, false]);
  expect(await transfer.entries()).toEqual(["Robotics"]);
  expect(await transfer.receipts()).toBe(1);
});

test("UC07.7 failed exports do not download and the selected year remains available to retry", async ({ page, transfer }) => {
  const picker = settings(page).getByRole("combobox", { name: "导出年份" });
  const button = settings(page).getByRole("button", { name: "导出日历", exact: true });
  const files: string[] = [];
  page.on("download", download => files.push(download.suggestedFilename()));
  await picker.selectOption("2000");
  await page.route("**" + exportPath + "?year=2000", route => route.abort("failed"), { times: 1 });
  await button.click();
  await expect(settings(page).getByRole("alert")).toContainText("2000 年日历导出失败");
  await expect(picker).toHaveValue("2000");
  await expect(settings(page).getByRole("status")).toHaveCount(0);
  expect(files).toEqual([]);
  const retry = page.waitForEvent("download");
  await button.click();
  expect((await retry).suggestedFilename()).toBe("sideseat-schedule-2000.ics");
  await expect(settings(page).getByRole("alert")).toHaveCount(0);
  await picker.selectOption("2100");
  await expect(settings(page).getByRole("status")).toHaveCount(0);
  const last = page.waitForEvent("download");
  await button.click();
  expect((await last).suggestedFilename()).toBe("sideseat-schedule-2100.ics");
  expect(files).toEqual(["sideseat-schedule-2000.ics", "sideseat-schedule-2100.ics"]);
  expect(transfer.keys).toHaveLength(0);
});

test("UC07.1 confirming file A never imports a different file B with the same name and size", async ({ page, transfer }) => {
  const first = calendar("Robotics"), wrong = calendar("Painting");
  expect(Buffer.byteLength(first)).toBe(Buffer.byteLength(wrong));
  await page.route("**" + importPath, route => route.abort("failed"), { times: 1 });
  await selectFile(page, first);
  const dialog = settings(page);
  await expect(dialog.getByRole("alert")).toContainText("未收到导入确认");
  await selectFile(page, first);
  await expect(dialog.getByRole("alert")).toContainText("未找到上次导入的回执");
  await dialog.getByRole("button", { name: "已核对日历，允许重新导入" }).click();
  await selectFile(page, wrong);
  await expect(dialog.getByRole("alert").or(dialog.getByRole("status"))).toContainText(/文件不一致|已导入/);
  expect(await transfer.entries()).toEqual([]);
  expect(transfer.checks).toEqual([false, true]);
  await expect(dialog.getByRole("alert")).toContainText("文件不一致");
  await selectFile(page, "");
  await expect(dialog.getByRole("alert")).toContainText("文件为空");
  await expect(dialog.getByRole("button", { name: "取消重新导入" })).toBeVisible();
  await upload(page, first, "renamed.ics");
  expect(transfer.keys).toEqual(Array(3).fill(transfer.keys[0]));
  expect(transfer.checks).toEqual([false, true, false]);
  expect(await transfer.entries()).toEqual(["Robotics"]);
  expect(await transfer.receipts()).toBe(1);
});

async function limitOneRequest(page: Page, ics: string) {
  await page.route("**" + importPath, route => route.fulfill({
    status: 429, json: { error: { code: "RATE_LIMITED", message: "Too many calendar imports." } },
  }), { times: 1 });
  await selectFile(page, ics);
  await expect(settings(page).getByRole("alert")).toContainText("导入过于频繁");
}

test("UC07.1 rate limiting clears only an explicitly rejected first attempt", async ({ page, transfer }) => {
  const fresh = calendar("Robotics"), uncertain = calendar("Painting");
  // Keep the interception installed across the lost response. WebKit can
  // otherwise send the following read before a new one-shot handler applies.
  let step = 0;
  await page.route("**" + importPath, async route => {
    step += 1;
    if (step === 1 || step === 4) {
      return route.fulfill({
        status: 429, json: { error: { code: "RATE_LIMITED", message: "Too many calendar imports." } },
      });
    }
    if (step === 3) {
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      expect((await saved.json()).data).toEqual({ imported: 1, skipped: 0 });
      return route.abort("failed");
    }
    return route.continue();
  });
  const alert = settings(page).getByRole("alert");
  await selectFile(page, fresh);
  await expect(alert).toContainText("导入过于频繁");
  await upload(page, fresh);
  expect(transfer.keys[1]).not.toBe(transfer.keys[0]);
  await selectFile(page, uncertain);
  await expect(alert).toContainText("未收到导入确认");
  await selectFile(page, uncertain);
  await expect(alert).toContainText("导入过于频繁");
  const replay = await upload(page, uncertain);
  expect(step).toBe(5);
  expect(replay.headers()["idempotency-replayed"]).toBe("true");
  expect(transfer.keys.slice(2)).toEqual(Array(3).fill(transfer.keys[2]));
  expect(transfer.checks).toEqual([false, false, false, true, true]);
  expect(await transfer.entries()).toEqual(["Painting", "Robotics"]);
  expect(await transfer.receipts()).toBe(2);
});

test("UC07.1 a rate-limited confirmed retry keeps the original key even when reopening the file picker", async ({ page, transfer }) => {
  const first = calendar("Robotics");
  const dialog = settings(page);
  const confirm = dialog.getByRole("button", { name: "已核对日历，允许重新导入" });
  await page.route("**" + importPath, route => route.abort("failed"), { times: 1 });
  await selectFile(page, first);
  await expect(dialog.getByRole("alert")).toContainText("未收到导入确认");
  await selectFile(page, first);
  await confirm.click();
  await limitOneRequest(page, first);
  await selectFile(page, first);
  await confirm.click();
  await dialog.getByRole("button", { name: "取消重新导入" }).click();
  await upload(page, calendar("Painting"));
  await selectFile(page, first);
  await confirm.click();
  await upload(page, first);
  const original = transfer.keys[0];
  expect(transfer.keys[4]).not.toBe(original);
  expect(transfer.keys).toEqual([original, original, original, original, transfer.keys[4], original, original]);
  expect(transfer.checks).toEqual([false, true, false, true, false, true, false]);
  expect(await transfer.entries()).toEqual(["Painting", "Robotics"]);
  expect(await transfer.receipts()).toBe(2);
});

test("UC07.1 an impossible 201-event receipt requires a read-only check on the original key", async ({ page, transfer }) => {
  const ics = calendar("Robotics");
  await page.route("**" + importPath, async route => {
    const saved = await route.fetch();
    expect(saved.status()).toBe(201);
    const payload = await saved.json();
    expect(payload.data).toEqual({ imported: 1, skipped: 0 });
    await route.fulfill({ response: saved, json: { ...payload, data: { imported: 201, skipped: 0 } } });
  }, { times: 1 });
  await selectFile(page, ics);
  await expect(settings(page).getByRole("alert")).toContainText("未收到导入确认");
  await expect(settings(page).getByRole("status")).toHaveCount(0);
  expect(await transfer.entries()).toEqual(["Robotics"]);
  const checked = await upload(page, ics);
  expect(checked.headers()["idempotency-replayed"]).toBe("true");
  expect(transfer.keys).toEqual([transfer.keys[0], transfer.keys[0]]);
  expect(transfer.checks).toEqual([false, true]);
  expect(await transfer.entries()).toEqual(["Robotics"]);
  expect(await transfer.receipts()).toBe(1);
});
