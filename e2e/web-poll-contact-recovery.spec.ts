import { randomUUID } from "node:crypto";
import { expect, test as base, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

type Contact = { id: string; username: string; connectionId: string };
type Share = {
  db: PrismaClient;
  owner: string;
  pollId: string;
  token: string;
  revision: string;
  endpoint: string;
  start: string;
  intended: Contact;
  other: Contact;
  addContact: () => Promise<Contact>;
  threads: string[];
  requests: { key: string; body: { connectionIds: string[]; version: number; expectedShareRevision?: string } }[];
};

async function readRevision(page: Page, token: string, version: number): Promise<string> {
  const detail = await page.request.get("/api/v1/time-polls/" + token);
  expect(detail.status()).toBe(200);
  const { invitationVersion, shareRevision } = (await detail.json()).data;
  expect(invitationVersion).toBe(version);
  expect(shareRevision).toMatch(/^[a-f0-9]{64}$/i);
  return shareRevision;
}

function shareBody(recipients: Contact[], expectedShareRevision: string, version = 0) {
  return { connectionIds: recipients.map(person => person.connectionId).sort(), version, expectedShareRevision };
}

const test = base.extend<{ share: Share }>({
  share: async ({ baseURL, page }, provide) => {
    assertLocalTestDatabase();
    const url = new URL(process.env.DATABASE_URL!);
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    expect(["postgres:", "postgresql:"]).toContain(url.protocol);
    expect(url.pathname).toMatch(/_test$/);
    expect([...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key))).toBe(true);
    const db = new PrismaClient();
    const users: string[] = [], threads: string[] = [];
    const suffix = randomUUID().replaceAll("-", "").slice(0, 9);
    try {
      const username = "qa_owner_" + suffix;
      const signup = await page.request.post("/api/auth/signup", { data: {
        username, displayName: "主办人", password: "QA-" + randomUUID() + "!",
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(signup.status()).toBe(201);
      const owner: string = (await signup.json()).data.userId;
      users.push(owner);
      await db.user.update({ where: { id: owner, username }, data: {
        verifiedStudent: true, studentVerificationStatus: "VERIFIED", emailVerifiedAt: new Date(),
      } });
      const contact = async (username: string) => {
        const { id } = await db.user.create({ data: {
          username, hashedPassword: "isolated", nickname: "小林", school: "TUM",
          onboardingComplete: true, verifiedStudent: true,
        } });
        users.push(id);
        const [userAId, userBId] = [owner, id].sort();
        const { id: connectionId } = await db.connection.create({ data: {
          userAId, userBId, friendLink: { create: { requesterId: owner, responderId: id, status: "ACCEPTED" } },
        } });
        threads.push(connectionId);
        return { id, username, connectionId };
      };
      const intended = await contact("qa_lin_winter_weekly_a_" + suffix); // 32 characters, the longest allowed username.
      const other = await contact("qa_lin_b_" + suffix);
      const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      const created = await page.request.post("/api/v1/time-polls", {
        headers: { "Idempotency-Key": randomUUID() },
        data: { title: "球场预约", timeZone: "Europe/Berlin", dates: [date], startMinute: 540, endMinute: 720, expectedCount: 20 },
      });
      expect(created.status()).toBe(201);
      const { token, supportReference: pollId, slots } = (await created.json()).data;
      const revision = await readRevision(page, token, 0);
      const endpoint = "/api/v1/time-polls/" + token + "/contacts";
      const requests: Share["requests"] = [];
      page.on("request", req => {
        if (new URL(req.url()).pathname === endpoint && req.method() === "POST") {
          requests.push({ key: req.headers()["idempotency-key"], body: req.postDataJSON() });
        }
      });
      await page.goto("/web/plans/" + token);
      await provide({ db, owner, token, pollId, endpoint, revision, start: slots[0].start, intended, other, requests,
        threads, addContact: () => contact("qa_more_" + suffix + threads.length) });
    } finally {
      try {
        await db.user.deleteMany({ where: { id: { in: users } } });
        await db.chatRealtimeEvent.deleteMany({ where: { conversationId: { in: threads } } });
      } finally { await db.$disconnect(); }
    }
  },
});
test.use({ browserName: process.env.CALENDAR_BROWSER === "webkit" ? "webkit" : "chromium",
  locale: "zh-CN", viewport: { width: 390, height: 844 } });

const dialog = (page: Page) => page.getByRole("dialog");
async function open(page: Page) {
  await page.getByRole("button", { name: "分享计划", exact: true }).click();
  await expect(dialog(page).getByRole("heading", { name: "分享给联系人" })).toBeVisible();
}

async function assertDeliveries(share: Share, recipients: Contact[]) {
  const { db, token, pollId, threads, owner } = share;
  const messages = await db.message.findMany({ where: { connectionId: { in: threads } } });
  expect(messages.map(m => m.connectionId).sort()).toEqual(recipients.map(c => c.connectionId).sort());
  for (const message of messages) {
    expect(message.senderId).toBe(owner);
    expect(message.body).toContain("/time-polls/" + token);
  }
  const invites = await db.timePollInvitation.findMany({ where: { pollId, userId: { not: owner } } });
  expect(invites.map(i => i.userId).sort()).toEqual(recipients.map(c => c.id).sort());
  expect(await db.apiIdempotencyRecord.count({ where: { scope: "plan-contacts:" + token } })).toBe(recipients.length ? 1 : 0);
}

const recipient = (page: Page, person: Contact) => dialog(page).getByRole("checkbox", { name: "@" + person.username });
const send = (page: Page) => dialog(page).getByRole("button", { name: "发送计划卡片" });
const search = (page: Page) => dialog(page).getByRole("searchbox", { name: "搜索联系人" });
const chosen = (page: Page) => dialog(page).getByRole("group", { name: "已选联系人" });

async function checkRecipientLayout(page: Page, contacts: Contact[]) {
  for (const contact of contacts) {
    const row = dialog(page).locator("label").filter({ hasText: "@" + contact.username });
    expect(await row.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    for (const text of ["小林", "@" + contact.username]) {
      const { size, contrast } = await row.getByText(text, { exact: true }).evaluate(node => {
        const style = getComputedStyle(node);
        const luminance = (color: string) => {
          const [r, g, b] = color.match(/\d+/g)!.slice(0, 3).map(Number).map(c => c / 255)
            .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const bg = getComputedStyle(node.closest("dialog")!).backgroundColor;
        return { size: parseFloat(style.fontSize), contrast: (luminance(bg) + 0.05) / (luminance(style.color) + 0.05) };
      });
      expect(size).toBeGreaterThanOrEqual(14);
      expect(contrast).toBeGreaterThanOrEqual(4.5);
    }
  }
}

async function checkShareWidth(page: Page) {
  const overflow = await dialog(page).evaluate(node => {
    const children = node.querySelectorAll('label, [role="group"], [role="group"] button, input[type="checkbox"]');
    return [node, ...Array.from(children, child => child.matches("input") ? child.closest("label")!.parentElement! : child)]
      .filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => ({ tag: el.tagName, className: el.className, content: el.scrollWidth, visible: el.clientWidth }));
  });
  expect(overflow).toEqual([]);
}

async function submit(page: Page, share: Share, status = 201) {
  const response = page.waitForResponse(r => new URL(r.url()).pathname === share.endpoint && r.request().method() === "POST");
  await send(page).click();
  const result = await response;
  expect(result.status()).toBe(status);
  if (status === 201) await expect(dialog(page)).toHaveCount(0);
  return result;
}

test("UC12.8 same names stay distinguishable and a filtered-out selection can be removed before sharing", async ({ page, share }) => {
  const { intended, other, requests } = share;
  await open(page);
  await expect(dialog(page).getByText("小林", { exact: true })).toHaveCount(2);
  await checkRecipientLayout(page, [intended, other]);
  await recipient(page, other).check();
  await search(page).fill(intended.username);
  await expect(recipient(page, other)).toHaveCount(0);
  await recipient(page, intended).check();
  await search(page).fill("unmatched-user");
  await expect(dialog(page).getByText("未找到匹配的联系人")).toBeVisible();
  const capture = (name: string) => dialog(page).screenshot({
    path: test.info().outputPath(name + ".png"), animations: "disabled", mask: [dialog(page).locator("input[readonly]")],
  });
  await capture("same-name-no-match");
  await page.setViewportSize({ width: 320, height: 640 });
  await search(page).focus();
  const heading = await dialog(page).getByRole("heading", { name: "分享给联系人" }).boundingBox();
  const field = await search(page).boundingBox();
  const clear = await dialog(page).getByRole("button", { name: "清空搜索" }).boundingBox();
  expect(await search(page).evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(16);
  expect(field!.y - heading!.y - heading!.height).toBeGreaterThanOrEqual(8);
  expect(clear!.height).toBeGreaterThanOrEqual(44);
  expect(clear!.x).toBeGreaterThan(field!.x + field!.width);
  expect(Math.abs(clear!.y + clear!.height / 2 - field!.y - field!.height / 2)).toBeLessThan(2);
  const heights = await chosen(page).getByRole("button").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height));
  expect(heights).toHaveLength(2);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  await checkShareWidth(page);
  await dialog(page).getByRole("button", { name: "移除 @" + other.username }).click();
  await dialog(page).getByRole("button", { name: "清空搜索" }).click();
  await expect(recipient(page, intended)).toBeChecked();
  await expect(recipient(page, other)).not.toBeChecked();
  await checkShareWidth(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await capture("same-name-selection-recovered");
  await submit(page, share);
  expect(requests.map(r => r.body)).toEqual([shareBody([intended], share.revision)]);
  await assertDeliveries(share, [intended]);
  await open(page);
  await expect(recipient(page, intended)).toBeDisabled();
  await expect(dialog(page).getByText("已分享", { exact: true })).toBeVisible();
  await expect(recipient(page, other)).toBeEnabled();
  await expect(send(page)).toBeDisabled();
  await recipient(page, other).check();
  await search(page).fill(other.username);
  await dialog(page).getByRole("button", { name: "关闭" }).click();
  await open(page);
  await expect(search(page)).toHaveValue("");
  await expect(recipient(page, other)).not.toBeChecked();
  await expect(send(page)).toBeDisabled();
  expect(requests).toHaveLength(1);
});

for (const [scenario, title] of [
  ["retry", "lost receipt retries the same share without a duplicate card"],
  ["change", "changing recipients after a failed POST uses a fresh key"],
  ["refresh", "foreground refresh confirms a lost receipt without a second POST"],
] as const) {
  test("UC12.8 " + title, async ({ page, share }) => {
    const committed = scenario !== "change";
    const { endpoint, intended, other, requests } = share;
    const initial = committed ? intended : other;
    await open(page);
    await recipient(page, initial).check();
    // Simulate staying offline for background refreshes through the retry.
    // A successful plan GET would independently resolve a lost receipt.
    if (committed) await page.route("**/api/v1/time-polls/" + share.token, route => route.abort("failed"));
    await page.route("**" + endpoint, async route => {
      if (committed) expect((await route.fetch()).status()).toBe(201);
      await route.abort("failed");
    }, { times: 1 });
    const lost = page.waitForEvent("requestfailed", req => new URL(req.url()).pathname === endpoint);
    await send(page).click();
    await lost;
    await expect(dialog(page).getByText("未能确认发送结果，请重试。")).toBeVisible();
    await expect(send(page)).toBeEnabled();
    await expect(recipient(page, initial)).toBeChecked();
    if (scenario === "refresh") {
      const planPath = "/api/v1/time-polls/" + share.token;
      await page.unroute("**" + planPath);
      const refreshed = page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === planPath);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const result = await refreshed;
      expect(result.status()).toBe(200);
      const detail = (await result.json()).data;
      expect(detail.sharedWithUserIds).toEqual([intended.id]);
      expect(detail.shareRevision).toBe(share.revision);
      await expect(dialog(page).getByText("所选联系人均已分享，无需再次发送。")).toBeVisible();
      await expect(dialog(page).getByText("未能确认发送结果，请重试。")).toHaveCount(0);
      await expect(recipient(page, intended)).not.toBeChecked();
      await expect(recipient(page, intended)).toBeDisabled();
      await expect(send(page)).toBeDisabled();
      expect(requests.map(r => r.body)).toEqual([shareBody([intended], share.revision)]);
      await assertDeliveries(share, [intended]);
      return;
    }
    if (!committed) {
      await recipient(page, other).uncheck();
      await recipient(page, intended).check();
    }
    const retried = await submit(page, share);
    expect(requests).toHaveLength(2);
    expect(requests[0].key).toBeTruthy();
    expect(requests[0].body).toEqual(shareBody([initial], share.revision));
    expect(requests[1].body).toEqual(shareBody([intended], share.revision));
    expect(requests[1].key === requests[0].key).toBe(committed);
    expect(retried.headers()["idempotency-replayed"]).toBe(committed ? "true" : undefined);
    await assertDeliveries(share, [intended]);
  });
}

test("UC12.8 a deleted plan closes sharing even when an older successful read arrives late", async ({ page, share }) => {
  const path = "/api/v1/time-polls/" + share.token;
  await open(page);
  await recipient(page, share.intended).check();
  await expect(send(page)).toBeEnabled();
  // Hold a real, still-authorized read while another device deletes the plan.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let captured = false;
  await page.route("**" + path, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    captured = true;
    await held;
    await route.fulfill({ response });
  }, { times: 1 });
  const stale = page.waitForRequest(r => r.method() === "GET" && new URL(r.url()).pathname === path);
  const unavailable = page.getByRole("alert").filter({ hasText: "计划已删除或当前账号无权查看。" });
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => captured).toBe(true);
    expect((await page.request.delete(path)).status()).toBe(200);
    const removed = page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === path);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect((await removed).status()).toBe(404);
    await expect(dialog(page)).toHaveCount(0);
    await expect(unavailable).toBeVisible();
  } finally { release(); }
  const late = await (await stale).response();
  expect(late?.status()).toBe(200);
  await late?.finished();
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(unavailable).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "分享计划", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制链接", exact: true })).toHaveCount(0);
  expect(share.requests).toHaveLength(0);
  await assertDeliveries(share, []);
});

test("UC12.8 a temporary plan refresh failure keeps the filtered recipient editable", async ({ page, share }) => {
  const path = "/api/v1/time-polls/" + share.token;
  await open(page);
  await recipient(page, share.intended).check();
  await search(page).fill(share.other.username);
  await page.route("**" + path, route => route.abort("failed"), { times: 1 });
  const failed = page.waitForEvent("requestfailed", r => r.method() === "GET" && new URL(r.url()).pathname === path);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await failed;
  // The detail error is behind the modal while the selection remains editable.
  await expect(page.locator('a[href="/web/plans"] + [role="alert"]')).toBeAttached();
  await expect(search(page)).toHaveValue(share.other.username);
  await expect(dialog(page).getByRole("button", { name: "移除 @" + share.intended.username })).toBeEnabled();
  await expect(recipient(page, share.other)).not.toBeChecked();
  await submit(page, share);
  expect(share.requests.map(r => r.body)).toEqual([shareBody([share.intended], share.revision)]);
  await assertDeliveries(share, [share.intended]);
});

test("UC12.8 losing one friendship before delivery rejects the entire selection", async ({ page, share }) => {
  const { intended, other, requests, db, endpoint } = share;
  await open(page);
  await recipient(page, intended).check();
  await recipient(page, other).check();
  await page.route("**" + endpoint, async route => {
    await db.friendLink.delete({ where: { connectionId: other.connectionId } });
    await route.continue();
  }, { times: 1 });
  await submit(page, share, 404);
  await expect(dialog(page).getByText(/已移除/)).toBeVisible();
  await expect(recipient(page, other)).toHaveCount(0);
  await expect(recipient(page, intended)).toBeChecked();
  await assertDeliveries(share, []);
  await submit(page, share);
  expect(requests).toHaveLength(2);
  expect(requests[0].body).toEqual(shareBody([other, intended], share.revision));
  expect(requests[1].body).toEqual(shareBody([intended], share.revision));
  expect(requests[1].key).not.toBe(requests[0].key);
  await assertDeliveries(share, [intended]);
});

for (const [change, title] of [
  ["version", "a new invitation version"],
  ["title", "a title edit without a new invitation version"],
  ["publish", "publishing without a new invitation version"],
] as const) {
  test("UC12.8 " + title + " requires an explicit new selection and key", async ({ page, share }) => {
    const { intended, endpoint, requests, token, start } = share;
    const path = "/api/v1/time-polls/" + token;
    const invite = () => page.request.post(path + "/invitations", {
      data: { version: 0, start, attendeeIds: [], linkJoinOpen: true, linkParticipantCount: 4 },
    });
    const before = change === "publish" ? 1 : 0;
    const after = change === "title" ? 0 : 1;
    if (change === "publish") {
      expect((await invite()).status()).toBe(200);
      await page.reload();
    }
    const previous = before ? await readRevision(page, token, before) : share.revision;
    await open(page);
    await expect(dialog(page).getByText("球场预约", { exact: true })).toBeVisible();
    await expect(dialog(page).getByText(before ? /等待确认/ : /收集空闲/)).toBeVisible();
    await recipient(page, intended).check();
    // A second device changes the plan after clicking send, before the server sees it.
    await page.route("**" + endpoint, async route => {
      const changed = change === "version" ? await invite()
        : change === "title" ? await page.request.patch(path + "/details", { data: { title: "周末乒乓球" } })
        : await page.request.post(path + "/publish", { data: { version: before } });
      expect(changed.status()).toBe(200);
      expect((await changed.json()).data.invitationVersion).toBe(after);
      await route.continue();
    }, { times: 1 });
    await submit(page, share, 409);
    await expect(dialog(page).getByText(/计划已更新，请重新选择联系人/)).toBeVisible();
    await expect(dialog(page).getByText(change === "title" ? /周末乒乓球/ :
      change === "publish" ? /已确定/ : /等待确认/)).toBeVisible();
    await expect(recipient(page, intended)).not.toBeChecked();
    await expect(send(page)).toBeDisabled();
    await assertDeliveries(share, []);
    const current = await readRevision(page, token, after);
    expect(current).not.toBe(previous);
    await recipient(page, intended).check();
    await submit(page, share);
    expect(requests.map(r => r.body)).toEqual([shareBody([intended], previous, before), shareBody([intended], current, after)]);
    expect(requests[1].key).not.toBe(requests[0].key);
    await assertDeliveries(share, [intended]);
  });
}

test("UC12.8 a remote location edit clears the old selection on foreground before sending", async ({ page, share }) => {
  const { intended, token } = share;
  await open(page);
  await recipient(page, intended).check();
  const changed = await page.request.patch("/api/v1/time-polls/" + token + "/details", { data: { location: "南区体育馆" } });
  expect(changed.status()).toBe(200);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(dialog(page).getByText(/南区体育馆/)).toBeVisible();
  await expect(dialog(page).getByText(/计划已更新，请重新选择联系人/)).toBeVisible();
  await expect(recipient(page, intended)).not.toBeChecked();
  await expect(send(page)).toBeDisabled();
  expect(share.requests).toHaveLength(0);
  await assertDeliveries(share, []);
});

test("UC12.8 older servers without a share revision still receive the original payload", async ({ page, share }) => {
  await page.route("**/api/v1/time-polls/" + share.token, async route => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.data.shareRevision;
    await route.fulfill({ response, json });
  });
  await page.reload();
  await open(page);
  await recipient(page, share.intended).check();
  await submit(page, share);
  expect(share.requests.map(r => r.body)).toEqual([{ connectionIds: [share.intended.connectionId], version: 0 }]);
  await assertDeliveries(share, [share.intended]);
});

test("UC12.8 the 20th contact cannot start another batch and replacing a recipient still sends once", async ({ page, share }) => {
  const contacts = [share.intended, share.other];
  while (contacts.length < 20) contacts.push(await share.addContact());
  await open(page);
  for (const contact of contacts.slice(0, 19)) await recipient(page, contact).check();
  await expect(dialog(page).getByText(/最多选择 19 位联系人/)).toBeVisible();
  expect(await chosen(page).evaluate(group => group.scrollHeight > group.clientHeight && getComputedStyle(group).overflowY === "auto")).toBe(true);
  await checkShareWidth(page);
  await expect(recipient(page, contacts[19])).toBeDisabled();
  await recipient(page, contacts[0]).uncheck();
  await recipient(page, contacts[19]).check();
  await expect(recipient(page, contacts[0])).toBeDisabled();
  const result = await submit(page, share);
  const roster = contacts.slice(1);
  expect((await result.json()).data.deliveries).toHaveLength(19);
  expect(share.requests).toHaveLength(1);
  expect(share.requests[0].body).toEqual(shareBody(roster, share.revision));
  await assertDeliveries(share, roster);
});
