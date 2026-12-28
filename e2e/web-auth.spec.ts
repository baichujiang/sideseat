import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

test.use({ locale: "de-DE", viewport: { width: 320, height: 780 } });
test.beforeEach(({ baseURL }) => {
  const local = (url?: string) => !!url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
  test.skip(!local(baseURL) || !local(process.env.DATABASE_URL), "Requires isolated local app and database.");
});

test("German login, conditional reset, language switch and safe return target", async ({ page }) => {
  let sends = 0;
  await page.route("**/api/auth/forgot-password/send-otp", async route => {
    sends++;
    await route.fulfill({ json: { success: true, data: { sent: true } } });
  });
  await page.route("**/api/auth/login", route => route.fulfill({ status: 401, json: { success: false } }));
  await page.goto("/web/login?returnTo=%2Fweb%2Fplans");
  const content = page.locator("main.sw-login");
  await expect(content).toHaveAttribute("lang", "de");
  await page.getByLabel("Benutzername oder E-Mail").fill("synthetic-local");
  await page.getByLabel("Passwort", { exact: true }).fill("local-" + randomUUID());
  await page.getByRole("button", { name: "Passwort anzeigen" }).click();
  await page.getByRole("button", { name: "Passwort ausblenden" }).click();
  await page.locator("form button[type=submit]").click();
  await expect(content.getByRole("alert")).toContainText("Prüfe");
  await page.getByRole("button", { name: "Passwort vergessen?" }).click();
  await page.locator("input[name=email]").fill("demo@example.invalid");
  await page.getByRole("button", { name: "Code anfordern", exact: true }).click();
  await expect(content.getByRole("status")).toContainText("Wenn");
  await page.getByRole("button", { name: "Code erneut anfordern" }).click();
  await expect.poll(() => sends).toBe(2);
  await expect(content.getByRole("link", { name: /Hilfe erhalten/ })).toHaveAttribute("href", "/support?lang=de");
  await page.getByRole("button", { name: "E-Mail-Adresse ändern" }).click();
  await expect(page.locator("input[name=email]")).toBeEditable();
  await page.getByRole("button", { name: "Zurück zur Anmeldung" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("link", { name: /Create .*account/ }).click();
  await expect(page.locator("main.sw-signup")).toHaveAttribute("lang", "en");
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe("/web/plans");
  await page.goto("/web/login?returnTo=https://example.invalid");
  await expect(content).toHaveAttribute("lang", "en");
  await expect(content.getByRole("link", { name: /Create .*account/ })).not.toHaveAttribute("href", /returnTo/);
});

for (const studentStatus of ["EXCHANGE_STUDENT", "ALUMNI"]) {
  test("Registration persists " + studentStatus + " with only its applicable academic field", async ({ page }) => {
    const db = new PrismaClient();
    const marker = randomUUID().replaceAll("-", "").slice(0, 10);
    const username = "e2e_auth_" + marker;
    try {
      await page.goto("/web/signup?returnTo=%2Fweb%2Fme");
      await expect(page.locator("main.sw-signup")).toHaveAttribute("lang", "de");
      await page.getByLabel("Anzeigename").fill("Lina " + marker);
      await page.locator("input[name=username]").fill(username);
      await page.locator("input[name=password]").fill("local-" + randomUUID());
      const status = page.locator("select[name=studentStatus]");
      await status.selectOption("ALUMNI");
      await expect(page.locator("input[name=semester]")).toHaveCount(0);
      await status.selectOption(studentStatus);
      const alumni = studentStatus === "ALUMNI";
      await page.locator(alumni ? "input[name=graduationYear]" : "input[name=semester]").fill(alumni ? "2023" : "4");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const response = page.waitForResponse(reply => new URL(reply.url()).pathname === "/api/auth/signup");
      await page.getByRole("button", { name: "Konto erstellen" }).click();
      const reply = await response;
      expect(reply.status()).toBe(201);
      expect(reply.request().postDataJSON()).not.toHaveProperty(alumni ? "semester" : "graduationYear");
      const user = await db.user.findUniqueOrThrow({ where: { username }, select: {
        studentStatus: true, semester: true, graduationYear: true, recoveryEmail: true,
      } });
      expect(user).toEqual({ studentStatus, semester: alumni ? null : 4, graduationYear: alumni ? 2023 : null, recoveryEmail: null });
      await expect(page).toHaveURL(/\/web\/me/);
      const binding = await page.request.get("/api/profile/recovery-email");
      expect(binding.status()).toBe(200);
      expect((await binding.json()).data).toEqual({ email: null });
      const denied = await page.request.post("/api/profile/recovery-email", { data: {
        email: marker + "@example.invalid", currentPassword: "incorrect",
      } });
      expect(denied.status()).toBe(403);
      await page.getByRole("button", { name: "Konto und Mitgliedschaft" }).click();
      const recovery = page.getByRole("region", { name: "E-Mail zur Kontowiederherstellung" });
      await expect(recovery).toContainText("Noch keine E-Mail");
      await recovery.locator("input[name=email]").fill(marker + "@example.invalid");
      await recovery.locator("input[name=currentPassword]").fill("incorrect");
      await recovery.getByRole("button", { name: "Code senden" }).click();
      await expect(recovery.getByRole("alert")).toContainText("Prüfe dein aktuelles Passwort");
      await expect(recovery.locator("input[name=email]")).toHaveValue(marker + "@example.invalid");
      await page.goto("/web/me?lang=en");
      await page.getByRole("button", { name: "Account and membership" }).click();
      await expect(page.getByRole("region", { name: "Recovery email" })).toContainText("No recovery email linked");
    } finally {
      await db.user.deleteMany({ where: { username } });
      await db.$disconnect();
    }
  });
}
