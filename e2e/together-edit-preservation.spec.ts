import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({ locale: "zh-CN", timezoneId: "UTC", viewport: { width: 390, height: 844 } });

test("lost intention receipts survive an undelivered edit without duplicating a publication or version", async ({ baseURL, page }) => {
  assertLocalTestDatabase();
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const db = new PrismaClient();
  const username = "togetherqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let userId: string | undefined;
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: "QA-" + randomUUID() + "!", displayName: "小林",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const id = (await signup.json()).data.userId as string;
    expect(id).toBeTruthy();
    userId = id;
    const path = "/api/v1/me/weekly-intents";
    const dialog = page.getByRole("dialog");
    const note = dialog.locator("textarea[name=note]");
    await page.goto("/web/together");
    const add = page.locator('button[aria-label="添加意愿"]');
    await add.click();
    for (const action of ["POST", "PATCH"]) {
      const creating = action === "POST";
      if (!creating) await page.locator(".sw-intent-card").getByRole("button", { name: "编辑", exact: true }).click();
      const title = creating ? "周四 Café" : "周五 Café";
      const save = dialog.getByRole("button", { name: creating ? "发布意愿" : "保存修改" });
      const keys: string[] = [];
      await page.route("**" + path + (creating ? "" : "/*"), async route => {
        if (route.request().method() !== action) return route.continue();
        keys.push(route.request().headers()["idempotency-key"]);
        if (keys.length === 1) {
          expect((await route.fetch()).status()).toBe(creating ? 201 : 200);
          return route.abort();
        }
        return keys.length === 2 ? route.abort() : route.continue();
      });
      await note.fill(title);
      await save.click();
      await expect(dialog.getByRole("alert")).toBeVisible();
      await note.fill("不同的意愿");
      await save.click();
      await expect.poll(() => keys.length).toBe(2);
      await expect(save).toBeEnabled();
      await note.fill(" " + title.normalize("NFD") + "\n");
      const replay = page.waitForResponse(r => r.url().includes(path) && r.request().method() === action);
      await save.click();
      const response = await replay;
      expect(keys[0]).toBeTruthy();
      expect(keys[0]).not.toBe(keys[1]);
      expect(keys[2]).toBe(keys[0]);
      expect(await response.headerValue("Idempotency-Replayed")).toBe("true");
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(".sw-intent-card")).toContainText(title);
      await expect(page.locator(".sw-intent-card .sw-intent-top .sw-label")).toHaveText("正在找同行");
      const rows = await db.weeklyIntent.findMany({ where: { userId: id }, select: { note: true, version: true } });
      expect(rows).toEqual([{ note: title, version: creating ? 1 : 2 }]);
    }
  } finally {
    if (userId) await db.user.deleteMany({ where: { id: userId, username } });
    await db.$disconnect();
  }
});

test("editing a paused intention preserves its other times, sport, time zone and matching setting", async ({ baseURL, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "togetherqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let userId: string | undefined;
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "小林",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const account = (await signup.json()).data;
    userId = account.userId;
    const headers = {
      Authorization: "Bearer " + account.accessToken,
      "X-SideSeat-Persistent-Intent": "1", "X-SideSeat-Flexible-Timing": "1",
    };
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const first = day(3), second = day(4);
    const timeWindows = [
      { startAt: first + "T08:15:00.000Z", endAt: first + "T09:45:00.000Z" },
      { startAt: second + "T15:00:00.000Z", endAt: second + "T16:30:00.000Z" },
    ];
    const path = "/api/v1/me/weekly-intents";
    // The full client can select several times and a structured sport. Omit
    // automaticMatching to exercise an existing intention without opt-in.
    const created = await page.request.post(path, {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { topic: "SPORTS", sportTag: "BADMINTON", note: "带球拍", exploreVisible: false,
        timeZone: "Europe/Berlin", timePreference: { kind: "EXACT" }, timeWindows },
    });
    expect(created.status()).toBe(201);
    const { intent } = (await created.json()).data;
    const original = {
      topic: "SPORTS", sportTag: "BADMINTON", sportOtherNote: null, automaticMatching: false,
      exploreVisible: false, timeZone: "Europe/Berlin", timePreference: { kind: "EXACT" }, timeWindows,
    };
    expect(intent).toMatchObject(original);
    const patch = async (button: Locator) => {
      const done = page.waitForResponse(r => r.request().method() === "PATCH" &&
        new URL(r.url()).pathname === path + "/" + intent.id);
      await button.click();
      const response = await done;
      expect(response.status()).toBe(200);
      return { result: (await response.json()).data.intent, sent: response.request().postDataJSON() };
    };

    await page.goto("/web/together");
    const card = page.locator(".sw-intent-card");
    const status = card.locator(".sw-intent-top .sw-label");
    await expect(status).toHaveText("尚未寻找");
    // UTC device, Berlin intention. The card must use the editor's clock.
    await expect(card.locator(`time[datetime="${timeWindows[0].startAt}"]`)).toHaveText(first + " 08:15 UTC+00:00");
    await expect(card).toContainText("时区 · UTC");
    const paused = await patch(card.getByRole("button", { name: "暂停意愿" }));
    await expect(card.getByRole("button", { name: "恢复意愿" })).toBeVisible();
    await expect(status).toHaveText("已暂停");
    const edit = card.getByRole("button", { name: "编辑", exact: true });
    const dialog = page.getByRole("dialog");
    const save = dialog.getByRole("button", { name: "保存修改" });
    await edit.click();
    await expect(dialog.locator("input[name=start]")).toHaveValue(first + "T08:15");
    await expect(dialog).toContainText("保留意愿时区 Europe/Berlin");
    await dialog.locator("textarea[name=note]").fill("我会带两副球拍");
    const notes = await patch(save);
    expect(notes.result).toMatchObject({ ...original, status: "PAUSED", note: "我会带两副球拍" });
    expect(notes.sent).toEqual({ action: "EDIT", expectedVersion: paused.result.version, note: "我会带两副球拍" });

    await expect(card.getByText("我会带两副球拍", { exact: true })).toBeVisible();
    await edit.click();
    await expect(dialog.locator(`time[datetime="${timeWindows[1].startAt}"]`)).toBeVisible();
    await expect(dialog.locator(`time[datetime="${timeWindows[1].endAt}"]`)).toBeVisible();
    await expect(dialog.locator("input[name=detail]")).toHaveValue("羽毛球");
    await dialog.locator("input[name=start]").fill(first + "T08:30");
    const changed = await patch(save);
    const updated = [{ ...timeWindows[0], startAt: first + "T08:30:00.000Z" }, timeWindows[1]];
    expect(changed.sent).toEqual({ action: "EDIT", expectedVersion: notes.result.version, timeWindows: updated });
    await page.reload();
    const resumed = await patch(card.getByRole("button", { name: "恢复意愿" }));
    expect(resumed.result).toMatchObject({ ...original, status: "ACTIVE", note: "我会带两副球拍", timeWindows: updated });
    await expect(card.getByRole("button", { name: "暂停意愿" })).toBeVisible();
    await expect(status).toHaveText("尚未寻找");

    // Older clients opted in through a separate 48-hour session. Simulate
    // that device's session without triggering matching or notifications.
    const now = Date.now();
    const session = await db.togetherMatchingSession.create({ data: {
      userId: account.userId, startedAt: new Date(now), matchingUntil: new Date(now + 48 * 3_600_000),
    } });
    const refresh = () => page.evaluate(() => { window.dispatchEvent(new Event("sideseat:web-refresh")); });
    await refresh();
    await expect(status).toHaveText("正在找同行");
    await db.togetherMatchingSession.update({ where: { id: session.id }, data: {
      startedAt: new Date(now - 49 * 3_600_000), matchingUntil: new Date(now - 3_600_000),
    } });
    await refresh();
    await expect(status).toHaveText("尚未寻找");
    await page.route("**/api/v1/client-config", async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.features.v2MutualOpportunity = false;
      return route.fulfill({ response, json });
    });
    await refresh();
    await expect(status).toHaveText("寻找暂不可用");
    expect(await db.weeklyIntent.findUniqueOrThrow({ where: { id: intent.id } })).toMatchObject({
      automaticMatching: false, exploreVisible: false, version: resumed.result.version,
    });
  } finally {
    try { if (userId) await db.user.deleteMany({ where: { id: userId, username } }); }
    finally { await db.$disconnect(); }
  }
});

test("classmates see the selected sport and only the published date and broad period", async ({ baseURL, page, request }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const users: { id: string; username: string }[] = [];
  async function classmate(client: APIRequestContext) {
    const username = "togetherqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
    const signup = await client.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "同学" + username.slice(-4),
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const account = (await signup.json()).data;
    const identity = { id: account.userId, username };
    users.push(identity);
    await db.user.update({ where: identity, data: {
      verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
    } });
    return account.accessToken;
  }
  try {
    const author = await classmate(request);
    await classmate(page.request);
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const note = "带上球拍 " + randomUUID().slice(0, 6);
    // Morning in the viewer's time zone is afternoon in the author's.
    const created = await request.post("/api/v1/me/weekly-intents", {
      headers: { Authorization: "Bearer " + author, "Idempotency-Key": randomUUID(),
        "X-SideSeat-Persistent-Intent": "1", "X-SideSeat-Flexible-Timing": "1" },
      data: { topic: "SPORTS", sportTag: "BADMINTON", note, exploreVisible: true,
        timeZone: "Europe/Berlin", timePreference: { kind: "EXACT" },
        timeWindows: [{ startAt: day + "T11:15:00.000Z", endAt: day + "T12:45:00.000Z" }] },
    });
    expect(created.status()).toBe(201);
    const { intent } = (await created.json()).data;
    const feed = page.waitForResponse(r => new URL(r.url()).pathname === "/api/v1/explore/intents");
    await page.goto("/web/together");
    await page.getByRole("tab", { name: "主动寻找" }).click();
    const summary = (await (await feed).json()).data.intents.find((row: { id: string }) => row.id === intent.id);
    expect(summary).toMatchObject({ sportTag: "BADMINTON", descriptionPreview: note });
    expect(summary.time).toEqual({ kind: "EXACT", startDate: day, endDate: day, period: "AFTERNOON" });
    expect(summary).not.toHaveProperty("timeWindows");
    const card = page.getByRole("article").filter({ hasText: note });
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("heading")).toHaveText("羽毛球");
    await expect(card.locator(".sw-label")).toHaveText(day.slice(5) + " · 下午");
    await expect(card).not.toContainText(/\d{1,2}:\d{2}/);
  } finally {
    try { if (users.length) await db.user.deleteMany({ where: { OR: users } }); }
    finally { await db.$disconnect(); }
  }
});

test.describe("owner timing on a Berlin device", () => {
  test.use({ timezoneId: "Europe/Berlin" });

  test("midnight and the repeated hour stay distinct as earlier windows pass", async ({ baseURL, page }) => {
    assertLocalTestDatabase();
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    const db = new PrismaClient();
    const username = "togetherqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
    let userId: string | undefined;
    try {
      const signup = await page.request.post("/api/auth/signup", { data: {
        username, password: `QA-${randomUUID()}!`, displayName: "小林",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(signup.status()).toBe(201);
      const account = (await signup.json()).data;
      userId = account.userId;
      const october = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 9, 31));
      october.setUTCDate(october.getUTCDate() - october.getUTCDay());
      const day = october.toISOString().slice(0, 10);
      const eve = new Date(october.getTime() - 86400_000).toISOString().slice(0, 10);
      const windows = [
        { startAt: eve + "T21:30:00.000Z", endAt: eve + "T22:30:00.000Z" },
        { startAt: day + "T00:30:00.000Z", endAt: day + "T01:30:00.000Z" },
        { startAt: day + "T04:30:00.000Z", endAt: day + "T05:30:00.000Z" },
      ];
      async function create(data: object) {
        const response = await page.request.post("/api/v1/me/weekly-intents", {
          headers: { Authorization: "Bearer " + account.accessToken, "Idempotency-Key": randomUUID(),
            "X-SideSeat-Persistent-Intent": "1", "X-SideSeat-Flexible-Timing": "1" },
          data: { topic: "COFFEE", timeZone: "UTC", exploreVisible: false, ...data },
        });
        expect(response.status()).toBe(201);
        return (await response.json()).data.intent;
      }
      const exact = await create({ activityText: "跨天咖啡", timePreference: { kind: "EXACT" }, timeWindows: windows });
      await create({ activityText: "下午茶", timeWindows: [],
        timePreference: { kind: "FLEXIBLE", startDate: eve, endDate: day, period: "AFTERNOON" } });

      const card = page.locator(".sw-intent-card").filter({ hasText: "跨天咖啡" });
      const flexible = page.locator(".sw-intent-card").filter({ hasText: "下午茶" });
      const time = (iso: string) => card.locator(`time[datetime="${iso}"]`);
      await page.goto("/web/together");
      await expect(card).toContainText("时区 · Europe/Berlin");
      await expect(time(windows[0].startAt)).toHaveText(eve + " 23:30 UTC+02:00");
      await expect(time(windows[0].endAt)).toHaveText(day + " 00:30 UTC+02:00");

      // Only the browser clock advances. No edit, refresh or timezone change
      // should remove the earlier windows from the server selection.
      await page.clock.setFixedTime(new Date(day + "T00:00:00Z"));
      await page.reload();
      await expect(card).toContainText("1 个时段已结束");
      await expect(time(windows[0].startAt)).toHaveCount(0);
      await expect(time(windows[1].startAt)).toHaveText(day + " 02:30 UTC+02:00");
      await expect(time(windows[1].endAt)).toHaveText("02:30 UTC+01:00");
      await expect(flexible).toContainText("已开始");
      await expect(flexible).toContainText("下午 · UTC");
      await flexible.getByRole("button", { name: "编辑" }).click();
      const modal = page.getByRole("dialog");
      await expect(modal).toContainText("原开始日期 " + eve + " 已过");
      await modal.getByRole("button", { name: "关闭" }).click();

      await page.clock.setFixedTime(new Date(day + "T01:00:00Z"));
      await page.reload();
      await expect(card).toContainText("进行中");
      await expect(card).toContainText("下一时段");
      await expect(time(windows[2].startAt)).toHaveText(day + " 05:30 UTC+01:00");
      await page.clock.setFixedTime(new Date(day + "T02:00:00Z"));
      await page.reload();
      await expect(card).toContainText("2 个时段已结束");
      await expect(card.locator("time")).toHaveCount(2);
      await expect(time(windows[2].startAt)).toHaveText(day + " 05:30 UTC+01:00");
      await card.getByRole("button", { name: "编辑" }).click();
      await expect(modal).toContainText("时段 1 · 已结束");
      await expect(modal).toContainText("时段 2 · 已结束");
      await expect(modal).toContainText("时段 3 · 下一时段");
      await expect(modal.locator("input[name=start]")).toHaveValue(day + "T05:30");
      const persisted = await db.weeklyIntent.findUniqueOrThrow({ where: { id: exact.id } });
      expect(persisted.timeWindows).toEqual(windows);
    } finally {
      try { if (userId) await db.user.deleteMany({ where: { id: userId, username } }); }
      finally { await db.$disconnect(); }
    }
  });
});

test("editing future availability leaves past and in-progress windows and a flexible start date intact", async ({ baseURL, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "togetherqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let owner: { id: string; username: string } | undefined;
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "小林",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const userId = (await signup.json()).data.userId as string;
    expect(userId).toBeTruthy();
    owner = { id: userId, username };
    await db.user.findUniqueOrThrow({ where: owner, select: { id: true } });

    // A real owner reaches these states as time passes. Seed only this new
    // account's rows so the browser and the server use the same clock.
    const now = Date.now();
    const day = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
    const slots = [-3, -2, 2, 3].map(offset => ({
      startAt: day(offset) + "T08:15:12.345Z",
      endAt: day(offset) + "T09:45:43.219Z",
    }));
    const currentSlots = [slots[0], {
      startAt: new Date(now - 30 * 60_000).toISOString(),
      endAt: new Date(now + 30 * 60_000).toISOString(),
    }];
    const base = { userId, createdAt: new Date(now - 4 * 86_400_000), topic: "COFFEE", timeZone: "Europe/Berlin" } as const;
    const exact = await db.weeklyIntent.create({ data: {
      ...base, activityText: "第三段可修改", timePreference: { kind: "EXACT" }, timeWindows: slots,
      expiresAt: new Date(slots[3].endAt),
    } });
    const ongoing = await db.weeklyIntent.create({ data: {
      ...base, activityText: "正在喝咖啡", timePreference: { kind: "EXACT" }, timeWindows: currentSlots,
      expiresAt: new Date(currentSlots[1].endAt),
    } });
    const preference = { kind: "FLEXIBLE", startDate: day(-1), endDate: day(2), period: "MORNING" };
    const flexible = await db.weeklyIntent.create({ data: {
      ...base, timeZone: "UTC", activityText: "空闲时间偏好", timePreference: preference, timeWindows: [],
      expiresAt: new Date(day(2) + "T23:59:59.999Z"),
    } });
    const dialog = page.getByRole("dialog");
    async function open(text: string) {
      await page.locator(".sw-intent-card").filter({ hasText: text }).getByRole("button", { name: "编辑" }).click();
    }
    async function save(row: { id: string; version: number }, changes: object) {
      const result = page.waitForResponse(response => response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === "/api/v1/me/weekly-intents/" + row.id);
      await dialog.getByRole("button", { name: "保存修改" }).click();
      const response = await result;
      expect(response.request().postDataJSON()).toEqual({ action: "EDIT", expectedVersion: row.version, ...changes });
      expect(response.status()).toBe(200);
      await expect(dialog).toHaveCount(0);
      return db.weeklyIntent.findUniqueOrThrow({ where: { id: row.id, userId } });
    }
    await page.goto("/web/together");
    await open("第三段可修改");
    await expect(dialog).toContainText("时段 1 · 已结束");
    await expect(dialog).toContainText("时段 2 · 已结束");
    await expect(dialog).toContainText("时段 3 · 下一时段");
    await expect(dialog.locator("input[name=start]")).toHaveValue(day(2) + "T08:15");
    await dialog.locator("input[name=start]").fill(day(2) + "T08:45");
    const updated = slots.map((slot, index) => index === 2 ? { ...slot, startAt: day(2) + "T08:45:00.000Z" } : slot);
    const changed = await save(exact, { timeWindows: updated });
    expect(changed.timeWindows).toEqual(updated);
    expect(changed.timeZone).toBe(base.timeZone);

    await open("正在喝咖啡");
    await expect(dialog).toContainText("所有时段均已开始");
    await expect(dialog.locator("input[name=start]")).toHaveCount(0);
    await dialog.locator("textarea[name=note]").fill("仍可发消息联系我");
    const note = await save(ongoing, { note: "仍可发消息联系我" });
    expect(note.note).toBe("仍可发消息联系我");
    expect(note.timeWindows).toEqual(currentSlots);

    await open("空闲时间偏好");
    await expect(dialog).toContainText("原开始日期 " + day(-1) + " 已过");
    await expect(dialog.locator("input[name=from]")).toHaveValue(day(-1));
    await dialog.locator("select[name=period]").selectOption("AFTERNOON");
    const revised = { ...preference, period: "AFTERNOON" };
    const result = await save(flexible, { timePreference: revised });
    expect(result.timePreference).toEqual(revised);
    expect(result.timeZone).toBe("UTC");
    expect(result.expiresAt).toEqual(flexible.expiresAt);
  } finally {
    try { if (owner) await db.user.deleteMany({ where: owner }); }
    finally { await db.$disconnect(); }
  }
});
