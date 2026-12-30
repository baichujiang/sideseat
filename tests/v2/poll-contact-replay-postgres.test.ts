import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

for (const scenario of ["current version", "legacy version", "ended", "unfriended", "blocked", "legacy blocked",
  "minimal receipt", "last peer awaiting reply", "receipt failure", "concurrent identical commands",
  "two devices race for one place", "full batch", "friendship withdrawn after initial lookup",
  "split contact batches conflict after publication", "concurrent contact batches conflict while inviting",
  "share revision after location edit", "share revision after title edit", "share revision across replies and publication",
  "delayed current card", "delayed cancelled card", "delayed withdrawn card", "delayed expired card",
  "delayed changed card", "delayed removed friendship", "delayed answered card",
  "refresh after incoming block", "refresh after outgoing block", "refresh after moderation"] as const) {
  test("UC12.8 contact invitations: " + scenario, { skip: !isolated && "requires disposable localhost PostgreSQL" }, async t => {
    const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
    const resolve = resolver._resolveFilename;
    t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
      return id === "server-only" ? fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url))
        : resolve.call(this, id, ...args);
    });
    const slot = globalThis as { prisma?: unknown };
    const previous = slot.prisma, env = { ...process.env };
    const db = new PrismaClient();
    const count = scenario === "full batch" ? 21 : scenario === "share revision across replies and publication" ? 4 : 3;
    const people = Array.from({ length: count }, () => randomUUID()).sort();
    const [actor, , last] = people;
    // The service visits contacts in connection ID order. Fail the second send
    // only after it has already inserted the first invitation and chat message.
    const prefix = "c" + randomUUID().replaceAll("-", "").slice(0, 22);
    const connectionIds = people.slice(1).map((_, index) => prefix + String(index).padStart(2, "0"));
    const token = randomUUID();
    const scope = "plan-contacts:" + token;
    t.after(async () => {
      slot.prisma = previous;
      process.env = env;
      try {
        await db.user.deleteMany({ where: { id: { in: people } } });
        await db.chatRealtimeEvent.deleteMany({ where: { conversationId: { in: connectionIds } } });
        await db.apiIdempotencyRecord.deleteMany({ where: { scope } });
      } finally { await db.$disconnect(); }
    });
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost";
    for (const key of Object.keys(process.env)) {
      if (/^(APNS|VAPID|RESEND)_/.test(key)) delete process.env[key];
    }
    const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No external delivery"); });
    const headers = new Headers({ "content-type": "application/json", "idempotency-key": randomUUID() });
    const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
    const server = createRequire(import.meta.url)("next/server") as typeof import("next/server");
    t.mock.method(next, "headers", async () => headers);
    // Keep callbacks queued. Delivery tests run them without providers or device records.
    const schedule = t.mock.method(server, "after", () => {});
    let failReceipt = scenario === "receipt failure";
    let withdrawAfterRead = scenario === "friendship withdrawn after initial lookup";
    let receiptAttempts = 0;
    let deliveryLookups = 0;
    slot.prisma = db.$extends({ query: {
      user: {
        async findUnique({ args, query }) {
          if (args.where.id === people[1] && args.select?.username) deliveryLookups++;
          return query(args);
        },
      },
      connection: {
        async findMany({ args, query }) {
          const result = await query(args);
          if (withdrawAfterRead && result.length === 2) {
            withdrawAfterRead = false;
            await db.friendLink.delete({ where: { connectionId: connectionIds[1] } });
          }
          return result;
        },
      },
      apiIdempotencyRecord: {
        async deleteMany() { return { count: 0 }; },
        async update({ args, query }) {
          receiptAttempts++;
          if (failReceipt) throw new Error("Injected contact receipt failure");
          return query(args);
        },
      },
    } });
    const { signAccessToken } = await import("../../lib/auth/access-token");
    const { POST } = await import("../../app/api/v1/time-polls/[token]/contacts/route");
    const { sendPollInvitations } = await import("../../lib/api/v1/time-poll-service");
    const { buildPollSlots } = await import("../../lib/time-polls/domain");
    await db.user.createMany({ data: people.map(id => ({
      id, username: "qa_" + id.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
    })) });
    const familyId = randomUUID();
    const expiresAt = new Date(Date.now() + 600_000);
    await db.session.create({ data: {
      userId: actor, tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt,
    } });
    headers.set("authorization", "Bearer " + (await signAccessToken(actor, { kind: "IOS", familyId })).token);
    for (const [index, peer] of people.slice(1).entries()) {
      await db.connection.create({ data: {
        id: connectionIds[index], userAId: actor, userBId: peer,
        friendLink: { create: { requesterId: actor, responderId: peer, status: "ACCEPTED" } },
      } });
    }
    const start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCHours(9, 0, 0, 0);
    const window = { dates: [start.toISOString().slice(0, 10)], timeZone: "UTC", startMinute: 540, endMinute: 600 };
    const poll = await db.timePoll.create({ data: {
      token, creatorId: actor, title: "Private seminar", ...window, slots: buildPollSlots(window),
    } });
    const post = (version = 0, ids = connectionIds, key?: string, expectedShareRevision?: string) => {
      const requestHeaders = new Headers(headers);
      if (key) requestHeaders.set("idempotency-key", key);
      return POST(new Request("http://localhost/api/v1/time-polls/" + token + "/contacts", {
        method: "POST", headers: requestHeaders, body: JSON.stringify({ version, connectionIds: ids, expectedShareRevision }),
      }), { params: Promise.resolve({ token }) });
    };
    const snapshot = async () => ({
      plan: await db.timePoll.findUniqueOrThrow({ where: { token }, include: { invitations: { orderBy: { id: "asc" } } } }),
      messages: await db.message.findMany({ where: { connectionId: { in: connectionIds } }, orderBy: { id: "asc" } }),
      events: await db.chatRealtimeEvent.count({ where: { conversationId: { in: connectionIds } } }),
      receipts: await db.apiIdempotencyRecord.findMany({ where: { scope }, orderBy: { id: "asc" } }),
      notifications: schedule.mock.callCount(),
    });
    const lastId = connectionIds[1];
    if (scenario.startsWith("share revision ")) {
      const { GET } = await import("../../app/api/v1/time-polls/[token]/route");
      const { getTimePoll, publishPollPlan, respondPollInvitation, updateTimePollDetails } = await import("../../lib/api/v1/time-poll-service");
      const origin = "http://localhost";
      const detail = async () => {
        const response = await GET(new Request(origin + "/api/v1/time-polls/" + token, { headers }), { params: Promise.resolve({ token }) });
        assert.equal(response.status, 200);
        const data = (await response.json()).data;
        assert.match(data.shareRevision, /^[a-f0-9]{64}$/i);
        return data;
      };
      const publishing = scenario === "share revision across replies and publication";
      if (publishing) {
        await sendPollInvitations(token, actor, {
          version: 0, attendeeIds: [], start: start.toISOString(), linkJoinOpen: true, linkParticipantCount: 4,
        }, origin);
      }
      const { invitationVersion: version, shareRevision } = await detail();
      const originalKey = randomUUID();
      const firstBatch = () => post(version, [connectionIds[0]], originalKey, shareRevision);
      const sent = await firstBatch();
      assert.equal(sent.status, 201);
      const { deliveries } = (await sent.json()).data;
      assert.equal(deliveries.length, 1);
      assert.equal((await detail()).shareRevision, shareRevision);
      const peer = await getTimePoll(token, people[1], origin);
      assert.equal(Object.hasOwn(peer, "shareRevision"), false);
      if (publishing) {
        await respondPollInvitation(token, people[1], {
          version, status: "ACCEPTED", expectedReplyRevision: peer.myReplyRevision,
        }, origin);
        // A delivery and a reply do not invalidate another open contact picker.
        assert.equal((await detail()).shareRevision, shareRevision);
        const other = await post(version, [connectionIds[1]], randomUUID(), shareRevision);
        assert.equal(other.status, 201);
        assert.equal((await other.json()).data.deliveries[0].connectionId, connectionIds[1]);
        await publishPollPlan(token, actor, version, origin);
      } else {
        const change = scenario === "share revision after location edit" ? { location: "West Hall" } : { title: "Study group" };
        await updateTimePollDetails(token, actor, change, origin);
      }
      const current = await detail();
      assert.equal(current.invitationVersion, version);
      assert.notEqual(current.shareRevision, shareRevision);
      const before = await snapshot();
      const target = [connectionIds.at(-1)!];
      const stale = await post(version, target, randomUUID(), shareRevision);
      assert.equal(stale.status, 409);
      assert.deepEqual(await snapshot(), before);

      // The first batch was committed. Its receipt remains valid and projects today's plan.
      const replay = await firstBatch();
      assert.equal(replay.status, 201);
      assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
      assert.deepEqual((await replay.json()).data, { poll: current, deliveries });
      assert.deepEqual(await snapshot(), before);
      const fresh = await post(version, target, randomUUID(), current.shareRevision);
      assert.equal(fresh.status, 201);
      assert.equal((await fresh.json()).data.deliveries[0].connectionId, target[0]);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario.startsWith("refresh after")) {
      const { listAcceptedContacts } = await import("../../lib/api/v1/contacts-service");
      const visible = async () => (await listAcceptedContacts(actor)).map(c => c.connectionId).sort();
      assert.deepEqual(await visible(), connectionIds);
      if (scenario === "refresh after moderation") {
        await db.moderationBlock.create({ data: { userId: last, createdByEmail: "qa@example.test" } });
      } else {
        const [blockerId, blockedId] = scenario === "refresh after incoming block" ? [last, actor] : [actor, last];
        await db.block.create({ data: { blockerId, blockedId } });
      }
      const before = await snapshot();
      assert.equal((await post()).status, 404);
      assert.deepEqual(await snapshot(), before);
      assert.deepEqual(await visible(), [connectionIds[0]]);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario.startsWith("delayed ")) {
      assert.equal((await post(0, [connectionIds[0]])).status, 201);
      assert.equal(schedule.mock.callCount(), 1);
      if (scenario === "delayed cancelled card") {
        await db.timePoll.update({ where: { token }, data: { phase: "CANCELLED", canceledAt: new Date() } });
      } else if (scenario === "delayed withdrawn card") {
        await db.message.updateMany({ where: { connectionId: connectionIds[0] }, data: { deletedAt: new Date() } });
      } else if (scenario === "delayed expired card") {
        await db.timePoll.update({ where: { token }, data: { dates: ["2020-01-01"] } });
      } else if (scenario === "delayed changed card") {
        await sendPollInvitations(token, actor, {
          version: 0, attendeeIds: [], start: start.toISOString(), linkJoinOpen: true, linkParticipantCount: 3,
        }, "http://localhost");
      } else if (scenario === "delayed removed friendship") {
        await db.friendLink.delete({ where: { connectionId: connectionIds[0] } });
      } else if (scenario === "delayed answered card") {
        await db.timePollInvitation.updateMany({ where: { pollId: poll.id }, data: { status: "DECLINED" } });
      }
      const callback = schedule.mock.calls[0].arguments[0];
      assert.equal(typeof callback, "function");
      deliveryLookups = 0;
      await (callback as () => Promise<void>)();
      // Stale notifications must stop before even looking up the recipient's name.
      assert.equal(deliveryLookups, scenario === "delayed current card" ? 1 : 0);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario === "friendship withdrawn after initial lookup") {
      const initial = await snapshot();
      assert.equal((await post()).status, 404);
      assert.equal(withdrawAfterRead, false);
      assert.deepEqual(await snapshot(), initial);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario === "split contact batches conflict after publication" || scenario === "concurrent contact batches conflict while inviting") {
      const { getTimePoll, publishPollPlan, respondPollInvitation } = await import("../../lib/api/v1/time-poll-service");
      const origin = "http://localhost";
      // Both contacts can chat with the organizer. Only the two contacts are incompatible.
      await db.block.create({ data: { blockerId: people[1], blockedId: last } });
      await sendPollInvitations(token, actor, {
        version: 0, attendeeIds: [], start: start.toISOString(), linkJoinOpen: true, linkParticipantCount: 3,
      }, origin);
      let winner = 0;
      if (scenario === "concurrent contact batches conflict while inviting") {
        const responses = await Promise.all(connectionIds.map(id => post(1, [id], randomUUID())));
        assert.deepEqual(responses.map(r => r.status).sort(), [201, 404]);
        winner = responses.findIndex(r => r.status === 201);
      } else {
        assert.equal((await post(1, [connectionIds[0]])).status, 201);
      }
      const member = people[winner + 1];
      const invited = await snapshot();
      assert.deepEqual(invited.plan.invitations.map(row => row.userId).sort(), [actor, member].sort());
      assert.deepEqual(invited.messages.map(row => row.connectionId), [connectionIds[winner]]);
      assert.equal(invited.receipts.length, 1);
      assert.equal(invited.notifications, 1);
      const reply = async (status: "ACCEPTED" | "DECLINED") => {
        const { myReplyRevision } = await getTimePoll(token, member, origin);
        await respondPollInvitation(token, member, { version: 1, status, expectedReplyRevision: myReplyRevision }, origin);
      };
      await reply("ACCEPTED");
      await publishPollPlan(token, actor, 1, origin);
      const calendars = () => db.calendarEntry.findMany({
        where: { timePollId: poll.id }, orderBy: { id: "asc" }, include: { companions: true },
      });
      const published = await snapshot();
      const entries = await calendars();
      assert.deepEqual(entries.map(row => row.userId).sort(), [actor, member].sort());
      // A spare place still exists. Adding the second contact would also prevent
      // the original member from withdrawing from the published plan.
      const failed = await post(1, [connectionIds[1 - winner]], randomUUID());
      assert.equal(failed.status, 404);
      assert.equal((await failed.json()).data, undefined);
      assert.deepEqual(await snapshot(), published);
      assert.deepEqual(await calendars(), entries);
      await reply("DECLINED");
      assert.deepEqual((await calendars()).map(row => [row.userId, row.companions]), [[actor, []]]);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario === "two devices race for one place") {
      await db.timePoll.update({ where: { id: poll.id }, data: { expectedCount: 2 } });
      const responses = await Promise.all(connectionIds.map(id => post(0, [id], randomUUID())));
      assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
      const winner = responses.findIndex(r => r.status === 201);
      const saved = await snapshot();
      assert.deepEqual(saved.plan.invitations.map(row => row.userId), [people[winner + 1]]);
      assert.deepEqual(saved.messages.map(row => row.connectionId), [connectionIds[winner]]);
      assert.equal(saved.receipts.length, 1);
      assert.equal(saved.notifications, 1);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario === "full batch") {
      const initial = await snapshot();
      assert.equal((await post()).status, 422);
      assert.deepEqual(await snapshot(), initial);
      const group = connectionIds.slice(0, 19);
      const original = await post(0, group);
      assert.equal(original.status, 201);
      const body = (await original.json()).data;
      assert.deepEqual(body.deliveries.map((d: { connectionId: string }) => d.connectionId), group);
      const full = await snapshot();
      assert.equal(full.plan.invitations.length, 19);
      assert.equal(full.messages.length, 19);
      assert.equal(full.notifications, 19);
      assert.equal((await post(0, [connectionIds[19]], randomUUID())).status, 409);
      assert.deepEqual((await (await post(0, group)).json()).data, body);
      assert.deepEqual(await snapshot(), full);
      assert.equal(network.mock.callCount(), 0);
      return;
    }
    if (scenario === "last peer awaiting reply") {
      await db.message.createMany({ data: ["Hi", "One more"].map(body => ({ body, senderId: actor, connectionId: lastId })) });
      const before = await snapshot();
      const failed = await post();
      assert.equal(failed.status, 409);
      assert.match((await failed.json()).error.message, /wait for a reply/i);
      assert.deepEqual(await snapshot(), before);
      await db.message.create({ data: { connectionId: lastId, senderId: last, body: "Ready" } });
    } else if (failReceipt) {
      const before = await snapshot();
      const failed = await post();
      assert.equal(failed.status, 500);
      assert.equal(receiptAttempts, 1);
      assert.deepEqual(await snapshot(), before, "the failed receipt must roll back both deliveries and notifications");
      failReceipt = false;
    }

    const responses = scenario === "concurrent identical commands"
      ? await Promise.all([post(), post(), post()]) : [await post()];
    const initial = responses.find(response => response.headers.get("Idempotency-Replayed") === null)!;
    assert.equal(initial.status, 201);
    assert.equal(initial.headers.get("Idempotency-Replayed"), null);
    const original = (await initial.json()).data;
    for (const response of responses.filter(r => r !== initial)) {
      assert.equal(response.status, 201);
      assert.equal(response.headers.get("Idempotency-Replayed"), "true");
      assert.deepEqual((await response.json()).data, original);
    }
    assert.equal(original.poll.invitationVersion, 0);
    assert.equal(original.poll.invitees.length, 2);
    const sent = await snapshot();
    assert.equal(sent.notifications, 2);
    assert.equal(sent.receipts.length, 1);
    assert.deepEqual(original.deliveries, sent.messages.filter(m => m.body?.includes(token))
      .sort((a, b) => a.connectionId.localeCompare(b.connectionId)).map(m => ({ connectionId: m.connectionId, messageId: m.id })));
    assert.equal(original.deliveries.length, 2);
    const receipt = sent.receipts[0];
    if (scenario === "minimal receipt") {
      assert.deepEqual(receipt.responseBody, { pollId: poll.id, deliveries: original.deliveries });
    }
    if (scenario.startsWith("legacy")) {
      // Existing clients already have completed receipts containing the old view.
      await db.apiIdempotencyRecord.update({ where: { id: receipt.id }, data: { responseBody: original } });
    }
    const changed = await post(1);
    assert.equal(changed.status, 409);
    assert.equal((await changed.json()).error.code, "IDEMPOTENCY_CONFLICT");

    let expected = original.poll;
    if (scenario.endsWith("version")) {
      expected = await sendPollInvitations(token, actor, {
        version: 0, attendeeIds: sent.plan.invitations.map(i => i.id), start: start.toISOString(),
      }, "http://localhost");
      assert.equal(expected.invitationVersion, 1);
    } else if (scenario === "ended") {
      await db.connection.update({ where: { id: lastId }, data: { status: "ENDED", endedAt: new Date() } });
    } else if (scenario === "unfriended") {
      await db.friendLink.delete({ where: { connectionId: lastId } });
    } else if (scenario.endsWith("blocked")) {
      await db.block.create({ data: { blockerId: last, blockedId: actor } });
    }
    const beforeReplay = await snapshot();
    const retry = await post();
    if (scenario === "ended" || scenario === "unfriended" || scenario.endsWith("blocked")) {
      assert.equal(retry.status, 404);
      const hidden = await retry.json();
      assert.equal(hidden.error.code, "NOT_FOUND");
      assert.equal(hidden.data, undefined);
      assert.ok(!JSON.stringify(hidden).includes(token));
    } else {
      assert.equal(retry.status, 201);
      assert.equal(retry.headers.get("Idempotency-Replayed"), "true");
      assert.deepEqual((await retry.json()).data, { poll: expected, deliveries: original.deliveries });
    }
    assert.deepEqual(await snapshot(), beforeReplay);
    assert.equal(network.mock.callCount(), 0);
  });
}
