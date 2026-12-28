import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../lib/auth/password";
import { recoveryMigrationDate, recoveryWindow } from "../lib/auth/recovery-transition";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({
  browserName: process.env.RECOVERY_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "de-DE", timezoneId: "Europe/Berlin", viewport: { width: 320, height: 780 },
});

test("Legacy school login survives an unavailable reminder, opens optional recovery and can defer it", async ({ baseURL, page, context, browser }, testInfo) => {
  assertLocalTestDatabase();
  const origin = new URL(baseURL!);
  expect(["127.0.0.1", "localhost"]).toContain(origin.hostname);
  expect(browser.browserType().name()).toBe(process.env.RECOVERY_BROWSER === "webkit" ? "webkit" : "chromium");
  await context.route("**/*", route => new URL(route.request().url()).origin === origin.origin
    ? route.continue() : route.abort());
  const db = new PrismaClient();
  const id = randomUUID();
  const email = id + "@example.invalid";
  const password = "local-" + randomUUID();
  try {
    const policy = await recoveryWindow(() => recoveryMigrationDate(db));
    if (policy.phase !== "active") {
      throw new Error("Run the local server and this test with a matching active RECOVERY_TRANSITION_START_AT.");
    }
    const createdAt = new Date(+policy.start - 60_000);
    await db.user.create({ data: {
      id, username: "qa_" + id.slice(0, 10), email, emailVerifiedAt: createdAt, createdAt,
      hashedPassword: await hashPassword(password), onboardingComplete: true,
    } });
    const login = await page.request.post("/api/auth/login", { data: { identifier: email, password } });
    expect(login.status()).toBe(200);
    expect((await login.json()).data.userId).toBe(id);
    const before = await db.session.findMany({ where: { userId: id }, select: { id: true } });
    expect(before).toHaveLength(1);
    const path = "/api/profile/recovery-transition";
    await page.route("**" + path, route => route.abort(), { times: 1 });
    const failed = page.waitForEvent("requestfailed", req => req.url().endsWith(path));
    await page.goto("/web/me");
    await failed;
    await expect(page.getByRole("button", { name: "Konto und Mitgliedschaft" })).toBeVisible();
    const notice = page.getByTestId("recovery-reminder");
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(notice).toContainText("Hochschuladresse");
    await expect(notice).toContainText("auch danach anmelden");
    expect(await notice.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await notice.screenshot({ path: testInfo.outputPath("notice.png"), animations: "disabled" });
    await notice.getByRole("link", { name: "E-Mail zur Wiederherstellung hinzufügen" }).click();
    const editor = page.getByRole("region", { name: "E-Mail zur Kontowiederherstellung" });
    await expect(editor).toContainText("Noch keine E-Mail");
    await expect(editor).toContainText("bleib angemeldet");
    await expect(editor).toBeInViewport();
    await expect(editor.locator("input[name=currentPassword]")).toBeEditable();
    await expect(editor.getByRole("link", { name: "Hilfe erhalten" })).toHaveAttribute("href", "/support?lang=de");
    // On the narrow layout the bottom navigation stays fixed. Scroll the
    // form into reach, then check actual hit testing without sending mail.
    await editor.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await editor.getByRole("button", { name: "Code senden" }).click({ trial: true });
    await editor.screenshot({ path: testInfo.outputPath("editor.png"), animations: "disabled" });
    await expect(notice).toHaveCount(0);
    await page.goto("/web/me");
    await notice.getByRole("button", { name: "Später erinnern" }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("button", { name: "Konto und Mitgliedschaft" })).toBeVisible();
    await expect(notice).toHaveCount(0);
    const other = await context.newPage();
    await other.goto("/web/me");
    await expect(other.getByTestId("recovery-reminder")).toBeVisible();
    await other.close();
    expect((await (await page.request.get(path)).json()).data).toEqual({ transitionEndsAt: policy.end.toISOString() });
    expect(await db.user.findUniqueOrThrow({ where: { id }, select: {
      email: true, recoveryEmail: true, recoveryEmailVerifiedAt: true,
    } })).toEqual({ email, recoveryEmail: null, recoveryEmailVerifiedAt: null });
    expect(await db.session.findMany({ where: { userId: id }, select: { id: true } })).toEqual(before);
  } finally {
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
});
