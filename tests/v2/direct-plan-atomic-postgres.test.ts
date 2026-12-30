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

for (const scenario of ["create", "accept", "decline", "counter", "withdraw", "cancel", "reopen"] as const) {
  const action = scenario === "reopen" ? "create" : scenario;
  const title = scenario === "reopen"
    ? "UC12.5 direct plan creation replay follows acceptance and loses visibility when contact ends"
    : `UC12.5 direct plan ${action} rolls back a failed receipt and replays without another notification`;
  test(title, {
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
    process.env.ACCESS_TOKEN_SECRET = randomUUID();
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
          if (failReceipt) throw new Error("Injected direct plan receipt failure");
          return query(args);
        },
      },
    } });
    const { createSession } = await import("../../lib/auth/session");
    const { POST: create } = await import("../../app/api/v1/connections/[connectionId]/plans/route");
    const { POST: accept } = await import("../../app/api/v1/plans/[planId]/accept/route");
    const { POST: decline } = await import("../../app/api/v1/plans/[planId]/decline/route");
    const { POST: counter } = await import("../../app/api/v1/plans/[planId]/counter/route");
    const { POST: cancel } = await import("../../app/api/v1/plans/[planId]/cancel/route");
    const { isDirectChatNotificationDeliverable } = await import("../../lib/push/notify-user");
    await db.user.createMany({ data: people.map(id => ({
      id, username: "qa_" + id.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
    })) });
    await db.connection.create({ data: { id: thread, userAId: proposer, userBId: receiver } });
    const start = Date.now() + 3 * 86_400_000;
    const proposal = (offset: number) => ({
      planType: "STUDY", title: "Study together", location: "Library",
      startTime: new Date(start + offset).toISOString(),
      endTime: new Date(start + offset + 3_600_000).toISOString(),
    });
    const post = (path: string, key: string, body: object) => new Request("http://localhost/api/v1/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify(body),
    });
    const invite = (key: string, body: object) => create(post("connections/" + thread + "/plans", key, body),
      { params: Promise.resolve({ connectionId: thread }) });
    await createSession(proposer);
    let planId = "";
    const context = () => ({ params: Promise.resolve({ planId }) });
    if (action !== "create") {
      const initial = await invite(randomUUID(), proposal(0));
      assert.equal(initial.status, 201);
      planId = (await initial.json()).data.plan.id;
      if (action !== "withdraw") await createSession(receiver);
      if (action === "cancel") {
        const confirmed = await accept(post("plans/" + planId + "/accept", randomUUID(), {}), context());
        assert.equal(confirmed.status, 200);
        await createSession(proposer);
      }
    }
    const actor = action === "accept" || action === "decline" || action === "counter" ? receiver : proposer;
    const closing = action === "withdraw" || action === "cancel";
    const payload = closing ? {
      expectedStatus: action === "cancel" ? "ACCEPTED" : "PENDING", reasonCode: "SCHEDULE_CHANGED", note: "Class moved",
    } : action === "create" || action === "counter" ? proposal(action === "counter" ? 7_200_000 : 0) : {};
    const key = randomUUID();
    const submit = (body: object = payload, requestKey: string = key) => {
      if (action === "create") return invite(requestKey, body);
      const route = action === "withdraw" ? "cancel" : action;
      return { accept, decline, counter, cancel }[route](post("plans/" + planId + "/" + route, requestKey, body), context());
    };
    const snapshot = async () => {
      const where = { connectionId: thread }, orderBy = { id: "asc" as const };
      return {
        connection: await db.connection.findUniqueOrThrow({ where: { id: thread } }),
        plans: await db.planRequest.findMany({ where, orderBy }),
        commitments: await db.planCommitment.findMany({ where, orderBy }),
        messages: await db.message.findMany({ where, orderBy }),
        realtime: await db.chatRealtimeEvent.findMany({ where: { conversationId: thread }, orderBy: { sequence: "asc" } }),
        notices: await db.planCancellationNotice.findMany({ where: { plan: where }, orderBy }),
        events: await db.productFunnelEvent.findMany({ where, orderBy }),
        calendars: await db.calendarEntry.findMany({ where: { userId: { in: people } }, orderBy,
          include: { companions: { orderBy } } }),
        receipts: await db.apiIdempotencyRecord.findMany({ where: { owner: { userId: { in: people } } }, orderBy }),
      };
    };
    if (scenario === "reopen") {
      const { POST: end } = await import("../../app/api/v1/connections/[connectionId]/end/route");
      const invitation = await submit();
      assert.equal(invitation.status, 201);
      const original = (await invitation.json()).data;
      assert.equal(original.plan.status, "PENDING");
      assert.ok(original.messageId);
      planId = original.plan.id;
      await createSession(receiver);
      const agreed = await accept(post("plans/" + planId + "/accept", randomUUID(), {}), context());
      assert.equal(agreed.status, 200);
      assert.equal((await agreed.json()).data.plan.status, "ACCEPTED");
      await createSession(proposer);
      const confirmed = await snapshot();
      assert.deepEqual(confirmed.calendars.map(c => c.userId).sort(), people);
      const beforeReplay = schedule.mock.callCount();
      const replay = await submit();
      assert.equal(replay.status, 201);
      assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
      const latest = (await replay.json()).data;
      assert.equal(latest.messageId, original.messageId);
      assert.equal(latest.plan.id, planId);
      assert.equal(latest.plan.status, "ACCEPTED");
      assert.deepEqual(await snapshot(), confirmed);
      assert.equal(schedule.mock.callCount(), beforeReplay);

      const ended = await end(post("connections/" + thread + "/end", randomUUID(), {}),
        { params: Promise.resolve({ connectionId: thread }) });
      assert.equal(ended.status, 200);
      const disconnected = await snapshot();
      assert.equal(disconnected.connection.status, "ENDED");
      const beforeBlockedReplay = schedule.mock.callCount();
      const hidden = await submit();
      assert.equal(hidden.status, 404);
      const error = await hidden.json();
      assert.equal(error.error.code, "NOT_FOUND");
      assert.equal(error.data, undefined);
      assert.deepEqual(await snapshot(), disconnected);
      assert.equal(schedule.mock.callCount(), beforeBlockedReplay);
      assert.equal(network.mock.callCount(), 0);
      return;
    }

    if (action !== "create" && action !== "cancel") {
      // The detail sheet was open before the start time. A stale tap cannot
      // change an expired invitation, even if a suggested new time is valid.
      const timing = (offset: number) => {
        const { startTime, endTime } = proposal(offset);
        return { startTime, endTime };
      };
      await db.planRequest.update({ where: { id: planId }, data: timing(-3 * 86_400_000 - 300_000) });
      const expired = await snapshot();
      const callbacks = schedule.mock.callCount();
      assert.equal((await submit(payload, randomUUID())).status, 409);
      assert.deepEqual(await snapshot(), expired);
      assert.equal(schedule.mock.callCount(), callbacks);
      await db.planRequest.update({ where: { id: planId }, data: timing(0) });
    }
    const initial = await snapshot();
    const scheduled = schedule.mock.callCount();
    const writes = attempts;
    if (action === "create" || action === "counter") {
      // The form validated a future time, but the write arrived after the
      // start. Sending an invitation that cannot be accepted is misleading.
      const late = await submit(proposal(-3 * 86_400_000 - 60_000), randomUUID());
      assert.equal(late.status, 422);
      assert.deepEqual(await snapshot(), initial);
      assert.equal(schedule.mock.callCount(), scheduled);
    }
    if (action === "cancel") {
      assert.deepEqual(initial.calendars.map(c => c.userId).sort(), people);
      assert.ok(initial.calendars.every(c => c.projectionStatus === "ACTIVE"));
      // The old withdrawal screen must never remove a newly accepted plan.
      const stale = await submit({ ...payload, expectedStatus: "PENDING" }, randomUUID());
      assert.equal(stale.status, 409);
      assert.deepEqual(await snapshot(), initial);
    }
    failReceipt = true;
    const failed = await submit();
    assert.equal(failed.status, 500);
    assert.equal(attempts, writes + 1, "the route reached receipt completion");
    assert.deepEqual(await snapshot(), initial, "a failed receipt must roll back the whole plan transition");
    assert.equal(schedule.mock.callCount(), scheduled);

    failReceipt = false;
    const parallel = await Promise.all([submit(), submit(), submit()]);
    const fresh = parallel.filter(response => !response.headers.get("Idempotency-Replayed"));
    assert.equal(fresh.length, 1);
    const saved = fresh[0]!;
    const success = action === "create" || action === "counter" ? 201 : 200;
    assert.equal(saved.status, success);
    assert.equal(saved.headers.get("Idempotency-Replayed"), null);
    const data = (await saved.json()).data;
    for (const replay of parallel.filter(response => response !== saved)) {
      assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
      assert.equal(replay.status, success);
      assert.deepEqual((await replay.json()).data, data);
    }
    const committed = await snapshot();
    const changed = committed.plans.find(p => p.id === data.plan.id);
    assert.ok(changed);
    // Test the same check used just before delivery, without invoking an
    // external provider. The queued invitation may already be obsolete.
    const visible = (id: string, senderId: string, kind?: "plan_invite" | "plan_counter" | "plan_accepted" | "plan_declined") =>
      isDirectChatNotificationDeliverable({ planId: id, connectionId: thread, senderId, kind });
    assert.equal(await visible(planId || changed.id, proposer, "plan_invite"), action === "create");
    if (action === "accept" || action === "cancel") {
      assert.equal(await visible(changed.id, receiver, "plan_accepted"), action === "accept");
    }
    if (action === "decline") assert.equal(await visible(changed.id, receiver, "plan_declined"), true);
    if (action === "counter") assert.equal(await visible(changed.id, receiver, "plan_counter"), true);
    if (closing) assert.equal(await visible(changed.id, proposer), true);
    assert.equal(committed.plans.length, action === "counter" ? 2 : 1);
    const status = closing ? "CANCELED" : action === "accept" ? "ACCEPTED" : action === "decline" ? "DECLINED" : "PENDING";
    assert.equal(changed.status, status);
    assert.equal(data.plan.status, status);
    if (action === "counter") {
      assert.equal(committed.plans.find(p => p.id === planId)?.status, "COUNTER_PROPOSED");
      assert.equal(changed.counterOfId, planId);
      assert.equal(changed.proposerUserId, receiver);
      assert.equal(changed.receiverUserId, proposer);
      assert.equal(changed.startTime.toISOString(), proposal(7_200_000).startTime);
    } else if (action !== "create") assert.equal(changed.id, planId);
    const messages = committed.messages.filter(m => !initial.messages.some(old => old.id === m.id));
    assert.equal(committed.messages.length, initial.messages.length + 1);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]!.planRequestId, changed.id);
    assert.equal(messages[0]!.senderId, actor);
    assert.equal(messages[0]!.type, action === "accept" ? "PLAN_CONFIRMED_CARD" : action === "decline" ? "SYSTEM" : "PLAN_REQUEST_CARD");
    if (action === "create") assert.equal(data.messageId, messages[0]!.id);
    assert.equal(committed.notices.length, closing ? 1 : 0);
    if (closing) {
      const notice = committed.notices[0]!;
      assert.equal(notice.actorId, proposer);
      assert.equal(notice.recipientId, receiver);
      assert.equal(notice.planId, planId);
      assert.equal(notice.wasConfirmed, action === "cancel");
      assert.equal(notice.readAt, null);
      assert.equal(notice.note, "Class moved");
    }
    if (action === "accept" || action === "cancel") {
      assert.deepEqual(committed.calendars.map(row => row.userId).sort(), people);
      for (const entry of committed.calendars) {
        assert.equal(entry.planRequestId, changed.id);
        assert.equal(entry.projectionStatus, action === "cancel" ? "CANCELED" : "ACTIVE");
        assert.deepEqual(entry.companions.map(c => c.userId), [entry.userId === proposer ? receiver : proposer]);
      }
    } else assert.deepEqual(committed.calendars, []);
    const receipts = committed.receipts.filter(r => !initial.receipts.some(old => old.id === r.id));
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0]!.responseStatus, success);
    assert.deepEqual(receipts[0]!.responseBody, data);
    assert.equal(schedule.mock.callCount(), scheduled + 1);

    const replay = await submit();
    assert.equal(replay.status, success);
    assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
    assert.deepEqual((await replay.json()).data, data);
    if (action === "accept" || action === "decline") {
      // These routes always hash {}. Only a new command tests state conflict.
      assert.equal((await submit({}, randomUUID())).status, 409);
    } else {
      const alternate = closing ? { ...payload, note: "New reason" } : { ...payload, title: "New title" };
      const conflict = await submit(alternate);
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");
    }
    assert.equal(attempts, writes + 2);
    assert.equal(schedule.mock.callCount(), scheduled + 1);
    assert.equal(network.mock.callCount(), 0);
    assert.deepEqual(await snapshot(), committed);
    if (closing) {
      // A new key after a lost response must also reuse the existing notice.
      const repeated = await submit(payload, randomUUID());
      assert.equal(repeated.status, success);
      assert.deepEqual((await repeated.json()).data, data);
      const after = await snapshot();
      assert.equal(after.receipts.length, committed.receipts.length + 1);
      assert.deepEqual({ ...after, receipts: committed.receipts }, committed);
      assert.equal(schedule.mock.callCount(), scheduled + 1);
    }
    if (action === "create" || action === "counter") {
      await db.planRequest.update({ where: { id: changed.id }, data: { startTime: new Date(Date.now() - 300_000) } });
      const elapsed = await snapshot();
      assert.equal(await visible(changed.id, actor, action === "create" ? "plan_invite" : "plan_counter"), false);
      const lateReplay = await submit();
      assert.equal(lateReplay.status, success);
      assert.equal(lateReplay.headers.get("Idempotency-Replayed"), "true");
      assert.equal((await lateReplay.json()).data.plan.status, "EXPIRED");
      assert.deepEqual(await snapshot(), elapsed);
      assert.equal(schedule.mock.callCount(), scheduled + 1);
    }
  });
}
