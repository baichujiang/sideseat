import { randomUUID } from "node:crypto";
import { readFile, readdir, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const endpoint = "/api/v1/me/avatar";
const blob = "https://local.public.blob.vercel-storage.com";
const file = (base64: string) => ({ name: "photo.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") });
// Synthetic black and white 1×1 pixels. Same name, type, dimensions and byte count.
const black = file("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/AAAAAP8BBAEAeX5eMQAAAABJRU5ErkJggg==");
const white = file("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/AP////8J+wP9o9FJCgAAAABJRU5ErkJggg==");
const chooseButton = (page: Page) => page.getByRole("button", { name: "更换头像" });
const image = (page: Page) => page.locator(".sw-profile-intro img");
const error = (page: Page) => page.locator(".sw-profile-content").getByRole("alert");

type Avatar = {
  db: PrismaClient;
  owner: string;
  signup: () => Promise<string>;
  keys: string[];
  current: (id?: string) => Promise<string | null>;
  receipts: (id?: string) => Promise<number>;
  checkFile: (url: string, selected: typeof black) => Promise<void>;
};

const test = base.extend<{ avatar: Avatar }>({
  avatar: async ({ baseURL, page, context }, provide) => {
    assertLocalTestDatabase();
    const dbUrl = new URL(process.env.DATABASE_URL!);
    const origin = new URL(baseURL!);
    expect(["127.0.0.1", "localhost"]).toContain(origin.hostname);
    expect(["postgres:", "postgresql:"]).toContain(dbUrl.protocol);
    expect(dbUrl.pathname).toMatch(/_test$/);
    expect([...dbUrl.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    expect(process.env.MEDIA_LOCAL_STORAGE).toBe("1");
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    const root = process.env.MEDIA_LOCAL_DIR!;
    expect(root && isAbsolute(root)).toBe(true);
    const folder = (id: string) => join(root, "public", "avatars", "custom", id);
    const users: string[] = [];
    // Only the disposable API origin may go to the network. Even avatar URLs
    // are fulfilled with the uploaded bytes from this fixture's local directory.
    await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort("blockedbyclient"));
    await context.route(blob + "/**", async route => {
      const match = /^\/avatars\/custom\/([a-z0-9_-]+)\/([a-f0-9]{36}\.png)$/i.exec(new URL(route.request().url()).pathname);
      if (!match || !users.includes(match[1])) return route.abort("blockedbyclient");
      const body = await readFile(join(folder(match[1]), match[2])).catch(() => null);
      await route.fulfill(body ? { body, contentType: "image/png" } : { status: 404 });
    });
    const db = new PrismaClient();
    async function signup(): Promise<string> {
      const result = await page.request.post("/api/auth/signup", { data: {
        username: "qa_avatar_" + randomUUID().replaceAll("-", "").slice(0, 10), password: "QA-" + randomUUID() + "!",
        displayName: "头像测试", school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const { userId } = (await result.json()).data;
      expect(userId).toMatch(/^[a-z0-9_-]+$/i);
      users.push(userId);
      return userId;
    }
    try {
      const owner = await signup();
      const keys: string[] = [];
      page.on("request", r => {
        if (r.method() === "POST" && new URL(r.url()).pathname === endpoint) {
          expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
          expect(r.headers()["idempotency-key"]).toBeTruthy();
          keys.push(r.headers()["idempotency-key"]);
        }
      });
      const current = async (id = owner) => (await db.user.findUniqueOrThrow({
        where: { id }, select: { avatarUrl: true },
      })).avatarUrl;
      const receipts = (id = owner) => db.apiIdempotencyRecord.count({
        where: { scope: "native-profile-avatar-upload", owner: { userId: id } },
      });
      async function checkFile(url: string, selected: typeof black) {
        expect(url.startsWith(blob + "/avatars/custom/" + owner + "/")).toBe(true);
        const filename = new URL(url).pathname.split("/").at(-1)!;
        expect(await readdir(folder(owner))).toEqual([filename]);
        expect(await readFile(join(folder(owner), filename))).toEqual(selected.buffer);
        expect(await current()).toBe(url);
        await expect(image(page)).toHaveAttribute("src", url);
        await expect.poll(() => image(page).evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1);
      }
      await page.goto("/web/me");
      await expect(chooseButton(page)).toBeEnabled();
      await provide({ db, owner, signup, keys, current, receipts, checkFile });
    } finally {
      try {
        for (const id of users) {
          await db.mediaDeletionJob.deleteMany({ where: { url: { startsWith: blob + "/avatars/custom/" + id + "/" } } });
          await db.user.deleteMany({ where: { id } });
          await rm(folder(id), { recursive: true, force: true });
        }
      } finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

async function choose(page: Page, selected: typeof black) {
  const opening = page.waitForEvent("filechooser");
  await chooseButton(page).click();
  await (await opening).setFiles(selected);
}

async function lose(page: Page, selected = black, committed = true) {
  let url = "";
  if (committed) {
    // WebKit's intercepted request omits the binary file in route.fetch().
    // Keep multipart encoding and transport entirely in the browser. Discard
    // just the first completed response before the editor can see it.
    await page.evaluate(path => {
      const original = window.fetch;
      window.fetch = async (input, init) => {
        const target = new URL(input instanceof Request ? input.url : String(input), location.href);
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (target.origin !== location.origin || target.pathname !== path || method !== "POST") {
          return original.call(window, input, init);
        }
        window.fetch = original;
        const receipt = await original.call(window, input, init);
        await receipt.arrayBuffer();
        throw new TypeError("Lost avatar response");
      };
    }, endpoint);
    const finished = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint);
    await choose(page, selected);
    const response = await finished;
    expect(response.request().headers()["idempotency-replay-only"]).toBeUndefined();
    expect(response.status()).toBe(201);
    url = (await response.json()).data.avatar.url;
  } else {
    await page.route("**" + endpoint, route => route.abort("failed"), { times: 1 });
    const failure = page.waitForEvent("requestfailed", r => new URL(r.url()).pathname === endpoint);
    await choose(page, selected);
    expect((await failure).headers()["idempotency-replay-only"]).toBeUndefined();
  }
  await expect(error(page)).toContainText("未收到头像更新确认");
  await expect(chooseButton(page)).toBeEnabled();
  return url;
}

async function send(page: Page, selected: typeof black, status = 201, replayed = false, lookup = replayed) {
  const response = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint);
  await choose(page, selected);
  const result = await response;
  expect(result.status()).toBe(status);
  expect(result.request().headers()["idempotency-replay-only"]).toBe(lookup ? "true" : undefined);
  expect(result.headers()["idempotency-replayed"]).toBe(replayed ? "true" : undefined);
  const body = await result.json();
  if (status === 201) {
    await expect(page.getByText("头像已更新。", { exact: true })).toBeVisible();
    await expect(error(page)).toHaveCount(0);
    return body.data.avatar.url;
  }
  return body.error.code;
}

test("UC14.8 selecting the same avatar after a lost receipt replays once and keeps profile edits", async ({ page, avatar }) => {
  const bio = page.locator("textarea[name=bio]");
  await bio.fill("尚未提交的自我介绍");
  const url = await lose(page);
  expect(await avatar.current()).toBe(url);
  expect(await send(page, black, 201, true)).toBe(url);
  expect(avatar.keys).toEqual([avatar.keys[0], avatar.keys[0]]);
  expect(await avatar.receipts()).toBe(1);
  await avatar.checkFile(url, black);
  await expect(bio).toHaveValue("尚未提交的自我介绍");
  const fresh = await send(page, black);
  expect(fresh).not.toBe(url);
  expect(avatar.keys[2]).not.toBe(avatar.keys[0]);
  await avatar.checkFile(fresh, black);
});

test("UC14.8 a successful avatar response updates the image even when profile reload fails", async ({ page, avatar }) => {
  const bio = page.locator("textarea[name=bio]");
  await bio.fill("尚未提交的自我介绍");
  await page.route("**/api/v1/me", route => route.fulfill({
    status: 503, json: { error: { code: "INTERNAL_ERROR", message: "资料暂时无法刷新" } },
  }));
  const url = await send(page, black);
  await expect(page.getByText("资料暂时无法刷新", { exact: true })).toBeVisible();
  await avatar.checkFile(url, black);
  await expect(bio).toHaveValue("尚未提交的自我介绍");
  expect(await avatar.receipts()).toBe(1);
});

test("UC14.8 same-size avatars keep distinct retries across A/B/A and settings tabs", async ({ page, avatar }) => {
  const first = await lose(page);
  await lose(page, white, false);
  await page.getByRole("button", { name: "帮助与反馈" }).click();
  await page.getByRole("button", { name: "个人资料", exact: true }).click();
  expect(await send(page, black, 201, true)).toBe(first);
  expect(avatar.keys[1]).not.toBe(avatar.keys[0]);
  expect(avatar.keys[2]).toBe(avatar.keys[0]);
  expect(await avatar.receipts()).toBe(1);
  // Recovering A must not forget the uncertain B request.
  expect(await send(page, white, 404, false, true)).toBe("NOT_FOUND");
  await expect(error(page)).toContainText("未找到头像上传回执");
  expect(avatar.keys[3]).toBe(avatar.keys[1]);
  await avatar.checkFile(first, black);
  const fresh = await send(page, white);
  expect(fresh).not.toBe(first);
  await avatar.checkFile(fresh, white);
});

test("UC14.8 another device replaces the avatar and replay refreshes without overwriting it", async ({ page, avatar }) => {
  const old = await lose(page);
  const other = await page.request.post(endpoint, {
    multipart: { file: white }, headers: { "Idempotency-Key": randomUUID() },
  });
  expect(other.status()).toBe(201);
  const latest = (await other.json()).data.avatar.url;
  expect(latest).not.toBe(old);
  expect(await send(page, black, 409, false, true)).toBe("STATE_CONFLICT");
  await expect(error(page)).toContainText("头像已更改，本次未覆盖");
  await expect(page.getByText("头像已更新。", { exact: true })).toHaveCount(0);
  await avatar.checkFile(latest, white);
  expect(avatar.keys).toEqual([avatar.keys[0], avatar.keys[0]]);
  expect(await avatar.receipts()).toBe(2);
  const chosenAgain = await send(page, black);
  expect(avatar.keys[2]).not.toBe(avatar.keys[0]);
  await avatar.checkFile(chosenAgain, black);
});

test("UC14.8 a lost photo cannot replace a different photo confirmed in the same editor", async ({ page, avatar }) => {
  await lose(page);
  const latest = await send(page, white);
  expect(await send(page, black, 409, false, true)).toBe("STATE_CONFLICT");
  await expect(error(page)).toContainText("头像已更改，本次未覆盖");
  await avatar.checkFile(latest, white);
  expect(avatar.keys[2]).toBe(avatar.keys[0]);
  expect(await avatar.receipts()).toBe(2);
});

test("UC14.8 a receipt expiring in transit cannot create another avatar", async ({ page, avatar }) => {
  const now = new Date();
  await page.clock.setFixedTime(now);
  const stored = await lose(page);
  const where = { scope: "native-profile-avatar-upload", owner: { userId: avatar.owner } };
  const expiresAt = new Date(+now - 1000);
  expect((await avatar.db.apiIdempotencyRecord.updateMany({ where, data: { expiresAt } })).count).toBe(1);
  await page.clock.setFixedTime(new Date(+now + 86_399_000));
  expect(await send(page, black, 404, false, true)).toBe("NOT_FOUND");
  await expect(error(page)).toContainText("未找到头像上传回执");
  await avatar.checkFile(stored, black);
  expect(avatar.keys).toEqual([avatar.keys[0], avatar.keys[0]]);
  expect(await avatar.db.apiIdempotencyRecord.count({ where: { ...where, expiresAt: { gt: now } } })).toBe(0);
  await page.clock.setFixedTime(new Date(+now + 86_400_000));
  await choose(page, black);
  await expect(error(page)).toContainText("重试期限已过");
  expect(avatar.keys).toHaveLength(2);
  await avatar.checkFile(stored, black);
});

test("UC14.8 a missing original upload requires an explicit new file selection", async ({ page, avatar }) => {
  const before = await avatar.current();
  await lose(page, black, false);
  expect(await send(page, black, 404, false, true)).toBe("NOT_FOUND");
  await expect(error(page)).toContainText("未找到头像上传回执");
  await expect(error(page)).toContainText("重新选择");
  expect(avatar.keys).toEqual([avatar.keys[0], avatar.keys[0]]);
  expect(await avatar.current()).toBe(before);
  expect(await avatar.receipts()).toBe(0);
  const url = await send(page, black);
  await avatar.checkFile(url, black);
  expect(await avatar.receipts()).toBe(1);
  expect(avatar.keys).toHaveLength(3);
  expect(new Set(avatar.keys).size).toBe(1);
});

test("UC14.8 a late commit after a missing receipt still owns the explicitly reselected upload", async ({ page, avatar }) => {
  await lose(page, black, false);
  await page.route("**/api/v1/me", route => route.abort("failed"));
  expect(await send(page, black, 404, false, true)).toBe("NOT_FOUND");
  await expect(error(page)).toContainText("暂时无法刷新当前头像");
  await expect(chooseButton(page)).toBeDisabled();
  await page.unroute("**/api/v1/me");
  await error(page).getByRole("button", { name: "重新核对头像" }).click();
  await expect(error(page)).toContainText("未找到头像上传回执");
  await expect(chooseButton(page)).toBeEnabled();
  expect(avatar.keys).toHaveLength(2);
  expect(await avatar.receipts()).toBe(0);
  expect(await send(page, { ...black, name: "photo.jpg", mimeType: "image/jpeg" }, 422)).toBe("INVALID_REQUEST");
  await expect(error(page)).toContainText("请选择有效的");
  // The missing receipt was not proof that the original upload had stopped.
  const late = await page.request.post(endpoint, {
    multipart: { file: black }, headers: { "Idempotency-Key": avatar.keys[0] },
  });
  expect(late.status()).toBe(201);
  const url = (await late.json()).data.avatar.url;
  expect(await send(page, black, 201, true, false)).toBe(url);
  expect(avatar.keys).toEqual([avatar.keys[0], avatar.keys[0], avatar.keys[0], avatar.keys[0]]);
  expect(await avatar.receipts()).toBe(1);
  await avatar.checkFile(url, black);
});

test("UC14.8 a conflicting photo stays protected until the current profile can be read", async ({ page, avatar }) => {
  await lose(page);
  const other = await page.request.post(endpoint, {
    multipart: { file: white }, headers: { "Idempotency-Key": randomUUID() },
  });
  expect(other.status()).toBe(201);
  const latest = (await other.json()).data.avatar.url;
  await page.route("**/api/v1/me", route => route.abort("failed"));
  expect(await send(page, black, 409, false, true)).toBe("STATE_CONFLICT");
  await expect(error(page)).toContainText("暂时无法刷新当前头像");
  await expect(chooseButton(page)).toBeDisabled();
  await page.getByRole("button", { name: "帮助与反馈" }).click();
  await page.getByRole("button", { name: "个人资料", exact: true }).click();
  await expect(chooseButton(page)).toBeDisabled();
  await expect(error(page)).toContainText("暂时无法刷新当前头像");
  await expect(page.locator('.sw-profile-content input[type="file"]')).toBeDisabled();
  await page.unroute("**/api/v1/me");
  await page.route("**/api/v1/me", route => route.fulfill({ json: { data: {} } }), { times: 1 });
  const incomplete = page.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/me");
  await error(page).getByRole("button", { name: "重新核对头像" }).click();
  expect(await (await incomplete).json()).toEqual({ data: {} });
  await expect(error(page)).toContainText("暂时无法刷新当前头像");
  await expect(chooseButton(page)).toBeDisabled();
  await error(page).getByRole("button", { name: "重新核对头像" }).click();
  await expect(error(page)).toContainText("头像已更改，本次未覆盖");
  await avatar.checkFile(latest, white);
  await expect(chooseButton(page)).toBeEnabled();
  expect(avatar.keys).toEqual([avatar.keys[0], avatar.keys[0]]);
  expect(await avatar.receipts()).toBe(2);
});

test("UC14.8 ambiguous 404s retain the avatar key and only query the receipt", async ({ page, avatar }) => {
  const stored = await lose(page);
  for (const payload of [
    { code: "NOT_FOUND", retryable: true, field: "Idempotency-Key" },
    { code: "NOT_FOUND", retryable: false },
    { code: "NOT_FOUND", field: "Idempotency-Key" },
    { code: "FEATURE_UNAVAILABLE", retryable: false, field: "Idempotency-Key" },
  ]) {
    await page.route("**" + endpoint, route => route.fulfill({
      status: 404, json: { error: { ...payload, message: "暂时无法访问" } },
    }), { times: 1 });
    expect(await send(page, black, 404, false, true)).toBe(payload.code);
    await expect(error(page)).toContainText("未收到头像更新确认");
    await expect(chooseButton(page)).toBeEnabled();
  }
  expect(await send(page, black, 201, true)).toBe(stored);
  expect(new Set(avatar.keys).size).toBe(1);
  expect(await avatar.receipts()).toBe(1);
  await avatar.checkFile(stored, black);
});

test("UC14.8 a rejected file can be selected again with its correct type", async ({ page, avatar }) => {
  expect(await send(page, { ...black, name: "photo.jpg", mimeType: "image/jpeg" }, 422)).toBe("INVALID_REQUEST");
  await expect(error(page)).toContainText("请选择有效的");
  expect(await avatar.receipts()).toBe(0);
  const uploaded = await send(page, black);
  await avatar.checkFile(uploaded, black);
  expect(await avatar.receipts()).toBe(1);
});

test("UC14.8 a 24-hour-old attempt checks the current avatar without uploading again", async ({ page, avatar }) => {
  const start = new Date();
  await page.clock.setFixedTime(start);
  const stored = await lose(page);
  await page.clock.setFixedTime(new Date(+start + 86_400_000));
  await choose(page, black);
  await expect(error(page)).toContainText("重试期限已过");
  await avatar.checkFile(stored, black);
  expect(avatar.keys).toHaveLength(1);
  expect(await avatar.receipts()).toBe(1);
});

test("UC14.8 switching login cannot upload the old selection into a different profile", async ({ page, avatar }) => {
  const previous = await lose(page);
  const other = await avatar.signup();
  const original = await avatar.current(other);
  expect(await send(page, black, 401, false, true)).toBe("AUTHENTICATION_REQUIRED");
  await expect(page.getByTestId("workspace-closed")).toBeVisible();
  expect(await avatar.current(other)).toBe(original);
  expect(await avatar.receipts(other)).toBe(0);
  expect(await avatar.current()).toBe(previous);
  await page.goto("/web/me");
  const next = await send(page, black);
  expect(avatar.keys[2]).not.toBe(avatar.keys[0]);
  expect(await avatar.current(other)).toBe(next);
  expect(await avatar.current()).toBe(previous);
});
