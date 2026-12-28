import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

test.use({ locale: "zh-CN" });

test("one creation retry, a recovered guest, and a closed roster survive a reschedule", async ({ baseURL, browser, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  test.setTimeout(240_000);
  const db = new PrismaClient();
  const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  const guest = await browser.newPage({ baseURL, locale: "zh-CN", viewport: { width: 390, height: 844 } });
  let creatorId: string | undefined;
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "主办人",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const { userId, accessToken } = (await signup.json()).data;
    creatorId = userId;
    await page.goto("/web/plans?create=1");
    await page.getByPlaceholder("想约大家做什么？").fill("球场预约");
    // Discard the first successful result only after the actual server write.
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (args[0] === "/api/v1/time-polls" && args[1]?.method === "POST" && response.ok) {
          window.fetch = original;
          throw new Error("测试回执丢失");
        }
        return response;
      };
    });
    await page.getByTestId("activity-create-submit").click();
    await expect(page.getByText("测试回执丢失")).toBeVisible();
    await page.reload();
    await expect(page.getByPlaceholder("想约大家做什么？")).toHaveValue("球场预约");
    const replay = page.waitForResponse(r => r.url().endsWith("/api/v1/time-polls") && r.request().method() === "POST");
    await page.getByTestId("activity-create-submit").click();
    expect((await replay).headers()["idempotency-replayed"]).toBe("true");
    expect(await db.timePoll.count({ where: { creatorId } })).toBe(1);

    const dates = [new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)];
    const create = await page.request.post("/api/v1/time-polls", {
      headers: { Authorization: "Bearer " + accessToken, "Idempotency-Key": randomUUID() },
      data: { title: "球局", timeZone: "Europe/Berlin", dates, startMinute: 540, endMinute: 720, expectedCount: 4 },
    });
    expect(create.status()).toBe(201);
    const { token } = (await create.json()).data;
    const path = "/api/public/time-polls/" + token;
    const detail = "/web/plans/" + token;
    await guest.goto("/time-polls/" + token);
    const nickname = guest.locator("#poll-nickname");
    await nickname.fill("小安");
    const submit = guest.getByTestId("availability-submit");
    await guest.getByTestId("time-poll-cell-0").click();
    let release!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    await guest.route("**" + path + "/participant", async route => { await paused; await route.continue(); }, { times: 1 });
    await submit.click();
    try { await expect(guest.getByTestId("time-poll-cell-2")).toBeDisabled(); }
    finally { release(); }
    await expect(guest.getByText("已提交空闲", { exact: true })).toBeVisible();
    const participantError = guest.getByRole("alert").filter({ hasText: "连接失败" });
    await guest.getByTestId("guest-recovery-panel").locator("summary").click();
    await guest.route(url => url.pathname === path + "/participant/recovery", route => route.abort(), { times: 1 });
    await guest.getByTestId("guest-recovery-copy").click();
    await expect(participantError).toHaveText("连接失败，请检查网络后重试。");
    await expect(guest.getByText("已提交空闲", { exact: true })).toBeVisible();
    await guest.getByRole("button", { name: "其他人填写" }).click();
    await expect(participantError).toHaveCount(0);
    await nickname.fill("小白");
    await guest.getByTestId("time-poll-cell-2").click();
    await guest.route("**" + path + "/participant", route => route.abort(), { times: 1 });
    await submit.click();
    await expect(guest.getByRole("alert").filter({ hasText: "连接失败" })).toBeVisible();
    await expect(participantError).toHaveText("连接失败，请检查网络后重试。");
    await expect(guest.getByText("选择仍保留，请联网后重试。", { exact: true })).toBeInViewport();
    await expect(nickname).toHaveValue("小白");
    await expect(guest.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "true");
    await expect(submit).toBeEnabled();
    await guest.screenshot({ path: test.info().outputPath("retained-selection.png") });
    await submit.click();
    await expect(participantError).toHaveCount(0);
    await expect(guest.getByText("已提交空闲", { exact: true })).toBeVisible();

    await page.goto(detail);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const send = async (label: string) => {
      const pending = page.waitForResponse(r => r.url().endsWith("/" + token + "/invitations"));
      await button(label).click();
      expect((await pending).status()).toBe(200);
      await page.reload();
    };
    await button("设置时间与邀请").click();
    const capacity = page.locator("input[name=capacity]");
    await expect(page.getByLabel("自定人数上限")).toBeChecked();
    await expect(capacity).toHaveValue("4");
    await capacity.fill("2");
    await expect(button("发送邀请")).toBeDisabled();
    await expect(page.getByRole("alert").filter({ hasText: "人数上限不足" })).toBeVisible();
    await capacity.fill("4");
    await send("发送邀请");
    expect((await db.timePoll.findUniqueOrThrow({ where: { token } })).expectedCount).toBe(4);
    await guest.reload();
    await guest.route("**" + path + "/invitation-response", route => route.abort(), { times: 1 });
    await guest.getByRole("button", { name: "确认参加", exact: true }).click();
    const retry = guest.getByRole("button", { name: "重试保存" });
    await expect(retry).toBeVisible();
    const refresh = guest.waitForResponse(r => r.url().endsWith(path));
    await guest.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await refresh;
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(guest.getByRole("button", { name: "取消参加" })).toBeVisible();
    await guest.route("**" + path, route => route.abort(), { times: 1 });
    await guest.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const reloadError = guest.getByRole("alert").filter({ hasText: "连接失败" });
    await expect(reloadError).toBeVisible();
    await guest.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(reloadError).toHaveCount(0);
    await button("修改邀请").click();
    await page.getByLabel("允许通过链接参加").uncheck();
    await page.getByRole("checkbox", { name: /小白/ }).uncheck();
    await send("重新发送邀请");
    await button("修改邀请").click();
    const allowLink = page.getByLabel("允许通过链接参加");
    await expect(allowLink).not.toBeChecked();
    await allowLink.check();
    await expect(capacity).toHaveValue("4");
    await capacity.fill("3");
    await allowLink.uncheck();
    await allowLink.check();
    await expect(capacity).toHaveValue("3");
    await button("取消").click();
    await button("修改邀请").click();
    await expect(allowLink).not.toBeChecked();
    await expect(page.getByRole("checkbox", { name: /小安/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /小白/ })).not.toBeChecked();
    await page.locator("input[name=start]").fill(dates[0] + "T10:00");
    await send("重新发送邀请");
    await guest.reload();
    await expect(guest.getByText(/你不在本次邀请名单/)).toBeVisible();
    await expect(guest.getByRole("button", { name: "确认参加", exact: true })).toHaveCount(0);
    const poll = await db.timePoll.findUniqueOrThrow({ where: { token }, include: { invitations: true } });
    expect(poll.linkJoinOpen).toBe(false);
    expect(poll.expectedCount).toBe(4);
    expect(poll.invitations.filter(i => i.guestId && i.selected).map(i => i.displayName)).toEqual(["小安"]);
  } finally {
    await guest.close();
    if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
    await db.$disconnect();
  }
});

test("a host can distinguish preference-only, unavailable and available replies before inviting", async ({ baseURL, browser, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let creatorId: string | undefined;
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "主办人",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const { userId, accessToken } = (await signup.json()).data;
    creatorId = userId;
    const create = await page.request.post("/api/v1/time-polls", {
      headers: { Authorization: "Bearer " + accessToken, "Idempotency-Key": randomUUID() },
      data: {
        title: "球局", timeZone: "Europe/Berlin", dates: [new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)],
        startMinute: 1080, endMinute: 1260, durationMinutes: 60, expectedCount: 4,
        collaboration: {
          activity: true, location: true, time: true, activityType: "",
          activityOptions: ["网球", "羽球"], locationOptions: ["北区", "南区"],
        },
      },
    });
    expect(create.status()).toBe(201);
    const { token } = (await create.json()).data;
    const replies = [
      { name: "小青", slots: undefined, summary: "参与商量", roster: "未提交空闲" },
      { name: "小蓝", slots: [], summary: "这些时间都不行", roster: "这些时间都不行" },
      { name: "小白", slots: [0, 1, 2, 3], summary: "已提交空闲", roster: "已提交空闲" },
    ];
    for (const { name, slots } of replies) {
      const guest = await browser.newPage({ baseURL, locale: "zh-CN", viewport: { width: 390, height: 844 } });
      try {
        await guest.goto("/time-polls/" + token);
        await guest.locator("#collaboration-name").fill(name);
        await guest.getByRole("button", { name: /北区/ }).click();
        if (slots?.length === 0) await guest.getByRole("button", { name: "这些时间都不行", exact: true }).click();
        if (slots?.length) {
          await guest.getByTestId("time-poll-cell-0").click();
          await guest.getByTestId("time-poll-cell-2").click();
        }
        await guest.getByTestId("availability-submit").click();
        await expect(guest.getByText("已提交选择", { exact: true })).toBeVisible();
        const saved = await guest.request.get("/api/public/time-polls/" + token);
        expect((await saved.json()).data).toMatchObject({
          preferenceSubmitted: true, didRespond: slots !== undefined, mySlotIds: slots ?? [],
        });
        await guest.reload();
        const responseStatus = guest.getByTestId("availability-response-status");
        const responseText = slots === undefined ? "还未填写空闲时间" : slots.length ? "已提交空闲" : "已回复：这些时间都不行";
        await expect(responseStatus).toHaveText(responseText);
        await guest.getByRole("button", { name: "提议其他地点", exact: true }).click();
        await guest.locator("#collaboration-LOCATION").fill("未发送的地点");
        if (slots?.length) {
          // A round trip leaves a private undo snapshot even after the
          // selected cells match the last saved response again.
          await guest.getByTestId("time-poll-cell-4").click();
          await guest.getByTestId("time-poll-cell-4").click();
          await expect(guest.getByTestId("time-poll-undo")).toBeEnabled();
        }
        await guest.getByRole("button", { name: "其他人填写", exact: true }).click();
        await expect(guest.getByTestId("time-poll-undo")).toBeDisabled();
        await expect(guest.locator("#collaboration-LOCATION")).toHaveCount(0);
        await expect(guest.locator("#collaboration-name")).toHaveValue("");
        await expect(responseStatus).toHaveCount(0);
        await guest.reload();
        await expect(guest.locator("#collaboration-name")).toHaveValue("");
        await expect(guest.getByRole("button", { name: /北区/ })).toHaveAttribute("aria-pressed", "false");
        await expect(guest.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "false");
        await guest.getByRole("button", { name: /南区/ }).click();
        await guest.getByTestId("time-poll-cell-4").click();
        await guest.reload();
        await expect(guest.getByRole("button", { name: /南区/ })).toHaveAttribute("aria-pressed", "true");
        await expect(guest.getByTestId("time-poll-cell-4")).toHaveAttribute("aria-pressed", "true");
        await expect(guest.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "false");
        await guest.getByRole("button", { name: "取消", exact: true }).click();
        await expect(guest.getByRole("button", { name: /北区/ })).toHaveAttribute("aria-pressed", "true");
        await expect(guest.getByRole("button", { name: /南区/ })).toHaveAttribute("aria-pressed", "false");
        await expect(guest.getByTestId("time-poll-cell-4")).toHaveAttribute("aria-pressed", "false");
        await expect(guest.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", String(!!slots?.length));
        await expect(responseStatus).toHaveText(responseText);
      } finally {
        await guest.close();
      }
    }
    await page.goto("/web/plans/" + token);
    await page.locator("summary").filter({ hasText: "参与回复" }).click();
    for (const { name, summary } of replies) {
      await expect(page.locator(".sw-participant").filter({ hasText: name }).locator("small")).toHaveText(summary);
    }
    await page.getByRole("button", { name: "确认最终安排", exact: true }).click();
    for (const { name, roster } of replies) {
      await expect(page.getByRole("checkbox", { name: new RegExp(name) })).toHaveAccessibleName(new RegExp(roster));
    }
  } finally {
    if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
    await db.$disconnect();
  }
});

test("same-name guests recover only their own votes before a closed four-of-five invitation", async ({ baseURL, playwright, request }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  test.setTimeout(180_000);
  const db = new PrismaClient();
  const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  const clients = await Promise.all(Array.from({ length: 6 }, () => playwright.request.newContext({ baseURL })));
  const [first, second, , , excluded, recovered] = clients;
  let creatorId: string | undefined;
  try {
    const signup = await request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "主办人",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const { userId, accessToken } = (await signup.json()).data;
    creatorId = userId;
    const headers = { Authorization: "Bearer " + accessToken };
    const dates = [new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)];
    const common = { title: "球局", timeZone: "Europe/Berlin", dates, startMinute: 540, endMinute: 720 };
    const create = await request.post("/api/v1/time-polls", {
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { ...common, collaboration: {
        activity: false, location: true, time: true, activityType: "网球", activityOptions: [], locationOptions: ["北区"],
      } },
    });
    expect(create.status()).toBe(201);
    const { token } = (await create.json()).data;
    const guest = "/api/public/time-polls/" + token;
    const owner = "/api/v1/time-polls/" + token;
    const names = ["小安", "小安", "小青", "小蓝", "小白"];
    const ids: string[] = [];
    for (const [i, displayName] of names.entries()) {
      const session = clients[i];
      const joined = await session.post(guest + "/participant", { data: { displayName } });
      expect(joined.status()).toBe(200);
      const { viewerId, collaboration } = (await joined.json()).data;
      ids.push(viewerId);
      const data = { participantId: viewerId, optionIds: [collaboration.options[0].id] };
      if (i === 0) {
        const noVote = await session.post(guest + "/preferences", { data });
        expect(noVote.status()).toBe(200);
        expect((await noVote.json()).data).toMatchObject({ didRespond: false, preferenceSubmitted: true });
      }
      const slotIds = i === 4 ? [] : [0, 1];
      const vote = await session.post(guest + "/preferences", { data: { ...data, slotIds } });
      expect(vote.status()).toBe(200);
      expect((await vote.json()).data).toMatchObject({ didRespond: true, mySlotIds: slotIds });
    }
    expect(new Set(ids).size).toBe(5);
    const rename = { participantId: ids[0], displayName: "小安甲" };
    expect((await second.patch(guest + "/participant", { data: rename })).status()).toBe(401);
    expect((await first.patch(guest + "/participant", { data: rename })).status()).toBe(200);
    expect((await (await second.get(guest)).json()).data.myDisplayName).toBe("小安");
    const linkPath = guest + "/participant/recovery?participantId=" + ids[0];
    expect((await second.get(linkPath)).status()).toBe(401);
    const link = await first.get(linkPath);
    expect(link.status()).toBe(200);
    const credential = new URLSearchParams(new URL((await link.json()).data.recoveryUrl).hash.slice(1)).get("recover");
    const resume = await recovered.post(guest + "/participant/recovery", { data: { credential } });
    expect(resume.status()).toBe(200);
    expect((await resume.json()).data).toMatchObject({ viewerId: ids[0], myDisplayName: "小安甲", mySlotIds: [0, 1] });
    const details = await request.get(owner, { headers });
    expect(details.status()).toBe(200);
    const { invitees, slots } = (await details.json()).data;
    const attendeeIds = invitees.filter((p: { slotIds: number[] }) => p.slotIds.length === 2).map((p: { id: string }) => p.id);
    expect(attendeeIds).toHaveLength(4);
    const send = await request.post(owner + "/invitations", { headers, data: {
      start: slots[0].start, end: slots[1].end, version: 0, attendeeIds, linkJoinOpen: false,
      arrangement: { title: "球局", activityType: "网球", location: "北区" },
    } });
    expect(send.status()).toBe(200);
    const reply = (participantId: string) => ({ data: { participantId, status: "ACCEPTED", version: 1 } });
    expect((await excluded.put(guest + "/invitation-response", reply(ids[4]))).status()).toBe(403);
    expect((await recovered.put(guest + "/invitation-response", reply(ids[0]))).status()).toBe(200);
    const fixed = await request.post("/api/v1/time-polls", { headers: { ...headers, "Idempotency-Key": randomUUID() },
      data: { ...common, fixedStart: slots[0].start, location: "北区", planningMode: "FIXED", durationMinutes: 60,
        collaboration: { activity: false, location: false, time: false, activityType: "网球", activityOptions: [], locationOptions: [] } },
    });
    expect(fixed.status()).toBe(201);
    expect((await fixed.json()).data).toMatchObject({ phase: "INVITING", invitationVersion: 1 });
  } finally {
    await Promise.all(clients.map(client => client.dispose()));
    if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
    await db.$disconnect();
  }
});

test("a late creation receipt leaves a newer plan draft in another tab intact", async ({ baseURL, page }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let creatorId: string | undefined;
  const second = await page.context().newPage();
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  try {
    const signup = await page.request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "主办人",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    creatorId = (await signup.json()).data.userId as string;
    await page.goto("/web/plans?create=1");
    await page.getByPlaceholder("想约大家做什么？").fill("第一场预约");
    // Delay the receipt only after the backend has committed the first plan.
    await page.route("**/api/v1/time-polls", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      await paused;
      await route.fulfill({ response });
    });
    await page.getByTestId("activity-create-submit").click();
    await expect.poll(() => db.timePoll.count({ where: { creatorId, title: "第一场预约" } })).toBe(1);
    const first = await db.timePoll.findFirstOrThrow({ where: { creatorId, title: "第一场预约" } });
    await second.goto("/web/plans?create=1");
    const title = second.getByPlaceholder("想约大家做什么？");
    await expect(title).toHaveValue("第一场预约");
    await title.fill("第二场草稿");
    await expect(second.getByText("草稿已保存", { exact: true })).toBeVisible();
    release();
    await expect(page).toHaveURL(new RegExp("/web/plans/" + first.token));
    await second.reload();
    await expect(title).toHaveValue("第二场草稿");
    expect(await db.timePoll.count({ where: { creatorId } })).toBe(1);
  } finally {
    release();
    await second.close();
    if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
    await db.$disconnect();
  }
});

test("an anonymous tab never writes into another tab’s newly created guest", async ({ baseURL, browser, request }) => {
  assertLocalTestDatabase();
  expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
  const db = new PrismaClient();
  const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
  let creatorId: string | undefined;
  const context = await browser.newContext({ baseURL, locale: "zh-CN" });
  try {
    const signup = await request.post("/api/auth/signup", { data: {
      username, password: `QA-${randomUUID()}!`, displayName: "主办人",
      school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const { userId, accessToken } = (await signup.json()).data;
    creatorId = userId;
    const pending = await context.newPage();
    const first = await context.newPage();
    for (const collaborative of [false, true]) {
      const create = await request.post("/api/v1/time-polls", {
        headers: { Authorization: "Bearer " + accessToken, "Idempotency-Key": randomUUID() },
        data: {
          title: "球局", timeZone: "Europe/Berlin", startMinute: 540, endMinute: 720,
          dates: [new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)],
          ...(collaborative ? { collaboration: {
            activity: false, location: true, time: true, activityType: "网球", activityOptions: [], locationOptions: ["北区"],
          } } : {}),
        },
      });
      expect(create.status()).toBe(201);
      const { token } = (await create.json()).data;
      const path = "/api/public/time-polls/" + token;
      const nickname = collaborative ? "#collaboration-name" : "#poll-nickname";
      const success = collaborative ? "已提交选择" : "已提交空闲";
      // Both tabs start with no cookie and the same name. Neither value establishes identity.
      await pending.goto("/time-polls/" + token);
      await pending.locator(nickname).fill("小安");
      await pending.getByTestId("time-poll-cell-2").click();
      if (collaborative) await pending.getByRole("button", { name: /北区/ }).click();
      await first.goto("/time-polls/" + token);
      await first.locator(nickname).fill("小安");
      await expect(first.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "false");
      await first.getByTestId("time-poll-cell-0").click();
      await first.getByTestId("availability-submit").click();
      await expect(first.getByText(success, { exact: true })).toBeVisible();
      const original = (await (await first.request.get(path)).json()).data;
      expect(original.mySlotIds).toEqual([0, 1]);

      const resume = pending.waitForResponse(r => r.url().endsWith(path + "/participant") && r.request().method() === "POST");
      await pending.getByTestId("availability-submit").click();
      expect((await (await resume).json()).data).toMatchObject({ resumed: true, viewerId: original.viewerId });
      await expect(pending.getByRole("alert").filter({ hasText: "填写人已变更，本次未提交" })).toBeVisible();
      await expect(pending.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "true");
      const responses = () => db.timePollResponse.findMany({
        where: { poll: { token }, guestId: { not: null } }, select: { guestId: true, slotIds: true },
      });
      const saved = { guestId: original.viewerId, slotIds: [0, 1] };
      expect(await responses()).toEqual([saved]);

      await pending.reload();
      await pending.getByRole("button", { name: "其他人填写", exact: true }).click();
      await pending.locator(nickname).fill("小安");
      await expect(pending.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "false");
      await expect(pending.getByTestId("time-poll-cell-2")).toHaveAttribute("aria-pressed", "true");
      if (collaborative) await expect(pending.getByRole("button", { name: /北区/ })).toHaveAttribute("aria-pressed", "true");
      await pending.getByTestId("availability-submit").click();
      await expect(pending.getByText(success, { exact: true })).toBeVisible();
      const second = (await (await pending.request.get(path)).json()).data;
      expect(second.viewerId).not.toBe(original.viewerId);
      expect(await responses()).toEqual(expect.arrayContaining([saved, { guestId: second.viewerId, slotIds: [2, 3] }]));
      expect(await db.timePollGuest.count({ where: { poll: { token } } })).toBe(2);
    }
  } finally {
    await context.close();
    if (creatorId) await db.user.deleteMany({ where: { id: creatorId, username } });
    await db.$disconnect();
  }
});
