import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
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
  await page.goto("/web/messages?chat=" + id);
  const thread = page.locator(".sw-chat-scroll");
  await button(page, "查看更早的消息").click();
  await expect(thread.locator("[data-chat-row]")).toHaveCount(60);
  await thread.evaluate(view => { view.scrollTop = 100; });
  await db.message.create({ data: message(61) });
  await expect(thread.locator("[data-chat-row]")).toHaveCount(61);
  await expect(thread.getByText("Line 11", { exact: true })).toHaveCount(1);
  expect(await thread.evaluate(view => view.scrollTop)).toBeLessThan(200);
  const input = page.getByLabel("聊天消息");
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
  // Exercise image success without sending a real file or contacting media storage.
  await page.route("**/api/connections/" + id + "/chat-images", r =>
    r.fulfill({ status: 201, json: { data: { url: "local-image" } } }), { times: 1 });
  await page.route("**" + path, r => r.fulfill({ status: 201, json: { data: { id: "local-image" } } }), { times: 1 });
  const imagePost = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "POST");
  await page.locator('.sw-chat-composer input[type="file"]').setInputFiles({
    name: "test.png", mimeType: "image/png", buffer: Buffer.from("local fixture"),
  });
  await imagePost;
  await expect(button(page, "发送")).toBeEnabled();
  await expect(input).toHaveValue("请带上借书证。");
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
    const failure = page.getByText("模拟隐私设置保存失败", { exact: true });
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
    await toggle.click();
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
