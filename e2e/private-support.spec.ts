import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { hashPassword } from "../lib/auth/password";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

assertLocalTestDatabase();
const db = new PrismaClient();
const ids: string[] = [];
const device = { id: "local-ux-phone", name: "Local QA", appVersion: "1.0", platformVersion: "17.0" };

test.beforeEach(({ baseURL }) => {
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
});
test.afterEach(async () => {
  await db.user.deleteMany({ where: { id: { in: ids.splice(0) } } });
});
test.afterAll(async () => { await db.$disconnect(); });

async function account(api: APIRequestContext, username = "ux_" + randomUUID().replaceAll("-", "").slice(0, 10)) {
  const password = "Local-" + randomUUID() + "!";
  const created = await api.post("/api/auth/signup", { data: {
    username, password, displayName: "Local QA", school: "TUM",
    studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
  } });
  expect(created.status()).toBe(201);
  const { userId } = (await created.json()).data;
  ids.push(userId);
  const login = await api.post("/api/v1/auth/login", { data: { identifier: username, password, device } });
  expect(login.status()).toBe(200);
  const authorization = "Bearer " + (await login.json()).data.tokens.accessToken;
  return { userId, password, headers: () => ({ authorization, "Idempotency-Key": randomUUID() }) };
}

test("support conversations stay private across clients, historical comments and block changes", async ({ request, playwright, baseURL }) => {
  const alice = await account(request);
  const bob = await account(request);
  const note = "Please help me understand the weekly plan.";
  const post = await request.post("/api/v1/feedback", {
    headers: alice.headers(), data: { topic: "other", title: "Plan", message: note },
  });
  expect(post.status()).toBe(201);
  const feedbackId = (await post.json()).data.id;
  const detail = "/api/v1/feedback/" + feedbackId;
  await db.productFeedbackComment.create({ data: { feedbackId, userId: bob.userId, body: "old peer message" } });
  await db.productFeedbackVote.create({ data: { feedbackId, userId: bob.userId, value: "UP" } });
  const guest = await playwright.request.newContext({ baseURL });
  try {
    expect((await guest.get(detail)).status()).toBe(401);
    for (const step of ["unblocked", "author blocks reader", "reader blocks author"]) {
      if (step === "author blocks reader") {
        await db.block.create({ data: { blockerId: alice.userId, blockedId: bob.userId } });
      }
      if (step === "reader blocks author") {
        await db.block.deleteMany({ where: { blockerId: alice.userId, blockedId: bob.userId } });
        await db.block.create({ data: { blockerId: bob.userId, blockedId: alice.userId } });
      }
      for (const path of ["/api/feedback", "/api/v1/feedback"]) {
        const feed = await request.get(path, { headers: bob.headers() });
        expect(feed.status()).toBe(200);
        expect(await feed.text()).not.toContain(note);
        for (const [action, data] of [["comments", { body: "New response" }], ["vote", { value: "UP" }]] as const) {
          const result = await request.post(`${path}/${feedbackId}/${action}`, { headers: bob.headers(), data });
          expect(result.status()).toBe(404);
        }
      }
      expect((await request.get(detail, { headers: bob.headers() })).status()).toBe(404);
      const mine = await request.get(detail, { headers: alice.headers() });
      expect((await mine.json()).data.post).toMatchObject({ message: note, up: 0, commentCount: 0, comments: [] });
    }
    const supportId = process.env.UX_SUPPORT_FIXTURE;
    if (supportId) {
      // Local fixture only. Give a new user the legacy alias, but the verified
      // operator has a different name. The alias cannot read or reply.
      expect(supportId).toBe("cux63support0000000000001");
      const alias = await account(request, "ux63_support");
      expect((await request.get(detail, { headers: alias.headers() })).status()).toBe(404);
      const password = "Local-" + randomUUID() + "!";
      const staff = await db.user.create({ data: {
        id: supportId, username: "ux_operator", school: "TUM", nickname: "Support",
        hashedPassword: await hashPassword(password), onboardingComplete: true,
      } });
      ids.push(staff.id);
      const login = await request.post("/api/v1/auth/login", { data: { identifier: staff.username, password, device } });
      expect(login.status()).toBe(200);
      const authorization = "Bearer " + (await login.json()).data.tokens.accessToken;
      const reply = await request.post(detail + "/comments", {
        headers: { authorization, "Idempotency-Key": randomUUID() }, data: { body: "Support reply" },
      });
      expect(reply.status()).toBe(201);
      const mine = await request.get(detail, { headers: alice.headers() });
      expect((await mine.json()).data.post.comments).toMatchObject([{ isOfficial: true, body: "Support reply" }]);
    }
  } finally { await guest.dispose(); }
});

test("queued logout removes only the original notification binding, password change clears old phone", async ({ request, playwright, baseURL }) => {
  const bob = await account(request);
  const alice = await account(request); // Keep the browser session on Alice for the web password change.
  const token = randomUUID();
  const endpoint = "/api/v1/push/devices";
  const first = randomUUID(), second = randomUUID();
  const bind = (who: typeof alice, revocationKey: string) => request.post(endpoint, {
    headers: who.headers(), data: { token, revocationKey, deviceId: device.id, platform: "ios", environment: "sandbox" },
  });
  const owner = () => db.nativePushDevice.findUnique({ where: { token }, select: { userId: true } });
  const offline = await playwright.request.newContext({ baseURL });
  try {
    expect((await bind(alice, first)).status()).toBe(201);
    expect((await bind(bob, second)).status()).toBe(201);
    const remove = (revocationKey: string) => offline.delete(endpoint, { data: { token, revocationKey } });
    expect((await remove(first)).status()).toBe(200);
    expect(await owner()).toEqual({ userId: bob.userId });
    expect((await remove(second)).status()).toBe(200);
    expect(await owner()).toBeNull();
    expect((await bind(alice, randomUUID())).status()).toBe(201);
    const password = "New-" + randomUUID() + "!";
    const changed = await request.patch("/api/profile/password", { headers: alice.headers(), data: {
      currentPassword: alice.password, password, confirmPassword: password,
    } });
    expect(changed.status()).toBe(200);
    expect(await owner()).toBeNull();
    expect((await bind(alice, randomUUID())).status()).toBe(401);
    expect((await request.post(endpoint, {
      headers: alice.headers(), data: { token, platform: "ios" },
    })).status()).toBe(401);
  } finally { await offline.dispose(); }
});

test("course roster, Together visibility and matching preferences are independent", async ({ request }) => {
  const author = await account(request);
  const peer = await account(request);
  const course = await db.course.create({ data: {
    name: "Study group " + randomUUID(), school: "TUM", semesterLabel: "WS 2026",
    members: { create: [author, peer].map(({ userId }) => ({ userId, intentions: [] })) },
  } });
  try {
    const matching = () => db.user.findUniqueOrThrow({
      where: { id: author.userId }, select: { discoverByCourse: true },
    });
    const initial = await matching();
    for (const [roster, recommendations] of [[false, true], [true, false], [true, true], [false, false]]) {
      const flags = { hideFromCourseMembers: !roster, hideFromDiscovery: !recommendations };
      const change = await request.patch("/api/v1/me/profile", { headers: author.headers(), data: flags });
      expect(change.status()).toBe(200);
      expect((await change.json()).data.privacy).toMatchObject(flags);
      expect(await matching()).toEqual(initial);
      const detail = await request.get("/api/v1/courses/" + course.id, { headers: peer.headers() });
      expect(detail.status()).toBe(200);
      const ids = (await detail.json()).data.members.map((member: { userId: string }) => member.userId);
      expect(ids.includes(author.userId)).toBe(roster);
    }
  } finally { await db.course.delete({ where: { id: course.id } }); }
});

test("in-app language wins over browser language for private recovery help", async ({ request }) => {
  for (const [locale, text] of [["de", "Ich habe keinen Zugriff"], ["zh-Hans", "没绑定找回邮箱"], ["en", "I can’t use my recovery email"]]) {
    const page = await request.get("/support?lang=" + locale, {
      headers: { "Accept-Language": locale === "de" ? "en-US" : "de-DE" },
    });
    expect(page.status()).toBe(200);
    expect(await page.text()).toContain(text);
  }
});

test("A stale feedback draft cannot cross accounts and a lost acknowledgement cannot duplicate it", async ({ page }) => {
  const password = "Local-" + randomUUID() + "!";
  const hashedPassword = await hashPassword(password);
  const a = randomUUID(), b = randomUUID();
  ids.push(a, b);
  await db.user.createMany({ data: [a, b].map(id => ({
    id, username: "qa_" + id.slice(0, 10), email: id + "@example.invalid", hashedPassword,
    emailVerifiedAt: new Date(), onboardingComplete: true,
  })) });
  const login = async (id: string) => {
    const response = await page.request.post("/api/auth/login", {
      data: { identifier: id + "@example.invalid", password }, maxRedirects: 0,
    });
    expect(response.status()).toBe(200);
    expect((await response.json()).data.userId).toBe(id);
  };
  const draft = "Synthetic private message " + randomUUID();
  const openDraft = async () => {
    await page.goto("/web/me");
    await page.getByRole("button", { name: "帮助与反馈" }).click();
    await page.locator('input[name="title"]').fill("Local test");
    await page.locator('textarea[name="message"]').fill(draft);
  };
  const send = page.getByRole("button", { name: "提交反馈" });
  await login(a);
  await openDraft();
  await login(b);
  await send.click();
  await expect(page.getByRole("alert").filter({ hasText: "登录已变更" })).toBeVisible();
  expect(await db.productFeedback.count({ where: { message: draft } })).toBe(0);
  const current = await page.request.get("/api/v1/me");
  expect((await current.json()).data.id).toBe(b);

  await login(a);
  await openDraft();
  let firstKey: string | null = null;
  await page.route("**/api/v1/feedback", async route => {
    firstKey = await route.request().headerValue("Idempotency-Key");
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await send.click();
  await expect(page.getByRole("alert").filter({ hasText: "未收到提交确认" })).toBeVisible();
  await expect(page.locator('textarea[name="message"]')).toHaveValue(draft);
  const replay = page.waitForResponse(response => response.url().endsWith("/api/v1/feedback"));
  await send.click();
  const acknowledgement = await replay;
  expect(firstKey).toBeTruthy();
  expect(await acknowledgement.request().headerValue("Idempotency-Key")).toBe(firstKey);
  expect(await acknowledgement.headerValue("Idempotency-Replayed")).toBe("true");
  await expect(page.getByText("反馈已提交", { exact: false })).toBeVisible();
  expect(await db.productFeedback.findMany({ where: { message: draft }, select: { userId: true } })).toEqual([{ userId: a }]);

  // Focusing the previous account's tab must not load a different profile
  // next to an unsent draft. Reject only the former page's refresh.
  await openDraft();
  const oldPage = await page.locator("[data-sideseat-session]").getAttribute("data-sideseat-session");
  expect(oldPage).toBeTruthy();
  await login(b);
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === "/api/v1/me" &&
    response.request().method() === "GET" && response.request().headers()["x-sideseat-page-session"] === oldPage);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  expect((await refresh).status()).toBe(401);
  const stillSignedIn = await page.request.get("/api/v1/me");
  expect((await stillSignedIn.json()).data.id).toBe(b);
});
