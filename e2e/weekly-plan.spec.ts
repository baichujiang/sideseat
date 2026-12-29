import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { weeklyPlanReminder } from "../lib/push/weekly-plan";
import { moveDate } from "../lib/time-polls/weekly-plan";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({ locale: "zh-CN" });

test("UC08.4 an old weekly reminder stays on the list after rollover or a Plus lapse", async ({ baseURL, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "weeklyqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  const signup = await page.request.post("/api/auth/signup", { data: {
    username, password: `QA-${randomUUID()}!`, displayName: "测试同学", school: "TUM",
    studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
  } });
  expect(signup.status()).toBe(201);
  const { userId } = (await signup.json()).data;
  try {
    const active = new Date(Date.now() + 30 * 86_400_000);
    await db.userMembership.create({ data: { userId, plusExpiresAt: active } });
    const today = new Date().toISOString().slice(0, 10);
    const occurrenceDate = moveDate(today, 5);
    const source = await db.timePoll.create({ data: {
      token: randomUUID(), creatorId: userId, title: "周末练习", dates: [moveDate(today, -2)],
      timeZone: "Europe/Berlin", startMinute: 600, endMinute: 660, slots: [], phase: "CONFIRMED",
      weeklyPlan: { create: { status: "ACTIVE", occurrenceDate, readyAt: new Date() } },
    } });
    const details = "/api/v1/time-polls/" + source.token + "/weekly-plan";
    const dialog = page.getByRole("dialog");
    const row = page.getByRole("button", { name: /周末练习/ });
    const notification = weeklyPlanReminder(userId, source.id, occurrenceDate).url;
    let detailReads = 0;
    page.on("request", r => { if (r.url().endsWith(details)) detailReads++; });
    await page.goto("/web/plans?sourceId=" + source.id);
    await expect(row).toBeVisible();
    await expect(page).toHaveURL(baseURL + "/web/plans");
    await expect(dialog).toHaveCount(0);
    expect(detailReads).toBe(0);
    await db.userMembership.update({ where: { userId }, data: { plusExpiresAt: new Date(0) } });
    await page.goto(notification);
    await expect(page.getByRole("status").filter({ hasText: "Plus 已到期" })).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(detailReads).toBe(0);
    await db.userMembership.update({ where: { userId }, data: { plusExpiresAt: active } });

    // The list still matches, then a different device advances the series
    // before the dialog's request reaches the server.
    await page.route("**" + details, async route => {
      await db.weeklyPlan.update({ where: { sourceId: source.id }, data: {
        occurrenceDate: moveDate(occurrenceDate, 7), readyAt: new Date(), decisionVersion: { increment: 1 },
      } });
      await route.continue();
    }, { times: 1 });
    const expired = page.getByRole("status").filter({ hasText: "这条提醒已过期" });
    await page.goto(notification);
    await expect(expired).toBeVisible();
    await expect(dialog).toHaveCount(0);
    const settled = detailReads;
    expect(settled).toBeGreaterThan(0);
    await page.goto(notification);
    await expect(expired).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(detailReads).toBe(settled);
    await row.click();
    await expect(dialog.getByRole("button", { name: "确认创建新计划" })).toBeVisible();
    await expect(expired).toHaveCount(0);

    // Keep this window and its cached week mounted. A new tap must resolve
    // the newer occurrence even when the previous detail is still open.
    const later = moveDate(occurrenceDate, 14);
    await db.weeklyPlan.update({ where: { sourceId: source.id }, data: {
      occurrenceDate: later, readyAt: new Date(), decisionVersion: { increment: 1 },
    } });
    const updated = weeklyPlanReminder(userId, source.id, later);
    const pushLink = (url: string) => page.evaluate(path => window.history.pushState(null, "", path), url);
    const nextDetail = page.waitForResponse(r => r.url().endsWith(details) && r.request().method() === "GET");
    await pushLink(updated.url);
    expect((await (await nextDetail).json()).data.weekId).toBe(updated.data.weekId);
    await expect(dialog.getByRole("button", { name: "确认创建新计划" })).toBeVisible();
    await expect(page).toHaveURL(baseURL + "/web/plans");
    await expect(expired).toHaveCount(0);
    await pushLink("/web/plans?sourceId=" + source.id);
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(baseURL + "/web/plans");
    const readCount = detailReads;
    await pushLink(updated.url + "&weekId=" + updated.data.weekId);
    await expect(page).toHaveURL(baseURL + "/web/plans");
    await expect(dialog).toHaveCount(0);
    expect(detailReads).toBe(readCount);

    // Replaying an older link on a slow connection must not dismiss a
    // deliberate manual selection made while its list request is in flight.
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const waiting = page.waitForRequest("**/api/v1/me/weekly-plans");
    await page.route("**/api/v1/me/weekly-plans", async route => {
      await hold;
      await route.continue().catch(() => undefined); // manual selection cancels this request
    }, { times: 1 });
    try {
      await pushLink(notification);
      await waiting;
      await row.click();
      await expect(page).toHaveURL(baseURL + "/web/plans");
    } finally {
      release();
    }
    await expect(dialog.getByRole("button", { name: "确认创建新计划" })).toBeVisible();
    await expect(expired).toHaveCount(0);
    expect(await db.timePoll.count({ where: { creatorId: userId } })).toBe(1);
    expect(await db.weeklyPlanOccurrence.count({ where: { sourceId: source.id } })).toBe(0);
  } finally {
    await db.user.deleteMany({ where: { id: userId, username } });
    await db.$disconnect();
  }
});

test("organizer previews a real plan and confirms a separate private Plus draft across two weeks", async ({ baseURL, page, browser }, testInfo) => {
  const localDB = process.env.DATABASE_URL;
  test.skip(!localDB || !["127.0.0.1", "localhost"].includes(new URL(localDB).hostname), "Requires a local PostgreSQL test database.");
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  test.setTimeout(360_000);
  const db = new PrismaClient();
  const accounts: string[] = [];
  const peer = await browser.newPage({ baseURL, locale: "zh-CN", viewport: { width: 1440, height: 900 } });
  const guest = await browser.newPage({ baseURL, locale: "zh-CN", viewport: { width: 390, height: 844 } });
  const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
  async function signup(api: APIRequestContext) {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const username = "weeklyqa_" + suffix;
    const response = await api.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "同学" + suffix.slice(0, 4),
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(response.status()).toBe(201);
    const { userId, accessToken }: { userId: string; accessToken: string } = (await response.json()).data;
    accounts.push(userId);
    expect(await db.user.count({ where: { id: userId, username } })).toBe(1);
    // Browser pages use their own Secure cookies. The API client on local HTTP needs its bearer.
    return { userId, headers: { Authorization: "Bearer " + accessToken } };
  }
  async function accepted(token: string, late: boolean) {
    const prefix = "/api/v1/time-polls/" + token;
    const location = "/web/plans/" + token;
    await guest.goto("/time-polls/" + token);
    await guest.locator("#poll-nickname").fill("阿羽");
    await guest.getByTestId("time-poll-cell-0").click();
    await guest.getByTestId("availability-submit").click();
    await expect(guest.getByText("已提交空闲", { exact: true })).toBeVisible();
    await peer.goto(location);
    await peer.getByTestId("time-poll-cell-0").click();
    await Promise.all([
      peer.waitForResponse(r => r.url().endsWith(prefix + "/response") && r.status() === 200),
      button(peer, "提交我的空闲").click(),
    ]);
    await page.goto(location);
    await button(page, "设置时间与邀请").click();
    await expect(page.getByText("系统最多 20 人，可按需设置更小的上限。")).toBeVisible();
    await page.getByLabel("自定人数上限").check();
    const capacity = page.locator('input[name="capacity"]');
    await expect(capacity).toHaveAttribute("min", "3");
    await expect(capacity).toHaveAttribute("max", "20");
    await capacity.fill("21");
    expect(await capacity.evaluate(el => (el as HTMLInputElement).validity.rangeOverflow)).toBe(true);
    await page.getByLabel("自定人数上限").uncheck();
    const [sent] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(prefix + "/invitations")),
      button(page, "发送邀请").click(),
    ]);
    expect(sent.status()).toBe(200);
    expect((await sent.json()).data.expectedCount).toBe(20);
    const publish = async () => {
      await button(page, "发布最终计划").click();
      await button(page, "返回检查").click();
      expect((await db.timePoll.findUniqueOrThrow({ where: { token } })).phase).toBe("INVITING");
      await button(page, "发布最终计划").click();
      const [published] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith(prefix + "/publish")),
        button(page, "确认发布计划").click(),
      ]);
      expect(published.status()).toBe(200);
    };
    if (late) await publish();
    await guest.reload();
    await button(guest, "确认参加").click();
    await expect(guest.getByRole("status").filter({ hasText: "已确认参加" })).toBeVisible();
    await peer.reload();
    await button(peer, "确认参加").click();
    await expect(button(peer, "已确认参加")).toBeDisabled();
    if (!late) await publish();
    await page.reload();
    await expect(button(page, "下周再办")).toBeVisible();
    const poll = await db.timePoll.findUniqueOrThrow({ where: { token }, include: { calendarEntries: true, invitations: true } });
    expect(poll.firstSharedAt).toBeTruthy();
    expect(poll.phase).toBe("CONFIRMED");
    expect(poll.invitations.filter(i => i.status === "ACCEPTED")).toHaveLength(3);
    expect(poll.calendarEntries.map(e => e.userId).sort()).toEqual([...accounts].sort());
  }
  try {
    const { userId: ownerId, headers } = await signup(page.request);
    const other = await signup(peer.request);
    const saturday = new Date(Date.now() + 2 * 86_400_000);
    saturday.setUTCDate(saturday.getUTCDate() + 6 - saturday.getUTCDay());
    const date = saturday.toISOString().slice(0, 10);
    const made = await page.request.post("/api/v1/time-polls", { headers: { ...headers, "Idempotency-Key": randomUUID() }, data: {
      title: "周末羽毛球", location: "校内体育馆", dates: [date], timeZone: "Europe/Berlin", startMinute: 600, endMinute: 720,
    } });
    expect(made.status()).toBe(201);
    const source: string = (await made.json()).data.token;
    await accepted(source, false);
    await button(page, "下周再办").click();
    await expect(button(page, "免费手动发起")).toBeVisible();
    await expect(button(page, "开启每周草稿")).toHaveCount(0);
    const endpoint = "/api/v1/time-polls/" + source + "/weekly-plan";
    expect((await peer.request.get(endpoint, { headers: other.headers })).status()).toBe(404);
    expect((await guest.request.get(endpoint)).status()).toBe(401);
    const preview = (await (await page.request.get(endpoint, { headers })).json()).data;
    const denied = await page.request.post(endpoint, { headers, data: { action: "ENABLE", occurrenceDate: preview.occurrenceDate } });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).error.code).toBe("PLUS_REQUIRED");

    // A free organizer can cancel without starting a draft and still reach the source plan.
    await button(page, "免费手动发起").click();
    const editor = page.getByTestId("activity-create-editor");
    await expect(editor).toBeVisible();
    await button(page, "返回计划").click();
    await expect(page).toHaveURL(baseURL + "/web/plans");
    await expect(editor).toHaveCount(0);
    expect(await db.timePoll.count({ where: { creatorId: ownerId } })).toBe(1);
    await button(page, "已确定").click();
    const sourceCard = page.locator('a[href="/web/plans/' + source + '"]');
    await expect(sourceCard).toContainText("周末羽毛球");
    await sourceCard.click();
    await button(page, "下周再办").click();
    await button(page, "免费手动发起").click();
    const manualTitle = "免费手动发起的球局";
    await editor.getByPlaceholder("想约大家做什么？").fill(manualTitle);
    const [manualResponse] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/api/v1/time-polls") && r.request().method() === "POST"),
      page.getByTestId("activity-create-submit").click(),
    ]);
    expect(manualResponse.status()).toBe(201);
    const manualToken: string = (await manualResponse.json()).data.token;
    expect(manualToken).toBeTruthy();
    expect(manualToken).not.toBe(source);
    await expect(page).toHaveURL(baseURL + "/web/plans/" + manualToken);
    await expect(page.getByRole("dialog").getByRole("textbox").first()).toHaveValue(new RegExp(manualToken + "$"));
    await button(page, "关闭").click();
    await expect(page.getByRole("heading", { name: manualTitle, exact: true }).first()).toBeVisible();
    const manual = await db.timePoll.findUniqueOrThrow({ where: { token: manualToken }, include: { _count: true } });
    expect(manual).toMatchObject({ creatorId: ownerId, title: manualTitle, phase: "COLLECTING", firstSharedAt: null });
    expect(manual._count.invitations + manual._count.responses + manual._count.guests + manual._count.calendarEntries).toBe(0);
    expect(await db.weeklyPlan.count({ where: { source: { creatorId: ownerId } } })).toBe(0);
    expect(await db.timePoll.count({ where: { creatorId: ownerId } })).toBe(2);
    // Keep the original two-week assertions independent of the additional free plan.
    await page.goto("/web/plans/" + source);
    await expect(button(page, "下周再办")).toBeVisible();
    await db.timePoll.delete({ where: { id: manual.id, creatorId: ownerId } });

    // Isolated fixture exercises entitlement consumption, not an Apple purchase.
    await db.userMembership.create({ data: { userId: ownerId, plusExpiresAt: new Date(Date.now() + 30 * 86_400_000) } });
    await page.reload();
    // During a rolling upgrade the old server may omit the snapshot. Keep
    // the plan visible and allow a fresh read without a date-only write.
    await page.route("**" + endpoint, async route => {
      const response = await route.fetch();
      const body = await response.json();
      delete body.data.revision;
      await route.fulfill({ response, json: body });
    }, { times: 1 });
    await button(page, "下周再办").click();
    await expect(button(page, "重新读取草稿")).toBeVisible();
    await expect(button(page, "开启每周草稿")).toHaveCount(0);
    await expect(button(page, "免费手动发起")).toBeVisible();
    await button(page, "重新读取草稿").click();
    await button(page, "开启每周草稿").click();
    await expect(button(page, "确认创建新计划")).toBeVisible();
    expect(await db.timePoll.count({ where: { creatorId: ownerId } })).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("dialog").screenshot({ path: testInfo.outputPath("weekly-mobile.png") });

    // A membership lapse changes eligibility, even when the week and its
    // decision revision stay the same. Renewal must not revive the prompt.
    await button(page, "跳过本期").click();
    await expect(button(page, "确认跳过")).toBeVisible();
    const refreshEntitlement = async (days: number) => {
      await db.userMembership.update({ where: { userId: ownerId },
        data: { plusExpiresAt: new Date(Date.now() + days * 86_400_000) } });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    };
    await refreshEntitlement(-1);
    await expect(page.getByRole("dialog").getByText(/Plus 已到期/)).toBeVisible();
    await expect(button(page, "确认跳过")).toHaveCount(0);
    await expect(button(page, "跳过本期")).toHaveCount(0);
    await expect(button(page, "停止")).toBeVisible();
    await refreshEntitlement(30);
    await expect(button(page, "跳过本期")).toBeVisible();
    await expect(button(page, "确认跳过")).toHaveCount(0);
    expect(await db.weeklyPlanOccurrence.count({ where: { sourceId: preview.sourceId } })).toBe(0);

    await button(page, "暂停").click();
    await button(page, "恢复每周草稿").click();
    await expect(button(page, "确认创建新计划")).toBeVisible();
    await button(page, "关闭").click();
    const { id } = await db.timePoll.findUniqueOrThrow({ where: { token: source }, select: { id: true } });
    expect(preview.sourceId).toBe(id);
    const notification = weeklyPlanReminder(ownerId, id, preview.occurrenceDate).url;
    await guest.goto(notification);
    await expect(guest).toHaveURL(url => url.pathname === "/web/login" && url.searchParams.get("returnTo") === notification);
    await peer.goto(notification);
    await expect(peer.getByRole("status").filter({ hasText: "每周计划不可用" })).toBeVisible();
    await expect(peer.getByRole("dialog")).toHaveCount(0);
    await page.goto(notification);
    await expect(button(page, "确认创建新计划")).toBeVisible();
    await expect(page).toHaveURL(baseURL + "/web/plans");
    await button(page, "关闭").click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: /查看下周草稿/ }).click();
    await expect(button(page, "确认创建新计划")).toBeVisible();
    await page.getByRole("dialog").screenshot({ path: testInfo.outputPath("weekly-desktop.png") });
    const [confirmed] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST"),
      button(page, "确认创建新计划").click(),
    ]);
    expect(confirmed.status()).toBe(200);
    const second: string = (await confirmed.json()).data.createdPollToken;
    expect(second).toBeTruthy();
    expect(second).not.toBe(source);
    const receipt = await page.request.post(endpoint, { headers, data: { action: "CONFIRM", occurrenceDate: preview.occurrenceDate } });
    expect(receipt.status()).toBe(200);
    expect((await receipt.json()).data.createdPollToken).toBe(second);
    await expect(page).toHaveURL(baseURL + "/web/plans/" + second);
    await expect(button(page, "分享计划")).toBeVisible();
    const poll = await db.timePoll.findUniqueOrThrow({ where: { token: second }, include: { _count: true } });
    expect(poll.firstSharedAt).toBeNull();
    expect(poll._count.invitations + poll._count.responses + poll._count.guests + poll._count.calendarEntries).toBe(0);
    await button(page, "分享计划").click();
    await expect(page.getByRole("dialog").getByRole("textbox").first()).toHaveValue(new RegExp(second + "$"));
    await button(page, "关闭").click();
    await accepted(second, true);
    await button(page, "下周再办").click();
    await button(page, "停止").click();
    await button(page, "确认停止").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await (await page.request.get("/api/v1/me/weekly-plans", { headers })).json()).data.plans).toHaveLength(0);
    expect(await db.timePoll.count({ where: { creatorId: ownerId, phase: "CONFIRMED" } })).toBe(2);

    // Both invitees withdraw from week one only. The second invitation and
    // calendar entries must still qualify this organizer on both API paths.
    await guest.goto("/time-polls/" + source);
    guest.once("dialog", dialog => dialog.dismiss());
    await button(guest, "取消参加").click();
    await expect(button(guest, "取消参加")).toBeVisible();
    guest.once("dialog", dialog => dialog.accept());
    await button(guest, "取消参加").click();
    await expect(button(guest, "已婉拒")).toBeDisabled();
    await peer.goto("/web/plans/" + source);
    peer.once("dialog", dialog => dialog.accept());
    const [withdrawal] = await Promise.all([
      peer.waitForResponse(r => r.url().endsWith("/invitation-response") && r.request().method() === "PUT"),
      button(peer, "这次不参加").click(),
    ]);
    expect(withdrawal.status()).toBe(200);
    expect(await db.calendarEntry.count({ where: { timePollId: id } })).toBe(1);
    expect(await db.calendarEntry.count({ where: { timePollId: poll.id } })).toBe(2);

    await page.reload();
    await button(page, "下周再办").click();
    const [restart] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "POST"),
      button(page, "开启每周草稿").click(),
    ]);
    expect(restart.status()).toBe(200);
    await expect(button(page, "暂停")).toBeVisible();
    const reloaded = await page.request.get("/api/v1/me/weekly-plans", { headers });
    expect((await reloaded.json()).data.plans).toMatchObject([{ sourceId: id, status: "ACTIVE" }]);
    // Repeat with the child token used by the native sheet, including a retry.
    const childEndpoint = "/api/v1/time-polls/" + second + "/weekly-plan";
    const current = (await restart.json()).data.plan;
    const send = (action: string, expectedRevision?: string) => page.request.post(childEndpoint, {
      headers, data: { action, occurrenceDate: current.occurrenceDate, expectedRevision },
    });
    const stopped = await send("STOP", current.revision);
    expect(stopped.status()).toBe(200);
    const last = (await stopped.json()).data.plan;
    expect(last).toMatchObject({ sourceId: id, status: "STOPPED" });
    const outdated = await send("ENABLE");
    expect(outdated.status()).toBe(409);
    expect((await outdated.json()).error).toMatchObject({ code: "STATE_CONFLICT", message: expect.stringContaining("Update SideSeat") });
    const restarted = await send("ENABLE", last.revision);
    expect(restarted.status()).toBe(200);
    const active = (await restarted.json()).data.plan;
    expect(active).toMatchObject({ sourceId: id, status: "ACTIVE" });
    expect(active.revision).not.toBe(current.revision);
    const retry = await send("ENABLE", last.revision);
    expect(retry.status()).toBe(200);
    expect((await retry.json()).data.plan.revision).toBe(active.revision);
    expect((await send("STOP")).status()).toBe(409);
    expect((await send("STOP", current.revision)).status()).toBe(409);
    expect(await db.timePoll.count({ where: { creatorId: ownerId } })).toBe(2);
    expect(await db.weeklyPlan.count({ where: { source: { creatorId: ownerId } } })).toBe(1);
  } finally {
    await Promise.all([peer.close(), guest.close()]);
    await db.user.deleteMany({ where: { id: { in: accounts }, username: { startsWith: "weeklyqa_" } } });
    await db.$disconnect();
  }
});
