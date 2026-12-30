import { randomUUID } from "node:crypto";
import { test as base, expect, type APIRequestContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const test = base.extend<{ chats: { db: PrismaClient; first: string; second: string; owner: string } }>({
  chats: async ({ baseURL, page, request }, provide) => {
    assertLocalTestDatabase();
    const url = new URL(process.env.DATABASE_URL!);
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    expect(["postgres:", "postgresql:"]).toContain(url.protocol);
    expect(url.pathname).toMatch(/_test$/);
    expect([...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key))).toBe(true);
    const db = new PrismaClient();
    const users: string[] = [], threads: string[] = [];
    async function register(client: APIRequestContext) {
      const username = "qa_chat_" + randomUUID().replaceAll("-", "").slice(0, 10);
      const response = await client.post("/api/auth/signup", { data: {
        username, displayName: "同学" + username.slice(-4), password: "QA-" + randomUUID() + "!",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(response.status()).toBe(201);
      const id: string = (await response.json()).data.userId;
      users.push(id);
      await db.user.update({ where: { id, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      return id;
    }
    try {
      const owner = await register(page.request);
      const peer = await register(request);
      const other = await db.user.create({ data: {
        username: "qa_other_" + randomUUID().slice(0, 8), hashedPassword: "isolated",
        nickname: "另一位同学", school: "TUM", onboardingComplete: true, verifiedStudent: true,
      } });
      users.push(other.id);
      for (const id of [peer, other.id]) {
        const [userAId, userBId] = [owner, id].sort();
        const chat = await db.connection.create({ data: { userAId, userBId } });
        threads.push(chat.id);
      }
      const [first, second] = threads;
      await db.message.create({ data: { senderId: other.id, connectionId: second, body: "第二段对话" } });
      await provide({ db, first, second, owner });
    } finally {
      try {
        await db.apiIdempotencyRecord.deleteMany({ where: { scope: {
          in: threads.flatMap(id => ["native-direct-message:" + id, "native-connection-block:" + id]),
        } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
        await db.chatRealtimeEvent.deleteMany({ where: { conversationId: { in: threads } } });
      } finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", viewport: { width: 390, height: 844 } });

const path = (id: string) => "/api/v1/connections/" + id + "/messages";
const input = (page: Page) => page.getByRole("textbox", { name: "聊天消息", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const retry = (page: Page) => button(page, "重试原消息");
async function switchTo(page: Page, id: string) {
  await page.getByRole("link", { name: "返回聊天列表" }).click();
  await page.locator('.sw-conversation[href="/web/messages?chat=' + id + '"]').click();
  await expect(page.locator(".sw-chat-header h2")).toBeVisible();
  await expect(page).toHaveURL(new RegExp("chat=" + id + "$"));
}
async function submit(page: Page, id: string, label = "发送") {
  const result = page.waitForResponse(r => r.url().endsWith(path(id)) && r.request().method() === "POST");
  await button(page, label).click();
  return result;
}

test("lost receipt and reply limit keep the correct draft and retry when switching contacts", async ({ chats, page, request }) => {
  const { db, first, second, owner } = chats;
  await page.goto("/web/messages?chat=" + first);
  await expect(page.locator(".sw-chat-header h2")).toBeVisible();
  const keys: string[] = [];
  await page.route("**" + path(first), async route => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("failed");
  });
  await input(page).fill("图书馆门口见");
  await button(page, "发送").click();
  await expect(retry(page)).toBeVisible();
  await input(page).fill("我带笔记");
  await switchTo(page, second);
  await expect(input(page)).toHaveValue("");
  await expect(retry(page)).toHaveCount(0);
  await input(page).fill("另一份草稿");
  await switchTo(page, first);
  await expect(input(page)).toHaveValue("我带笔记");
  const replay = await submit(page, first, "重试原消息");
  expect(replay.status()).toBe(201);
  expect(replay.headers()["idempotency-replayed"]).toBe("true");
  expect(keys).toEqual([expect.any(String), keys[0]]);
  await expect(input(page)).toHaveValue("我带笔记");
  expect((await submit(page, first)).status()).toBe(201);
  await expect(input(page)).toHaveValue("");
  await input(page).fill("还有一支笔");
  const blocked = await submit(page, first);
  expect(blocked.status()).toBe(403);
  expect((await blocked.json()).error.code).toBe("PEER_REPLY_REQUIRED");
  await expect(retry(page)).toBeVisible();
  await input(page).fill("下一条还没写完");
  await switchTo(page, second);
  await expect(input(page)).toHaveValue("另一份草稿");
  await expect(retry(page)).toHaveCount(0);
  const reply = await request.post(path(first), {
    headers: { "Idempotency-Key": randomUUID() }, data: { type: "TEXT", body: "好的" },
  });
  expect(reply.status()).toBe(201);
  await switchTo(page, first);
  await expect(input(page)).toHaveValue("下一条还没写完");
  expect((await submit(page, first, "重试原消息")).status()).toBe(201);
  await expect(retry(page)).toHaveCount(0);
  await expect(input(page)).toHaveValue("下一条还没写完");
  const sent = await db.message.findMany({ where: { senderId: owner }, orderBy: { createdAt: "asc" } });
  expect(sent.map(row => [row.connectionId, row.body])).toEqual(
    ["图书馆门口见", "我带笔记", "还有一支笔"].map(text => [first, text]),
  );
});

for (const committed of [false, true]) {
  test(committed ? "a committed send interrupted by a contact switch stays distinct from a new identical draft"
    : "leaving during a send preserves its retry even after sending the next draft", async ({ chats, page, request }) => {
    const { db, first, second, owner } = chats;
    const opening = await request.post(path(first), {
      headers: { "Idempotency-Key": randomUUID() }, data: { type: "TEXT", body: "第一段对话" },
    });
    expect(opening.status()).toBe(201);
    await page.goto("/web/messages?chat=" + first);
    await expect(page.locator(".sw-chat-header h2")).toBeVisible();
    const attempts: { key: string; body: string }[] = [];
    const original = "第一份消息";
    const next = committed ? original : "第二份消息";
    const unsent = committed ? original : "第三份草稿";
    let captured = false;
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    await page.route("**" + path(first), async route => {
      attempts.push({ key: route.request().headers()["idempotency-key"], body: route.request().postDataJSON().body });
      if (attempts.length > 1) return route.continue();
      if (committed) expect((await route.fetch()).status()).toBe(201);
      captured = true;
      await paused;
      await route.abort("failed");
    });
    try {
      await input(page).fill(original);
      await button(page, "发送").click();
      await expect.poll(() => captured).toBe(true);
      await input(page).clear();
      await input(page).fill(next);
      await switchTo(page, second);
      await expect(input(page)).toHaveValue("");
      await expect(retry(page)).toHaveCount(0);
    } finally { release(); }
    await switchTo(page, first);
    await expect(input(page)).toHaveValue(next);
    await expect(retry(page)).toBeVisible();
    expect((await submit(page, first)).status()).toBe(201);
    await expect(input(page)).toHaveValue("");
    await input(page).fill(unsent);
    const retried = await submit(page, first, "重试原消息");
    expect(retried.status()).toBe(201);
    expect(retried.headers()["idempotency-replayed"]).toBe(committed ? "true" : undefined);
    await expect(retry(page)).toHaveCount(0);
    await expect(input(page)).toHaveValue(unsent);
    expect(attempts.map(row => row.body)).toEqual([original, next, original]);
    expect(attempts[2]).toEqual(attempts[0]);
    expect(attempts[1].key).not.toBe(attempts[0].key);
    expect(await db.message.count({ where: { senderId: owner, connectionId: first } })).toBe(2);
    expect(await db.message.count({ where: { senderId: owner, connectionId: second } })).toBe(0);
  });
}

test("foreground read recovery preserves an in-progress Chinese draft across contact switches", async ({ chats, page, request }) => {
  const { db, first, second, owner } = chats;
  const opening = await request.post(path(first), {
    headers: { "Idempotency-Key": randomUUID() }, data: { type: "TEXT", body: "见面地点" },
  });
  expect(opening.status()).toBe(201);
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  });
  let recover = false, recovering = false;
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/connections/" + first + "/read", async route => {
    if (!recover) return route.abort("failed");
    recovering = true;
    await paused;
    await route.continue();
  });
  await page.goto("/web/messages?chat=" + first);
  await expect(page.locator(".sw-chat-scroll").getByText("见面地点", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const issue = page.getByText("未能同步已读状态，请重试。", { exact: true });
  const field = input(page);
  await expect(issue).toBeVisible();
  try {
    await field.fill("未发送的草稿");
    await expect(field).toHaveValue("未发送的草稿");
    await expect(button(page, "发送")).toBeEnabled();
    recover = true;
    await button(page, "重试").click();
    await expect.poll(() => recovering).toBe(true);
    await expect(field).toHaveValue("未发送的草稿");
    await field.press("End");
    await field.evaluate(el => el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
    await page.keyboard.insertText("，图书馆");
    await expect(field).toHaveValue("未发送的草稿，图书馆");
  } finally { release(); }
  await expect(issue).toHaveCount(0);
  // A return key used to confirm Chinese input must never submit the form.
  await field.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "，图书馆" }));
  });
  await expect(field).toHaveValue("未发送的草稿，图书馆");
  await switchTo(page, second);
  await expect(input(page)).toHaveValue("");
  await switchTo(page, first);
  await expect(input(page)).toHaveValue("未发送的草稿，图书馆");
  await expect(retry(page)).toHaveCount(0);
  expect(await db.message.count({ where: { senderId: owner } })).toBe(0);
});

function pause() {
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { resume = resolve; });
  return { waiting, resume };
}
const uploadPath = (id: string) => "/api/connections/" + id + "/chat-images";
const upload = (page: Page, name: string) => page.locator('#web-main form.sw-chat-composer:visible input[type="file"]').setInputFiles({
  name, mimeType: "image/png", buffer: Buffer.from("local mock only"),
});

for (const image of [false, true]) {
  const kind = image ? "upload" : "text";
  test(kind + " 401 hides the workspace immediately and keeps the original retry after verification", async ({ chats, page }) => {
    const { second } = chats;
    await page.goto("/web/messages?chat=" + second);
    await expect(input(page)).toBeEnabled();
    const keys: string[] = [];
    const gate = pause();
    let verifying = false;
    await page.route("**/api/auth/workspace", async route => {
      if (!keys.length) return route.continue();
      expect(route.request().method()).toBe("HEAD");
      verifying = true;
      await gate.waiting;
      await route.continue();
    });
    const target = image ? uploadPath(second) : path(second);
    await page.route("**" + target, async route => {
      keys.push(route.request().headers()["idempotency-key"]);
      if (keys.length === 1) return route.fulfill({ status: 401, json: {
        error: { code: "AUTHENTICATION_REQUIRED", message: "登录待确认" },
      } });
      if (!image) return route.continue();
      // The upload route uses a top-level code for the pre-reply limit.
      if (keys.length === 2) return route.fulfill({ status: 403, json: {
        error: "Wait for a reply", code: "PEER_REPLY_REQUIRED",
      } });
      await route.fulfill({ status: 200, json: { data: { url: "local-image" } } });
    });
    if (image) await page.route("**" + path(second), route =>
      route.fulfill({ status: 201, json: { data: { id: "local-image" } } }));
    const workspace = page.locator("[data-sideseat-session]");
    try {
      await input(page).fill("留在原对话里的文字");
      if (image) await upload(page, "notes.png");
      else await button(page, "发送").click();
      await expect.poll(() => verifying).toBe(true);
      await expect(workspace).toBeHidden();
    } finally { gate.resume(); }
    await expect(workspace).toBeVisible();
    await expect(input(page)).toHaveValue("留在原对话里的文字");
    const again = image ? button(page, "重试原图") : retry(page);
    await again.click();
    if (image) {
      const problem = page.locator("#web-main .sw-chat-panel").getByRole("alert");
      await expect(problem).toContainText("请等对方回复后再发送。");
      await expect(problem).toContainText("notes.png");
      await expect(input(page)).toHaveValue("留在原对话里的文字");
      await again.click();
    }
    await expect.poll(() => keys.length).toBe(image ? 3 : 2);
    await expect(again).toHaveCount(0);
    await expect(input(page)).toHaveValue(image ? "留在原对话里的文字" : "");
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  test(kind + " 404 removes the conversation and cancels a late authorized read", async ({ chats, page }) => {
    const { second, db } = chats;
    const history = page.locator(".sw-chat-scroll");
    await page.goto("/web/messages?chat=" + second);
    await expect(history.getByText("第二段对话", { exact: true })).toBeVisible();
    const previous = pause();
    let captured = false;
    await page.route("**" + path(second) + "?**", async route => {
      if (captured) return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      captured = true;
      await previous.waiting;
      await route.fulfill({ response });
    });
    const stale = page.waitForRequest(r => r.url().includes(path(second) + "?"));
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect.poll(() => captured).toBe(true);
      await db.connection.update({ where: { id: second }, data: { status: "ENDED" } });
      await input(page).fill("此后不应再显示");
      if (image) {
        await page.route("**" + uploadPath(second), route => route.fulfill({
          status: 404, json: { success: false, error: "Connection not found." },
        }));
        await upload(page, "notes.png");
      } else {
        expect((await submit(page, second)).status()).toBe(404);
      }
      await expect(input(page)).toBeDisabled();
      await expect(input(page)).toHaveValue("");
      await expect(history.locator("[data-chat-row]")).toHaveCount(0);
      await expect(button(page, "重试原图")).toHaveCount(0);
      await expect(retry(page)).toHaveCount(0);
    } finally { previous.resume(); }
    const delivered = await (await stale).response();
    if (delivered) await delivered.finished();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(input(page)).toBeDisabled();
    await expect(history.locator("[data-chat-row]")).toHaveCount(0);
    await expect(page.locator(".sw-chat-header h2")).toHaveCount(0);
  });
}

test("a late block cannot leave another contact or interrupt their send", async ({ chats, page }) => {
  const { db, first, second, owner } = chats;
  const block = "/api/v1/connections/" + first + "/block";
  const blockGate = pause(), sendGate = pause();
  let requests = 0, sending = false;
  await page.route("**" + block, async route => {
    requests++;
    await blockGate.waiting;
    await route.continue();
  });
  await page.route("**" + path(second), async route => {
    sending = true;
    await sendGate.waiting;
    await route.continue();
  });
  await page.goto("/web/messages?chat=" + first);
  try {
    await input(page).fill("留在原对话");
    await button(page, "聊天选项").click();
    await button(page, "屏蔽对方").click();
    await button(page, "确认屏蔽").click();
    await expect.poll(() => requests).toBe(1);
    await expect(button(page, "确认屏蔽")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await switchTo(page, second);
    await input(page).fill("带好资料");
    await button(page, "发送").click();
    await expect.poll(() => sending).toBe(true);
    await input(page).fill("第二条先不要发");
    const result = page.waitForResponse(r => r.url().endsWith(block));
    blockGate.resume();
    expect((await result).status()).toBe(201);
    await expect.poll(async () => (await db.connection.findUniqueOrThrow({ where: { id: first } })).status)
      .toBe("BLOCKED");
    await expect(button(page, "发送")).toBeDisabled();
  } finally { blockGate.resume(); sendGate.resume(); }
  await expect(page.locator(".sw-chat-scroll").getByText("带好资料", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp("chat=" + second + "$"));
  await expect(input(page)).toHaveValue("第二条先不要发");
  expect(requests).toBe(1);
  expect(await db.message.count({ where: { senderId: owner, connectionId: second } })).toBe(1);
});

test("a later reply limit leaves the earlier retry accessible and image attempts distinguishable", async ({ chats, page }) => {
  const { first, db, owner } = chats;
  await page.goto("/web/messages?chat=" + first);
  const field = input(page);
  await field.fill("第一条");
  expect((await submit(page, first)).status()).toBe(201);
  await expect(field).toHaveValue("");
  const keys: string[] = [];
  await page.route("**" + path(first), async route => {
    keys.push(route.request().headers()["idempotency-key"]);
    if (keys.length > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("failed");
  });
  await field.fill("之前未确认");
  await button(page, "发送").click();
  await expect(retry(page)).toBeVisible();
  await field.fill("受限的第三条");
  expect((await submit(page, first)).status()).toBe(403);
  const problem = page.locator(".sw-chat-panel").getByRole("alert");
  await expect(problem).toContainText("请等对方回复后再发送。");
  await button(page, "上一条待重试消息").click();
  await expect(problem).toContainText("之前未确认");
  const receipt = await submit(page, first, "重试原消息");
  expect(receipt.headers()["idempotency-replayed"]).toBe("true");
  expect(keys[2]).toBe(keys[0]);
  await expect(problem).toContainText("请等对方回复后再发送。");
  await expect(field).toHaveValue("受限的第三条");
  expect(await db.message.count({ where: { senderId: owner, connectionId: first } })).toBe(2);

  const uploads: string[] = [];
  await page.route("**" + uploadPath(first), async route => {
    uploads.push(route.request().headers()["idempotency-key"]);
    await route.fulfill({ status: 403, json: { error: "Wait for a reply", code: "PEER_REPLY_REQUIRED" } });
  });
  await upload(page, "map.png");
  await expect(problem).toContainText("map.png");
  await upload(page, "notes.png");
  await expect(problem).toContainText("notes.png");
  await button(page, "上一条待重试消息").click();
  await expect(problem).toContainText("map.png");
  await button(page, "下一条待重试消息").click();
  await expect(problem).toContainText("notes.png");
  await button(page, "上一条待重试消息").click();
  await button(page, "重试原图").click();
  await expect.poll(() => uploads.length).toBe(3);
  expect(uploads[2]).toBe(uploads[0]);
  expect(uploads[1]).not.toBe(uploads[0]);
  await expect(problem).toContainText("map.png");
  await expect(field).toHaveValue("受限的第三条");
});
