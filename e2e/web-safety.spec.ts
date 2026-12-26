import { randomBytes, randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

type Fixture = { headers: { Authorization: string }; db: PrismaClient; viewer: string; peer: string; suffix: string };
const test = base.extend<{ safety: Fixture }>({
  safety: async ({ page, baseURL }, provideFixture) => {
    const url = process.env.DATABASE_URL;
    const local = (value?: string) => value && ["localhost", "127.0.0.1"].includes(new URL(value).hostname);
    test.skip(!local(url) || !local(baseURL), "Only runs against a local app and local PostgreSQL.");
    const db = new PrismaClient();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const username = "safetyqa_" + suffix;
    try {
      const signed = await page.request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "同学" + suffix.slice(0, 4),
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(signed.status()).toBe(201);
      const { userId: viewer, accessToken }: { userId: string; accessToken: string } = (await signed.json()).data;
      const headers = { Authorization: "Bearer " + accessToken };
      await db.user.update({ where: { id: viewer, username }, data: { verifiedStudent: true } });
      const peer = await db.user.create({ data: {
        username: username + "_p", hashedPassword: "isolated-fixture", nickname: "小桥",
        school: "TUM", verifiedStudent: true, onboardingComplete: true,
      } });
      await provideFixture({ headers, db, viewer, peer: peer.id, suffix });
    } finally {
      await db.user.deleteMany({ where: { username: { in: [username, username + "_p"] } } });
      await db.$disconnect();
    }
  },
});

test.use({ locale: "zh-CN", viewport: { width: 390, height: 844 } });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function report(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("举报原因").selectOption("SPAM");
  await dialog.getByLabel(/补充说明/).fill("重复广告");
  await button(page, "提交举报").click();
  await expect(dialog.getByText("已提交举报", { exact: true })).toBeVisible();
  await button(page, "完成").click();
}

test("chat reports one received message and blocks the correct participant", async ({ page, safety, browser, baseURL }) => {
  const { db, viewer, peer } = safety;
  const [userAId, userBId] = [viewer, peer].sort();
  const thread = await db.connection.create({ data: { userAId, userBId } });
  const received = await db.message.create({ data: { senderId: peer, connectionId: thread.id, body: "新消息" } });
  await db.message.createMany({ data: [
    { senderId: peer, connectionId: thread.id, body: "撤回消息", deletedAt: new Date() },
    { senderId: viewer, connectionId: thread.id, body: "我的回复" },
  ] });
  await page.goto("/web/messages?chat=" + thread.id);
  await expect(button(page, "举报这条消息")).toHaveCount(1);
  await button(page, "举报这条消息").click();
  await report(page);
  expect(await db.report.count({ where: {
    reporterId: viewer, reportedUserId: peer, messageId: received.id, connectionId: thread.id,
    reason: "SPAM", details: "重复广告", status: "OPEN",
  } })).toBe(1);
  if (process.env.SIDESEAT_TEST_REVIEWER === "1") {
    // Explicitly opt in only on the disposable local server configured with
    // ADMIN_USERNAMES=weeklymoddemo. This never borrows a real admin session.
    const reviewer = await browser.newPage({ baseURL, locale: "en-GB" });
    const username = "weeklymoddemo";
    let account: string | undefined;
    try {
      const signed = await reviewer.request.post("/api/auth/signup", { data: {
        username, password: "QA-" + randomUUID() + "!", displayName: "测试审核员",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(signed.status()).toBe(201);
      account = (await signed.json()).data.userId;
      const queued = await db.report.findFirstOrThrow({ where: { messageId: received.id } });
      await reviewer.goto("/admin/reports?status=OPEN&q=" + encodeURIComponent("同学" + safety.suffix.slice(0, 4)));
      await button(reviewer, "Open details").click();
      await expect(reviewer.getByText("新消息", { exact: true })).toBeVisible();
      const notes = reviewer.getByPlaceholder("Internal handling notes");
      await notes.fill("Local test reviewed");
      await notes.locator("..").locator("select").selectOption("RESOLVED");
      await button(reviewer, "Save review").click();
      await expect.poll(() => db.reportAction.count({ where: {
        reportId: queued.id, actionType: "STATUS_CHANGED", actorEmail: username, toStatus: "RESOLVED",
      } })).toBe(1);
      expect((await db.report.findUniqueOrThrow({ where: { id: queued.id } })).resolvedAt).toBeTruthy();
    } finally {
      await reviewer.close();
      if (account) await db.user.deleteMany({ where: { id: account, username } });
    }
  }
  await button(page, "聊天选项").click();
  await button(page, "屏蔽对方").click();
  await button(page, "确认屏蔽").click();
  await expect.poll(() => db.block.count({ where: { blockerId: viewer, blockedId: peer } })).toBe(1);
  expect((await db.connection.findUniqueOrThrow({ where: { id: thread.id } })).status).toBe("BLOCKED");
});

test("Together reports a real intention without contacting its author and removes blocked cards", async ({ page, safety }) => {
  test.skip(process.env.V2_EXPLORE_INTENTS_ENABLED !== "1", "Requires Explore, weekly intents and mutual opportunities.");
  const { db, viewer, peer, suffix } = safety;
  const text = "咖啡 " + suffix;
  const intent = await db.weeklyIntent.create({ data: {
    userId: peer, topic: "COFFEE", activityText: text, timeWindows: [],
    timePreference: { kind: "UNDECIDED" }, exploreVisible: true, automaticMatching: false,
  } });
  await page.goto("/web/together");
  await page.getByRole("tab", { name: "主动寻找" }).click();
  const card = page.getByRole("article").filter({ hasText: text });
  const safetyButton = card.getByRole("button", { name: "举报或屏蔽" });
  await safetyButton.click();
  await button(page, "取消").click();
  expect(await db.weeklyIntent.count({ where: { exploreResponseToId: intent.id } })).toBe(0);
  await safetyButton.click();
  await report(page);
  expect(await db.report.count({ where: {
    reporterId: viewer, reportedUserId: peer, status: "OPEN", reason: "SPAM", details: { contains: intent.id },
  } })).toBe(1);
  const draft = await db.mutualOpportunity.findFirstOrThrow({ where: {
    OR: [{ intentAId: intent.id }, { intentBId: intent.id }],
  }, include: { messageRequest: true } });
  expect(draft.status).toBe("DRAFT");
  expect(draft.messageRequest).toBeNull();
  expect(draft.connectionId).toBeNull();
  await safetyButton.click();
  await button(page, "屏蔽这位同学").click();
  await button(page, "确认屏蔽").click();
  await expect(card).toHaveCount(0);
  expect(await db.block.count({ where: { blockerId: viewer, blockedId: peer } })).toBe(1);
});

test("guest safety uses a non-authorizing reference and hides only the selected plan", async ({ browser, baseURL, safety }) => {
  const { db, peer } = safety;
  const guest = await browser.newPage({ baseURL, locale: "zh-CN", viewport: { width: 390, height: 844 } });
  try {
    for (const collaborative of [false, true]) {
      const plan = await db.timePoll.create({ data: {
        token: randomBytes(24).toString("base64url"), creatorId: peer, title: "Test private plan",
        dates: [new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)], timeZone: "Europe/Berlin",
        slots: [], startMinute: 600, endMinute: 720,
        ...(collaborative ? { collaboration: { version: 1, activity: true, location: true, time: true, activityType: "COFFEE", finalized: false } } : {}),
      } });
      await guest.goto("/time-polls/" + plan.token);
      await guest.getByText("举报或隐藏此计划", { exact: true }).click();
      await expect(guest.getByText(plan.id, { exact: true })).toBeVisible();
      const contact = guest.getByRole("link", { name: /写邮件举报|联系支持/ });
      await expect(contact).toHaveAttribute("referrerpolicy", "no-referrer");
      const href = decodeURIComponent((await contact.getAttribute("href"))!);
      expect(href.includes(plan.title) || href.includes(plan.token) || href.includes(peer)).toBe(false);
      if (process.env.NEXT_PUBLIC_SUPPORT_EMAIL) expect(href.endsWith("举报 SideSeat 计划 " + plan.id)).toBe(true);
      expect((await guest.request.get("/api/public/time-polls/" + plan.id)).status()).toBe(404);
      await button(guest, "在此浏览器隐藏").click();
      await expect(button(guest, "重新显示计划")).toBeVisible();
      await guest.reload();
      await button(guest, "重新显示计划").click();
      await expect(guest.getByText(plan.title, { exact: true }).first()).toBeVisible();
      expect(await db.timePollGuest.count({ where: { pollId: plan.id } })).toBe(0);
    }
  } finally { await guest.close(); }
});

test("German and English guests can submit availability and confirm an invitation on narrow screens", async ({ page, browser, baseURL, safety }, testInfo) => {
  test.setTimeout(240_000);
  const title = "Badminton";
  const location = "Campus";
  const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  for (const language of ["de", "en"] as const) {
    const de = language === "de";
    const guest = await browser.newPage({ baseURL, locale: de ? "de-DE" : "en-GB",
      colorScheme: de ? "dark" : "light", viewport: { width: 320, height: 750 } });
    try {
      for (const collaborative of [false, true]) {
        const created = await page.request.post("/api/v1/time-polls", { headers: { ...safety.headers, "Idempotency-Key": randomUUID() }, data: {
          title, location, dates: [date], timeZone: "Europe/Berlin", startMinute: 600, endMinute: 660,
          ...(collaborative ? { collaboration: { activity: false, location: false, time: true,
            activityType: title, activityOptions: [], locationOptions: [] } } : {}),
        } });
        expect(created.status()).toBe(201);
        const plan = (await created.json()).data;
        const endpoint = "/api/v1/time-polls/" + plan.token;
        await guest.goto("/time-polls/" + plan.token);
        await expect(guest.locator("main")).toHaveAttribute("lang", language);
        await guest.addStyleTag({ content: "html { font-size: 125% !important }" });
        await guest.getByLabel(de ? "Dein Name" : "Your name", { exact: true }).fill("Alex");
        await guest.getByTestId("time-poll-cell-0").click();
        const languagePicker = guest.getByRole("combobox");
        await languagePicker.selectOption("zh-CN");
        await expect(guest.locator("main")).toHaveAttribute("lang", "zh-CN");
        await languagePicker.selectOption(language);
        await expect(guest.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "true");
        await expect(guest.getByTestId("availability-submit")).toHaveText(de
          ? collaborative ? "Auswahl senden" : "Freie Zeiten senden"
          : collaborative ? "Submit my preferences" : "Submit my availability");
        expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await guest.getByTestId("availability-submit").click();
        await expect(guest.getByText(de
          ? collaborative ? "Auswahl gesendet" : "Freie Zeiten gesendet"
          : collaborative ? "Preferences submitted" : "Availability submitted", { exact: true })).toBeVisible();
        const read = (await (await page.request.get(endpoint, { headers: safety.headers })).json()).data;
        expect(read.invitees).toHaveLength(1);
        const invited = await page.request.post(endpoint + "/invitations", { headers: safety.headers, data: {
          start: read.slots[0].start, end: read.slots[1].end, version: read.invitationVersion,
          attendeeIds: [read.invitees[0].id], linkParticipantCount: 20,
          ...(collaborative ? { arrangement: { title, location, activityType: title } } : {}),
        } });
        expect(invited.status()).toBe(200);
        await guest.reload();
        const accept = button(guest, de ? "Zusagen" : "Confirm participation");
        await expect(accept).toBeVisible();
        await expect(guest.locator("main")).toHaveAttribute("lang", language);
        expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await guest.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await guest.screenshot({ path: testInfo.outputPath(language + (collaborative ? "-collaboration.png" : "-invitation.png")) });
        await guest.addStyleTag({ content: "html { font-size: 125% !important }" });
        expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await accept.click();
        await expect(guest.getByText(de ? /Du (hast zugesagt|bist dabei)/ : /You're attending/).first()).toBeVisible();
        expect(await safety.db.timePollInvitation.count({ where: {
          poll: { token: plan.token }, guestId: { not: null }, status: "ACCEPTED",
        } })).toBe(1);
        await guest.goto("/time-poll-recovery/" + plan.token);
        await expect(guest.locator("main")).toHaveAttribute("lang", language);
        await expect(guest.locator("a[href^='sideseat:']")).toHaveCount(0);
      }
    } finally { await guest.close(); }
  }
});

test("signed-in participants can report either plan format and leave the plan after blocking its organizer", async ({ page, safety }) => {
  const { db, viewer, peer } = safety;
  for (const collaborative of [false, true]) {
    const plan = await db.timePoll.create({ data: {
      token: randomBytes(24).toString("base64url"), creatorId: peer, title: "Test shared plan",
      dates: [new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)], timeZone: "Europe/Berlin",
      slots: [], startMinute: 600, endMinute: 720,
      ...(collaborative ? { collaboration: { version: 1, activity: true, location: true, time: true, activityType: "Coffee", finalized: false } } : {}),
    } });
    await page.goto("/web/plans/" + plan.token);
    const safetyButton = button(page, "举报或屏蔽发起人");
    await safetyButton.click();
    await report(page);
    const reportRow = await db.report.findFirstOrThrow({ where: {
      reporterId: viewer, reportedUserId: peer, reason: "SPAM", status: "OPEN", details: { contains: plan.id },
    } });
    expect(reportRow.details?.includes(plan.token)).toBe(false);
    if (!collaborative) continue;
    await safetyButton.click();
    await button(page, "屏蔽这位同学").click();
    await expect(page.getByText(/也可能取消共同计划/)).toBeVisible();
    await button(page, "确认屏蔽").click();
    await expect(page).toHaveURL(/\/web\/plans$/);
    expect(await db.block.count({ where: { blockerId: viewer, blockedId: peer } })).toBe(1);
    expect((await page.request.get("/api/v1/time-polls/" + plan.token, { headers: safety.headers })).status()).toBe(404);
  }
});
