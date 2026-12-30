import { randomUUID } from "node:crypto";
import { expect, test, type Route } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({ locale: "zh-CN", viewport: { width: 390, height: 844 } });

test("a delayed Free membership read cannot replace Plus or mask a newer refresh failure", async ({ baseURL, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "memberqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let userId: string | undefined;
  const url = "/api/v1/me/membership";
  const panel = page.getByRole("region", { name: "SideSeat 会员" });
  const status = panel.getByRole("status");
  const error = panel.getByText("暂时无法刷新会员状态。", { exact: true });
  const refresh = (event: "focus" | "sideseat:web-refresh") =>
    page.evaluate(name => window.dispatchEvent(new Event(name)), event);
  const releases: (() => void)[] = [];
  let nextRead: ((route: Route) => Promise<void>) | undefined;

  // Capture the real projection at the start of each request. Delay only
  // delivery, so each read can observe a different state of the same account.
  async function holdRead(event: "focus" | "sideseat:web-refresh", tier: "FREE" | "PLUS" | 401) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    releases.push(release);
    let captured: string | 401 | undefined;
    nextRead = async route => {
      const response = tier === 401 ? null : await route.fetch();
      captured = response ? (await response.json()).data.tier : 401;
      await gate;
      if (response) await route.fulfill({ response });
      else await route.fulfill({ status: 401, json: { success: false, error: { code: "AUTHENTICATION_REQUIRED" } } });
    };
    const started = page.waitForRequest(r => r.url().endsWith(url) && r.method() === "GET");
    await refresh(event);
    const request = await started;
    await expect.poll(() => captured).toBe(tier);
    return async () => {
      release();
      const response = await request.response();
      expect(response?.status()).toBe(tier === 401 ? 401 : 200);
      await response!.finished();
      // Observe after the delivered response has had a chance to render.
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    };
  }

  try {
    const signed = await page.request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "会员回放",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signed.status()).toBe(201);
    const account: { userId: string } = (await signed.json()).data;
    userId = account.userId;
    await page.goto("/web/me");
    await page.getByRole("button", { name: "账号与会员" }).click();
    await expect(status).toContainText("免费版");
    // Keep interception active until all outstanding reads have finished.
    // Removing the final one-shot route can release a previously held read.
    await page.route("**" + url, route => {
      const handle = nextRead;
      nextRead = undefined;
      return handle ? handle(route) : route.continue();
    });
    const oldFree = await holdRead("focus", "FREE");
    const expiry = new Date(Date.now() + 2 * 86_400_000);
    await db.userMembership.create({ data: { userId, plusExpiresAt: expiry } });
    const plus = await holdRead("sideseat:web-refresh", "PLUS");
    const stillPending = await holdRead("focus", "PLUS");

    // A newer pending request must not starve a valid completed refresh.
    await plus();
    await expect(status).toContainText("SideSeat Plus");
    await expect(status.locator("time")).toHaveAttribute("datetime", expiry.toISOString());
    await oldFree();
    await expect(status).toContainText("SideSeat Plus");
    await expect(status.locator("time")).toHaveAttribute("datetime", expiry.toISOString());

    nextRead = route => route.abort();
    await refresh("sideseat:web-refresh");
    await expect(error).toBeVisible();
    await stillPending();
    await expect(error).toBeVisible();
    // An obsolete 401 must not even suspend the current session. A fast
    // workspace check could reopen it before a visibility assertion runs.
    await page.evaluate(() => window.addEventListener("sideseat:workspace-stale", () => {
      performance.mark("membership-stale");
    }, { once: true }));
    const oldUnauthorized = await holdRead("sideseat:web-refresh", 401);
    await refresh("focus");
    await expect(status).toContainText("SideSeat Plus");
    await expect(error).toHaveCount(0);
    await oldUnauthorized();
    expect(await page.evaluate(() => performance.getEntriesByName("membership-stale").length)).toBe(0);
    await expect(page.locator("[data-sideseat-session]")).toBeVisible();
    await expect(status).toContainText("SideSeat Plus");
  } finally {
    for (const release of releases) release();
    try { if (!page.isClosed()) await page.unrouteAll({ behavior: "wait" }); }
    finally {
      try { if (userId) await db.user.deleteMany({ where: { id: userId, username } }); }
      finally { await db.$disconnect(); }
    }
  }
});

test("web membership reflects the same account's Plus access without selling or redeeming", async ({ baseURL, page }) => {
  const local = (url?: string) => !!url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
  test.skip(!local(baseURL) || !local(process.env.DATABASE_URL), "Needs an isolated local app and PostgreSQL.");
  test.setTimeout(150_000);
  const db = new PrismaClient();
  const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
  const username = "memberqa_" + suffix;
  const presets = ["p01", "p19", "p20"];
  const accounts = [username, ...presets.map(id => username + "_" + id)];
  const membershipUrl = "/api/v1/me/membership";
  const methods: string[] = [];
  const relativeAvatars: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith(membershipUrl)) methods.push(request.method());
    if (/\/p\d{2}$/.test(path)) relativeAvatars.push(path);
  });
  const panel = page.getByRole("region", { name: "SideSeat 会员" });
  const status = panel.getByRole("status");
  const refresh = async () => {
    const reply = page.waitForResponse(r => r.url().endsWith(membershipUrl) && r.status() === 200);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await reply;
  };
  async function checkReadOnly() {
    await expect(page.getByText(/邀请码|兑换/)).toHaveCount(0);
    await expect(panel.locator("form,input,button")).toHaveCount(0);
    await expect(panel.getByRole("link")).toHaveCount(1);
    await expect(panel.getByRole("link", { name: "我的计划" })).toHaveAttribute("href", "/web/plans");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  try {
    const signed = await page.request.post("/api/auth/signup", { data: {
      username, password: "QA-" + randomUUID() + "!", displayName: "同学" + suffix.slice(0, 5),
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signed.status()).toBe(201);
    const userId: string = (await signed.json()).data.userId;
    const user = await db.user.findUniqueOrThrow({ where: { id: userId, username } });
    expect(user.avatarUrl).toMatch(/^p\d{2}$/);
    for (const id of presets) {
      const peer = await db.user.create({ data: {
        username: username + "_" + id, hashedPassword: "isolated-fixture", avatarUrl: id, onboardingComplete: true,
      } });
      await db.block.create({ data: { blockerId: userId, blockedId: peer.id } });
    }
    await page.goto("/web/me");
    const profileImage = page.locator(".sw-profile-intro .sw-avatar img");
    await expect(profileImage).toHaveJSProperty("src", new URL("/avatars/companions-v1/" + user.avatarUrl + ".svg", baseURL).href);
    await expect.poll(() => profileImage.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "隐私与屏蔽" }).click();
    const avatars = page.locator(".sw-profile-content .sw-avatar img");
    await expect(avatars).toHaveCount(presets.length);
    for (const id of presets) {
      const image = page.locator(`.sw-profile-content .sw-avatar img[src$="/avatars/companions-v1/${id}.svg"]`);
      await image.scrollIntoViewIfNeeded();
      await expect(image).toHaveJSProperty("src", new URL("/avatars/companions-v1/" + id + ".svg", baseURL).href);
      await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    }
    expect(relativeAvatars).toEqual([]);
    await page.getByRole("button", { name: "账号与会员" }).click();
    await expect(status).toContainText("免费版");
    await expect(panel).toContainText("共用权益");
    await expect(panel).toContainText("手动发起计划和回复邀请始终免费");
    await checkReadOnly();

    // Local fixtures model the server projection only. No Apple order or redemption is created.
    const gift = new Date(Date.now() + 2 * 86_400_000);
    await db.userMembership.create({ data: { userId, plusExpiresAt: gift } });
    await refresh();
    await expect(status).toContainText("SideSeat Plus");
    await expect(status.locator("time")).toHaveAttribute("datetime", gift.toISOString());
    await expect(panel).toContainText("有效期已包含赠送权益");
    await checkReadOnly();

    const month = new Date(Date.now() + 30 * 86_400_000);
    await db.userMembership.update({ where: { userId }, data: {
      plusExpiresAt: month, subscriptionExpiresAt: month, subscriptionEnvironment: "Production", giftExpiresAt: gift,
    } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await refresh();
    await expect(status.locator("time")).toHaveAttribute("datetime", month.toISOString());
    await expect(panel).toContainText("下周再办");
    await expect(panel).not.toContainText("赠送权益");
    await checkReadOnly();

    const expired = new Date(Date.now() - 3_600_000);
    await db.userMembership.update({ where: { userId }, data: {
      plusExpiresAt: expired, subscriptionExpiresAt: expired, giftExpiresAt: null,
    } });
    await refresh();
    await expect(status).toContainText("免费版");
    await expect(status).toContainText("到期");
    await checkReadOnly();
    expect(methods.length).toBeGreaterThanOrEqual(4);
    expect(methods.every(method => method === "GET")).toBe(true);
    await panel.getByRole("link", { name: "我的计划" }).click();
    await expect(page).toHaveURL(baseURL + "/web/plans");
  } finally {
    await db.user.deleteMany({ where: { username: { in: accounts } } });
    await db.$disconnect();
  }
});
