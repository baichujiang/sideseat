import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

assertLocalTestDatabase();
test.use({ locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 390, height: 844 } });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const post = (page: Page, path: string) => page.waitForResponse(response =>
  response.request().method() === "POST" && new URL(response.url()).pathname === path);

test("two verified classmates go from a public intention to a greeting, a reply, chat and a plan on both calendars", async ({ page, browser, request, baseURL }) => {
  test.setTimeout(180_000);
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(new URL(baseURL!).hostname);
  const config = await request.get("/api/v1/client-config");
  expect(config.status()).toBe(200);
  expect((await config.json()).data.features, "The launch server must support the current Together form").toMatchObject({
    v2WeeklyIntent: true, v2MutualOpportunity: true, v2FlexibleTiming: true,
    v2AutomaticMatching: true, v2ExploreIntents: true,
  });
  const db = new PrismaClient();
  const visitor = await browser.newPage({ baseURL, locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 390, height: 844 } });
  const ids: string[] = [];
  async function register(client: Page) {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const username = "qa_together_" + suffix;
    await client.goto("/api/v1/client-config");
    const account = await client.evaluate(async body => {
      const result = await fetch("/api/auth/signup", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return { status: result.status, id: (await result.json()).data?.userId as string };
    }, { username, displayName: "同学" + suffix.slice(0, 6), password: "QA-" + randomUUID() + "!",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3 });
    expect(account.status).toBe(201);
    ids.push(account.id);
    // The local fixture supplies only the student verification prerequisite. No campus mail is sent.
    await db.user.update({ where: { id: account.id, username }, data: {
      verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
    } });
    return account.id;
  }
  try {
    const ownerId = await register(page), visitorId = await register(visitor);
    const activity = "图书馆复习 " + randomUUID().slice(0, 6);
    await page.goto("/web/together");
    await page.getByText("添加意愿", { exact: true }).click();
    const modal = page.getByRole("dialog");
    await modal.getByRole("button", { name: "一起学习" }).click();
    await modal.locator("input[name=detail]").fill(activity);
    const visibility = modal.locator("input[name=visible]");
    await expect(visibility).not.toBeChecked();
    await visibility.check();
    const [create] = await Promise.all([post(page, "/api/v1/me/weekly-intents"), button(page, "发布意愿").click()]);
    expect(create.status()).toBe(201);
    const { intent } = (await create.json()).data;
    expect(intent).toMatchObject({ topic: "STUDY", exploreVisible: true, studyGoal: activity });

    await visitor.goto("/web/together");
    await visitor.getByRole("tab", { name: "主动寻找" }).click();
    const card = visitor.getByRole("article").filter({ hasText: activity });
    await expect(card).toHaveCount(1);
    const [contact] = await Promise.all([post(visitor, `/api/v1/explore/intents/${intent.id}/contact`),
      card.getByRole("button", { name: "打个招呼" }).click()]);
    expect(contact.status()).toBe(200);
    const opportunity = (await contact.json()).data;
    const interaction = `/api/v1/me/mutual-opportunities/${opportunity.id}/interaction`;
    const greeting = "我也在准备考试，明天一起复习吗？";
    await visitor.getByRole("dialog").locator("textarea[name=body]").fill(greeting);
    const [sent] = await Promise.all([post(visitor, interaction), button(visitor, "发送招呼").click()]);
    expect(sent.status()).toBe(200);
    expect((await sent.json()).data.messageRequest).toMatchObject({ direction: "OUTGOING", status: "PENDING" });
    const [userAId, userBId] = [ownerId, visitorId].sort();
    expect(await db.connection.count({ where: { userAId, userBId } })).toBe(0);

    await page.goto("/web/messages");
    await page.getByRole("button", { name: /新招呼/ }).click();
    await page.getByRole("button").filter({ hasText: greeting }).click();
    const reply = "好，明天下午去图书馆吧。";
    await modal.locator("textarea[name=body]").fill(reply);
    const [answered] = await Promise.all([post(page, interaction), button(page, "回复并开始聊天").click()]);
    expect(answered.status()).toBe(200);
    const { connectionId } = (await answered.json()).data.coordination;
    const connection = await db.connection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection).toMatchObject({ userAId, userBId, replyLimitUnlockedAt: expect.any(Date) });
    await expect(page.locator(".sw-chat-scroll").getByText(greeting, { exact: true })).toBeVisible();
    await expect(page.locator(".sw-chat-scroll").getByText(reply, { exact: true })).toBeVisible();

    await visitor.goto("/web/messages");
    await visitor.locator(`a[href="/web/messages?chat=${connectionId}"]`).click();
    await expect(visitor.locator(".sw-chat-scroll").getByText(reply, { exact: true })).toBeVisible();
    const text = "在主入口见。";
    await visitor.getByLabel("聊天消息").fill(text);
    const thread = `/api/v1/connections/${connectionId}`;
    const [written] = await Promise.all([post(visitor, thread + "/messages"), button(visitor, "发送").click()]);
    expect(written.status()).toBe(201);
    await page.reload();
    await expect(page.locator(".sw-chat-scroll").getByText(text, { exact: true })).toBeVisible();

    await button(page, "发起双人计划").click();
    const title = "图书馆双人自习";
    await modal.locator("input[name=title]").fill(title);
    await modal.locator("input[name=location]").fill("主入口");
    const tomorrow = await page.evaluate(() => {
      const date = new Date();
      date.setDate(date.getDate() + 1);
      return new Intl.DateTimeFormat("sv-SE").format(date);
    });
    await modal.locator("input[name=start]").fill(tomorrow + "T14:00");
    await modal.locator("input[name=end]").fill(tomorrow + "T15:00");
    const [proposed] = await Promise.all([post(page, thread + "/plans"), button(page, "发送计划邀请").click()]);
    expect(proposed.status()).toBe(201);
    const { plan } = (await proposed.json()).data;
    expect(plan).toMatchObject({ status: "PENDING", title });
    const where = { planRequestId: plan.id };
    expect(await db.calendarEntry.count({ where })).toBe(0);
    await visitor.reload();
    await visitor.getByRole("button").filter({ hasText: title }).click();
    const [accepted] = await Promise.all([post(visitor, `/api/v1/plans/${plan.id}/accept`), button(visitor, "确认参加").click()]);
    expect(accepted.status()).toBe(200);
    expect((await accepted.json()).data.plan.status).toBe("ACCEPTED");
    const entries = await db.calendarEntry.findMany({ where, include: { companions: true } });
    expect(entries.map(entry => entry.userId).sort()).toEqual([userAId, userBId]);
    for (const entry of entries) {
      expect(entry.companions.map(person => person.userId)).toEqual([entry.userId === ownerId ? visitorId : ownerId]);
      expect(entry.startAt.toISOString()).toBe(plan.startTime);
      expect(entry.endAt.toISOString()).toBe(plan.endTime);
    }
    for (const client of [page, visitor]) {
      await client.goto("/web/plans");
      await button(client, "已确定").click();
      await expect(client.getByRole("heading", { name: title })).toBeVisible();
      await client.goto("/web/calendar");
      await button(client, "日程").click();
      const item = client.locator(".sw-agenda-row").filter({ hasText: title });
      await expect(item).toHaveCount(1);
      await expect(item).toContainText("14:00–15:00");
      await expect(item).toContainText("主入口");
    }
  } finally {
    await visitor.close();
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});
