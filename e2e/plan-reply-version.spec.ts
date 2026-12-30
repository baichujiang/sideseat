import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import type { SharedTimePoll } from "../lib/time-polls/browser-types";
import { assertLocalTestDatabase } from "./helpers/local-test-database";

type Reply = "ACCEPTED" | "DECLINED";
type Snapshot = SharedTimePoll & { myReplyRevision: string };
test.use({ locale: "zh-CN" });

for (const guest of [false, true]) {
  test(`late replies cannot reclaim or release a published seat for a ${guest ? "guest" : "signed-in participant"}`, async ({ baseURL, page, request }) => {
    assertLocalTestDatabase();
    expect(["127.0.0.1", "localhost"]).toContain(new URL(baseURL!).hostname);
    const db = new PrismaClient();
    const accounts: { id: string; username: string }[] = [];
    async function signUp(client: APIRequestContext, displayName: string) {
      const username = "planqa_" + randomUUID().replaceAll("-", "").slice(0, 10);
      const result = await client.post("/api/auth/signup", { data: {
        username, password: `QA-${randomUUID()}!`, displayName,
        school: "TUM", studentStatus: "CURRENT_STUDENT", degreeLevel: "MASTER", semester: 3,
      } });
      expect(result.status()).toBe(201);
      const { userId, accessToken } = (await result.json()).data;
      accounts.push({ id: userId, username });
      return { userId: userId as string, headers: { Authorization: "Bearer " + accessToken } };
    }

    try {
      const owner = await signUp(request, "主办人");
      const member = guest ? null : await signUp(page.request, "小安");
      const create = await request.post("/api/v1/time-polls", {
        headers: { ...owner.headers, "Idempotency-Key": randomUUID() },
        data: {
          title: "球局", timeZone: "Europe/Berlin", startMinute: 540, endMinute: 600,
          dates: [new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)],
        },
      });
      expect(create.status()).toBe(201);
      const poll: SharedTimePoll = (await create.json()).data;
      const hostPath = "/api/v1/time-polls/" + poll.token;
      const { id: timePollId } = await db.timePoll.findUniqueOrThrow({ where: { token: poll.token }, select: { id: true } });
      const invite = await request.post(hostPath + "/invitations", {
        headers: { ...owner.headers, "Idempotency-Key": randomUUID() },
        data: {
          version: 0, attendeeIds: [], linkJoinOpen: true, linkParticipantCount: 2,
          start: poll.slots[0].start, end: poll.slots.at(-1)!.end,
        },
      });
      expect(invite.status()).toBe(200);
      const version = (await invite.json()).data.invitationVersion;
      const publish = await request.post(hostPath + "/publish", { headers: owner.headers, data: { version } });
      expect(publish.status()).toBe(200);

      const path = guest ? "/api/public/time-polls/" + poll.token : hostPath;
      const endpoint = path + "/invitation-response";
      const detail = (guest ? "/time-polls/" : "/web/plans/") + poll.token;
      if (guest) {
        const joined = await page.request.post(path + "/participant", { data: { displayName: "小安" } });
        expect(joined.status()).toBe(200);
      }

      // Page A and the second client have the same identity. APIRequestContext
      // bypasses the page's network hold while retaining the guest's own cookie.
      async function read(): Promise<Snapshot> {
        const result = await page.request.get(path, { headers: member?.headers });
        expect(result.status()).toBe(200);
        const current: Snapshot = (await result.json()).data;
        expect(current.phase).toBe("CONFIRMED");
        expect(current.invitationVersion).toBe(version);
        return current;
      }
      async function reply(from: Snapshot, status: Reply) {
        const result = await page.request.put(endpoint, { headers: member?.headers, data: {
          version, status, expectedReplyRevision: from.myReplyRevision,
          ...(guest ? { participantId: from.viewerId } : {}),
        } });
        expect(result.status()).toBe(200);
      }
      async function verify(status: Reply) {
        const current = await read();
        const accepted = status === "ACCEPTED";
        expect(current.invitations.find(person => person.isMe)).toMatchObject({ status, selected: accepted });
        expect(current.invitations.filter(person => person.selected)).toHaveLength(accepted ? 2 : 1);
        const calendars = await db.calendarEntry.findMany({
          where: { timePollId }, select: { userId: true, companions: { select: { userId: true, displayName: true } } },
        });
        // A guest contributes a companion on the host's calendar, never an account entry.
        expect(calendars).toHaveLength(accepted && member ? 2 : 1);
        const host = calendars.find(row => row.userId === owner.userId);
        expect(host?.companions).toEqual(accepted ? [{ userId: member?.userId ?? null, displayName: "小安" }] : []);
        if (accepted && member) {
          const own = calendars.find(row => row.userId === member.userId);
          expect(own?.companions).toEqual([{ userId: owner.userId, displayName: "主办人" }]);
        }
        return current;
      }
      async function race(button: Locator, stale: Reply, latest: Reply) {
        const loading = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "GET");
        await page.goto(detail);
        const initial: Snapshot = (await (await loading).json()).data;
        await expect(button).toBeEnabled();
        let release!: () => void;
        const hold = new Promise<void>(resolve => { release = resolve; });
        await page.route("**" + endpoint, async route => { await hold; await route.continue(); }, { times: 1 });
        const outgoing = page.waitForRequest(r => r.url().endsWith(endpoint) && r.method() === "PUT");
        try {
          await button.click();
          const delayed = await outgoing;
          const body = delayed.postDataJSON();
          expect(body.status).toBe(stale);
          expect(body.version).toBe(version);
          let previous = await read();
          expect(previous.myReplyRevision).toBe(initial.myReplyRevision);
          if (stale === "ACCEPTED") {
            // Return to DECLINED via another acceptance. Comparing the status
            // alone cannot distinguish this withdrawal from the previous one.
            await reply(previous, "ACCEPTED");
            previous = await verify("ACCEPTED");
          }
          await reply(previous, latest);
          const committed = await verify(latest);
          // A lost acknowledgement permits an identical retry with the old revision.
          await reply(previous, latest);
          expect((await verify(latest)).myReplyRevision).toBe(committed.myReplyRevision);
          release();
          const response = await delayed.response();
          expect(response?.status()).toBe(409);
          expect(body.expectedReplyRevision).toBe(initial.myReplyRevision);
          expect(initial.myReplyRevision).toBe(stale === "DECLINED" ? "none" : new Date(initial.myReplyRevision).toISOString());
          expect(committed.myReplyRevision).not.toBe(initial.myReplyRevision);
          expect((await verify(latest)).myReplyRevision).toBe(committed.myReplyRevision);
        } finally { release(); }
      }

      const accept = page.getByRole("button", { name: "确认参加", exact: true });
      await race(page.getByRole("button", { name: guest ? "不参加" : "这次不参加", exact: true }), "DECLINED", "ACCEPTED");
      await reply(await read(), "DECLINED");
      await verify("DECLINED");
      await race(accept, "ACCEPTED", "DECLINED");
      await page.reload();
      const joined = page.waitForResponse(r => r.url().endsWith(endpoint) && r.request().method() === "PUT");
      await accept.click();
      expect((await joined).status()).toBe(200);
      await verify("ACCEPTED");
    } finally {
      try { for (const account of accounts) await db.user.deleteMany({ where: account }); }
      finally { await db.$disconnect(); }
    }
  });
}
