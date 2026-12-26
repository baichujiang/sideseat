import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

test.use({ locale: "zh-CN", viewport: { width: 390, height: 844 } });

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
