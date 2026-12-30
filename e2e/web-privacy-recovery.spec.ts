import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const me = "/api/v1/me";
const endpoint = me + "/profile";
const defaults = { hideFromCourseMembers: false, hideFromDiscovery: false, contactInfoOptIn: false };
type Flags = typeof defaults;
const labels: Record<keyof Flags, string> = {
  hideFromCourseMembers: "在课程成员中隐藏我",
  hideFromDiscovery: "在发现中隐藏我",
  contactInfoOptIn: "允许展示我填写的联系方式",
};
const toggle = (page: Page, key: keyof Flags = "hideFromCourseMembers") =>
  page.getByRole("checkbox", { name: new RegExp(labels[key]) });
const retry = (page: Page) => page.getByRole("button", { name: "重新核对隐私设置" });
async function open(page: Page) {
  await page.getByRole("button", { name: "隐私与屏蔽" }).click();
  await expect(page.getByRole("heading", { name: "已屏蔽的同学" })).toBeVisible();
}

type Privacy = {
  writes: Partial<Flags>[];
  current: (id?: string) => Promise<Flags>;
  receipts: () => Promise<number>;
  signup: () => Promise<string>;
};
const test = base.extend<{ privacy: Privacy }>({
  privacy: async ({ baseURL, page, context }, provide) => {
    assertLocalTestDatabase();
    const dbUrl = new URL(process.env.DATABASE_URL!);
    const origin = new URL(baseURL!);
    expect(["127.0.0.1", "localhost"]).toContain(origin.hostname);
    expect(["postgres:", "postgresql:"]).toContain(dbUrl.protocol);
    expect(dbUrl.pathname).toMatch(/_test$/);
    expect([...dbUrl.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(process.env.VERCEL).toBeFalsy();
    await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin
      ? route.continue() : route.abort("blockedbyclient"));
    const db = new PrismaClient();
    const users: string[] = [];
    async function signup(): Promise<string> {
      const result = await page.request.post("/api/auth/signup", { data: {
        username: "qa_vis_" + randomUUID().replaceAll("-", "").slice(0, 10), password: "QA-" + randomUUID() + "!",
        displayName: "隐私测试", school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const { userId } = (await result.json()).data;
      expect(userId).toMatch(/^[a-z0-9_-]+$/i);
      users.push(userId);
      return userId;
    }
    try {
      const owner = await signup();
      const writes: Partial<Flags>[] = [];
      page.on("request", r => {
        if (r.method() === "PATCH" && new URL(r.url()).pathname === endpoint) {
          expect(r.headers()["x-sideseat-page-session"]).toBeTruthy();
          expect(r.headers()["idempotency-key"]).toBeTruthy();
          writes.push(r.postDataJSON());
        }
      });
      const current = (id = owner) => db.user.findUniqueOrThrow({
        where: { id }, select: { hideFromCourseMembers: true, hideFromDiscovery: true, contactInfoOptIn: true },
      });
      const receipts = () => db.apiIdempotencyRecord.count({
        where: { scope: "native-profile-update", owner: { userId: owner } },
      });
      expect(await current()).toEqual(defaults);
      await page.goto("/web/me");
      await open(page);
      await expect(toggle(page)).not.toBeChecked();
      await provide({ current, writes, receipts, signup });
    } finally {
      try { await db.user.deleteMany({ where: { id: { in: users } } }); }
      finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });

async function change(page: Page, key: keyof Flags = "hideFromCourseMembers", status = 200) {
  const response = page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname === endpoint);
  await toggle(page, key).click();
  expect((await response).status()).toBe(status);
}
async function lose(page: Page, committed: boolean) {
  await page.route("**" + endpoint, async route => {
    if (committed) {
      const result = await route.fetch();
      expect(result.status()).toBe(200);
      expect((await result.json()).data.privacy.hideFromCourseMembers).toBe(true);
    }
    await route.abort("failed");
  }, { times: 1 });
  const failed = page.waitForEvent("requestfailed", r => new URL(r.url()).pathname === endpoint);
  await toggle(page).click();
  await failed;
}
async function otherDevice(page: Page, data: Partial<Flags>) {
  const response = await page.request.patch(endpoint, { data, headers: { "Idempotency-Key": randomUUID() } });
  expect(response.status()).toBe(200);
  expect((await response.json()).data.privacy).toMatchObject(data);
}

test("UC14.7 each confirmed privacy change is visible even if the profile refresh fails", async ({ page, privacy }) => {
  await expect(page.getByText("仅从课程成员名单中隐藏你的资料。课程消息仍然可见，课表和匹配规则不变。", { exact: true })).toBeVisible();
  await page.route("**" + me, route => route.fulfill({
    status: 503, json: { error: { code: "INTERNAL_ERROR", message: "资料暂时无法刷新" } },
  }));
  for (const key of ["hideFromCourseMembers", "hideFromDiscovery", "contactInfoOptIn"] as const) {
    await change(page, key);
    await expect(toggle(page, key)).toBeChecked();
    await expect(toggle(page, key)).toBeEnabled();
  }
  await expect(page.getByText("资料暂时无法刷新", { exact: true })).toBeVisible();
  expect(privacy.writes).toEqual([{ hideFromCourseMembers: true }, { hideFromDiscovery: true }, { contactInfoOptIn: true }]);
  expect(await privacy.current()).toEqual({ hideFromCourseMembers: true, hideFromDiscovery: true, contactInfoOptIn: true });
  await change(page, "contactInfoOptIn");
  await expect(toggle(page, "contactInfoOptIn")).not.toBeChecked();
  await expect(toggle(page)).toBeChecked();
  await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
  expect(await privacy.current()).toEqual({ ...defaults, hideFromCourseMembers: true, hideFromDiscovery: true });
});

test("UC14.7 a lost receipt reads back the new course visibility without issuing another PATCH", async ({ page, privacy }) => {
  await lose(page, true);
  await expect(toggle(page)).toBeChecked();
  await expect(toggle(page)).toBeEnabled();
  expect(privacy.writes).toEqual([{ hideFromCourseMembers: true }]);
  expect(await privacy.receipts()).toBe(1);
  expect(await privacy.current()).toEqual({ ...defaults, hideFromCourseMembers: true });
});

test("UC14.7 an uncertain setting survives section changes and a retry reads the other device's choices", async ({ page, privacy }) => {
  await page.route("**" + me, route => route.abort("failed"));
  await lose(page, true);
  await expect(retry(page)).toBeVisible();
  await page.getByRole("button", { name: "帮助与反馈" }).click();
  await open(page);
  await expect(retry(page)).toBeVisible();
  await expect(toggle(page, "contactInfoOptIn")).toBeDisabled();
  await otherDevice(page, { hideFromCourseMembers: false, hideFromDiscovery: true });
  await page.unroute("**" + me);
  await retry(page).click();
  await expect(toggle(page)).toBeEnabled();
  await expect(toggle(page)).not.toBeChecked();
  await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
  await expect(retry(page)).toHaveCount(0);
  expect(privacy.writes).toEqual([{ hideFromCourseMembers: true }]);
  expect(await privacy.receipts()).toBe(2);
  expect(await privacy.current()).toEqual({ ...defaults, hideFromDiscovery: true });
});

test("UC14.7 an unsent change is not silently retried when connectivity returns", async ({ page, privacy }) => {
  await page.route("**" + me, route => route.abort("failed"));
  await lose(page, false);
  await expect(retry(page)).toBeVisible();
  await page.unroute("**" + me);
  await retry(page).click();
  await expect(toggle(page)).toBeEnabled();
  await expect(toggle(page)).not.toBeChecked();
  expect(privacy.writes).toHaveLength(1);
  expect(await privacy.receipts()).toBe(0);
  await change(page);
  await expect(toggle(page)).toBeChecked();
  expect(await privacy.receipts()).toBe(1);
  expect(privacy.writes).toEqual([{ hideFromCourseMembers: true }, { hideFromCourseMembers: true }]);
});

test("UC14.7 a delayed receipt must not undo newer privacy choices or unlock a remounted editor", async ({ page, privacy }) => {
  let committed!: () => void, release!: () => void;
  const stored = new Promise<void>(resolve => { committed = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + endpoint, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    committed();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await toggle(page).click();
    await stored;
    await page.getByRole("button", { name: "帮助与反馈" }).click();
    await open(page);
    await expect(toggle(page, "contactInfoOptIn")).toBeDisabled();
    await otherDevice(page, { hideFromCourseMembers: false, hideFromDiscovery: true });
    const read = page.waitForResponse(r => new URL(r.url()).pathname === me);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect((await (await read).json()).data.privacy).toMatchObject({ hideFromCourseMembers: false, hideFromDiscovery: true });
    await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
  } finally { release(); }
  await expect(toggle(page)).toBeEnabled();
  await expect(toggle(page)).not.toBeChecked();
  await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
  expect(privacy.writes).toEqual([{ hideFromCourseMembers: true }]);
  expect(await privacy.current()).toEqual({ ...defaults, hideFromDiscovery: true });
});

test("UC14.7 a late recovery read cannot overwrite a newer foreground result", async ({ page, privacy }) => {
  await page.route("**" + me, route => route.abort("failed"));
  await lose(page, true);
  await expect(retry(page)).toBeVisible();
  await page.unroute("**" + me);
  let captured!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => { captured = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + me, async route => {
    const old = await route.fetch();
    expect((await old.json()).data.privacy).toMatchObject({ hideFromCourseMembers: true, hideFromDiscovery: false });
    captured();
    await gate;
    await route.fulfill({ response: old });
  }, { times: 1 });
  try {
    await retry(page).click();
    await ready;
    await otherDevice(page, { hideFromCourseMembers: false, hideFromDiscovery: true });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
    await page.route("**" + me, route => route.abort("failed"));
  } finally { release(); }
  await expect(retry(page)).toBeVisible();
  await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
  await expect(page.getByText("待核对", { exact: true })).toBeVisible();
  await page.unroute("**" + me);
  await retry(page).click();
  await expect(toggle(page)).toBeEnabled();
  await expect(toggle(page)).not.toBeChecked();
  await expect(toggle(page, "hideFromDiscovery")).toBeChecked();
  expect(privacy.writes).toEqual([{ hideFromCourseMembers: true }]);
  expect(await privacy.receipts()).toBe(2);
});

test("UC14.7 a switch in the old editor never writes the new login", async ({ page, privacy }) => {
  const other = await privacy.signup();
  await change(page, "hideFromCourseMembers", 401);
  await expect(page.getByTestId("workspace-closed")).toBeVisible();
  expect(await privacy.current(other)).toEqual(defaults);
  expect(await privacy.current()).toEqual(defaults);
  expect(await privacy.receipts()).toBe(0);
  await page.goto("/web/me");
  await open(page);
  await change(page);
  await expect(toggle(page)).toBeChecked();
  expect(await privacy.current(other)).toEqual({ ...defaults, hideFromCourseMembers: true });
  expect(await privacy.current()).toEqual(defaults);
});
