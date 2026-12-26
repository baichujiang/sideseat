import { randomUUID } from "node:crypto";
import { expect, request as apiRequest, test } from "@playwright/test";

test("open invitations include the organizer in the 20-person limit and respect smaller caps", async ({ page, browser, baseURL }) => {
  test.setTimeout(180_000);
  const host = new URL(baseURL!).hostname;
  expect(["127.0.0.1", "localhost", "::1"]).toContain(host);
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const username = `auditqa_capacity_${suffix}`;
  const signup = await page.request.post("/api/auth/signup", { data: {
    username, password: `QA-${randomUUID()}!`, displayName: `人数验收${suffix}`,
    school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
  } });
  expect(signup.status()).toBe(201);
  const request = await apiRequest.newContext({ baseURL, extraHTTPHeaders: {
    Authorization: `Bearer ${(await signup.json()).data.accessToken}`,
  } });
  const tokens: string[] = [];
  try {
    const date = new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 10);
    async function create(limit: number | null) {
      const created = await request.post("/api/v1/time-polls", { headers: { "Idempotency-Key": randomUUID() }, data: {
        title: "人数上限验收", timeZone: "Europe/Berlin", dates: [date],
        startMinute: 540, endMinute: 600, planningMode: "COLLECT",
      } });
      expect(created.status()).toBe(201);
      const poll = (await created.json()).data;
      tokens.push(poll.token);
      const sent = await request.post(`/api/v1/time-polls/${poll.token}/invitations`, { headers: { "Idempotency-Key": randomUUID() }, data: {
        start: poll.slots[0].start, end: poll.slots.at(-1).end,
        version: 0, attendeeIds: [], linkParticipantCount: limit,
      } });
      if (limit === null || limit > 20) {
        expect(sent.status()).toBe(422);
        return poll.token as string;
      }
      expect(sent.status()).toBe(200);
      expect((await sent.json()).data).toMatchObject({ planningMode: "FIXED", expectedCount: limit });
      return poll.token as string;
    }
    async function join(token: string, index: number, expectedStatus: number) {
      const guest = await browser.newPage({ baseURL });
      try {
        await guest.goto("/api/v1/client-config");
        const result = await guest.evaluate(async ({ token, index }) => {
          const path = `/api/public/time-polls/${token}`;
          const headers = { "Content-Type": "application/json" };
          const start = await fetch(`${path}/participant`, {
            method: "POST", headers, body: JSON.stringify({ displayName: `测试访客 ${index}` }),
          });
          if (!start.ok) return [start.status];
          const participantId = (await start.json()).data.viewerId;
          const reply = await fetch(`${path}/invitation-response`, {
            method: "PUT", headers, body: JSON.stringify({ participantId, version: 1, status: "ACCEPTED" }),
          });
          return [start.status, reply.status];
        }, { token, index });
        expect(result).toEqual([200, expectedStatus]);
      } finally { await guest.close(); }
    }
    await create(null);
    const full = await create(20);
    for (let i = 1; i <= 19; i++) await join(full, i, 200);
    await join(full, 20, 409);
    const result = (await (await request.get(`/api/v1/time-polls/${full}`)).json()).data;
    expect(result.expectedCount).toBe(20);
    expect(result.invitations.filter((person: { selected: boolean; status: string }) => person.selected && person.status === "ACCEPTED")).toHaveLength(20);
    const capped = await create(2);
    await join(capped, 1, 200);
    await join(capped, 2, 409);
    await create(35);
  } finally {
    const deleted = await request.delete("/api/v1/me", { headers: { "Idempotency-Key": randomUUID() }, data: { confirmUsername: username } });
    await request.dispose();
    expect(deleted.status()).toBe(200);
    for (const token of tokens) expect((await page.request.get(`/api/public/time-polls/${token}`)).status()).toBe(404);
  }
});
