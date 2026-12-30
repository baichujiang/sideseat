import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_test") &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

const cases = {
  outcome: "changing an outcome rolls back the encounter, consent and repeat if its receipt fails",
  permission: "withdrawing Meet Again rolls back the permission and repeat if its receipt fails",
  current: "old private receipts return today's answers and timestamps without restoring consent",
  ended: "ended contact revokes visibility even for successful private receipts",
};
for (const [scenario, title] of Object.entries(cases)) {
  test("Private plan feedback: " + title, {
    skip: !isolated && "requires disposable local PostgreSQL",
  }, async t => {
    const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
    const resolve = resolver._resolveFilename;
    const slot = globalThis as { prisma?: unknown };
    const previous = slot.prisma, env = { ...process.env };
    const db = new PrismaClient();
    const people = [randomUUID(), randomUUID()].sort();
    const [proposer, receiver] = people;
    const thread = "c" + randomUUID().replaceAll("-", "").slice(0, 24);
    t.after(async () => {
      resolver._resolveFilename = resolve;
      slot.prisma = previous;
      process.env = env;
      try {
        await db.user.deleteMany({ where: { id: { in: people } } });
        // The realtime log outlives a deleted conversation.
        await db.chatRealtimeEvent.deleteMany({ where: { conversationId: thread } });
      } finally { await db.$disconnect(); }
    });
    resolver._resolveFilename = function (id, ...args) {
      return id === "server-only" ? fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url))
        : resolve.call(this, id, ...args);
    };
    Object.assign(process.env, {
      ACCESS_TOKEN_SECRET: randomUUID(), V2_GLOBAL_KILL_SWITCH: "0", V2_MEET_AGAIN_ENABLED: "1",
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

    // Keep the real NextResponse implementation. Capture after() scheduling
    // without executing any callback, including on the pre-fix failure path.
    const server = createRequire(import.meta.url)("next/server") as typeof import("next/server");
    const schedule = t.mock.method(server, "after", () => {});
    let failReceipt = false;
    let attempts = 0;
    slot.prisma = db.$extends({ query: {
      apiIdempotencyRecord: {
        async deleteMany() { return { count: 0 }; },
        async update({ args, query }) {
          attempts++;
          if (failReceipt) throw new Error("Injected private plan response receipt failure");
          return query(args);
        },
      },
    } });
    const { createSession } = await import("../../lib/auth/session");
    const { POST: outcome } = await import("../../app/api/v1/plans/[planId]/outcome/route");
    const { POST: permission } = await import("../../app/api/v1/plans/[planId]/meet-again/route");
    const { GET: detail } = await import("../../app/api/v1/plans/[planId]/route");
    const { POST: end } = await import("../../app/api/v1/connections/[connectionId]/end/route");
    await db.user.createMany({ data: people.map(id => ({
      id, username: "qa_" + id.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
    })) });
    await db.connection.create({ data: { id: thread, userAId: proposer, userBId: receiver } });
    // Cover both ordinary direct plans and the confirmed revision of a stable commitment.
    const plan = await db.$transaction(async tx => {
      const commitment = scenario === "outcome" || scenario === "current" ? await tx.planCommitment.create({ data: {
        connectionId: thread, participantAId: proposer, participantBId: receiver, status: "NEGOTIATING",
      } }) : null;
      const row = await tx.planRequest.create({ data: {
        connectionId: thread, proposerUserId: proposer, receiverUserId: receiver, status: "ACCEPTED",
        planType: "CUSTOM", title: "Coffee", startTime: new Date(Date.now() - 3 * 3_600_000),
        endTime: new Date(Date.now() - 2 * 3_600_000),
        ...(commitment && { commitmentId: commitment.id, revisionKind: "INITIAL" }),
      } });
      if (commitment) await tx.planCommitment.update({ where: { id: commitment.id }, data: {
        status: "CONFIRMED", currentAcceptedRevisionId: row.id, confirmedAt: row.startTime,
      } });
      return row;
    });
    const planId = plan.id;
    const context = { params: Promise.resolve({ planId }) };
    const base = "http://localhost/api/v1/plans/" + planId;
    const submit = (kind: "outcome" | "permission", value: string, key: string = randomUUID()) => {
      const path = kind === "outcome" ? "/outcome" : "/meet-again";
      return (kind === "outcome" ? outcome : permission)(new Request(base + path, {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body: JSON.stringify({ value }),
      }), context);
    };
    const snapshot = async () => {
      const where = { planId }, orderBy = { id: "asc" as const };
      return {
        outcomes: await db.planOutcomeResponse.findMany({ where, orderBy }),
        permissions: await db.meetAgainPermission.findMany({ where, orderBy }),
        encounter: await db.sharedEncounter.findUnique({ where }),
        repeats: await db.mutualOpportunity.findMany({ where: { repeatOfPlanId: planId }, orderBy }),
        events: await db.productFunnelEvent.findMany({ where: { connectionId: thread }, orderBy }),
        receipts: await db.apiIdempotencyRecord.findMany({ where: { owner: { userId: { in: people } } }, orderBy }),
      };
    };
    const outcomeKey = randomUUID(), permissionKey = randomUUID();
    await createSession(proposer);
    assert.equal((await submit("outcome", "OCCURRED", outcomeKey)).status, 200);
    assert.equal((await submit("permission", "YES", permissionKey)).status, 200);
    await createSession(receiver);
    const read = await detail(new Request(base), context);
    assert.equal(read.status, 200);
    const peer = (await read.json()).data.plan;
    assert.equal(peer.viewerOutcome, null);
    assert.equal(peer.viewerMeetAgain, null);
    assert.equal(peer.meetAgainAvailable, false);
    assert.equal("outcomeResponses" in peer, false);
    assert.equal("meetAgainPermissions" in peer, false);

    if (scenario === "ended") {
      const ended = await end(new Request("http://localhost/api/v1/connections/" + thread + "/end", {
        method: "POST", headers: { "Idempotency-Key": randomUUID() },
      }), { params: Promise.resolve({ connectionId: thread }) });
      assert.equal(ended.status, 200);
      await createSession(proposer);
      const disconnected = await snapshot();
      for (const hidden of [await submit("outcome", "OCCURRED", outcomeKey), await submit("permission", "YES", permissionKey)]) {
        assert.equal(hidden.status, 404);
        const error = await hidden.json();
        assert.equal(error.error.code, "NOT_FOUND");
        assert.equal(error.data, undefined);
      }
      assert.deepEqual(await snapshot(), disconnected);
      // Leaving a conversation does not remove a person's ability to withdraw
      // consent or correct an outcome. A lost acknowledgement must be retryable.
      const retries = [];
      for (const [kind, field, value] of [
        ["permission", "meetAgain", "WITHDRAWN"], ["outcome", "outcome", "DID_NOT_OCCUR"],
      ] as const) {
        const key = randomUUID();
        const resend = () => submit(kind, value, key);
        const first = await resend();
        assert.equal(first.status, 200);
        const saved = (await first.json()).data;
        assert.deepEqual(saved, { [field]: { planId, value, updatedAt: saved[field].updatedAt } });
        const beforeRetry = await snapshot();
        const retry = await resend();
        assert.equal(retry.status, 200);
        assert.equal(retry.headers.get("Idempotency-Replayed"), "true");
        assert.deepEqual((await retry.json()).data, saved);
        assert.deepEqual(await snapshot(), beforeRetry);
        retries.push(resend);
      }
      assert.equal((await submit("outcome", "OCCURRED", outcomeKey)).status, 404);
      assert.equal((await submit("permission", "YES", permissionKey)).status, 404);
      await db.block.create({ data: { blockerId: receiver, blockedId: proposer } });
      for (const resend of retries) assert.equal((await resend()).status, 404);
    } else {
      assert.equal((await submit("outcome", "OCCURRED")).status, 200);
      assert.equal((await submit("permission", "YES")).status, 200);
      await createSession(proposer);
      const startsAt = new Date(Date.now() + 86_400_000), endsAt = new Date(startsAt.getTime() + 3_600_000);
      const intents = await Promise.all(people.map(userId => db.weeklyIntent.create({ data: {
        userId, topic: "COFFEE", activityText: "Coffee",
        timeWindows: [{ startAt: startsAt.toISOString(), endAt: endsAt.toISOString() }],
      } })));
      await db.mutualOpportunity.create({ data: {
        userAId: proposer, userBId: receiver, intentAId: intents[0]!.id, intentBId: intents[1]!.id,
        repeatOfPlanId: planId, topic: "COFFEE", startsAt, endsAt, expiresAt: startsAt, contextSnapshot: {},
      } });
      const initial = await snapshot();
      assert.ok(initial.encounter);
      assert.equal(initial.repeats[0]?.status, "PENDING");
      const writes = attempts;
      if (scenario === "outcome" || scenario === "permission") {
        const key = randomUUID();
        const value = scenario === "outcome" ? "DID_NOT_OCCUR" : "WITHDRAWN";
        failReceipt = true;
        assert.equal((await submit(scenario, value, key)).status, 500);
        assert.equal(attempts, writes + 1);
        assert.deepEqual(await snapshot(), initial);
        failReceipt = false;
        const batch = await Promise.all(Array.from({ length: 3 }, () => submit(scenario, value, key)));
        const original = batch.filter(response => !response.headers.get("Idempotency-Replayed"));
        assert.equal(original.length, 1);
        const saved = original[0]!;
        assert.equal(saved.status, 200);
        assert.equal(saved.headers.get("Idempotency-Replayed"), null);
        const result = await saved.json();
        for (const duplicate of batch.filter(response => response !== saved)) {
          assert.equal(duplicate.status, 200);
          assert.equal(duplicate.headers.get("Idempotency-Replayed"), "true");
          assert.deepEqual((await duplicate.json()).data, result.data);
        }
        const committed = await snapshot();
        assert.equal(committed.receipts.length, initial.receipts.length + 1);
        assert.equal(committed.permissions.find(r => r.userId === proposer)?.value, "WITHDRAWN");
        assert.equal(committed.permissions.find(r => r.userId === receiver)?.value, "YES");
        assert.equal(committed.outcomes.find(r => r.userId === proposer)?.value, scenario === "outcome" ? value : "OCCURRED");
        assert.equal(Boolean(committed.encounter), scenario === "permission");
        assert.equal(committed.repeats[0]?.status, "UNAVAILABLE");
        const replay = await submit(scenario, value, key);
        assert.equal(replay.status, 200);
        assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
        assert.deepEqual((await replay.json()).data, result.data);
        const conflict = await submit(scenario, scenario === "outcome" ? "OCCURRED" : "YES", key);
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");
        assert.equal(attempts, writes + 2);
        assert.deepEqual(await snapshot(), committed);
      } else {
        assert.equal((await submit("permission", "WITHDRAWN")).status, 200);
        assert.equal((await submit("outcome", "PREFER_NOT_TO_SAY")).status, 200);
        const current = await snapshot();
        const ownOutcome = current.outcomes.find(r => r.userId === proposer)!;
        const ownPermission = current.permissions.find(r => r.userId === proposer)!;
        assert.equal(ownOutcome.value, "PREFER_NOT_TO_SAY");
        assert.equal(ownPermission.value, "WITHDRAWN");
        assert.equal(current.encounter, null);
        assert.equal(current.repeats[0]?.status, "UNAVAILABLE");
        const yes = await submit("permission", "YES", permissionKey);
        const occurred = await submit("outcome", "OCCURRED", outcomeKey);
        for (const response of [yes, occurred]) {
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("Idempotency-Replayed"), "true");
        }
        assert.deepEqual((await yes.json()).data, {
          meetAgain: { planId, value: ownPermission.value, updatedAt: ownPermission.updatedAt.toISOString() },
        });
        assert.deepEqual((await occurred.json()).data, {
          outcome: { planId, value: ownOutcome.value, updatedAt: ownOutcome.updatedAt.toISOString() },
        });
        assert.equal(attempts, writes + 2);
        assert.deepEqual(await snapshot(), current);
        // An immutable accepted revision can outlive its canceled commitment.
        // Keeping its historical status must not keep private replies visible.
        assert.ok(plan.commitmentId);
        await db.planCommitment.update({
          where: { id: plan.commitmentId },
          data: { status: "CANCELED", canceledAt: new Date(), canceledByUserId: receiver, cancellationReason: "USER_CANCELED" },
        });
        const canceled = await snapshot();
        assert.equal((await submit("outcome", "OCCURRED", outcomeKey)).status, 404);
        assert.equal((await submit("permission", "YES", permissionKey)).status, 404);
        assert.deepEqual(await snapshot(), canceled);
      }
    }
    assert.equal(schedule.mock.callCount(), 0);
    assert.equal(network.mock.callCount(), 0);
  });
}
