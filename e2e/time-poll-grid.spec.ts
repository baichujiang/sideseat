import { randomUUID } from "node:crypto";
import { test, expect, chromium, webkit, type APIRequestContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

assertLocalTestDatabase();
const prisma = new PrismaClient();
const tokens: string[] = [];
let headers: { Authorization: string };
const organizer = "gridqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
let creatorId: string | undefined;
test.beforeAll(async ({ request, baseURL }) => {
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const signup = await request.post("/api/auth/signup", { data: {
    username: organizer, password: `QA-${randomUUID()}!`, displayName: "主办人",
    school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
  } });
  expect(signup.status()).toBe(201);
  const { userId, accessToken } = (await signup.json()).data;
  creatorId = userId;
  headers = { Authorization: `Bearer ${accessToken}` };
});
test.afterAll(async () => {
  await prisma.timePoll.deleteMany({ where: { token: { in: tokens } } });
  if (creatorId) await prisma.user.deleteMany({ where: { id: creatorId, username: organizer } });
  await prisma.$disconnect();
});
async function create(request: APIRequestContext, days: number, endMinute: number) {
  const dates = Array.from({ length: days }, (_, n) => new Date(Date.now() + (n + 3) * 86400000).toISOString().slice(0, 10));
  const response = await request.post("/api/v1/time-polls", { headers: { ...headers, "Idempotency-Key": randomUUID() }, data: { title: "Unified availability grid QA", timeZone: "Europe/Berlin", dates, startMinute: 540, endMinute, durationMinutes: 60, expectedCount: 2 } });
  expect(response.status()).toBe(201);
  const poll = (await response.json()).data; tokens.push(poll.token); return poll;
}
async function join(page: Page, token: string) {
  await page.goto(`/time-polls/${token}`);
  await page.locator("#poll-nickname").fill("时间格游客");
  await expect(page.getByTestId("availability-submit")).toBeDisabled();
  await page.locator("#poll-nickname").blur();
  await page.getByTestId("time-poll-grid").evaluate(grid => grid.scrollIntoView({ block: "center", behavior: "instant" }));
}
async function submit(page: Page, expected: "已提交空闲" | "这些时间都不行" = "已提交空闲") {
  await expect(page.getByTestId("availability-submit")).toBeEnabled();
  const saved = page.waitForResponse(r => r.url().endsWith("/response") && r.request().method() === "PUT");
  await page.getByTestId("availability-submit").click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByRole("status").filter({ hasText: expected })).toHaveText(expected);
}

test("day selection, partial color, undo, keyboard, explicit submission and integrated heatmap match the app in Chromium and WebKit", async ({ request, baseURL }) => {
  test.setTimeout(120000);
  for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]] as const) {
    const poll = await create(request, 2, 600);
    const browser = await engine.launch();
    const context = await browser.newContext({ baseURL, viewport: { width: 430, height: 932 }, locale: "zh-CN", hasTouch: true, isMobile: true,
      ignoreHTTPSErrors: new URL(baseURL!).protocol === "https:" && test.info().project.use.ignoreHTTPSErrors === true,
    });
    const page = await context.newPage();
    try {
      await join(page, poll.token);
      const cell = (id: number) => page.getByTestId(`time-poll-cell-${id}`);
      const day = page.getByTestId(`time-poll-day-${poll.dates[0]}`);
      const first = (await cell(0).boundingBox())!, last = (await cell(6).boundingBox())!;
      await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2); await page.mouse.down();
      await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 8 }); await page.mouse.up();
      for (const id of [0, 2, 4, 6]) await expect(cell(id)).toHaveAttribute("aria-pressed", "true");
      await page.getByTestId("time-poll-undo").tap(); await expect(cell(0)).toHaveAttribute("aria-pressed", "false");
      await cell(4).tap(); await cell(0).tap();
      await expect(day).toHaveAttribute("aria-label", /已选中部分时段/);
      await expect(day).toHaveCSS("background-color", "rgb(255, 240, 199)");
      await day.tap(); await expect(day).toHaveAttribute("aria-pressed", "true");
      for (const id of [0, 2, 4]) await expect(cell(id)).toHaveAttribute("aria-pressed", "true");
      await expect(cell(0).getByText("✓", { exact: true })).toHaveCSS("background-color", "rgb(20, 117, 92)");
      await day.tap(); await expect(cell(0)).toHaveAttribute("aria-pressed", "false"); await expect(cell(4)).toHaveAttribute("aria-pressed", "true");
      await page.getByTestId("time-poll-undo").tap(); await expect(day).toHaveAttribute("aria-pressed", "true");
      const saved = async () => (await (await context.request.get(`/api/public/time-polls/${poll.token}`)).json()).data;
      expect((await saved()).viewerId).toBeFalsy();
      await submit(page);
      expect((await saved()).mySlotIds).toEqual([0, 1, 2, 3, 4, 5]);
      await page.screenshot({ path: test.info().outputPath(`${name}-day-selected.png`), fullPage: true });
      await page.reload(); await expect(cell(0)).toHaveAttribute("aria-pressed", "true"); await expect(cell(4)).toHaveAttribute("aria-pressed", "true");
      await cell(0).focus(); await page.keyboard.press("Space");
      await expect(cell(0)).toHaveAttribute("aria-pressed", "false");
      // The heatmap is now part of the editor. Its counts preview the draft,
      // but another browser can only see the last explicitly submitted vote.
      await expect(cell(0)).toHaveAccessibleName(/0 人有空/);
      await expect(cell(2)).toHaveAccessibleName(/1 人有空/);
      await expect(cell(2).getByText("1", { exact: true })).toBeVisible();
      const publicPoll = (await (await request.get(`/api/public/time-polls/${poll.token}`)).json()).data;
      expect(publicPoll.viewerId).toBeFalsy();
      expect(publicPoll.participants[0].slotIds).toEqual([0, 1, 2, 3, 4, 5]);
      await page.getByTestId("time-poll-undo").tap(); await expect(cell(0)).toHaveAttribute("aria-pressed", "true");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(cell(0).getByText("✓", { exact: true })).toHaveCSS("background-color", "rgb(59, 158, 128)");
      await page.screenshot({ path: test.info().outputPath(`${name}-dark.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // The collection view is editable. Once the organizer sends the
      // invitation, its timetable must be read-only in both engines.
      const invitation = await request.post(`/api/v1/time-polls/${poll.token}/invitations`, {
        headers, data: { version: 0, start: poll.slots[0].start, attendeeIds: [publicPoll.participants[0].id] },
      });
      expect(invitation.status()).toBe(200);
      await page.reload();
      await expect(page.getByTestId("plan-invitation-window")).toBeVisible();
      await expect(cell(2)).toHaveCount(0);
      await expect(day).toHaveCount(0);
      await expect(page.getByTestId("availability-submit")).toHaveCount(0);
    } finally { await context.close(); await browser.close(); }
  }
});

test("legacy half selections stay partial and heatmap requires the same person throughout 30 minutes", async ({ browser, request, baseURL }) => {
  const poll = await create(request, 1, 600);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, locale: "zh-CN", hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    const path = `/api/public/time-polls/${poll.token}`;
    const joined = await context.request.post(path + "/participant", { data: { displayName: "旧版游客" } });
    expect(joined.status()).toBe(200);
    const guest = (await joined.json()).data;
    expect((await context.request.put(`${path}/response`, { data: { participantId: guest.viewerId, displayName: guest.myDisplayName, slotIds: [0] } })).status()).toBe(200);
    expect((await request.put(`/api/v1/time-polls/${poll.token}/response`, { headers, data: { displayName: "Host", slotIds: [1] } })).status()).toBe(200);
    await page.goto(`/time-polls/${poll.token}`);
    const first = page.getByTestId("time-poll-cell-0");
    await expect(first).toHaveAttribute("aria-pressed", "mixed");
    await expect(first).toHaveAttribute("aria-label", /09:00–09:30/);
    await expect(first.getByText("−", { exact: true })).toHaveCSS("background-color", "rgb(255, 240, 199)");
    await expect(page.getByTestId("time-poll-cell-1")).toHaveCount(0);
    const saved = async () => (await (await context.request.get(path)).json()).data.mySlotIds;
    expect(await saved()).toEqual([0]);
    await expect(first).toHaveAccessibleName(/0 人有空/);
    await expect(first.getByText("0", { exact: true })).toBeVisible();
    await first.tap();
    await expect(first).toHaveAccessibleName(/1 人有空/);
    expect(await saved()).toEqual([0]);
    await submit(page); await expect.poll(saved).toEqual([0, 1]);
    await page.getByTestId("time-poll-undo").tap(); await submit(page); await expect.poll(saved).toEqual([0]);
    await first.scrollIntoViewIfNeeded();
    const a = (await first.boundingBox())!, b = (await page.getByTestId("time-poll-cell-2").boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.up();
    await submit(page); await expect.poll(saved).toEqual([0, 1, 2, 3]);
    await page.getByTestId("time-poll-undo").tap(); await submit(page); await expect.poll(saved).toEqual([0]);
    await page.reload(); await expect(first).toHaveAttribute("aria-pressed", "mixed");
  } finally { await context.close(); }
});

test("real touch swipes scroll without edits; hold paints, erases and cancels without a premature save", async ({ browser, request, baseURL }) => {
  test.setTimeout(120000);
  const poll = await create(request, 7, 1320);
  const context = await browser.newContext({ baseURL, viewport: { width: 430, height: 932 }, locale: "zh-CN", hasTouch: true, isMobile: true,
      ignoreHTTPSErrors: new URL(baseURL!).protocol === "https:" && test.info().project.use.ignoreHTTPSErrors === true,
    });
  const page = await context.newPage();
  try {
    await join(page, poll.token);
    const grid = page.getByTestId("time-poll-grid");
    await grid.scrollIntoViewIfNeeded();
    const cdp = await context.newCDPSession(page);
    const touch = async (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", x = 0, y = 0) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }] });
    const box = (await grid.boundingBox())!;
    await touch("touchStart", box.x + 130, box.y + 390);
    for (let n = 1; n <= 12; n++) await touch("touchMove", box.x + 130, box.y + 390 - n * 20);
    await touch("touchEnd");
    await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
    await touch("touchStart", box.x + 330, box.y + 220);
    for (let n = 1; n <= 10; n++) await touch("touchMove", box.x + 330 - n * 20, box.y + 220);
    await touch("touchEnd");
    await expect.poll(() => grid.evaluate((el) => el.scrollLeft)).toBeGreaterThan(30);
    const saved = async () => (await (await context.request.get(`/api/public/time-polls/${poll.token}`)).json()).data.mySlotIds;
    expect(await saved()).toEqual([]);
    // Native touch scrolling can still be decelerating after touchEnd. Measure
    // the hold targets only once the viewport has settled.
    await grid.evaluate((el) => new Promise<void>((resolve) => {
      let last = `${el.scrollTop}|${el.scrollLeft}`, stable = 0;
      const frame = () => {
        const next = `${el.scrollTop}|${el.scrollLeft}`;
        stable = next === last ? stable + 1 : 0; last = next;
        if (stable >= 8) resolve(); else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }));
    const hold = async () => {
      // The first successful submission scrolls the page to the table.
      // Complete that motion before starting the next native touch.
      await grid.evaluate((el) => {
        el.scrollIntoView({ block: "center", behavior: "instant" });
        el.scrollTo({ top: 0, left: 0, behavior: "instant" });
      });
      const first = page.getByTestId("time-poll-cell-0");
      await first.tap({ trial: true });
      const before = await first.getAttribute("aria-pressed");
      const box = (await first.boundingBox())!;
      const hit = await first.evaluateHandle(el => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      });
      await touch("touchStart", box.x + box.width / 2, box.y + box.height / 2);
      await expect(first).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true", { timeout: 3000 });
      // Native touchmove/touchend keep the original target through the drag.
      // Removing it when the selection preview changes loses both events.
      const target = await hit.evaluate(el => ({ tag: el?.tagName, connected: el?.isConnected }));
      await hit.dispose();
      expect(target, "The original touch target must survive its selection preview").toMatchObject({ connected: true });
    };
    await hold();
    const end = (await page.getByTestId("time-poll-cell-2").boundingBox())!;
    await touch("touchMove", end.x + end.width / 2, end.y + end.height / 2);
    await expect(page.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "true");
    expect(await saved()).toEqual([]);
    await touch("touchCancel"); await expect(page.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "false");
    expect(await saved()).toEqual([]);
    await hold();
    const paintEnd = (await page.getByTestId("time-poll-cell-2").boundingBox())!;
    await touch("touchMove", paintEnd.x + paintEnd.width / 2, paintEnd.y + paintEnd.height / 2); await touch("touchEnd");
    await submit(page); await expect.poll(saved).toEqual([0, 1, 2, 3]);
    await hold();
    const eraseEnd = (await page.getByTestId("time-poll-cell-2").boundingBox())!;
    await touch("touchMove", eraseEnd.x + eraseEnd.width / 2, eraseEnd.y + eraseEnd.height / 2);
    await expect(page.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "false", { timeout: 3000 });
    await touch("touchEnd");
    await expect(page.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "false", { timeout: 3000 });
    expect(await saved()).toEqual([0, 1, 2, 3]);
    await submit(page, "这些时间都不行"); await expect.poll(saved).toEqual([]);
    await page.getByTestId("time-poll-undo").tap(); await submit(page); await expect.poll(saved).toEqual([0, 1, 2, 3]);
    await page.reload(); await expect(page.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});
