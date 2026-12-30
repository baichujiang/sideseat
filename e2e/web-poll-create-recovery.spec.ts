import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

const endpoint = "/api/v1/time-polls";
const path = "/web/plans?create=1";
const title = (page: Page) => page.getByPlaceholder("想约大家做什么？");
const send = (page: Page) => page.getByTestId("activity-create-submit");
const alert = (page: Page) => page.getByTestId("activity-create-editor").getByRole("alert");
const confirmNew = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "确认另建计划" });
const name = "周末球局";

type Creation = {
  db: PrismaClient;
  owner: string;
  signup: () => Promise<string>;
  count: () => Promise<number>;
  keys: string[];
};
const test = base.extend<{ creation: Creation }>({
  creation: async ({ baseURL, page }, provide) => {
    assertLocalTestDatabase();
    const url = new URL(process.env.DATABASE_URL!);
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    expect(["postgres:", "postgresql:"]).toContain(url.protocol);
    expect(url.pathname).toMatch(/_test$/);
    expect([...url.searchParams.keys()].every(k => ["schema", "connection_limit"].includes(k))).toBe(true);
    const db = new PrismaClient();
    const users: string[] = [];
    async function signup(): Promise<string> {
      const result = await page.request.post("/api/auth/signup", { data: {
        username: "qa_create_" + randomUUID().replaceAll("-", "").slice(0, 10), password: "QA-" + randomUUID() + "!",
        displayName: "主办人", school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const { userId } = (await result.json()).data;
      users.push(userId);
      return userId;
    }
    try {
      const owner = await signup();
      const keys: string[] = [];
      page.context().on("request", r => {
        if (r.method() === "POST" && new URL(r.url()).pathname === endpoint) keys.push(r.headers()["idempotency-key"]);
      });
      const count = () => db.timePoll.count({ where: { creatorId: owner } });
      await page.goto(path);
      await title(page).fill(name);
      await expect(page.getByText("草稿已保存", { exact: true })).toBeVisible();
      await provide({ db, owner, signup, count, keys });
    } finally {
      try { await db.user.deleteMany({ where: { id: { in: users } } }); }
      finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", timezoneId: "UTC", viewport: { width: 390, height: 844 } });

async function lose(page: Page, committed = true) {
  let token = "";
  await page.route("**" + endpoint, async route => {
    if (route.request().method() !== "POST") return route.continue();
    if (committed) {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      token = (await response.json()).data.token;
    }
    await route.abort("failed");
  });
  const failure = page.waitForEvent("requestfailed", r => r.method() === "POST" && new URL(r.url()).pathname === endpoint);
  await send(page).click();
  await failure;
  await page.unroute("**" + endpoint);
  await expect(alert(page)).toBeVisible();
  await expect(send(page)).toBeEnabled();
  return token;
}

async function submit(page: Page, status = 201, replayed = false, replayOnly = replayed, action = send(page)) {
  const response = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === endpoint);
  await action.click();
  const result = await response;
  expect(result.status()).toBe(status);
  expect(result.request().headers()["idempotency-replay-only"]).toBe(replayOnly ? "true" : undefined);
  if (status !== 201) return (await result.json()).error;
  expect(result.headers()["idempotency-replayed"]).toBe(replayed ? "true" : undefined);
  const poll = (await result.json()).data;
  // The detail opens with ?share=1, then consumes it via router.replace.
  // Wait for that second navigation before opening the next draft in WebKit.
  await expect(page).toHaveURL(new RegExp("/web/plans/" + poll.token + "$"));
  return poll;
}

test("UC02.5 lost creation survives A/B/A editing, reload and a fresh identical plan", async ({ page, creation }) => {
  const token = await lose(page);
  await title(page).fill("第二场活动");
  await lose(page, false);
  await page.reload();
  await expect(title(page)).toHaveValue("第二场活动");
  await title(page).fill(" " + name + " ");
  expect((await submit(page, 201, true)).token).toBe(token);
  const { keys, count } = creation;
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).not.toBe(keys[0]);
  expect(keys[2]).toBe(keys[0]);
  expect(await count()).toBe(1);
  await page.goto(path);
  await expect(title(page)).toHaveValue("");
  await title(page).fill(name);
  expect((await submit(page)).token).not.toBe(token);
  expect(keys[3]).not.toBe(keys[0]);
  expect(await count()).toBe(2);
});

test("UC02.5 a late retry of A preserves B and creates two distinct plan links and locations", async ({ page, creation }) => {
  await page.getByRole("button", { name: "一起商量地点" }).click();
  await page.getByLabel("已确定的地点").fill("北区球场");
  const token = await lose(page);
  const next = await page.context().newPage();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    await next.goto(path);
    await expect(title(next)).toHaveValue(name);
    await title(next).fill("另一页的新草稿");
    await expect(next.getByText("草稿已保存", { exact: true })).toBeVisible();
    let captured = false;
    await page.route("**" + endpoint, async route => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      expect(route.request().headers()["idempotency-replay-only"]).toBe("true");
      expect(response.headers()["idempotency-replayed"]).toBe("true");
      captured = true;
      await held;
      await route.fulfill({ response });
    });
    await send(page).click();
    await expect.poll(() => captured).toBe(true);
    await expect(title(page)).toBeDisabled();
    await expect(send(page)).toBeDisabled();
    // The retry must not overwrite edits made either before or during its flight.
    await next.reload();
    await expect(title(next)).toHaveValue("另一页的新草稿");
    const location = next.getByLabel("已确定的地点");
    await location.fill("南区体育馆");
    await expect(next.getByText("草稿已保存", { exact: true })).toBeVisible();
    release();
    await expect(page).toHaveURL(new RegExp("/web/plans/" + token + "$"));
    await next.reload();
    await expect(title(next)).toHaveValue("另一页的新草稿");
    await expect(location).toHaveValue("南区体育馆");
    expect(await creation.count()).toBe(1);
    const second = await submit(next);
    expect(second.token).not.toBe(token);
    expect(creation.keys[0]).toBe(creation.keys[1]);
    expect(creation.keys[2]).not.toBe(creation.keys[0]);
    expect(await creation.count()).toBe(2);
    for (const [tab, id, label, venue] of [[page, token, name, "北区球场"],
      [next, second.token, "另一页的新草稿", "南区体育馆"]] as const) {
      const detail = await tab.request.get(endpoint + "/" + id);
      expect(detail.status()).toBe(200);
      const { data } = await detail.json();
      expect(data).toMatchObject({ title: label, location: venue, token: id });
      expect(new URL(data.shareUrl).pathname).toBe("/time-polls/" + id);
      await expect(tab.getByRole("dialog").locator("input[readonly]")).toHaveValue(data.shareUrl);
      await expect(tab.getByRole("dialog")).toContainText(venue);
    }
  } finally { release(); await next.close(); }
});

test("UC02.5 two tabs opening the same unsent draft submit one plan", async ({ page, creation }) => {
  const next = await page.context().newPage();
  try {
    await next.goto(path);
    await expect(title(next)).toHaveValue(name);
    const first = await submit(page);
    expect((await submit(next, 201, true)).token).toBe(first.token);
    expect(creation.keys).toEqual([creation.keys[0], creation.keys[0]]);
    expect(await creation.count()).toBe(1);
  } finally { await next.close(); }
});

for (const edit of ["unchanged", "whitespace", "A/B/A"] as const) {
  test("UC02.5 a second tab reuses a lost receipt and retires its draft after " + edit, async ({ page, creation }) => {
    const next = await page.context().newPage();
    try {
      await next.goto(path);
      await expect(title(next)).toHaveValue(name);
      const token = await lose(page);
      if (edit === "whitespace") await title(next).fill(" " + name + " ");
      if (edit === "A/B/A") {
        await title(next).fill("中途换场");
        await expect(next.getByText("草稿已保存", { exact: true })).toBeVisible();
        await next.reload();
        await expect(title(next)).toHaveValue("中途换场");
        await title(next).fill(name);
      }
      expect((await submit(next, 201, true)).token).toBe(token);
      expect(creation.keys).toEqual([creation.keys[0], creation.keys[0]]);
      expect(await creation.count()).toBe(1);
      await next.goto(path);
      await expect(title(next)).toHaveValue("");
      await title(next).fill(name);
      expect((await submit(next)).token).not.toBe(token);
      expect(creation.keys[2]).not.toBe(creation.keys[0]);
      expect(await creation.count()).toBe(2);
    } finally { await next.close(); }
  });
}

test("UC02.5 an already open tab honors the first tab's 24-hour boundary", async ({ page, creation }) => {
  const next = await page.context().newPage();
  try {
    const now = new Date();
    await page.clock.setFixedTime(now);
    await next.goto(path);
    await expect(title(next)).toHaveValue(name);
    await lose(page);
    await next.clock.setFixedTime(new Date(+now + 86_400_000));
    await send(next).click();
    await expect(alert(next)).toContainText("重试期限已过");
    await expect(confirmNew(next)).toBeVisible();
    expect(creation.keys).toHaveLength(1);
    expect(await creation.count()).toBe(1);
  } finally { await next.close(); }
});

test("UC02.5 a retained plan uses its own date when the device is already on tomorrow", async ({ page, creation }) => {
  // Restore a west-coast draft on the UTC device after midnight, before the plan starts.
  await page.getByRole("button", { name: "一起商量时间" }).click();
  await page.getByRole("button", { name: "调整", exact: true }).click();
  const date = await page.getByLabel("活动日期").inputValue();
  await page.getByLabel("开始时间").fill("20:00");
  await page.getByLabel("结束时间").fill("21:30");
  await page.evaluate(owner => {
    const key = "sideseat:web:activity-create:v1:" + owner;
    const draft = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...draft, timeZone: "America/Los_Angeles" }));
  }, creation.owner);
  await page.clock.setFixedTime(new Date(Date.parse(date + "T00:30:00Z") + 86_400_000));
  await page.reload();
  await page.getByRole("button", { name: "调整", exact: true }).click();
  await expect(page.getByLabel("活动日期")).toHaveValue(date);
  expect(await page.getByLabel("活动日期").evaluate(node => (node as HTMLInputElement).validity.valid)).toBe(true);
  const result = await submit(page);
  expect(result).toMatchObject({ timeZone: "America/Los_Angeles", dates: [date] });
  expect(await creation.count()).toBe(1);
});

test("UC02.5 a lost creation replays the current arrangement after another device reschedules", async ({ page, creation }) => {
  const token = await lose(page);
  const path = endpoint + "/" + token;
  const detail = await page.request.get(path);
  const { slots } = (await detail.json()).data;
  const start = slots.at(-5).start;
  const arrangement = { title: "改期后的比赛", activityType: "网球", location: "南区球馆" };
  const invited = await page.request.post(path + "/invitations", { data: {
    version: 0, start, arrangement, attendeeIds: [], linkJoinOpen: true, linkParticipantCount: 4,
  } });
  expect(invited.status()).toBe(200);
  await page.reload();
  const result = await submit(page, 201, true);
  expect(result).toMatchObject({ token, title: arrangement.title, location: arrangement.location,
    chosenStart: start, invitationVersion: 1, phase: "INVITING" });
  await expect(page.getByRole("dialog").getByText(arrangement.title, { exact: true })).toBeVisible();
  expect(await creation.count()).toBe(1);
});

test("UC02.5 deleted creation stays deleted until explicitly creating a replacement", async ({ page, creation }) => {
  const token = await lose(page);
  expect((await page.request.delete(endpoint + "/" + token)).status()).toBe(200);
  await page.reload();
  const missing = await submit(page, 404, false, true);
  expect(missing).toMatchObject({ code: "NOT_FOUND", retryable: false });
  expect(missing.field).toBeUndefined();
  await expect(alert(page)).toContainText("已删除或不可用");
  await expect(title(page)).toHaveValue(name);
  expect(await creation.count()).toBe(0);
  expect(creation.keys[1]).toBe(creation.keys[0]);
  await expect(send(page)).toBeDisabled();
  await expect(confirmNew(page)).toBeVisible();
  expect((await submit(page, 201, false, false, confirmNew(page))).token).not.toBe(token);
  expect(creation.keys[2]).not.toBe(creation.keys[0]);
  expect(await creation.count()).toBe(1);
});

test("UC02.5 a changed login closes the old creation draft instead of submitting it", async ({ page, creation }) => {
  await lose(page, false);
  const other = await creation.signup();
  await submit(page, 401, false, true);
  await expect(page.getByTestId("workspace-closed")).toBeVisible();
  await expect(title(page)).toHaveCount(0);
  await page.goto(path);
  await expect(title(page)).toHaveValue("");
  expect(await creation.db.timePoll.count({ where: { creatorId: { in: [creation.owner, other] } } })).toBe(0);
});

for (const [scenario, minutes] of [["the event starts", 5], ["midnight passes", 55]] as const) {
  test("UC02.5 only an identical fixed-time request can recover its receipt after " + scenario, async ({ page, creation }) => {
    for (const field of ["活动类型", "地点", "时间"]) {
      await page.getByRole("button", { name: "一起商量" + field }).click();
    }
    await page.getByLabel("已确定的活动类型").fill("网球");
    const adjust = page.getByRole("button", { name: "调整", exact: true });
    await adjust.click();
    const date = await page.getByLabel("活动日期").inputValue();
    await page.getByLabel("开始时间").fill("23:15");
    await page.getByLabel("结束时间").fill("23:45");
    const initial = Date.parse(date + "T23:11:00Z");
    await page.clock.setFixedTime(new Date(initial));
    const token = await lose(page);
    await page.clock.setFixedTime(new Date(initial + minutes * 60_000));
    await page.reload();
    // Keep the date picker mounted: native form validation must allow a receipt lookup too.
    await adjust.click();
    await title(page).fill("另一场未提交的球局");
    await send(page).click();
    await expect(alert(page)).toContainText(minutes === 5 ? "请选择未来的活动时间" : "候选日期不能早于今天");
    expect(creation.keys).toHaveLength(1);
    await title(page).fill(name);
    expect((await submit(page, 201, true, true)).token).toBe(token);
    expect(creation.keys).toEqual([creation.keys[0], creation.keys[0]]);
    expect(await creation.count()).toBe(1);
  });
}

test("UC02.5 a request lost before delivery cannot create a partially past collection at midnight", async ({ page, creation }) => {
  const adjust = page.getByRole("button", { name: "调整", exact: true });
  await adjust.click();
  const from = await page.getByLabel("候选日期 · 从").inputValue();
  const initial = Date.parse(from + "T23:58:00Z");
  await page.clock.setFixedTime(new Date(initial));
  await lose(page, false);
  await page.clock.setFixedTime(new Date(initial + 5 * 60_000));
  await page.reload();
  await adjust.click();
  await submit(page, 404, false, true);
  await expect(alert(page)).toContainText("原时间已过");
  await expect(title(page)).toHaveValue(name);
  await expect(confirmNew(page)).toHaveCount(0);
  await title(page).fill("改名不能绕过日期限制");
  await send(page).click();
  await expect(alert(page)).toContainText("候选日期不能早于今天");
  expect(creation.keys).toEqual([creation.keys[0], creation.keys[0]]);
  expect(await creation.count()).toBe(0);
});

test("UC02.5 the server expires the receipt one second before the browser's retry deadline", async ({ page, creation }) => {
  const now = new Date();
  await page.clock.setFixedTime(now);
  const token = await lose(page);
  const where = { scope: "native-time-poll", owner: { userId: creation.owner } };
  const expiresAt = new Date(Date.now() - 10_000);
  expect((await creation.db.apiIdempotencyRecord.updateMany({ where, data: { expiresAt } })).count).toBe(1);
  await page.clock.setFixedTime(new Date(+now + 86_399_000));
  const missing = await submit(page, 404, false, true);
  expect(missing).toMatchObject({ code: "NOT_FOUND", field: "Idempotency-Key", retryable: false });
  await expect(confirmNew(page)).toBeVisible();
  expect(creation.keys).toEqual([creation.keys[0], creation.keys[0]]);
  expect(await creation.count()).toBe(1);
  expect(await creation.db.timePoll.count({ where: { creatorId: creation.owner, token } })).toBe(1);
  expect((await creation.db.apiIdempotencyRecord.findFirstOrThrow({ where })).expiresAt).toEqual(expiresAt);
});

for (const late of [false, true]) {
  test("UC02.5 a missing receipt requires confirmation with the original key " +
    (late ? "when the first POST arrives late" : "when the first POST never arrived"), async ({ page, creation }) => {
    const original = page.waitForRequest(r => r.method() === "POST" && new URL(r.url()).pathname === endpoint);
    await lose(page, false);
    await page.reload();
    const missing = await submit(page, 404, false, true);
    expect(missing).toMatchObject({ code: "NOT_FOUND", field: "Idempotency-Key", retryable: false });
    await expect(confirmNew(page)).toBeVisible();
    await expect(send(page)).toBeDisabled();
    expect(await creation.count()).toBe(0);
    let token: string | undefined;
    if (late) {
      // The first network attempt arrives after lookup but before the person confirms.
      const result = await page.request.post(endpoint, {
        headers: { "Idempotency-Key": creation.keys[0] }, data: (await original).postDataJSON(),
      });
      expect(result.status()).toBe(201);
      token = (await result.json()).data.token;
    }
    const created = await submit(page, 201, late, false, confirmNew(page));
    if (late) expect(created.token).toBe(token);
    expect(creation.keys).toEqual(Array(3).fill(creation.keys[0]));
    expect(await creation.count()).toBe(1);
  });
}

test("UC02.5 transient or malformed 404s cannot authorize a second creation", async ({ page, creation }) => {
  const token = await lose(page);
  for (const error of [
    { code: "NOT_FOUND", retryable: true, field: "Idempotency-Key" },
    { code: "NOT_FOUND" },
    { code: "NOT_FOUND", retryable: false, field: "title" },
    { code: "FEATURE_UNAVAILABLE", retryable: false },
  ]) {
    await page.route("**" + endpoint, async route => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({ status: 404, json: { error: { message: "暂时无法访问", ...error } } });
    });
    await submit(page, 404, false, true);
    await page.unroute("**" + endpoint);
    await expect(alert(page)).toBeVisible();
    await expect(send(page)).toBeEnabled();
    await expect(confirmNew(page)).toHaveCount(0);
  }
  expect((await submit(page, 201, true)).token).toBe(token);
  expect(new Set(creation.keys).size).toBe(1);
  expect(await creation.count()).toBe(1);
});

test("UC02.5 the 24-hour retry boundary requires confirmation before another write", async ({ page, creation }) => {
  const now = new Date();
  await page.clock.setFixedTime(now);
  await lose(page);
  await page.clock.setFixedTime(new Date(+now + 86_400_000));
  await send(page).click();
  await expect(alert(page)).toContainText("重试期限已过");
  await expect(send(page)).toBeDisabled();
  await expect(confirmNew(page)).toBeVisible();
  // A second tap in the original button's position must never mean "create another".
  const original = await send(page).boundingBox();
  await page.mouse.click(original!.x + original!.width / 2, original!.y + original!.height / 2);
  await expect(confirmNew(page)).toHaveCount(0);
  await expect(send(page)).toBeEnabled();
  expect(creation.keys).toHaveLength(1);
  expect(await creation.count()).toBe(1);
});
