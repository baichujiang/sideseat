import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({ locale: "zh-CN" });

test("publishing on another device closes the old cancellation prompt without deleting either calendar", async ({ baseURL, page, request }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const accounts: { id: string; username: string }[] = [];
  async function signUp(client: APIRequestContext, displayName: string) {
    const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
    const result = await client.post("/api/auth/signup", { data: {
      username, password: "QA-" + randomUUID() + "!", displayName,
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(result.status()).toBe(201);
    const { userId, accessToken } = (await result.json()).data;
    accounts.push({ id: userId, username });
    return { Authorization: "Bearer " + accessToken };
  }

  try {
    const owner = await signUp(page.request, "主办人");
    const peer = await signUp(request, "小安");
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const created = await page.request.post("/api/v1/time-polls", {
      headers: { ...owner, "Idempotency-Key": randomUUID() },
      data: {
        title: "球局", timeZone: "UTC", dates: [day], startMinute: 540, endMinute: 600,
        planningMode: "FIXED", fixedStart: day + "T09:00:00Z", durationMinutes: 60, expectedCount: 2,
        collaboration: { activity: false, location: false, time: false, activityType: "网球", activityOptions: [], locationOptions: [] },
      },
    });
    expect(created.status()).toBe(201);
    const { token, invitationVersion: version, phase } = (await created.json()).data;
    expect(phase).toBe("INVITING");
    const path = "/api/v1/time-polls/" + token;
    const joined = await request.put(path + "/invitation-response", {
      headers: peer, data: { version, status: "ACCEPTED", expectedReplyRevision: "none" },
    });
    expect(joined.status()).toBe(200);
    const { id: timePollId } = await db.timePoll.findUniqueOrThrow({ where: { token }, select: { id: true } });
    const calendars = async () => (await db.calendarEntry.findMany({ where: { timePollId },
      select: { userId: true } })).map(row => row.userId).sort();
    expect(await calendars()).toEqual([]);

    await page.goto("/web/plans/" + token);
    const open = page.getByRole("button", { name: "取消计划", exact: true });
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "确认取消", exact: true });
    const cancellations: unknown[] = [];
    page.on("request", sent => {
      if (sent.url().endsWith(path + "/cancel") && sent.method() === "POST") cancellations.push(sent.postDataJSON());
    });
    await open.click();
    await expect(confirm).toBeVisible();

    // The organizer publishes elsewhere, keeping the same invitation version.
    const published = await page.request.post(path + "/publish", { headers: owner, data: { version } });
    expect(published.status()).toBe(200);
    const refreshed = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === "GET");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const loaded = await refreshed;
    expect(loaded.status()).toBe(200);
    expect((await loaded.json()).data).toMatchObject({ phase: "CONFIRMED", invitationVersion: version });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "这次，我们约好了。", exact: true })).toBeVisible();
    expect(cancellations).toEqual([]);
    expect(await calendars()).toEqual(accounts.map(account => account.id).sort());

    await open.click();
    const cancelled = page.waitForResponse(r => r.url().endsWith(path + "/cancel") && r.request().method() === "POST");
    await confirm.click();
    expect((await cancelled).status()).toBe(200);
    expect(cancellations).toEqual([{ version, expectedPhase: "CONFIRMED" }]);
    await expect(page).toHaveURL(/\/web\/plans$/);
    expect(await calendars()).toEqual([]);
    expect((await db.timePoll.findUniqueOrThrow({ where: { token }, select: { phase: true } })).phase).toBe("CANCELLED");
  } finally {
    try { for (const account of accounts) await db.user.deleteMany({ where: account }); }
    finally { await db.$disconnect(); }
  }
});
