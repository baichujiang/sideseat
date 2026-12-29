import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, type Page } from "@playwright/test";

export async function checkDirectReadReconnect(
  page: Page, db: PrismaClient, ids: string[], userId: string, legacy: boolean,
) {
  const peer = await db.user.create({ data: {
    username: "qa_reconnect_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
    school: "TUM", onboardingComplete: true, verifiedStudent: true,
  } });
  ids.push(peer.id);
  const [userAId, userBId] = [userId, peer.id].sort();
  const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
  const incoming = () => db.message.create({ data: { connectionId: id, senderId: peer.id, body: "Offline note" } });
  const first = await incoming();
  const cursor = async () => {
    const row = await db.connection.findUniqueOrThrow({ where: { id } });
    return userAId === userId ? row.readByAMessageId : row.readByBMessageId;
  };
  const path = (legacy ? "/api/connections/" : "/api/v1/connections/") + id + "/read";
  const receipts: string[] = [];
  let outage = true;
  await page.route("**" + path, route => {
    receipts.push(route.request().postDataJSON().lastReadMessageId);
    if (!outage) return route.continue();
    if (receipts.length === 1) return route.abort("internetdisconnected");
    return route.fulfill({ status: 503, json: { error: { code: "DATABASE_UNAVAILABLE", message: "Unavailable" } } });
  });
  await page.goto((legacy ? "/connections/" : "/web/messages?chat=") + id);
  await expect.poll(() => receipts.length).toBe(3);
  // A normal foreground refresh of the same visible message must not
  // restart an exhausted retry window.
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.waitForTimeout(1700);
  expect(receipts).toEqual([first.id, first.id, first.id]);
  expect(await cursor()).toBeNull();

  // Restore connectivity while hidden. Do not fetch a different target
  // or acknowledge this message until the user returns.
  outage = false;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
  });
  await page.waitForTimeout(300);
  expect(receipts).toHaveLength(3);
  expect(await cursor()).toBeNull();
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(cursor).toBe(first.id);
  expect(receipts).toEqual([first.id, first.id, first.id, first.id]);
  await page.unroute("**" + path);

  let attempts = 0;
  if (legacy) {
    // Close the live stream before seeding the next page, otherwise a
    // real-time arrival could be acknowledged before the older form opens.
    await page.goto("about:blank");
    await incoming();
    await page.route("**" + path, route => {
      attempts++;
      return route.continue({ postData: "{}" });
    });
    await page.goto("/connections/" + id);
    await expect(page.getByRole("status").filter({ hasText: /同步已读状态|sync read status/i })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(1700);
    expect(attempts).toBe(1);
  } else {
    const retried: string[] = [];
    await page.route("**" + path, route => {
      retried.push(route.request().postDataJSON().lastReadMessageId);
      return route.abort("internetdisconnected");
    });
    const second = await incoming();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText("未能同步已读状态，请重试。", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "返回聊天列表" }).click();
    await expect(page.locator(".sw-chat-scroll")).toHaveCount(0);
    expect([...new Set(retried)]).toEqual([second.id]);
    const before = retried.length;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(1700);
    expect(retried).toHaveLength(before);
  }
  expect(await cursor()).toBe(first.id);
}
