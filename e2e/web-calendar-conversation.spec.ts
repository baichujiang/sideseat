import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { checkDirectReadReconnect } from "./helpers/direct-read-reconnect";
import { assertLocalTestDatabase } from "./helpers/local-test-database";
import { calendarOccurrenceAtIndex } from "../lib/calendar/calendar-recurrence";

assertLocalTestDatabase();
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium", locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 390, height: 844 } });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const ids: string[] = [];
const db = new PrismaClient();
test.beforeEach(async ({ baseURL, browser }) => {
  test.setTimeout(180_000);
  expect(browser.browserType().name()).toBe(process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium");
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(new URL(baseURL!).hostname);
});
test.afterEach(async () => {
  await db.user.deleteMany({ where: { id: { in: ids.splice(0) } } });
});
test.afterAll(async () => db.$disconnect());

async function register(page: Page) {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const username = "qa_calendar_" + suffix;
  const response = await page.request.post("/api/auth/signup", { data: {
    username, displayName: "同学" + suffix.slice(0, 6), password: "QA-" + randomUUID() + "!",
    school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
  } });
  expect(response.status()).toBe(201);
  const id = (await response.json()).data.userId as string;
  ids.push(id);
  await db.user.update({ where: { id, username }, data: {
    verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
  } });
  return id;
}

test("calendar shows skipped items and refuses stale text previews", async ({ page }) => {
  const userId = await register(page);
  await page.goto("/web/calendar");
  await button(page, "日历设置").click();
  const dialog = page.getByRole("dialog");
  const year = new Date().getFullYear() + 1;
  const events = Array.from({ length: 201 }, (_, i) =>
    ["BEGIN:VEVENT", "UID:event-" + i, "SUMMARY:Schedule " + i,
      "DTSTART:" + year + "0115T120000Z", "DTEND:" + year + "0115T130000Z", "END:VEVENT"].join("\r\n"));
  const file = dialog.locator('input[type="file"]');
  async function upload(lines: string[], imported: number) {
    const response = page.waitForResponse(r => r.url().endsWith("/api/v1/calendar/import"), { timeout: 90_000 });
    await file.setInputFiles({ name: "test.ics", mimeType: "text/calendar",
      buffer: Buffer.from(["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n")) });
    expect((await response).status()).toBe(201);
    await expect(dialog.getByRole("status")).toContainText("已导入 " + imported + " 项，跳过 1 项");
  }
  await upload([events[0], events[1].replace("END:VEVENT", "STATUS:CANCELLED\r\nEND:VEVENT")], 1);
  await upload(events, 200);
  expect(await db.calendarEntry.count({ where: { userId, source: "ical" } })).toBe(201);
  await page.reload();
  await button(page, "智能输入").click();
  const input = dialog.locator("textarea[name=text]");
  const parse = button(page, "整理为日程");
  const save = dialog.getByRole("button", { name: /确认保存/ });
  await input.fill("明天下午三点在图书馆复习两小时");
  await parse.click();
  await expect(save).toBeEnabled();
  await input.fill("后天上午十点开组会");
  await expect(save).toHaveCount(0);
  await page.route("**/api/v1/calendar/parse-natural", route => route.fulfill({
    status: 503, json: { error: { message: "模拟整理失败" } },
  }), { times: 1 });
  await parse.click();
  await expect(dialog.getByText("模拟整理失败")).toBeVisible();
  await expect(save).toHaveCount(0);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/calendar/parse-natural", async route => {
    await delayed;
    await route.continue();
  }, { times: 1 });
  await parse.click();
  await expect(parse).toHaveCount(0);
  await input.fill("明天下午四点开讨论会");
  release();
  await expect(parse).toBeEnabled();
  await expect(save).toHaveCount(0);
  await parse.click();
  await expect(save).toBeEnabled();
});

test("a background chat retries a failed receipt on return without marking another chat read", async ({ page }) => {
  const userId = await register(page);
  async function seedChat(label: string) {
    const peer = await db.user.create({ data: {
      username: "qa_receipt_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
      school: "TUM", onboardingComplete: true, verifiedStudent: true,
    } });
    ids.push(peer.id);
    const [userAId, userBId] = [userId, peer.id].sort();
    const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
    const message = await db.message.create({ data: { connectionId: id, senderId: peer.id, body: label } });
    return {
      id, message,
      receipt: async () => {
        const row = await db.connection.findUniqueOrThrow({ where: { id } });
        return userId === userAId ? row.readByAAt : row.readByBAt;
      },
    };
  }
  const first = await seedChat("Blue notebook");
  const second = await seedChat("Other notebook");
  let dropped = true;
  let attempts = 0;
  await page.route("**/api/v1/connections/" + first.id + "/read", route => {
    expect(route.request().postDataJSON()).toEqual({ lastReadMessageId: first.message.id });
    attempts++;
    return dropped ? route.abort() : route.continue();
  });
  // Simulate a message fetched while an earlier tab is backgrounded.
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  });
  await page.goto("/web/messages?chat=" + first.id);
  const thread = page.locator(".sw-chat-scroll");
  await expect(thread.getByText("Blue notebook", { exact: true })).toBeVisible();
  expect(attempts).toBe(0);
  expect(await first.receipt()).toBeNull();
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const issue = page.getByText("未能同步已读状态，请重试。", { exact: true });
  await expect(issue).toBeVisible();
  expect(await first.receipt()).toBeNull();
  const input = page.getByRole("textbox", { name: "聊天消息", exact: true });
  await input.fill("未发送的草稿");
  dropped = false;
  await button(page, "重试").click();
  await expect.poll(first.receipt).toEqual(first.message.createdAt);
  await expect(issue).toHaveCount(0);
  expect(await second.receipt()).toBeNull();
  await expect(input).toHaveValue("未发送的草稿");
  const settled = attempts;
  const refreshed = page.waitForResponse(r => r.url().includes("/" + first.id + "/messages?"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await refreshed;
  await expect(thread.getByText("Blue notebook", { exact: true })).toBeVisible();
  expect(attempts).toBe(settled);
  expect(await second.receipt()).toBeNull();
});

test("a covered chat waits until the plan dialog closes before acknowledging a new arrival", async ({ page }) => {
  const userId = await register(page);
  const peer = await db.user.create({ data: {
    username: "qa_covered_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
    school: "TUM", onboardingComplete: true, verifiedStudent: true,
  } });
  ids.push(peer.id);
  const [userAId, userBId] = [userId, peer.id].sort();
  const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
  const incoming = (body: string) => db.message.create({ data: { connectionId: id, senderId: peer.id, body } });
  const cursor = async () => {
    const row = await db.connection.findUniqueOrThrow({ where: { id } });
    return userId === userAId ? row.readByAMessageId : row.readByBMessageId;
  };
  const receipts: string[] = [];
  await page.route("**/api/v1/connections/" + id + "/read", route => {
    receipts.push(route.request().postDataJSON().lastReadMessageId);
    return route.continue();
  });
  const initial = await incoming("Before opening the dialog");
  await page.goto("/web/messages?chat=" + id);
  await expect.poll(cursor).toBe(initial.id);
  await button(page, "发起双人计划").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const covered = await incoming("Behind the plan dialog");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const thread = page.locator(".sw-chat-scroll");
  await expect(thread.getByText("Behind the plan dialog", { exact: true })).toHaveCount(1);
  // Exercise another refresh after the covered message is already in the DOM.
  const refreshed = page.waitForResponse(r => r.url().includes("/" + id + "/messages?"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await refreshed;
  await expect(dialog).toBeVisible();
  expect(await cursor()).toBe(initial.id);
  expect(receipts).toEqual([initial.id]);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(cursor).toBe(covered.id);
  expect(receipts).toEqual([initial.id, covered.id]);
});

test("older chat stays contiguous, drafts survive late replies and time fields fit", async ({ page }) => {
  const userId = await register(page);
  const peer = await db.user.create({ data: {
    username: "qa_chat_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
    school: "TUM", onboardingComplete: true, verifiedStudent: true,
  } });
  ids.push(peer.id);
  const [userAId, userBId] = [userId, peer.id].sort();
  const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
  const start = Date.now() - 150000;
  const message = (i: number) => ({
    connectionId: id, senderId: peer.id, body: "Line " + i, createdAt: new Date(start + Math.floor(i / 2) * 1000),
  });
  await db.message.createMany({ data: Array.from({ length: 60 }, (_, i) => message(i + 1)) });
  const path = "/api/v1/connections/" + id + "/messages";
  const first = await (await page.request.get(path + "?limit=30")).json();
  const second = await (await page.request.get(path + "?limit=30&cursor=" + first.meta.nextCursor)).json();
  expect(new Set([...first.data.messages, ...second.data.messages].map(m => m.id)).size).toBe(60);
  let receipts = 0;
  await page.route("**/api/v1/connections/" + id + "/read", route => {
    receipts++;
    return route.continue();
  });
  await page.goto("/web/messages?chat=" + id);
  const thread = page.locator(".sw-chat-scroll");
  await expect.poll(() => receipts).toBe(1);
  await button(page, "查看更早的消息").click();
  await expect(thread.locator("[data-chat-row]")).toHaveCount(60);
  await thread.evaluate(view => { view.scrollTop = 100; });
  await db.message.create({ data: message(61) });
  await expect(thread.locator("[data-chat-row]")).toHaveCount(61);
  await expect(thread.getByText("Line 11", { exact: true })).toHaveCount(1);
  expect(await thread.evaluate(view => view.scrollTop)).toBeLessThan(200);
  // A visible tab can be reading older history. Reloading must not acknowledge
  // a new arrival below the viewport. The return to the bottom should.
  const reread = page.waitForResponse(r => r.url().includes(path + "?"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reread;
  expect(receipts).toBe(1);
  await thread.evaluate(view => { view.scrollTop = view.scrollHeight; });
  await expect.poll(() => receipts).toBe(2);
  const input = page.getByRole("textbox", { name: "聊天消息", exact: true });
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + path, async route => {
    const response = await route.fetch();
    await delayed;
    await route.fulfill({ response });
  }, { times: 1 });
  await input.fill("第一条");
  await button(page, "发送").click();
  await input.fill("请带上借书证。");
  release();
  await expect(thread.getByText("第一条", { exact: true })).toHaveCount(1);
  await expect(input).toHaveValue("请带上借书证。");
  // The text was committed but its receipt never arrived. Retrying the
  // original text should acknowledge it once and leave the next draft intact.
  const textKeys: string[] = [];
  await page.route("**" + path, async route => {
    textKeys.push(route.request().headers()["idempotency-key"]);
    if (textKeys.length === 1) {
      const committed = await route.fetch();
      expect(committed.ok()).toBe(true);
      return route.abort("failed");
    }
    await route.continue();
  }, { times: 2 });
  await button(page, "发送").click();
  await expect(button(page, "重试原消息")).toBeVisible();
  await input.fill("这是另一份草稿。");
  await button(page, "重试原消息").click();
  await expect(button(page, "发送")).toBeEnabled();
  await expect(input).toHaveValue("这是另一份草稿。");
  expect(textKeys).toEqual([expect.any(String), textKeys[0]]);
  expect(await db.message.count({ where: { connectionId: id, body: "请带上借书证。" } })).toBe(1);
  // Drop both upload and send acknowledgments. Never touch real media storage.
  const uploadKeys: string[] = [];
  const posts: { key: string; body: unknown }[] = [];
  let resumeUpload!: () => void;
  const paused = new Promise<void>(resolve => { resumeUpload = resolve; });
  await page.route("**/api/connections/" + id + "/chat-images", async route => {
    uploadKeys.push(route.request().headers()["idempotency-key"]);
    if (uploadKeys.length === 1) {
      await paused;
      return route.abort("failed");
    }
    await route.fulfill({ status: 201, json: { data: { url: "local-image" } } });
  });
  await page.route("**" + path, async route => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push({ key: route.request().headers()["idempotency-key"], body: route.request().postDataJSON() });
    if (posts.length === 1) return route.abort("failed");
    await route.fulfill({ status: 201, json: { data: { id: "local-image" } } });
  });
  await page.locator('.sw-chat-composer input[type="file"]').setInputFiles({
    name: "test.png", mimeType: "image/png", buffer: Buffer.from("local fixture"),
  });
  await expect.poll(() => uploadKeys.length).toBe(1);
  await input.fill("这是新的未发文字。");
  resumeUpload();
  await button(page, "重试原图").click();
  await expect.poll(() => posts.length).toBe(1);
  await expect(input).toHaveValue("这是新的未发文字。");
  await input.fill("重试前再次编辑的文字。");
  await button(page, "重试原图").click();
  await expect(button(page, "发送")).toBeEnabled();
  await expect(input).toHaveValue("重试前再次编辑的文字。");
  expect(uploadKeys).toEqual([expect.any(String), uploadKeys[0]]);
  expect(posts).toEqual([{ key: expect.any(String), body: { type: "IMAGE", imageUrl: "local-image" } }, posts[0]]);
  expect(posts[0].key).not.toBe(uploadKeys[0]);
  await button(page, "发起双人计划").click();
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 840 });
    const modal = page.getByRole("dialog");
    await modal.locator("input[name=end]").focus();
    await expect.poll(() => modal.locator(".sw-dialog-inner").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    for (const name of ["start", "end"]) {
      expect(await modal.locator("input[name=" + name + "]").evaluate(el => {
        const rect = el.getBoundingClientRect();
        const dialog = el.closest("dialog")!.getBoundingClientRect();
        return rect.left >= dialog.left && rect.right <= dialog.right;
      })).toBeTruthy();
    }
  }
});

test.describe("clock choices across time zones", () => {
  test.use({ timezoneId: "America/New_York" });

  // Install the listener before the save. React can refresh the schedule in
  // the same turn as the successful write, before the next test step.
  async function scheduleAfterWrite(page: Page) {
    let written = false;
    const refreshed = await page.waitForResponse(response => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith("/api/v1/calendar/events") && ["PATCH", "POST"].includes(response.request().method())) {
        written = response.ok();
      }
      return written && path === "/api/v1/home/schedule" && response.request().method() === "GET";
    });
    await refreshed.finished();
    return refreshed.status();
  }

  async function captureDialog(page: Page, name: string) {
    if (process.env.CLOCK_CHOICE_SCREENSHOTS !== "1") return;
    const dialog = page.getByRole("dialog");
    const viewport = page.viewportSize();
    try {
      if (viewport) await page.setViewportSize({ width: viewport.width, height: 1280 });
      await dialog.evaluate(element => { element.scrollTop = 0; });
      await dialog.screenshot({ path: test.info().outputPath("clock-" + name + ".png"), animations: "disabled" });
    } finally {
      if (viewport) await page.setViewportSize(viewport);
    }
  }

  test("chat uses the sender's zone and requires the actual occurrence of both times", async ({ page }) => {
    const userId = await register(page);
    const peer = await db.user.create({ data: {
      username: "qa_clock_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
      school: "TUM", onboardingComplete: true, verifiedStudent: true,
    } });
    ids.push(peer.id);
    const [userAId, userBId] = [userId, peer.id].sort();
    const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
    await page.goto("/web/messages?chat=" + id);
    await button(page, "发起双人计划").click();
    const modal = page.getByRole("dialog");
    await expect(modal.getByText("时区 · America/New_York", { exact: true })).toBeVisible();
    const noOffset = await page.request.post("/api/v1/connections/" + id + "/plans", {
      headers: { "Idempotency-Key": randomUUID() },
      data: { title: "缺少时差", startTime: "2027-03-14T02:30", endTime: "2027-03-14T07:30:00Z" },
    });
    expect(noOffset.status()).toBe(422);
    expect((await noOffset.json()).error.field).toBe("startTime");
    await modal.locator("input[name=title]").fill("纽约会面");
    await modal.locator("input[name=start]").fill("2027-03-14T02:30");
    await modal.locator("input[name=end]").fill("2027-03-14T03:30");
    await expect(modal.getByText(/America\/New_York 不存在/)).toBeVisible();
    await button(page, "发送计划邀请").click();
    await expect(modal.locator(".sw-error")).toContainText("不存在");
    await expect(modal.locator("[data-clock-gap]")).toBeFocused();
    await expect(modal.getByText(/不存在，请更换时间/)).toHaveCount(1);
    const year = new Date().getUTCFullYear() + 1;
    const november = new Date(Date.UTC(year, 10, 1));
    november.setUTCDate(1 + (7 - november.getUTCDay()) % 7);
    const date = november.toISOString().slice(0, 10);
    for (const name of ["start", "end"]) {
      await modal.locator("input[name=" + name + "]").fill(date + "T01:30");
      await expect(modal.locator("select[name=" + name + "Instant]")).toHaveValue("");
    }
    await button(page, "发送计划邀请").click();
    expect(await db.planRequest.count({ where: { connectionId: id } })).toBe(0);
    const start = date + "T05:30:00.000Z", end = date + "T06:30:00.000Z";
    await modal.locator("select[name=startInstant]").selectOption(start);
    await modal.locator("select[name=endInstant]").selectOption(end);
    await captureDialog(page, "chat");
    await page.setViewportSize({ width: 320, height: 840 });
    expect(await modal.locator(".sw-dialog-inner").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const sent = page.waitForResponse(r => r.url().endsWith("/connections/" + id + "/plans") && r.request().method() === "POST");
    await button(page, "发送计划邀请").click();
    expect((await sent).status()).toBe(201);
    const plans = await db.planRequest.findMany({ where: { connectionId: id } });
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ startTime: new Date(start), endTime: new Date(end) });
    await expect(page.getByText(/01:30 UTC-04:00/).first()).toBeVisible();
  });

  test("renaming the second Berlin occurrence preserves seconds and the original offset", async ({ page }) => {
    const userId = await register(page);
    const startAt = new Date("2027-10-31T01:30:42.813Z");
    const endAt = new Date("2027-10-31T02:30:13.522Z");
    const entry = await db.calendarEntry.create({ data: { userId, title: "回拨原始日程", startAt, endAt } });
    await page.clock.setFixedTime(new Date("2027-10-31T12:00Z"));
    await page.goto("/web/calendar");
    await page.locator(".sw-day-agenda").filter({ hasText: entry.title }).click();
    const modal = page.getByRole("dialog");
    await expect(modal.locator("input[name=start]")).toHaveValue("2027-10-31T02:30");
    await expect(modal.locator("select[name=startInstant]")).toHaveValue("2027-10-31T01:30:00.000Z");
    await modal.locator("input[name=title]").fill("只改标题");
    await captureDialog(page, "rename");
    const schedule = scheduleAfterWrite(page);
    const updated = page.waitForResponse(r => r.url().includes("/calendar/events/" + entry.id) && r.request().method() === "PATCH");
    await button(page, "保存日程").click();
    expect((await updated).status()).toBe(200);
    expect(await schedule).toBe(200);
    expect(await db.calendarEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({
      title: "只改标题", startAt, endAt,
    });
  });

  test("smart input keeps a Berlin range from the first 02:50 to the second 02:10", async ({ page }) => {
    const userId = await register(page);
    await page.goto("/web/calendar");
    await button(page, "智能输入").click();
    const modal = page.getByRole("dialog");
    await modal.locator("textarea[name=text]").fill("2027-10-31 02:50 到 02:10 开会");
    await expect(modal.locator("[name=allowDashScope]")).not.toBeChecked();
    const parse = page.waitForResponse(r => r.url().endsWith("/calendar/parse-natural"));
    await button(page, "整理为日程").click();
    const parsed = await parse;
    expect(parsed.status()).toBe(200);
    const early = "2027-10-31T00:50:00.000Z", late = "2027-10-31T01:10:00.000Z";
    expect((await parsed.json()).data.events).toMatchObject([{ startAt: early, endAt: late }]);
    const row = modal.locator(".sw-parsed-event");
    await expect(row.locator("input[name$=start]")).toHaveValue("2027-10-31T02:50");
    await expect(row.locator("input[name$=end]")).toHaveValue("2027-10-31T02:10");
    const start = row.locator("select[name$=startInstant]"), end = row.locator("select[name$=endInstant]");
    await expect(start).toHaveValue("");
    await expect(end).toHaveValue("");
    let writes = 0;
    page.on("request", r => {
      if (r.url().endsWith("/calendar/events/batch") && r.method() === "POST") writes++;
    });
    const save = button(page, "确认保存 1 个日程");
    await save.click();
    expect(writes).toBe(0);
    await start.selectOption("2027-10-31T01:50:00.000Z");
    await end.selectOption("2027-10-31T00:10:00.000Z");
    await save.click();
    await expect(modal.locator(".sw-error")).toContainText("结束时间必须晚于开始时间");
    expect(writes).toBe(0);
    await start.selectOption(early);
    await end.selectOption(late);
    await expect(modal.locator(".sw-error")).toHaveCount(0);
    await captureDialog(page, "reverse");
    const schedule = scheduleAfterWrite(page);
    const batch = page.waitForResponse(r => r.url().endsWith("/calendar/events/batch") && r.request().method() === "POST");
    await save.click();
    const posted = await batch;
    expect(posted.status()).toBe(201);
    expect(posted.request().postDataJSON().events).toMatchObject([{ startAt: early, endAt: late }]);
    expect(await schedule).toBe(200);
    expect(writes).toBe(1);
    const entries = await db.calendarEntry.findMany({ where: { userId }, select: { startAt: true, endAt: true } });
    expect(entries).toEqual([{ startAt: new Date(early), endAt: new Date(late) }]);
    expect(+entries[0].endAt - +entries[0].startAt).toBe(20 * 60_000);
  });

  test("calendar keeps Berlin time in manual and smart drafts, including after removing a sibling", async ({ page }) => {
    const userId = await register(page);
    await page.goto("/web/calendar");
    await button(page, "添加日程").click();
    const modal = page.getByRole("dialog");
    const missing = "2027-03-28T02:30", fold = "2027-10-31T02:30";
    await expect(modal.getByText("时区 · Europe/Berlin", { exact: true })).toBeVisible();
    const noOffset = await page.request.post("/api/v1/calendar/events", {
      headers: { "Idempotency-Key": randomUUID() },
      data: { title: "缺少时差", startAt: fold, endAt: "2027-10-31T03:30:00Z" },
    });
    expect(noOffset.status()).toBe(422);
    expect((await noOffset.json()).error.field).toBe("startAt");
    await modal.locator("input[name=title]").fill("柏林会面");
    await modal.locator("input[name=start]").fill(missing);
    await modal.locator("input[name=end]").fill("2027-03-28T03:30");
    await button(page, "保存日程").click();
    await expect(modal.locator(".sw-error")).toContainText("不存在");
    await expect(modal.locator("[data-clock-gap]")).toBeFocused();
    await expect(modal.getByText(/不存在，请更换时间/)).toHaveCount(1);
    await modal.locator("input[name=start]").fill(fold);
    await modal.locator("input[name=end]").fill(fold);
    await button(page, "保存日程").click();
    expect(await db.calendarEntry.count({ where: { userId, title: "柏林会面" } })).toBe(0);
    const early = "2027-10-31T00:30:00.000Z", late = "2027-10-31T01:30:00.000Z";
    await modal.locator("select[name=startInstant]").selectOption(early);
    await modal.locator("select[name=endInstant]").selectOption(late);
    await captureDialog(page, "calendar");
    const refreshed = scheduleAfterWrite(page);
    const saved = page.waitForResponse(r => r.url().endsWith("/calendar/events") && r.request().method() === "POST");
    await button(page, "保存日程").click();
    expect((await saved).status()).toBe(201);
    expect(await refreshed).toBe(200);
    expect(await db.calendarEntry.findFirstOrThrow({ where: { userId, title: "柏林会面" } }))
      .toMatchObject({ startAt: new Date(early), endAt: new Date(late) });

    await button(page, "智能输入").click();
    const text = modal.locator("textarea[name=text]");
    await text.fill("2027-03-28 02:30 取货");
    await button(page, "整理为日程").click();
    await expect(modal.locator(".sw-error")).toContainText("不存在");
    await expect(modal.locator(".sw-parsed-event")).toHaveCount(0);
    await text.fill("2027-03-14 02:30 取货；2027-10-31 02:30 到 03:30 开会");
    await button(page, "整理为日程").click();
    const drafts = modal.locator(".sw-parsed-event");
    await expect(drafts).toHaveCount(2);
    await expect(drafts.first().locator("input[type=datetime-local]").first()).toHaveValue("2027-03-14T02:30");
    await expect(drafts.last().locator("select")).toHaveValue("");
    await drafts.last().locator("select").selectOption(late);
    await drafts.first().getByRole("button", { name: "移除此项" }).click();
    await expect(drafts).toHaveCount(1);
    await expect(drafts.locator("select")).toHaveValue(late);
    await captureDialog(page, "smart");
    const schedule = scheduleAfterWrite(page);
    const batch = page.waitForResponse(r => r.url().endsWith("/calendar/events/batch") && r.request().method() === "POST");
    await button(page, "确认保存 1 个日程").click();
    expect((await batch).status()).toBe(201);
    expect(await schedule).toBe(200);
    expect(await db.calendarEntry.count({ where: { userId, startAt: new Date(late), endAt: new Date("2027-10-31T02:30:00Z") } })).toBe(1);
  });
});

test("renaming the series from an edited date preserves its anchor, cancellation and overrides", async ({ page }) => {
  const userId = await register(page);
  const today = new Date(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date()) + "T12:00:00Z");
  const day = (offset: number, hour = 11) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(),
    today.getUTCDate() + offset, hour));
  const master = await db.calendarEntry.create({ data: {
    title: "Series original", userId, location: "A", isRecurrenceMaster: true,
    repeatRule: "WEEKLY", repeatUntil: day(7, 18), startAt: day(-14), endAt: day(-14, 12), recurrenceGroupId: randomUUID(),
  } });
  await db.calendarRecurrenceCancellation.create({ data: {
    userId, recurrenceMasterId: master.id, originalStartAt: day(-7),
  } });
  const shifted = await db.calendarEntry.create({ data: {
    title: master.title, userId, location: "B", recurrenceMasterId: master.id,
    recurrenceOriginalStartAt: day(0), startAt: day(0, 13), endAt: day(0, 14),
  } });
  await page.goto("/web/calendar");
  await page.locator(".sw-day-agenda").filter({ hasText: master.title }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input[name=title]").fill("Series renamed");
  await dialog.getByLabel("此次修改范围").selectOption("all");
  const response = page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).searchParams.get("scope") === "all");
  await button(page, "保存日程").click();
  expect((await response).status()).toBe(200);
  const record = (id: string) => db.calendarEntry.findUniqueOrThrow({ where: { id } });
  expect(await record(master.id)).toMatchObject({ title: "Series renamed", startAt: day(-14), location: "A" });
  expect(await record(shifted.id)).toMatchObject({ title: "Series renamed", startAt: day(0, 13), location: "B" });
  expect(await db.calendarRecurrenceCancellation.count({ where: { recurrenceMasterId: master.id } })).toBe(1);
});

test("R7 rejects an old rename when another editor moves the selected exception, then allows a fresh rename", async ({ page }) => {
  const userId = await register(page);
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const hour = 3600000;
  const first = new Date(+new Date(day + "T11:00:00Z") - 14 * 24 * hour);
  const week = (i: number) => calendarOccurrenceAtIndex(first, "WEEKLY", i);
  const original = week(2);
  const master = await db.calendarEntry.create({ data: {
    userId, title: "R7 original", location: "Hall", isRecurrenceMaster: true, repeatRule: "WEEKLY",
    repeatUntil: week(3), startAt: first, endAt: new Date(+first + hour), recurrenceGroupId: randomUUID(),
  } });
  const selected = await db.calendarEntry.create({ data: {
    userId, title: master.title, location: "Lab", recurrenceMasterId: master.id, recurrenceOriginalStartAt: original,
    startAt: new Date(+original + 2 * hour), endAt: new Date(+original + 3 * hour),
  } });
  const agenda = page.locator(".sw-day-agenda").filter({ hasText: master.title });
  const dialog = page.getByRole("dialog");
  const rename = async () => {
    await dialog.locator("input[name=title]").fill("R7 renamed");
    await dialog.getByLabel("此次修改范围").selectOption("all");
    const response = page.waitForResponse(r => r.request().method() === "PATCH" &&
      new URL(r.url()).searchParams.get("scope") === "all");
    await button(page, "保存日程").click();
    return response;
  };
  await page.goto("/web/calendar");
  await agenda.click();
  await expect(dialog.locator("input[name=title]")).toHaveValue(master.title);
  const changedAt = new Date(+original + 3 * hour);
  await db.calendarEntry.update({ where: { id: selected.id },
    data: { startAt: changedAt, endAt: new Date(+changedAt + hour), location: "New lab" } });
  const stale = await rename();
  const baseline = new URL(stale.url()).searchParams.get("editRevision");
  expect(baseline).toMatch(/^[a-f0-9]{64}$/);
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error).toMatchObject({ code: "STATE_CONFLICT", field: "editRevision" });
  await expect(dialog.getByRole("alert")).toContainText("请重新打开日程");
  await expect(dialog.locator("input[name=title]")).toHaveValue("R7 renamed");
  const read = (id: string) => db.calendarEntry.findUniqueOrThrow({ where: { id } });
  expect(await read(master.id)).toMatchObject({ title: master.title, startAt: first });
  expect(await read(selected.id)).toMatchObject({ startAt: changedAt, location: "New lab" });
  await button(page, "取消").click();
  await expect(agenda).toContainText("New lab");
  await agenda.click();
  const latest = await rename();
  expect(latest.status()).toBe(200);
  expect(new URL(latest.url()).searchParams.get("editRevision")).not.toBe(baseline);
  expect(await read(master.id)).toMatchObject({ title: "R7 renamed", startAt: first, location: "Hall" });
  expect(await read(selected.id)).toMatchObject({ title: "R7 renamed", startAt: changedAt, location: "New lab" });
});

test("R7 shows exception dates, rejects stale consent and detaches only on explicit confirmation", async ({ page }) => {
  const userId = await register(page);
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const anchor = new Date(day + "T11:00:00Z");
  const week = (i: number) => calendarOccurrenceAtIndex(anchor, "WEEKLY", i);
  const cancelled = week(1), original = week(2);
  const shifted = new Date(+original + 2 * 3600000);
  const sentAt = new Date(+shifted - 15 * 60000);
  const master = await db.calendarEntry.create({ data: {
    title: "R7 lab", userId, location: "Hall", isRecurrenceMaster: true,
    repeatRule: "WEEKLY", repeatUntil: week(3), startAt: anchor, endAt: new Date(+anchor + 3600000),
    recurrenceGroupId: randomUUID(),
  } });
  await db.calendarRecurrenceCancellation.create({ data: {
    userId, recurrenceMasterId: master.id, originalStartAt: cancelled,
  } });
  const special = await db.calendarEntry.create({ data: {
    title: "Lab B", userId, location: "B", note: "Original", recurrenceMasterId: master.id,
    recurrenceOriginalStartAt: original, startAt: shifted, endAt: new Date(+shifted + 3600000),
  } });
  await db.calendarRecurrenceReminderReceipt.create({ data: {
    userId, recurrenceMasterId: master.id, originalStartAt: original, sentAt,
  } });
  const record = (id: string) => db.calendarEntry.findUniqueOrThrow({ where: { id } });
  const dialog = page.getByRole("dialog");
  const open = async () => {
    await page.goto("/web/calendar");
    await page.locator(".sw-day-agenda").filter({ hasText: master.title }).click();
    await dialog.getByRole("combobox", { name: "重复", exact: true }).selectOption("NONE");
    await dialog.getByLabel("此次修改范围").selectOption("all");
  };
  const submit = async (label: string, choice: "review" | "detach") => {
    const response = page.waitForResponse(r => r.request().method() === "PATCH" &&
      new URL(r.url()).searchParams.get("exceptions") === choice);
    await button(page, label).click();
    return response;
  };
  const preview = async () => {
    const response = await submit("保存日程", "review");
    expect(response.status()).toBe(409);
    expect((await response.json()).error).toMatchObject({
      code: "STATE_CONFLICT", field: expect.stringMatching(/^exceptions\.[a-f0-9]{64}$/),
    });
    const details = dialog.getByRole("alert");
    await expect(details).toContainText("另存为独立日程（1）：" + original.toISOString().slice(0, 10));
    await expect(details).toContainText("保留取消（1）：" + cancelled.toISOString().slice(0, 10));
    await expect(button(page, "保存日程")).toBeDisabled();
    await expect(button(page, "保留为独立日程并保存")).toBeVisible();
    expect((await record(special.id)).recurrenceMasterId).toBe(master.id);
  };
  await open();
  await preview();
  await button(page, "返回编辑").click();
  await expect(button(page, "保留为独立日程并保存")).toHaveCount(0);
  expect((await record(master.id)).repeatRule).toBe("WEEKLY");
  await preview();
  await db.calendarEntry.update({ where: { id: special.id }, data: { note: "External edit" } });
  expect((await submit("保留为独立日程并保存", "detach")).status()).toBe(409);
  await expect(dialog.getByRole("alert")).toContainText("请重新打开日程");
  expect((await record(special.id)).recurrenceMasterId).toBe(master.id);
  await open();
  await preview();
  expect((await submit("保留为独立日程并保存", "detach")).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  expect(await record(master.id)).toMatchObject({ repeatRule: "NONE", startAt: anchor });
  expect(await record(special.id)).toMatchObject({
    repeatRule: "NONE", recurrenceMasterId: null, recurrenceOriginalStartAt: null, title: "Lab B",
    location: "B", startAt: shifted, note: "External edit", reminder15mSentAt: sentAt,
  });
  const suppressed = await db.calendarRecurrenceCancellation.findMany({
    where: { userId, recurrenceMasterId: master.id }, orderBy: { originalStartAt: "asc" },
  });
  expect(suppressed.map(r => r.originalStartAt)).toEqual([cancelled, original]);
});

test("UC11.2 retry clears the privacy error and a classmate sees only the saved visibility", async ({ page, browser, baseURL }) => {
  const ownerId = await register(page);
  const peer = await browser.newPage({ baseURL, locale: "zh-CN", timezoneId: "Europe/Berlin",
    viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  try {
    await register(peer);
    const activity = "图书馆复习 " + randomUUID().slice(0, 7);
    await page.goto("/web/together");
    await page.getByText("添加意愿", { exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "一起学习" }).click();
    await dialog.locator("input[name=detail]").fill(activity);
    await dialog.locator("input[name=visible]").check();
    const [create] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/api/v1/me/weekly-intents")),
      button(page, "发布意愿").click(),
    ]);
    expect(create.status()).toBe(201);
    const { intent } = (await create.json()).data;
    expect(intent).toMatchObject({ exploreVisible: true, studyGoal: activity });

    async function checkPeer(visible: boolean) {
      // Wait for the response as well as the UI. A loading page is not proof of privacy.
      const [list] = await Promise.all([
        peer.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/explore/intents"),
        peer.goto("/web/together"),
      ]);
      expect(list.status()).toBe(200);
      expect((await list.json()).data.intents.some((item: { id: string }) => item.id === intent.id)).toBe(visible);
      await peer.getByRole("tab", { name: "主动寻找" }).click();
      const card = peer.getByRole("article").filter({ hasText: activity });
      await expect(card).toHaveCount(visible ? 1 : 0);
      if (visible) await expect(card).toBeVisible();
    }

    const toggle = page.getByRole("checkbox", { name: /在发现中隐藏我/ });
    const roster = page.getByRole("checkbox", { name: /在课程成员中隐藏我/ });
    const failure = page.getByText("已核对最新隐私设置，与刚才的选择不同。请确认后再修改。", { exact: true });
    async function save(hidden: boolean) {
      const [patch] = await Promise.all([
        page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith("/api/v1/me/profile")),
        toggle.click(),
      ]);
      expect(patch.status()).toBe(200);
      expect(patch.request().postDataJSON()).toEqual({ hideFromDiscovery: hidden });
      await expect(toggle).toBeChecked({ checked: hidden });
      await expect(failure).toHaveCount(0);
      await page.reload();
      await button(page, "隐私与屏蔽").click();
      await expect(toggle).toBeChecked({ checked: hidden });
      await expect(roster).not.toBeChecked();
      expect(await db.user.findUniqueOrThrow({ where: { id: ownerId },
        select: { hideFromDiscovery: true, hideFromCourseMembers: true } }))
        .toEqual({ hideFromDiscovery: hidden, hideFromCourseMembers: false });
      await checkPeer(!hidden);
    }

    await checkPeer(true);
    await page.goto("/web/me");
    await button(page, "隐私与屏蔽").click();
    await expect(toggle).not.toBeChecked();
    await page.route("**/api/v1/me/profile", route => route.fulfill({
      status: 503, json: { error: { message: "模拟隐私设置保存失败" } },
    }), { times: 1 });
    const [recheck] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === "/api/v1/me"),
      toggle.click(),
    ]);
    expect(recheck.status()).toBe(200);
    expect((await recheck.json()).data.privacy.hideFromDiscovery).toBe(false);
    await expect(failure).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await checkPeer(true);
    await save(true);
    await page.goto("/web/together");
    await page.getByRole("tab", { name: "主动寻找" }).click();
    await expect(page.getByText("你已暂停同行推荐。")).toBeVisible();
    await page.getByRole("link", { name: "前往我的设置" }).click();
    await button(page, "隐私与屏蔽").click();
    await expect(toggle).toBeChecked();
    await save(false);
  } finally { await peer.close(); }
});

test("hidden discovery, five-result cap and returning from block preserve consent and report drafts", async ({ page }) => {
  const userId = await register(page);
  await db.user.update({ where: { id: userId }, data: { hideFromDiscovery: true } });
  await page.goto("/web/together");
  const openExplore = () => page.getByRole("tab", { name: "主动寻找" }).click();
  await openExplore();
  await expect(page.getByText("你已暂停同行推荐。")).toBeVisible();
  expect((await db.user.findUniqueOrThrow({ where: { id: userId } })).hideFromDiscovery).toBe(true);
  await db.user.update({ where: { id: userId }, data: { hideFromDiscovery: false } });
  const peer = await db.user.create({ data: {
    username: "qa_visible_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
    school: "TUM", onboardingComplete: true, verifiedStudent: true,
  } });
  ids.push(peer.id);
  for (let i = 1; i <= 6; i++) {
    await db.weeklyIntent.create({ data: {
      userId: peer.id, topic: "COFFEE", activityText: "Explore test " + i, exploreVisible: true,
      timeWindows: [], timePreference: { kind: "UNDECIDED" }, expiresAt: new Date(Date.now() + 86400000),
    } });
  }
  await page.reload();
  await openExplore();
  await expect(page.getByText(/最多显示 5 条意愿/)).toBeVisible();
  await expect(page.locator(".sw-opportunity-grid article")).toHaveCount(5);
  const safety = page.locator(".sw-opportunity-grid article").first().getByRole("button", { name: "举报或屏蔽" });
  await safety.click();
  const dlg = page.getByRole("dialog");
  const reason = dlg.locator("select[name=reason]");
  const details = dlg.locator("textarea[name=details]");
  await reason.selectOption("OTHER");
  await details.fill("保留这份草稿");
  await button(page, "屏蔽这位同学").click();
  await button(page, "返回举报").click();
  await expect(reason).toHaveValue("OTHER");
  await expect(details).toHaveValue("保留这份草稿");
  await button(page, "取消").click();
  await safety.click();
  await expect(reason).toHaveValue("");
  await expect(details).toHaveValue("");
  expect(await db.report.count({ where: { reporterId: userId } })).toBe(0);
  expect(await db.block.count({ where: { blockerId: userId } })).toBe(0);
  await button(page, "取消").click();

  // Replay the legacy demo note without changing the catalog or writing shared demo rows.
  await page.route("**/api/v1/explore/intents?limit=5", async route => {
    const response = await route.fetch();
    const envelope = await response.json();
    const example = { ...envelope.data.intents[0], isExample: true, descriptionPreview: "可点“我也想做”创建自己的意愿。" };
    await route.fulfill({ response, json: { ...envelope, data: { intents: [example], hasMore: false } } });
  });
  await page.reload();
  await openExplore();
  await expect(page.getByText("这是官方示例，不是真实邀约，不会收到回复。")).toBeVisible();
  await expect(page.getByText(/我也想做/)).toHaveCount(0);
  await expect(page.locator(".sw-opportunity-grid article button")).toHaveCount(0);
});

test("legacy direct receipts explain the upgrade while sending and receiving remain available", async ({ page }) => {
  const userId = await register(page);
  const peer = await db.user.create({ data: {
    username: "qa_receipt_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
    school: "TUM", onboardingComplete: true, verifiedStudent: true,
  } });
  ids.push(peer.id);
  const [userAId, userBId] = [userId, peer.id].sort();
  const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
  const incoming = (body: string) => db.message.create({ data: { connectionId: id, senderId: peer.id, body } });
  const cursor = async () => {
    const row = await db.connection.findUniqueOrThrow({ where: { id } });
    return userAId === userId ? row.readByAMessageId : row.readByBMessageId;
  };
  await incoming("Before upgrade");
  const receiptPath = "**/api/v1/connections/" + id + "/read";
  let attempts = 0;
  // Emulate the older client payload, retaining the actual server response.
  await page.route(receiptPath, route => {
    attempts++;
    return route.continue({ postData: "{}" });
  });
  const rejected = page.waitForResponse(response => response.url().endsWith("/" + id + "/read"));
  await page.goto("/web/messages?chat=" + id);
  const response = await rejected;
  expect(response.status()).toBe(422);
  expect((await response.json()).error).toMatchObject({
    code: "CLIENT_UPDATE_REQUIRED", field: "lastReadMessageId", retryable: false,
  });
  const notice = page.getByText("请刷新网页以同步已读状态。消息仍可正常收发。", { exact: true });
  await expect(notice).toBeVisible();
  expect(await cursor()).toBeNull();
  const thread = page.locator(".sw-chat-scroll");
  await expect(thread.getByText("Before upgrade", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "聊天消息", exact: true }).fill("Still here");
  await button(page, "发送").click();
  await expect(thread.getByText("Still here", { exact: true })).toBeVisible();
  const latest = await incoming("New arrival");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(thread.getByText("New arrival", { exact: true })).toBeVisible();
  await expect(notice).toBeVisible();
  expect(attempts).toBe(1);
  expect(await cursor()).toBeNull();

  await page.unroute(receiptPath);
  await page.reload();
  await expect.poll(cursor).toBe(latest.id);
  await expect(notice).toHaveCount(0);
});

test("direct read reconnects after bounded retries and stops on leaving the chat", async ({ page }) => {
  await checkDirectReadReconnect(page, db, ids, await register(page), false);
});
