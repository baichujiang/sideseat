import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

assertLocalTestDatabase();
const prisma = new PrismaClient();
const pollTokens: string[] = [];
const userIds: string[] = [];
test.beforeEach(({ baseURL }) => {
  expect(["127.0.0.1", "localhost", "[::1]"]).toContain(new URL(baseURL!).hostname);
});
test.afterEach(async () => {
  await prisma.timePoll.deleteMany({ where: { token: { in: pollTokens } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  pollTokens.length = userIds.length = 0;
});
test.afterAll(() => prisma.$disconnect());

async function register(request: APIRequestContext, count: number) {
  const users: { id: string; username: string; accessToken: string }[] = [];
  for (let n = 0; n < count; n++) {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    const username = `qa_unified_${suffix}`, password = `QA-${randomUUID()}!`;
    const signup = await request.post("/api/auth/signup", { data: {
      username, password, displayName: "Plan " + suffix.slice(0, 8), school: "TUM",
      studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
    } });
    expect(signup.status()).toBe(201);
    const account = (await signup.json()).data;
    userIds.push(account.userId);
    expect(await prisma.user.count({ where: { id: account.userId, username } })).toBe(1);
    let accessToken = account.accessToken;
    if (n === 0) {
      const login = await request.post("/api/v1/auth/login", { data: {
        identifier: username, password,
        device: { id: randomUUID(), name: "Unified plan QA", appVersion: "1.0.0", platformVersion: "26.0" },
      } });
      expect(login.status()).toBe(200);
      accessToken = (await login.json()).data.tokens.accessToken;
    }
    users.push({ id: account.userId, username, accessToken });
  }
  const headers = (n: number) => ({ Authorization: `Bearer ${users[n].accessToken}`, "Idempotency-Key": randomUUID() });
  return { users, headers };
}

async function publish(request: APIRequestContext, token: string, headers: { Authorization: string }, version: number) {
  const response = await request.post(`/api/v1/time-polls/${token}/publish`, { headers, data: { version } });
  expect(response.status()).toBe(200);
  expect((await response.json()).data).toMatchObject({ phase: "CONFIRMED", invitationVersion: version });
}

test("five people coordinate, choose a result, confirm individually and sync one shared plan to every calendar", async ({ request }) => {
  const { headers } = await register(request, 5);
  const future = new Date(); future.setUTCDate(future.getUTCDate() + 2);
  const date = future.toISOString().slice(0, 10);
  const created = await request.post("/api/v1/time-polls", { headers: headers(0), data: { title: "Five-person unified plan", location: "Library", timeZone: "Europe/Berlin", dates: [date], startMinute: 540, endMinute: 720, durationMinutes: 60, expectedCount: 5, planningMode: "COLLECT" } });
  expect(created.status()).toBe(201);
  let poll = (await created.json()).data; const token = poll.token; pollTokens.push(token);
  const detail = async (n = 0) => (await (await request.get(`/api/v1/time-polls/${token}`, { headers: headers(n) })).json()).data;
  const save = async (n: number, slotIds = [0, 1, 2, 3]) => {
    const response = await request.put(`/api/v1/time-polls/${token}/response`, { headers: headers(n), data: { displayName: `Person ${n + 1}`, slotIds } });
    expect(response.status()).toBe(200); return (await response.json()).data;
  };
  for (let n = 0; n < 3; n++) poll = await save(n);
  expect(poll.summary).toMatchObject({ participantCount: 3, maximum: 3, common: false });
  expect(poll.expectedCount).toBe(5);
  await save(3); poll = await save(4);
  expect(poll.summary).toMatchObject({ maximum: 5, common: true });
  poll = await save(4, []);
  expect(poll.summary).toMatchObject({ maximum: 4, common: false });
  expect(poll.summary.windows[0].end).toBe(poll.slots[3].end);
  poll = await save(4);
  const send = async (version: number, slot: number) => {
    const response = await request.post(`/api/v1/time-polls/${token}/invitations`, { headers: headers(0), data: { version, start: poll.slots[slot].start, attendeeIds: poll.participants.map((p: { id: string }) => p.id) } });
    expect(response.status()).toBe(200); return (await response.json()).data;
  };
  poll = await send(0, 0);
  expect(poll.phase).toBe("INVITING"); expect(poll.invitations).toHaveLength(5);
  expect(poll.invitations.filter((i: { status: string }) => i.status === "ACCEPTED")).toHaveLength(1);
  const where = { timePoll: { token } };
  expect(await prisma.calendarEntry.count({ where })).toBe(0);
  const decline = await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(4), data: { version: 1, status: "DECLINED" } });
  expect(decline.status()).toBe(200); expect((await decline.json()).data.phase).toBe("INVITING");
  const earlier = await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(1), data: { version: 1, status: "ACCEPTED" } });
  expect(earlier.status()).toBe(200);
  expect((await earlier.json()).data.invitations.find((i: { isMe: boolean }) => i.isMe).status).toBe("ACCEPTED");
  poll = await send(1, 2);
  expect(poll).toMatchObject({ invitationVersion: 2, chosenStart: poll.slots[2].start });
  expect(poll.invitations.filter((i: { status: string }) => i.status === "INVITED")).toHaveLength(4);
  expect((await request.post(`/api/v1/time-polls/${token}/publish`, { headers: headers(0), data: { version: 1 } })).status()).toBe(409);
  expect((await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(4), data: { version: 1, status: "ACCEPTED" } })).status()).toBe(409);
  for (let n = 1; n < 5; n++) {
    const accepted = await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(n), data: { version: 2, status: "ACCEPTED" } });
    expect(accepted.status()).toBe(200);
    expect((await accepted.json()).data.phase).toBe("INVITING");
    expect(await prisma.calendarEntry.count({ where })).toBe(0);
  }
  await publish(request, token, headers(0), 2);
  await publish(request, token, headers(0), 2);
  expect(await prisma.calendarEntry.count({ where: { ...where, startAt: new Date(poll.chosenStart) } })).toBe(5);
  expect((await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(4), data: { version: 2, status: "ACCEPTED" } })).status()).toBe(200);
  expect(await prisma.calendarEntry.count({ where })).toBe(5);
  const windowStart = `${date}T00:00:00.000Z`, windowEnd = `${date}T23:59:59.000Z`;
  for (let n = 0; n < 5; n++) {
    const reopened = await detail(n); expect(reopened.phase).toBe("CONFIRMED");
    expect(reopened.invitations.find((i: { isMe: boolean }) => i.isMe).status).toBe("ACCEPTED");
    const list = (await (await request.get("/api/v1/time-polls", { headers: headers(n) })).json()).data.polls;
    expect(list.find((p: { token: string }) => p.token === token)).toMatchObject({ phase: "CONFIRMED", acceptedCount: 5, invitedCount: 5 });
    const schedule = await request.get("/api/v1/home/schedule", { headers: headers(n), params: { windowStart, windowEnd } });
    expect(schedule.status()).toBe(200);
    const entries = (await schedule.json()).data.studyEntries.filter((e: { timePollToken: string }) => e.timePollToken === token);
    expect(entries).toHaveLength(1); expect(entries[0].eventParticipants).toHaveLength(4);
    const search = await request.get("/api/v1/calendar/search", { headers: headers(n), params: { q: "Five-person unified plan" } });
    expect(search.status()).toBe(200);
    expect((await search.json()).data.results.find((entry: { id: string }) => entry.id === entries[0].id).timePollToken).toBe(token);
    const attemptedEdit = await request.delete(`/api/v1/calendar/events/${entries[0].id}`, { headers: headers(n) });
    expect(attemptedEdit.status()).toBe(404);
  }
  expect((await request.delete(`/api/v1/time-polls/${token}`, { headers: headers(0) })).status()).toBe(409);
  expect((await request.post(`/api/v1/time-polls/${token}/cancel`, { headers: headers(1), data: { version: 2 } })).status()).toBe(404);
  const cancelled = await request.post(`/api/v1/time-polls/${token}/cancel`, { headers: headers(0), data: { version: 2 } });
  expect(cancelled.status()).toBe(200); expect((await cancelled.json()).data.phase).toBe("CANCELLED");
  expect(await prisma.calendarEntry.count({ where })).toBe(0);

  const fixed = await request.post("/api/v1/time-polls", { headers: headers(0), data: { title: "Direct-time five-person invitation", timeZone: "Europe/Berlin", dates: [date], startMinute: 540, endMinute: 1020, durationMinutes: 60, expectedCount: 5, planningMode: "FIXED", fixedStart: `${date}T12:00:00.000Z` } });
  expect(fixed.status()).toBe(201); const fixedToken = (await fixed.json()).data.token; pollTokens.push(fixedToken);
  await publish(request, fixedToken, headers(0), 1);
  const fixedWhere = { timePoll: { token: fixedToken } };
  expect(await prisma.calendarEntry.count({ where: fixedWhere })).toBe(1);
  // Publishing alone is insufficient to offer a weekly draft.
  expect((await request.get(`/api/v1/time-polls/${fixedToken}/weekly-plan`, { headers: headers(0) })).status()).toBe(404);
  for (let n = 1; n < 5; n++) {
    const response = await request.put(`/api/v1/time-polls/${fixedToken}/invitation-response`, { headers: headers(n), data: { version: 1, status: "ACCEPTED" } });
    expect(response.status()).toBe(200); expect((await response.json()).data.phase).toBe("CONFIRMED");
    expect(await prisma.calendarEntry.count({ where: fixedWhere })).toBe(n + 1);
  }
  const stop = await request.post(`/api/v1/time-polls/${fixedToken}/cancel`, { headers: headers(0), data: { version: 1 } });
  expect(stop.status()).toBe(200);
  expect(await prisma.calendarEntry.count({ where: fixedWhere })).toBe(0);
});

test("a four-person recommendation invites only the chosen four and leaves the fifth calendar untouched", async ({ request }) => {
  const { headers } = await register(request, 5);
  const future = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
  const created = await request.post("/api/v1/time-polls", { headers: headers(0), data: { title: "Four of five", timeZone: "Europe/Berlin", dates: [future], startMinute: 540, endMinute: 660, durationMinutes: 60, expectedCount: 5 } });
  expect(created.status()).toBe(201); let poll = (await created.json()).data; const token = poll.token; pollTokens.push(token);
  for (let n = 0; n < 5; n++) {
    const saved = await request.put(`/api/v1/time-polls/${token}/response`, { headers: headers(n), data: { displayName: `Person ${n + 1}`, slotIds: n === 4 ? [] : [0, 1, 2, 3] } });
    expect(saved.status()).toBe(200); poll = (await saved.json()).data;
  }
  expect(poll.summary).toMatchObject({ common: false, maximum: 4, participantCount: 5 });
  const window = poll.summary.windows[0];
  const sent = await request.post(`/api/v1/time-polls/${token}/invitations`, { headers: headers(0), data: { version: 0, start: window.start, attendeeIds: window.attendeeIds } });
  expect(sent.status()).toBe(200); expect((await sent.json()).data.invitations).toHaveLength(4);
  const excluded = await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(4), data: { version: 1, status: "ACCEPTED" } });
  expect(excluded.status()).toBe(403);
  for (let n = 1; n < 4; n++) {
    const accepted = await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(n), data: { version: 1, status: "ACCEPTED" } });
    expect(accepted.status()).toBe(200);
  }
  expect(await prisma.calendarEntry.count({ where: { timePoll: { token } } })).toBe(0);
  await publish(request, token, headers(0), 1);
  expect(await prisma.calendarEntry.count({ where: { timePoll: { token } } })).toBe(4);
  const fifth = (await (await request.get("/api/v1/time-polls", { headers: headers(4) })).json()).data.polls.find((row: { token: string }) => row.token === token);
  expect(fifth).toMatchObject({ isIncluded: false, phase: "CONFIRMED", invitedCount: 4 });
  const fifthUser = (await (await request.get(`/api/v1/time-polls/${token}`, { headers: headers(4) })).json()).data;
  expect(fifthUser.invitations.some((row: { isMe: boolean }) => row.isMe)).toBe(false);
  await request.post(`/api/v1/time-polls/${token}/cancel`, { headers: headers(0), data: { version: 1 } });
  expect(await prisma.calendarEntry.count({ where: { timePoll: { token } } })).toBe(0);
});

test("Block and participant account deletion cancel shared plans and remove every calendar projection", async ({ request }) => {
  const { users, headers } = await register(request, 3);
  const date = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  const make = async (invitees: number[]) => {
    const response = await request.post("/api/v1/time-polls", { headers: headers(0), data: { title: "Safety shared plan", timeZone: "Europe/Berlin", dates: [date], startMinute: 540, endMinute: 1020, durationMinutes: 60, expectedCount: invitees.length + 1, planningMode: "FIXED", fixedStart: `${date}T12:00:00.000Z` } });
    expect(response.status()).toBe(201); const token = (await response.json()).data.token; pollTokens.push(token);
    for (const n of invitees) expect((await request.put(`/api/v1/time-polls/${token}/invitation-response`, { headers: headers(n), data: { version: 1, status: "ACCEPTED" } })).status()).toBe(200);
    await publish(request, token, headers(0), 1);
    expect(await prisma.calendarEntry.count({ where: { timePoll: { token } } })).toBe(invitees.length + 1);
    return token as string;
  };
  const token = await make([1, 2]);
  const connection = await prisma.connection.create({ data: { userAId: users[0].id, userBId: users[1].id, status: "ACTIVE" } });
  const block = await request.post(`/api/v1/connections/${connection.id}/block`, { headers: headers(1), data: {} });
  expect(block.status()).toBe(201);
  expect((await prisma.timePoll.findUniqueOrThrow({ where: { token } })).phase).toBe("CANCELLED");
  expect(await prisma.calendarEntry.count({ where: { timePoll: { token } } })).toBe(0);
  const second = await make([2]);
  const deleted = await request.delete("/api/v1/me", { headers: headers(2), data: { confirmUsername: users[2].username } });
  expect(deleted.status()).toBe(200);
  expect((await prisma.timePoll.findUniqueOrThrow({ where: { token: second } })).phase).toBe("CANCELLED");
  expect(await prisma.calendarEntry.count({ where: { timePoll: { token: second } } })).toBe(0);
});

test("same-name guests recover independently, retry a lost reply and reopen the same plan after cancellation", async ({ request, page, browser, baseURL }) => {
  test.setTimeout(180_000);
  const { users, headers } = await register(request, 2);
  const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const create = {
    headers: headers(0),
    data: { title: "Badminton", location: "Campus", timeZone: "Europe/Berlin", dates: [date],
      startMinute: 600, endMinute: 720, durationMinutes: 30, expectedCount: 4, planningMode: "COLLECT" },
  };
  const created = await request.post("/api/v1/time-polls", create);
  expect(created.status()).toBe(201);
  const { token, shareUrl, slots } = (await created.json()).data;
  pollTokens.push(token);
  const retried = await request.post("/api/v1/time-polls", create);
  expect(retried.status()).toBe(201);
  expect(retried.headers()["idempotency-replayed"]).toBe("true");
  expect((await retried.json()).data.token === token).toBe(true);
  expect(await prisma.timePoll.count({ where: { creatorId: users[0].id } })).toBe(1);
  const path = `/api/v1/time-polls/${token}`;
  const publicPath = `/api/public/time-polls/${token}`;
  const shared = new URL(shareUrl);
  expect(shared.pathname === `/time-polls/${token}` && !shared.search && !shared.hash).toBe(true);
  const shareTime = async () => (await prisma.timePoll.findUniqueOrThrow({ where: { token } })).firstSharedAt;
  const calendars = async () => (await prisma.calendarEntry.findMany({ where: { timePoll: { token } } })).map(row => row.userId).sort();
  const guestState = async (viewer: Page) => viewer.evaluate(async url => (await (await fetch(url)).json()).data, publicPath);
  const other = await browser.newPage({ baseURL, locale: "en-US", viewport: { width: 390, height: 844 } });
  try {
    await page.goto(shared.pathname);
    await expect(page.locator("#poll-nickname")).toBeVisible();
    expect(await shareTime()).toBeNull();

    // Simulate the server saving an availability response whose acknowledgement never reaches the guest.
    let savedOnServer = false;
    await page.route("**" + publicPath + "/response", async route => {
      const result = await route.fetch();
      savedOnServer = result.ok();
      await route.abort("connectionreset");
    }, { times: 1 });
    await page.locator("#poll-nickname").fill("Alex");
    await page.getByTestId("time-poll-cell-0").click();
    await page.getByTestId("availability-submit").click();
    await expect(page.getByText("Couldn't submit", { exact: true })).toBeVisible();
    expect(savedOnServer).toBe(true);
    await expect(page.getByTestId("time-poll-cell-0")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("availability-submit").click();
    await expect(page.getByText("Availability submitted", { exact: true })).toBeVisible();
    expect(await shareTime()).toBeTruthy();
    const first = await guestState(page);
    expect(first.mySlotIds).toEqual([0, 1]);
    expect(first.participants).toHaveLength(1);
    expect(first.viewerId).toBeTruthy();

    await other.goto(shared.pathname);
    await other.locator("#poll-nickname").fill("Alex");
    await other.getByTestId("time-poll-cell-2").click();
    await other.getByTestId("availability-submit").click();
    await expect(other.getByText("Availability submitted", { exact: true })).toBeVisible();
    const second = await guestState(other);
    expect(second.mySlotIds).toEqual([2, 3]);
    expect(second.viewerId).toBeTruthy();
    expect(second.viewerId === first.viewerId).toBe(false);

    await page.getByTestId("guest-recovery-panel").locator("summary").click();
    const recovery = page.waitForResponse(r => r.url().includes("/participant/recovery?") && r.request().method() === "GET");
    await page.getByTestId("guest-recovery-copy").click();
    const link = new URL((await (await recovery).json()).data.recoveryUrl);
    expect(link.pathname === `/time-poll-recovery/${token}` && !link.search && link.hash.startsWith("#recover=")).toBe(true);
    await page.context().clearCookies();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator("#poll-nickname")).toBeVisible();
    expect((await guestState(page)).viewerId).toBeNull();
    await page.goto(link.pathname + link.hash);
    await expect(page.getByText("Response restored", { exact: true })).toBeVisible();
    expect(new URL(page.url()).hash.length).toBe(0);
    const restored = await guestState(page);
    expect(restored.viewerId === first.viewerId).toBe(true);
    expect(restored.mySlotIds).toEqual([0, 1]);
    expect((await guestState(other)).mySlotIds).toEqual([2, 3]);

    const saved = await request.put(path + "/response", { headers: headers(1), data: { displayName: "Peer", slotIds: [0, 1] } });
    expect(saved.status()).toBe(200);
    const participants = (await saved.json()).data.participants;
    expect(participants).toHaveLength(3);
    const sent = await request.post(path + "/invitations", { headers: headers(0), data: {
      version: 0, start: slots[0].start, attendeeIds: participants.map((person: { id: string }) => person.id),
    } });
    expect(sent.status()).toBe(200);
    await page.goto(shared.pathname);
    await page.getByRole("button", { name: "Confirm participation", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "awaiting the organizer" })).toBeVisible();
    expect(await calendars()).toEqual([]);
    const preview = (n: number) => request.get(path + "/weekly-plan", { headers: headers(n) });
    expect((await preview(0)).status()).toBe(404);
    await publish(request, token, headers(0), 1);
    expect(await calendars()).toEqual([users[0].id]);
    const offered = await preview(0);
    expect(offered.status()).toBe(200);
    expect((await offered.json()).data).toMatchObject({ status: "PREVIEW", isPlus: false, draftReady: false });
    expect((await preview(1)).status()).toBe(404);
    await other.reload();
    await other.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(other.getByRole("button", { name: "Declined", exact: true })).toBeDisabled();
    const late = async (status: "ACCEPTED" | "DECLINED") => {
      const response = await request.put(path + "/invitation-response", { headers: headers(1), data: { version: 1, status } });
      expect(response.status()).toBe(200);
      expect((await response.json()).data.phase).toBe("CONFIRMED");
    };
    await late("DECLINED");
    expect(await calendars()).toEqual([users[0].id]);
    await late("ACCEPTED");
    expect(await calendars()).toEqual(users.map(user => user.id).sort());
    await late("DECLINED");
    expect(await calendars()).toEqual([users[0].id]);
    await late("ACCEPTED");
    expect(await calendars()).toEqual(users.map(user => user.id).sort());
    const all = (await guestState(page)).invitations;
    expect(all.filter((person: { isGuest: boolean }) => person.isGuest).map((person: { status: string }) => person.status).sort()).toEqual(["ACCEPTED", "DECLINED"]);
    for (let retry = 0; retry < 2; retry++) {
      const cancelled = await request.post(path + "/cancel", { headers: headers(0), data: { version: 1 } });
      expect(cancelled.status()).toBe(200);
      expect((await cancelled.json()).data.phase).toBe("CANCELLED");
    }
    expect((await preview(0)).status()).toBe(404);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Plan cancelled", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm participation" })).toHaveCount(0);
    expect(await calendars()).toEqual([]);
  } finally {
    await other.close();
  }
});
