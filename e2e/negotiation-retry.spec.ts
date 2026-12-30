import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

assertLocalTestDatabase();
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", timezoneId: "Europe/Berlin", viewport: { width: 390, height: 844 } });

const db = new PrismaClient();
const ids: string[] = [];
const button = (page: Page, name: string) => page.getByRole("dialog").getByRole("button", { name, exact: true });
test.beforeEach(({ baseURL }) => {
  test.setTimeout(150_000);
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
});
test.afterEach(async () => { await db.user.deleteMany({ where: { id: { in: ids.splice(0) } } }); });
test.afterAll(async () => { await db.$disconnect(); });

async function register(page: Page) {
  const username = "qa_pair_" + randomUUID().replaceAll("-", "").slice(0, 10);
  const response = await page.request.post("/api/auth/signup", { data: {
    username, displayName: "同学" + username.slice(-4), password: "QA-" + randomUUID() + "!",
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

async function pair(page: Page, browser: Browser, baseURL: string) {
  const ownerId = await register(page);
  const peer = await browser.newPage({ baseURL, locale: "zh-CN" });
  try {
    const peerId = await register(peer);
    const [userAId, userBId] = [ownerId, peerId].sort();
    const { id } = await db.connection.create({ data: { userAId, userBId, replyLimitUnlockedAt: new Date() } });
    return { peer, id, ownerId, peerId, chat: "/web/messages?chat=" + id, path: "/api/v1/connections/" + id + "/plans" };
  } catch (cause) {
    await peer.close();
    throw cause;
  }
}

async function dropFirstReceipt(page: Page, path: string) {
  const keys: string[] = [];
  await page.route("**" + path, async route => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort();
  });
  return keys;
}

async function proposal(page: Page, path: string, title: string) {
  const start = Date.now() + 3 * 86400_000;
  const response = await page.request.post(path, {
    headers: { "Idempotency-Key": randomUUID() },
    data: { title, startTime: new Date(start).toISOString(), endTime: new Date(start + 3600_000).toISOString() },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).data.plan.id as string;
}

test("lost invitation receipt never creates two identical chat plans", async ({ page, browser, baseURL }) => {
  const { peer, id, chat, path } = await pair(page, browser, baseURL!);
  try {
    await page.goto(chat);
    await page.getByRole("button", { name: "发起双人计划", exact: true }).click();
    const modal = page.getByRole("dialog");
    await modal.locator("input[name=title]").fill("周三一起复习");
    const keys = await dropFirstReceipt(page, path);
    await button(page, "发送计划邀请").click();
    await expect(modal.getByRole("alert")).toBeVisible();
    expect(keys).toHaveLength(1);
    expect(await db.planRequest.count({ where: { connectionId: id } })).toBe(1);
    await modal.locator("input[name=title]").fill("未送达的改动");
    let editedKey: string | null = null;
    await page.route("**" + path, async route => {
      editedKey = await route.request().headerValue("Idempotency-Key");
      await route.abort();
    }, { times: 1 });
    await button(page, "发送计划邀请").click();
    await expect.poll(() => editedKey).toBeTruthy();
    await expect(button(page, "发送计划邀请")).toBeEnabled();
    expect(editedKey).not.toBe(keys[0]);
    await modal.locator("input[name=title]").fill("周三一起复习");
    await button(page, "发送计划邀请").click();
    await expect(modal).toHaveCount(0);
    expect(await db.planRequest.count({ where: { connectionId: id } })).toBe(1);
    expect(await db.message.count({ where: { connectionId: id, type: "PLAN_REQUEST_CARD" } })).toBe(1);
    expect(keys[0]).toBeTruthy();
    expect(keys).toEqual([keys[0], keys[0]]);
  } finally { await peer.close(); }
});

for (const action of ["accept", "decline", "cancel"] as const) {
  test("lost " + action + " receipt preserves one choice and both calendars", async ({ page, browser, baseURL }) => {
    const { peer, path, chat, ownerId, peerId } = await pair(page, browser, baseURL!);
    try {
      const title = "晚间一起复习";
      const planId = await proposal(page, path, title);
      const actor = action === "cancel" ? page : peer;
      await actor.goto(chat);
      await actor.locator(".sw-chat-plan").filter({ hasText: title }).first().click();
      if (action === "cancel") await button(actor, "撤回邀请").click();
      const label = action === "accept" ? "确认参加" : action === "decline" ? "婉拒" : "确认取消计划";
      const keys = await dropFirstReceipt(actor, "/api/v1/plans/" + planId + "/" + action);
      await button(actor, label).click();
      const modal = actor.getByRole("dialog");
      await expect(modal.getByRole("alert")).toBeVisible();
      expect(keys).toHaveLength(1);
      await button(actor, label).click();
      await expect(modal).toHaveCount(0, { timeout: 5000 });
      expect(keys[0]).toBeTruthy();
      expect(keys).toEqual([keys[0], keys[0]]);
      const plan = await db.planRequest.findUniqueOrThrow({ where: { id: planId } });
      expect(plan.status).toBe(action === "accept" ? "ACCEPTED" : action === "decline" ? "DECLINED" : "CANCELED");
      const entries = await db.calendarEntry.findMany({ where: { planRequestId: planId, projectionStatus: "ACTIVE" } });
      expect(entries.map(entry => entry.userId).sort()).toEqual(action === "accept" ? [ownerId, peerId].sort() : []);
    } finally { await peer.close(); }
  });
}

test("the pending withdrawal cannot cancel a meeting accepted on the other device", async ({ page, browser, baseURL }) => {
  const { peer, path, ownerId, peerId } = await pair(page, browser, baseURL!);
  try {
    const title = "确认前撤回";
    const planId = await proposal(page, path, title);
    await page.goto("/web/plans");
    await page.locator("button.sw-plan-card").filter({ hasText: title }).click();
    await button(page, "撤回邀请").click();
    const endpoint = "/api/v1/plans/" + planId;
    // The other device wins after the sender has pressed Withdraw, before
    // that request reaches the server. No periodic refresh can prevent this.
    await page.route("**" + endpoint + "/cancel", async route => {
      expect(route.request().postDataJSON().expectedStatus).toBe("PENDING");
      const accepted = await peer.request.post(endpoint + "/accept", { headers: { "Idempotency-Key": randomUUID() } });
      expect(accepted.status()).toBe(200);
      await route.continue();
    }, { times: 1 });
    const result = page.waitForResponse(response => response.url().endsWith(endpoint + "/cancel"));
    await button(page, "确认取消计划").click();
    expect((await result).status()).toBe(409);
    const modal = page.getByRole("dialog");
    await expect(modal.getByText("已确定", { exact: true })).toBeVisible();
    await expect(modal.getByRole("status")).toContainText("计划状态已变化");
    await expect(button(page, "确认取消计划")).toHaveCount(0);
    await expect(button(page, "取消计划")).toHaveCount(0);
    const bookings = await db.calendarEntry.findMany({ where: { planRequestId: planId, projectionStatus: "ACTIVE" } });
    expect(bookings.map(entry => entry.userId).sort()).toEqual([ownerId, peerId].sort());
    expect(await db.planCancellationNotice.count({ where: { planId } })).toBe(0);
    // A separate decision made with the new status should still work.
    await button(page, "关闭").click();
    await page.getByRole("button", { name: "已确定", exact: true }).click();
    await page.locator("button.sw-plan-card").filter({ hasText: title }).click();
    await button(page, "取消计划").click();
    const confirmed = page.waitForResponse(response => response.url().endsWith(endpoint + "/cancel"));
    await button(page, "确认取消计划").click();
    const response = await confirmed;
    expect(response.request().postDataJSON().expectedStatus).toBe("ACCEPTED");
    expect(response.status()).toBe(200);
    expect(await db.calendarEntry.count({ where: { planRequestId: planId, projectionStatus: "ACTIVE" } })).toBe(0);
    expect(await db.planCancellationNotice.count({ where: { planId } })).toBe(1);
  } finally { await peer.close(); }
});

test("a counter on the other device retires the old open proposal and only the new time is booked", async ({ page, browser, baseURL }) => {
  const { peer, path, chat, ownerId, peerId } = await pair(page, browser, baseURL!);
  try {
    const title = "初次提议";
    const planId = await proposal(page, path, title);
    await page.goto(chat);
    await page.locator(".sw-chat-plan").filter({ hasText: title }).click();
    await button(page, "撤回邀请").click();
    const startTime = new Date(Date.now() + 4 * 86400_000);
    const endTime = new Date(startTime.getTime() + 3600000);
    const counter = await peer.request.post("/api/v1/plans/" + planId + "/counter", {
      headers: { "Idempotency-Key": randomUUID() },
      data: { title: "改到周末", location: "图书馆", startTime: startTime.toISOString(), endTime: endTime.toISOString() },
    });
    expect(counter.ok()).toBe(true);
    const nextId = (await counter.json()).data.plan.id as string;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const modal = page.getByRole("dialog");
    await expect(modal.getByText("已提议调整", { exact: true })).toBeVisible();
    await expect(button(page, "确认取消计划")).toHaveCount(0);
    await button(page, "关闭").click();
    await page.locator(".sw-chat-plan").filter({ hasText: "改到周末" }).first().click();
    await button(page, "确认参加").click();
    await expect(modal).toHaveCount(0);
    const bookings = await db.calendarEntry.findMany({ where: {
      planRequestId: { in: [planId, nextId] }, projectionStatus: "ACTIVE",
    } });
    expect(bookings.map(entry => entry.userId).sort()).toEqual([ownerId, peerId].sort());
    for (const entry of bookings) expect(entry).toMatchObject({ planRequestId: nextId, startAt: startTime, endAt: endTime, location: "图书馆" });
  } finally { await peer.close(); }
});

test("editing a failed invitation and starting another one use new keys", async ({ page, browser, baseURL }) => {
  const { peer, id, path, chat } = await pair(page, browser, baseURL!);
  try {
    await page.goto(chat);
    const open = page.getByRole("button", { name: "发起双人计划", exact: true });
    const modal = page.getByRole("dialog");
    const title = modal.locator("input[name=title]");
    const send = button(page, "发送计划邀请");
    const keys: string[] = [];
    await page.route("**" + path, route => {
      keys.push(route.request().headers()["idempotency-key"]);
      return keys.length === 1 ? route.abort() : route.continue();
    });
    await open.click();
    await title.fill("第一次草稿");
    await send.click();
    await expect(modal.getByRole("alert")).toBeVisible();
    await title.fill("修改后");
    await send.click();
    await expect(modal).toHaveCount(0);
    await open.click();
    await title.fill("修改后");
    await send.click();
    await expect(modal).toHaveCount(0);
    expect(new Set(keys).size).toBe(3);
    expect(await db.planRequest.count({ where: { connectionId: id, title: "修改后" } })).toBe(2);
  } finally { await peer.close(); }
});

test("switching from an undelivered acceptance to decline is a new choice", async ({ page, browser, baseURL }) => {
  const { peer, path, chat } = await pair(page, browser, baseURL!);
  try {
    const planId = await proposal(page, path, "先确认再婉拒");
    await peer.goto(chat);
    await peer.locator(".sw-chat-plan").first().click();
    const keys: string[] = [];
    await peer.route("**/api/v1/plans/" + planId + "/accept", route => {
      keys.push(route.request().headers()["idempotency-key"]);
      return route.abort();
    });
    await peer.route("**/api/v1/plans/" + planId + "/decline", route => {
      keys.push(route.request().headers()["idempotency-key"]);
      return route.continue();
    });
    await button(peer, "确认参加").click();
    await expect(peer.getByRole("dialog").getByRole("alert")).toBeVisible();
    await button(peer, "婉拒").click();
    await expect(peer.getByRole("dialog")).toHaveCount(0);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect((await db.planRequest.findUniqueOrThrow({ where: { id: planId } })).status).toBe("DECLINED");
    expect(await db.calendarEntry.count({ where: { planRequestId: planId } })).toBe(0);
  } finally { await peer.close(); }
});

test("an account change discards the original invitation and never retries on the new login", async ({ page, browser, baseURL }) => {
  const { peer, id, path, chat } = await pair(page, browser, baseURL!);
  try {
    await page.goto(chat);
    await page.getByRole("button", { name: "发起双人计划", exact: true }).click();
    const modal = page.getByRole("dialog");
    await modal.locator("input[name=title]").fill("原账号的邀请");
    const keys = await dropFirstReceipt(page, path);
    await button(page, "发送计划邀请").click();
    await expect(modal.getByRole("alert")).toBeVisible();
    // Sign in independently in the same browser without refreshing the form.
    await register(page);
    await button(page, "发送计划邀请").click();
    await expect(page.getByTestId("workspace-closed")).toBeVisible();
    await expect(modal).toHaveCount(0);
    expect(await db.planRequest.count({ where: { connectionId: id } })).toBe(1);
    expect(keys).toHaveLength(2);
  } finally { await peer.close(); }
});
