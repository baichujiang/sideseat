import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && /^\/[^/]+_test$/.test(url.pathname) &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

for (const action of ["SEND", "REPLY", "IGNORE", "BOOKMARK", "UNBOOKMARK"] as const) {
  test("UC12.1/12.2 opportunity " + action + " rolls back a failed receipt and replays once", {
    skip: !isolated && "requires disposable local PostgreSQL",
  }, async t => {
    const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
    const resolve = resolver._resolveFilename;
    const slot = globalThis as { prisma?: unknown };
    const previous = slot.prisma, env = { ...process.env };
    const db = new PrismaClient();
    const people = [randomUUID(), randomUUID()].sort();
    const [sender, recipient] = people;
    const pair = { userAId: sender, userBId: recipient };
    t.after(async () => {
      resolver._resolveFilename = resolve;
      slot.prisma = previous;
      process.env = env;
      try {
        const threads = await db.connection.findMany({ where: pair, select: { id: true } });
        await db.user.deleteMany({ where: { id: { in: people } } });
        await db.chatRealtimeEvent.deleteMany({ where: { conversationId: { in: threads.map(row => row.id) } } });
      } finally { await db.$disconnect(); }
    });
    resolver._resolveFilename = function (id, ...args) {
      return id === "server-only" ? fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url))
        : resolve.call(this, id, ...args);
    };
    Object.assign(process.env, {
      ACCESS_TOKEN_SECRET: randomUUID(), V2_GLOBAL_KILL_SWITCH: "0",
      V2_WEEKLY_INTENT_ENABLED: "1", V2_MUTUAL_OPPORTUNITY_ENABLED: "1",
      V2_DISCOVERY_MATCHING_ENABLED: "0", V2_AUTOMATIC_MATCHING_ENABLED: "0",
    });
    for (const key of Object.keys(process.env)) {
      if (/^(APNS|VAPID|RESEND)_/.test(key)) delete process.env[key];
    }
    const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected external request"); });
    t.mock.method(console, "error", () => {});
    const cookies = new Map<string, string>();
    const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
    t.mock.method(next, "headers", async () => new Headers());
    t.mock.method(next, "cookies", async () => ({
      get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
      set: (name: string, value: string) => cookies.set(name, value),
      delete: (name: string) => cookies.delete(name),
    }));
    // Count push/rematch scheduling without running any delivery callback.
    const server = createRequire(import.meta.url)("next/server") as typeof import("next/server");
    const schedule = t.mock.method(server, "after", () => {});
    let failReceipt = true;
    let attempts = 0;
    slot.prisma = db.$extends({ query: {
      apiIdempotencyRecord: {
        // Do not sweep expired records belonging to other tests.
        async deleteMany() { return { count: 0 }; },
        async update({ args, query }) {
          attempts++;
          if (failReceipt) throw new Error("Injected opportunity receipt failure");
          return query(args);
        },
      },
    } });
    const { createSession } = await import("../../lib/auth/session");
    const { interactWithOpportunity } = await import("../../lib/v2/mutual-opportunities");
    const { POST } = await import("../../app/api/v1/me/mutual-opportunities/[opportunityId]/interaction/route");
    await db.user.createMany({ data: people.map(id => ({
      id, username: "qa_" + id.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
    })) });
    const startsAt = new Date(Date.now() + 86_400_000), endsAt = new Date(startsAt.getTime() + 3_600_000);
    const intents = await Promise.all(people.map(userId => db.weeklyIntent.create({ data: {
      userId, topic: "COFFEE", activityText: "Coffee", note: "PRIVATE_NOTE",
      timeWindows: [{ startAt: startsAt.toISOString(), endAt: endsAt.toISOString() }],
    } })));
    const { id: opportunityId } = await db.mutualOpportunity.create({ data: {
      ...pair, intentAId: intents[0]!.id, intentBId: intents[1]!.id,
      topic: "COFFEE", activityText: "Coffee", startsAt, endsAt, expiresAt: startsAt, contextSnapshot: {},
    } });
    const incoming = action === "REPLY" || action === "IGNORE";
    const original = "Coffee after class?", reply = "Yes, at three.";
    if (incoming) await interactWithOpportunity({ userId: sender, opportunityId, action: "SEND", body: original });
    if (action === "UNBOOKMARK") await interactWithOpportunity({ userId: sender, opportunityId, action: "BOOKMARK" });
    await createSession(incoming ? recipient : sender);
    const key = randomUUID();
    const payload = action === "SEND" || action === "REPLY" ? { action, body: incoming ? reply : original } : { action };
    const submit = (body: object = payload) => POST(new Request(
      "http://localhost/api/v1/me/mutual-opportunities/" + opportunityId + "/interaction", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify(body),
      }), { params: Promise.resolve({ opportunityId }) });
    const snapshot = async () => ({
      opportunity: await db.mutualOpportunity.findUniqueOrThrow({
        where: { id: opportunityId }, include: { bookmarks: true, messageRequest: true, decisions: true },
      }),
      connections: await db.connection.findMany({ where: pair }),
      messages: await db.message.findMany({ where: { senderId: { in: people } }, orderBy: { createdAt: "asc" } }),
      events: await db.chatRealtimeEvent.findMany({ where: { senderId: { in: people } }, orderBy: { sequence: "asc" } }),
      outbox: await db.notificationOutbox.findMany({ where: { recipientId: { in: people } } }),
      receipts: await db.apiIdempotencyRecord.findMany({ where: { owner: { userId: { in: people } } } }),
      scheduled: schedule.mock.callCount(),
    });
    const initial = await snapshot();
    assert.equal(initial.scheduled, 0);
    const failed = await submit();
    assert.equal(failed.status, 500);
    assert.equal((await failed.json()).error.retryable, true);
    assert.equal(attempts, 1);
    assert.deepEqual(await snapshot(), initial);

    failReceipt = false;
    const batch = await Promise.all([submit(), submit(), submit()]);
    const writers = batch.filter(response => !response.headers.get("Idempotency-Replayed"));
    assert.equal(writers.length, 1);
    const saved = writers[0]!;
    assert.equal(saved.status, 200);
    const { data } = await saved.json();
    assert.equal(data.id, opportunityId);
    assert.ok(!JSON.stringify(data).includes("PRIVATE_NOTE"));
    const committed = await snapshot();
    assert.equal(committed.receipts.length, 1);
    assert.equal(committed.receipts[0]?.responseStatus, 200);
    assert.equal(committed.scheduled, action === "BOOKMARK" || action === "UNBOOKMARK" ? 0 : 1);
    assert.equal(committed.outbox.length, 0);
    assert.equal(data.isBookmarked, action === "BOOKMARK");
    assert.deepEqual(committed.opportunity.bookmarks.map(row => row.userId), action === "BOOKMARK" ? [sender] : []);
    if (incoming || action === "SEND") {
      const expected = action === "IGNORE" ? "IGNORED" : action === "REPLY" ? "REPLIED" : "PENDING";
      assert.equal(committed.opportunity.messageRequest?.status, expected);
      assert.equal(committed.opportunity.messageRequest?.body, original);
      assert.equal(data.messageRequest.direction, incoming ? "INCOMING" : "OUTGOING");
      assert.equal(data.messageRequest.status, expected);
    } else {
      assert.equal(committed.opportunity.messageRequest, null);
    }
    if (action === "REPLY") {
      assert.equal(data.state, "READY_TO_COORDINATE");
      assert.equal(committed.opportunity.status, "MUTUAL");
      assert.equal(committed.connections.length, 1);
      const thread = committed.connections[0]!;
      assert.equal(data.coordination.connectionId, thread.id);
      assert.ok(thread.replyLimitUnlockedAt);
      assert.deepEqual(committed.messages.map(row => [row.connectionId, row.type, row.senderId, row.body]), [
        [thread.id, "MUTUAL_OPPORTUNITY_CARD", sender, ""],
        [thread.id, "TEXT", sender, original],
        [thread.id, "TEXT", recipient, reply],
      ]);
      assert.equal(committed.messages[0]?.mutualOpportunityId, opportunityId);
    } else {
      assert.equal(committed.opportunity.status, action === "IGNORE" ? "UNAVAILABLE" : "PENDING");
      assert.equal(committed.connections.length, 0);
      assert.equal(committed.messages.length, 0);
      assert.equal(committed.events.length, 0);
    }

    for (const duplicate of [...batch.filter(response => response !== saved), await submit()]) {
      assert.equal(duplicate.status, 200);
      assert.equal(duplicate.headers.get("Idempotency-Replayed"), "true");
      assert.deepEqual((await duplicate.json()).data, data);
    }
    const conflict = await submit(action === "SEND" || action === "REPLY"
      ? { action, body: "A different message" }
      : { action: action === "BOOKMARK" ? "UNBOOKMARK" : "BOOKMARK" });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");
    assert.equal(attempts, 2);
    assert.deepEqual(await snapshot(), committed);
    if (action === "SEND" || action === "REPLY") {
      // The other person can revoke access after a successful write, even if its response was lost.
      await db.block.create({ data: {
        blockerId: incoming ? sender : recipient, blockedId: incoming ? recipient : sender,
      } });
      const blocked = await snapshot();
      const hidden = await submit();
      assert.equal(hidden.status, 404);
      const result = await hidden.json();
      assert.equal(result.error.code, "NOT_FOUND");
      assert.equal(result.data, undefined);
      assert.equal(attempts, 2);
      assert.deepEqual(await snapshot(), blocked);
    }
    assert.equal(network.mock.callCount(), 0);
  });
}
