import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { test, expect } from "@playwright/test";
import { checkDirectReadReconnect } from "./helpers/direct-read-reconnect";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

// The legacy root service worker can forward a receipt before Playwright's
// network fault handler sees it. Exercise the worker separately in web-push-session.
test.use({ serviceWorkers: "block", browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium", locale: "zh-CN" });

test("legacy direct read reconnects only while visible and ignores upgrade retries", async ({ baseURL, page }) => {
  test.skip(process.env.SIDESEAT_ENABLE_LEGACY_WEB !== "true", "The legacy web route must be explicitly enabled.");
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const ids: string[] = [];
  try {
    const username = "qa_reconnect_" + randomUUID().slice(0, 8);
    const response = await page.request.post("/api/auth/signup", { data: {
      username, displayName: "测试同学", password: "QA-" + randomUUID() + "!",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(response.status()).toBe(201);
    const id = (await response.json()).data.userId as string;
    ids.push(id);
    await db.user.update({ where: { id, username }, data: {
      verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      onboardingComplete: true, productTutorialDismissedAt: new Date(),
    } });
    await checkDirectReadReconnect(page, db, ids, id, true);
  } finally {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});
