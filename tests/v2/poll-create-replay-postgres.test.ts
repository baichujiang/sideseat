import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const options = { skip: !isolated && "requires disposable localhost PostgreSQL" };
const origin = "http://localhost";

async function setup(t: TestContext) {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
    return id === "server-only" ? fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, id, ...args);
  });
  const slot = globalThis as { prisma?: unknown };
  const previous = slot.prisma, env = { ...process.env };
  const actor = randomUUID(), key = randomUUID();
  const db = new PrismaClient();
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try { await db.user.deleteMany({ where: { id: actor } }); }
    finally { await db.$disconnect(); }
  });
  process.env.ACCESS_TOKEN_SECRET = randomUUID();
  process.env.NEXT_PUBLIC_APP_URL = origin;
  for (const name of Object.keys(process.env)) {
    if (/^(APNS|VAPID|RESEND)_/.test(name)) delete process.env[name];
  }
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("No external delivery"); });
  const headers = new Headers({ "content-type": "application/json", "idempotency-key": key });
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  const server = createRequire(import.meta.url)("next/server") as typeof import("next/server");
  t.mock.method(next, "headers", async () => headers);
  const scheduled = t.mock.method(server, "after", () => {});
  t.after(() => {
    assert.equal(network.mock.callCount(), 0);
    assert.equal(scheduled.mock.callCount(), 0);
  });

  const receipt = { fail: false, writes: 0, cleanups: 0, beforeCommit: undefined as (() => Promise<void>) | undefined };
  slot.prisma = db.$extends({ query: {
    apiIdempotencyRecord: {
      // Exercise expiry cleanup only for this test's receipts.
      async deleteMany({ args, query }) {
        receipt.cleanups++;
        return query({ ...args, where: { ...args.where, owner: { is: { userId: actor } } } });
      },
      async update({ args, query }) {
        receipt.writes++;
        if (receipt.fail) throw new Error("Injected poll creation receipt failure");
        await receipt.beforeCommit?.();
        return query(args);
      },
    },
  } });
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { idempotencyRecordId } = await import("../../lib/api/v1/idempotency");
  const { POST } = await import("../../app/api/v1/time-polls/route");
  const { GET } = await import("../../app/api/v1/time-polls/[token]/route");
  const familyId = randomUUID(), expiresAt = new Date(Date.now() + 600_000);
  await db.user.create({ data: {
    id: actor, username: "qa_" + actor.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
    sessions: { create: { tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt } },
  } });
  headers.set("authorization", "Bearer " + (await signAccessToken(actor, { kind: "IOS", familyId })).token);
  const receiptId = idempotencyRecordId("native-time-poll", actor, key);
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const input = {
    title: "Study session", location: "East Hall", timeZone: "UTC", dates: [day],
    startMinute: 540, endMinute: 720, durationMinutes: 60, expectedCount: 3,
  };
  const post = (body: object = input, replayOnly?: string) => {
    const requestHeaders = new Headers(headers);
    if (replayOnly !== undefined) requestHeaders.set("Idempotency-Replay-Only", replayOnly);
    return POST(new Request(origin + "/api/v1/time-polls", {
      method: "POST", headers: requestHeaders, body: JSON.stringify(body),
    }));
  };
  const read = async (token: string) => {
    const response = await GET(new Request(origin + "/api/v1/time-polls/" + token, { headers }), { params: Promise.resolve({ token }) });
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  const snapshot = async () => ({
    polls: await db.timePoll.findMany({ where: { creatorId: actor }, orderBy: { id: "asc" } }),
    invitations: await db.timePollInvitation.findMany({ where: { userId: actor } }),
    ideas: await db.timePollActivityIdea.findMany({ where: { userId: actor }, orderBy: { id: "asc" } }),
    calendars: await db.calendarEntry.findMany({ where: { userId: actor } }),
    owner: await db.apiIdempotencyOwner.findUnique({ where: { userId: actor } }),
    record: await db.apiIdempotencyRecord.findUnique({ where: { id: receiptId } }),
  });
  const lookup = async (body: object = input, flag = "true") => {
    const before = await snapshot();
    const attempts = { ...receipt };
    const response = await post(body, flag);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(receipt, attempts, "a read-only lookup must not even attempt receipt cleanup or completion");
    return response;
  };
  return { db, actor, receiptId, receipt, input, day, post, read, snapshot, lookup };
}

async function created(response: Response, replayed = false) {
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("Idempotency-Replayed"), replayed ? "true" : null);
  return (await response.json()).data;
}

for (const mode of ["fixed", "collaborative"] as const) {
  test("UC02.5 poll creation rolls back a failed receipt and retries the same " + mode + " plan", options, async t => {
    const { actor, receipt, input, day, post, snapshot } = await setup(t);
    const body = mode === "fixed"
      ? { ...input, planningMode: "FIXED", fixedStart: day + "T09:00:00Z", endMinute: 600 }
      : { ...input, collaboration: {
        activity: true, location: true, time: true,
        activityOptions: ["Study", "Chess", "Study"], locationOptions: ["Library"],
      } };
    const initial = await snapshot();
    receipt.fail = true;
    assert.equal((await post(body)).status, 500);
    assert.equal(receipt.writes, 1);
    assert.deepEqual(await snapshot(), initial);

    receipt.fail = false;
    const poll = await created(await post(body));
    const committed = await snapshot();
    assert.equal(committed.polls.length, 1);
    assert.equal(committed.polls[0].token, poll.token);
    assert.equal(committed.record?.responseStatus, 201);
    assert.deepEqual(committed.record?.responseBody, { pollId: committed.polls[0].id });
    assert.deepEqual(committed.calendars, []);
    if (mode === "fixed") {
      assert.equal(poll.phase, "INVITING");
      assert.equal(poll.chosenStart, day + "T09:00:00.000Z");
      assert.deepEqual(committed.invitations.map(row => [row.userId, row.version, row.status]), [[actor, 1, "ACCEPTED"]]);
    } else {
      assert.equal(poll.phase, "COLLECTING");
      assert.deepEqual(committed.invitations, []);
      assert.deepEqual(committed.ideas.map(row => row.kind + ":" + row.title).sort(), ["ACTIVITY:Chess", "ACTIVITY:Study", "LOCATION:Library"]);
    }
    assert.deepEqual(await created(await post(body), true), poll);
    assert.deepEqual(await snapshot(), committed);
    assert.equal(receipt.writes, 2);
  });
}

test("UC02.5 poll creation leaves the key free on validation failure and waits for a collaborative venue at a fixed time", options, async t => {
  const { input, day, post, snapshot } = await setup(t);
  const fixed = { ...input, planningMode: "FIXED", fixedStart: day + "T09:00:00Z", endMinute: 600, expectedCount: undefined };
  const empty = await snapshot();
  assert.equal((await post(fixed)).status, 422);
  assert.deepEqual(await snapshot(), empty);
  const choosingVenue = { ...fixed, collaboration: {
    time: false, activity: false, activityType: "Study", activityOptions: [], location: true, locationOptions: ["Library"],
  } };
  const poll = await created(await post(choosingVenue));
  assert.equal(poll.planningMode, "FIXED");
  assert.equal(poll.phase, "COLLECTING");
  assert.equal(poll.invitationVersion, 0);
  assert.equal(poll.collaboration.finalized, false);
  const committed = await snapshot();
  assert.deepEqual(committed.invitations, []);
  assert.deepEqual(committed.ideas.map(idea => idea.title), ["Library"]);
  assert.deepEqual(await created(await post(choosingVenue), true), poll);
  assert.deepEqual(await snapshot(), committed);
});

test("UC02.5 poll creation serializes duplicate requests and rejects a different body under the same key", options, async t => {
  const { input, post, receipt, snapshot } = await setup(t);
  const responses = await Promise.all([post(), post(), post()]);
  const originals = responses.filter(r => !r.headers.has("Idempotency-Replayed"));
  assert.equal(originals.length, 1);
  const first = await created(originals[0]);
  for (const response of responses.filter(r => r !== originals[0])) {
    assert.deepEqual(await created(response, true), first);
  }
  const committed = await snapshot();
  assert.equal(committed.polls.length, 1);
  const conflict = await post({ ...input, title: "Another session" });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");
  assert.deepEqual(await created(await post(), true), first);
  assert.deepEqual(await snapshot(), committed);
  assert.equal(receipt.writes, 1);
});

for (const format of ["current", "legacy"] as const) {
  test("UC02.5 poll creation does not reopen a cancelled invitation from a " + format + " receipt", options, async t => {
    const { actor, db, receiptId, input, day, post, read, snapshot } = await setup(t);
    const { publishPollPlan, cancelPollPlan } = await import("../../lib/api/v1/time-poll-service");
    const fixed = { ...input, planningMode: "FIXED", fixedStart: day + "T09:00:00Z", endMinute: 600 };
    const original = await created(await post(fixed));
    assert.equal(original.phase, "INVITING");
    if (format === "legacy") {
      await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { responseBody: original } });
    }
    await publishPollPlan(original.token, actor, 1, origin);
    assert.equal((await snapshot()).calendars.length, 1);
    await cancelPollPlan(original.token, actor, 1, origin, "CONFIRMED");
    const cancelled = await snapshot();
    assert.deepEqual(cancelled.calendars, []);
    const replay = await created(await post(fixed), true);
    assert.equal(replay.phase, "CANCELLED");
    assert.deepEqual(replay, await read(original.token));
    assert.deepEqual(await snapshot(), cancelled);
  });

  for (const change of ["edited and rescheduled", "deleted"] as const) {
    test("UC02.5 poll creation replays a " + format + " receipt after a plan was " + change, options, async t => {
      const { actor, db, receiptId, post, read, day, snapshot } = await setup(t);
      const { updateTimePollDetails, sendPollInvitations, deleteTimePoll } = await import("../../lib/api/v1/time-poll-service");
      const original = await created(await post());
      const { token } = original;
      if (format === "legacy") {
        // The previous endpoint stored the entire detail object instead of a poll ID.
        await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { responseBody: original } });
      }
      if (change === "deleted") {
        await deleteTimePoll(token, actor);
        const deleted = await snapshot();
        assert.deepEqual(deleted.polls, []);
        const response = await post();
        assert.equal(response.status, 404);
        const result = await response.json();
        assert.equal(result.error.code, "NOT_FOUND");
        assert.equal(result.data, undefined);
        assert.ok(!JSON.stringify(result).includes(token));
        assert.deepEqual(await snapshot(), deleted);
        return;
      }

      await updateTimePollDetails(token, actor, { title: "Chess", location: "West Hall" }, origin);
      assert.deepEqual(await created(await post(), true), await read(token));
      for (const [version, hour] of ["09", "10"].entries()) {
        await sendPollInvitations(token, actor, {
          version, start: day + "T" + hour + ":00:00Z", attendeeIds: [], linkJoinOpen: true, linkParticipantCount: 3,
        }, origin);
      }
      const current = await read(token);
      assert.equal(current.invitationVersion, 2);
      assert.equal(current.chosenStart, day + "T10:00:00.000Z");
      const moved = await snapshot();
      assert.deepEqual(await created(await post(), true), current);
      assert.deepEqual(await snapshot(), moved);
    });
  }
}

test("UC02.5 poll creation resolves legacy detail without a support reference by its original token", options, async t => {
  const { actor, db, receiptId, post, read, snapshot } = await setup(t);
  const { updateTimePollDetails } = await import("../../lib/api/v1/time-poll-service");
  const legacy = await created(await post());
  delete legacy.supportReference;
  await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { responseBody: legacy } });
  await updateTimePollDetails(legacy.token, actor, { location: "West Hall" }, origin);
  const before = await snapshot();
  const replay = await created(await post(), true);
  assert.equal(replay.location, "West Hall");
  assert.deepEqual(replay, await read(legacy.token));
  assert.deepEqual(await snapshot(), before);
});

for (const reason of ["mismatched legacy references", "malformed poll ID", "another creator's plan"] as const) {
  test("UC02.5 poll creation refuses a receipt containing " + reason, options, async t => {
    const { actor, db, receiptId, input, post, snapshot } = await setup(t);
    const { createTimePoll } = await import("../../lib/api/v1/time-poll-service");
    const original = await created(await post());
    const creator = reason === "another creator's plan" ? randomUUID() : actor;
    if (creator !== actor) {
      await db.user.create({ data: {
        id: creator, username: "qa_" + creator.slice(0, 12), hashedPassword: "unused", onboardingComplete: true,
      } });
    }
    try {
      // Both references exist. In the mismatch case even the owner is the same.
      const other = await createTimePoll(creator, { ...input, title: "Another session" }, origin);
      const responseBody = reason === "mismatched legacy references"
        ? { ...original, supportReference: other.supportReference }
        : { pollId: reason === "malformed poll ID" ? 42 : other.supportReference };
      await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { responseBody } });
      const before = await snapshot();
      const otherBefore = await db.timePoll.findUniqueOrThrow({ where: { token: other.token } });
      const response = await post();
      assert.equal(response.status, 404);
      const result = await response.json();
      assert.equal(result.error.code, "NOT_FOUND");
      assert.equal(result.data, undefined);
      for (const plan of [original, other]) {
        assert.ok(!JSON.stringify(result).includes(plan.token));
        assert.ok(!JSON.stringify(result).includes(plan.title));
      }
      assert.deepEqual(await snapshot(), before);
      assert.deepEqual(await db.timePoll.findUniqueOrThrow({ where: { token: other.token } }), otherBefore);
    } finally {
      if (creator !== actor) await db.user.deleteMany({ where: { id: creator } });
    }
  });
}

test("UC02.5 poll creation keeps the original plan when a key is reused beyond the receipt lifetime", options, async t => {
  const { db, receiptId, post, read, snapshot } = await setup(t);
  const first = await created(await post());
  const before = await snapshot();
  await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.deepEqual(await read(first.token), first);
  // Expiry is not deletion. A client must reconcile before submitting a fresh creation.
  const second = await created(await post());
  assert.notEqual(second.token, first.token);
  assert.notEqual(second.supportReference, first.supportReference);
  const after = await snapshot();
  assert.equal(after.polls.length, 2);
  assert.deepEqual(after.polls.find(row => row.id === first.supportReference), before.polls[0]);
  assert.deepEqual(after.record?.responseBody, { pollId: second.supportReference });
  assert.deepEqual(await read(first.token), first);
  assert.deepEqual(await created(await post(), true), second);
  assert.deepEqual(await snapshot(), after);
});

test("UC02.5 a lookup racing an uncommitted creation permits a confirmed retry with the same key", options, async t => {
  const { lookup, post, receipt, snapshot } = await setup(t);
  let arrived!: () => void, release!: () => void;
  const writing = new Promise<void>(resolve => { arrived = resolve; });
  const pause = new Promise<void>(resolve => { release = resolve; });
  receipt.beforeCommit = () => { arrived(); return pause; };
  const first = post();
  try {
    await Promise.race([writing, first.then(() => assert.fail("first write did not pause before commit"))]);
    const pending = await lookup();
    assert.equal(pending.status, 404);
    assert.equal((await pending.json()).error.field, "Idempotency-Key");
    assert.equal((await snapshot()).polls.length, 0);
  } finally {
    release();
    await first;
  }
  const original = await created(await first);
  assert.deepEqual(await created(await post(), true), original);
  assert.deepEqual(await created(await lookup(), true), original);
  assert.equal(receipt.writes, 1);
  assert.equal((await snapshot()).polls.length, 1);
});

test("UC02.5 poll creation replay-only rejects an invalid flag and leaves an unused key available", options, async t => {
  const { input, lookup, post, snapshot } = await setup(t);
  assert.equal((await lookup(input, "yes")).status, 422);
  const missing = await lookup();
  assert.equal(missing.status, 404);
  const { error } = await missing.json();
  assert.equal(error.code, "NOT_FOUND");
  assert.equal(error.field, "Idempotency-Key");
  assert.equal(error.retryable, false);
  assert.equal((await snapshot()).record, null);
  const actual = await created(await post());
  assert.deepEqual(await created(await lookup(), true), actual);
  assert.equal((await snapshot()).polls.length, 1);
});

for (const format of ["current", "legacy"] as const) {
  test("UC02.5 poll creation replay-only checks a " + format + " receipt against edits, conflicts and deletion", options, async t => {
    const { actor, db, receiptId, input, post, read, lookup } = await setup(t);
    const { updateTimePollDetails, deleteTimePoll } = await import("../../lib/api/v1/time-poll-service");
    const original = await created(await post());
    if (format === "legacy") {
      await db.apiIdempotencyRecord.update({ where: { id: receiptId }, data: { responseBody: original } });
    }
    await updateTimePollDetails(original.token, actor, { location: "West Hall" }, origin);
    const conflict = await lookup({ ...input, location: "West Hall" });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).data, undefined);
    // Look up the original command, even when today's plan no longer matches its input.
    const replay = await created(await lookup(), true);
    assert.equal(replay.location, "West Hall");
    assert.deepEqual(replay, await read(original.token));
    await deleteTimePoll(original.token, actor);
    const gone = await lookup();
    assert.equal(gone.status, 404);
    const result = await gone.json();
    assert.equal(result.error.field, undefined);
    assert.equal(result.error.code, "NOT_FOUND");
    assert.equal(result.error.retryable, false);
    assert.equal(result.data, undefined);
    assert.ok(!JSON.stringify(result).includes(original.token));
  });
}

test("UC02.5 poll creation replay-only leaves an expired receipt and its existing plan intact", options, async t => {
  const { db, receiptId, post, read, snapshot, lookup } = await setup(t);
  const original = await created(await post());
  const expired = await db.apiIdempotencyRecord.update({
    where: { id: receiptId }, data: { expiresAt: new Date(Date.now() - 1000) },
  });
  const missing = await lookup();
  assert.equal(missing.status, 404);
  const result = await missing.json();
  assert.equal(result.data, undefined);
  assert.equal(result.error.field, "Idempotency-Key");
  assert.deepEqual((await snapshot()).record, expired);
  assert.deepEqual(await read(original.token), original);
});
