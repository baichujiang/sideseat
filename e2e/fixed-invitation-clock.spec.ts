import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({
  locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 320, height: 844 },
  browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
});

test("fixed invitation reports the gap once and allows a positive duration across a backwards clock", async ({
  baseURL, browser, page,
}) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  expect(browser.browserType().name()).toBe(process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium");
  const db = new PrismaClient();
  const username = "clock_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let creatorId: string | undefined;
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: "QA-" + randomUUID() + "!", displayName: "主办人",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    creatorId = (await signup.json()).data.userId;
    expect(creatorId).toBeTruthy();
    await page.goto("/web/plans?create=1");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const create = page.getByTestId("activity-create-submit");
    await page.getByPlaceholder("想约大家做什么？").fill("柏林球局");
    for (const field of ["活动类型", "地点", "时间"]) await button("一起商量" + field).click();
    await page.getByLabel("已确定的活动类型").fill("羽毛球");
    await page.getByLabel("已确定的地点").fill("一号球馆");
    await button("调整").click();
    const date = page.locator("input[type=date]");
    const times = page.locator("input[type=time]");
    const lastSunday = (month: number) => {
      const day = new Date(Date.UTC(new Date().getUTCFullYear() + 1, month, 0));
      day.setUTCDate(day.getUTCDate() - day.getUTCDay());
      return day.toISOString().slice(0, 10);
    };
    await date.fill(lastSunday(3));
    await times.first().fill("02:45");
    await times.last().fill("03:30");
    await create.click();
    await expect(page.getByText(/不存在，请更换时间/)).toHaveCount(1);
    await expect(page.locator("[data-clock-gap]")).toBeFocused();
    const fold = lastSunday(10);
    await date.fill(fold);
    await times.last().fill("02:15");
    await expect(page.locator("[data-clock-gap]")).toHaveCount(0);
    const start = page.locator("select[name=startInstant]");
    const end = page.locator("select[name=endInstant]");
    await expect(start).toHaveValue("");
    await expect(end).toHaveValue("");
    await start.selectOption({ index: 2 });
    await end.selectOption({ index: 1 });
    await create.click();
    await expect(page.getByText(/结束时间需要晚于开始时间/)).toBeVisible();
    expect(await db.timePoll.count({ where: { creatorId } })).toBe(0);
    await start.selectOption({ index: 1 });
    await end.selectOption({ index: 2 });
    const response = page.waitForResponse(r => r.url().endsWith("/api/v1/time-polls") && r.request().method() === "POST");
    await create.click();
    expect((await response).status()).toBe(201);
    await expect(page.getByRole("dialog")).toBeVisible();
    const polls = await db.timePoll.findMany({ where: { creatorId } });
    expect(polls).toHaveLength(1);
    expect(polls[0]).toMatchObject({
      timeZone: "Europe/Berlin", phase: "INVITING", durationMinutes: 30,
      chosenStart: new Date(fold + "T00:45:00Z"), chosenEnd: new Date(fold + "T01:15:00Z"),
    });
  } finally {
    if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
    await db.$disconnect();
  }
});
