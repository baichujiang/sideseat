import { test, expect } from "@playwright/test";

// Explicitly requires a disposable, seeded release database with test_001 as its only admin.
test("Only admins can review Plus orders and reconcile euro proceeds locally", async ({ baseURL, page }) => {
  test.skip(process.env.SIDESEAT_LOCAL_PLUS_OPS !== "1", "Requires isolated seeded admin permissions");
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  async function login(identifier: string) {
    await page.goto("/api/v1/client-config");
    expect(await page.evaluate(async username => {
      const response = await fetch("/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: username, password: "Password123" }),
      });
      return response.status;
    }, identifier)).toBe(200);
    await page.goto("/admin/subscriptions");
  }

  await login("test_002");
  await expect(page.getByText("需要管理员权限")).toBeVisible();
  await expect(page.getByRole("button", { name: "查询订单" })).toHaveCount(0);
  await page.context().clearCookies();
  await login("test_001");
  await expect(page.getByText("Plus 订阅与转化")).toBeVisible();
  await expect(page.getByText("新购入口关闭", { exact: false })).toBeVisible();
  await page.locator("select[name=environment]").selectOption("Sandbox");
  await page.locator("input[name=transaction]").fill("90012345678901123");
  await page.getByRole("button", { name: "查询订单" }).click();
  await expect(page.getByText(/该环境没有已验证的交易记录/)).toBeVisible();
  const money = page.locator("section").filter({ hasText: "每月损益核对" });
  const requests: string[] = [];
  page.on("request", r => {
    if (r.method() === "POST") requests.push(new URL(r.url()).pathname);
  });
  const costs = ["server", "email", "ai", "marketing", "support", "labour", "other"];
  for (const month of ["2026-10", "2026-11", "2026-12"]) {
    await money.locator('[name="month"]').fill(month);
    await money.locator('[name="proceeds"]').fill("45,90");
    await money.locator('[name="received"]').fill("10.03");
    for (const name of costs) await money.locator("input[name=" + name + "]").fill("2");
    await money.getByRole("button", { name: "加入台账" }).click();
    await expect(money.getByRole("button", { name: month })).toBeVisible();
  }
  await expect(money.getByText(/31,90/)).toHaveCount(3);
  await expect(money.getByText(/最近录入的三个连续月份利润均为正/)).toBeVisible();
  const pending = page.waitForEvent("download");
  await money.getByRole("button", { name: "导出台账" }).click();
  const download = await pending;
  expect(requests).toEqual([]);
  await page.reload();
  await expect(money.getByRole("table")).toHaveCount(0);
  await money.locator("input[type=file]").setInputFiles(await download.path());
  await expect(money.getByText(/31,90/)).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
