import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import webpush from "web-push";
import { calendarEditRevision } from "../../lib/calendar/calendar-edit-revision";
import { loadCalendarEntryOccurrences } from "../../lib/calendar/load-calendar-entry-occurrences";

const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_test") &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const safe = { skip: !isolated && "requires an isolated local test database" };
const minute = 60_000;
const first = new Date("2027-10-31T00:30:00Z");
const later = new Date("2027-10-31T01:30:00Z");

async function services() {
  const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
  const original = resolver._resolveFilename;
  resolver._resolveFilename = function (request, ...args) {
    return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : original.call(this, request, ...args);
  };
  try {
    return await Promise.all([
      import("../../lib/push/calendar-reminder-cron"), import("../../lib/api/v1/calendar-event-service"),
    ]);
  } finally {
    resolver._resolveFilename = original;
  }
}

async function fixture(t: TestContext, kind: "single" | "series" | "legacy") {
  // No real subscription, endpoint registration, VAPID keys or transport.
  // Only the in-memory subscription lookup below exposes a synthetic browser.
  const sent: { title: string; body: string; url: string }[] = [];
  t.mock.method(webpush, "setVapidDetails", () => {});
  t.mock.method(webpush, "sendNotification", async (_sub: unknown, body: string) => {
    sent.push(JSON.parse(body));
  });
  const previous = { ...process.env };
  Object.assign(process.env, {
    VAPID_PUBLIC_KEY: "synthetic", VAPID_PRIVATE_KEY: "synthetic", VAPID_SUBJECT: "mailto:test@sideseat.invalid",
  });
  const [{ runCalendarReminderCron }, { updateCalendarEventForUser, deleteCalendarEventForUser }] = await services();
  const db = new PrismaClient();
  const globalDb = globalThis as { prisma?: unknown };
  const old = globalDb.prisma;
  const userId = randomUUID();
  const peerId = randomUUID();
  const username = "qa_reminder_" + userId.slice(0, 8);
  t.after(async () => {
    globalDb.prisma = old;
    process.env = previous;
    try { await db.user.deleteMany({ where: { id: { in: [userId, peerId] }, username: { startsWith: username } } }); }
    finally { await db.$disconnect(); }
  });
  await db.user.create({ data: { id: userId, username, hashedPassword: "isolated", onboardingComplete: true } });
  const hooks: { afterScan?: () => Promise<void>; beforeSend?: () => Promise<void>; subscribed?: boolean } = {};
  const reads = { calendar: 0 };
  const captured = new Set<string>();
  const fakeBrowser = {
    id: randomUUID(), sessionId: randomUUID(), endpoint: "https://fcm.googleapis.com/fcm/send/qa-" + randomUUID(),
    p256dh: randomUUID(), auth: randomUUID(), userId, userAgent: null,
    createdAt: new Date(), updatedAt: new Date(), leaseExpiresAt: new Date(Date.now() + 60 * minute),
  };
  globalDb.prisma = db.$extends({ query: {
    calendarEntry: { async findMany({ args, query }) {
      const rows = await query({ ...args, where: { AND: [args.where ?? {}, { userId }] } });
      if (args.where?.userId === userId && args.where.isRecurrenceMaster === true) reads.calendar++;
      if (hooks.afterScan && args.where?.userId === userId) {
        if (args.where.isRecurrenceMaster === true) captured.add("masters");
        if (args.where.isRecurrenceMaster === false && args.where.recurrenceGroupId) captured.add("legacy");
        if (captured.size === 2) {
          const edit = hooks.afterScan;
          hooks.afterScan = undefined;
          await edit();
        }
      }
      return rows;
    } },
    calendarRecurrenceReminderReceipt: { deleteMany({ args, query }) {
      return query({ ...args, where: { AND: [args.where ?? {}, { userId }] } });
    } },
    pushSubscription: { async findMany({ args }) {
      if (args.where?.userId !== userId || hooks.subscribed === false) return [];
      const edit = hooks.beforeSend;
      hooks.beforeSend = undefined;
      await edit?.();
      return [fakeBrowser];
    } },
  } });
  const startAt = kind === "legacy" ? new Date("2027-10-17T08:00:00Z") : first;
  const series = await db.calendarEntry.create({ data: {
    userId, title: "Seminar", location: "Old room", startAt, endAt: new Date(+startAt + 60 * minute),
    repeatRule: kind === "single" ? "NONE" : "WEEKLY", isRecurrenceMaster: kind === "series",
    recurrenceGroupId: kind === "single" ? null : randomUUID(),
  } });
  const around = (instant: Date, margin = 6 * minute) => loadCalendarEntryOccurrences(db, {
    userId, windowStart: new Date(+instant - margin), windowEnd: new Date(+instant + margin + 1),
  });
  const scan = (instant: Date) => runCalendarReminderCron(new Date(+instant - 15 * minute)).then(r => r.claimed);
  const change = async (target: Date | null, repeat = series.repeatRule,
    scope: "this" | "all" | "future" = "this", source = first) => {
    const [existing] = await around(source);
    assert.ok(existing);
    const selection = {
      userId, eventId: existing.id, scope, editRevision: calendarEditRevision(existing.id, existing),
    };
    if (!target) {
      assert.ok(await db.$transaction(tx => deleteCalendarEventForUser(tx, selection)));
      return;
    }
    assert.ok(await db.$transaction(tx => updateCalendarEventForUser(tx, { ...selection,
      values: {
        title: "Workshop", location: "New room", repeat, withUserIds: [],
        startAt: target.toISOString(), endAt: new Date(+target + 60 * minute).toISOString(),
      },
    })));
  };
  return { db, userId, peerId, username, series, hooks, sent, around, scan, change, reads };
}

test("UC07.6 in-window single edit before claim must use the current time, title and place", safe, async t => {
  const { hooks, sent, scan, change } = await fixture(t, "single");
  hooks.afterScan = () => change(new Date(+first + 4 * minute));
  assert.equal(await scan(first), 1);
  assert.equal(await scan(first), 0);
  assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:34 GMT+2 · New room", url: "/home" }]);
});

for (const stage of ["afterScan", "beforeSend"] as const) {
  test("UC07.6 same-day series time shift refreshes its original key at " + stage, safe, async t => {
    const { db, userId, hooks, sent, scan, change } = await fixture(t, "series");
    const shifted = new Date(+first - 5 * minute);
    hooks[stage] = () => change(shifted, "WEEKLY", "all");
    assert.equal(await scan(first), 1);
    assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:25 GMT+2 · New room", url: "/home" }]);
    assert.equal(await scan(first), 0);
    const receipts = await db.calendarRecurrenceReminderReceipt.findMany({ where: { userId } });
    assert.deepEqual(receipts.map(row => row.originalStartAt), [shifted]);
  });
}

for (const kind of ["single", "series"] as const) {
  test("UC07.6 converting a " + kind + " during scan delivers its first eligible reminder in this tick", safe, async t => {
    const { db, userId, hooks, sent, scan, change } = await fixture(t, kind);
    hooks.afterScan = () => change(new Date(+first - 5 * minute), kind === "single" ? "WEEKLY" : "NONE", "all");
    assert.equal(await scan(first), 1);
    assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:25 GMT+2 · New room", url: "/home" }]);
    assert.equal(await scan(first), 0);
    assert.equal(await scan(new Date(+first + 5 * minute)), 0);
    assert.equal(sent.length, 1);
    assert.equal(await db.calendarRecurrenceReminderReceipt.count({ where: { userId } }), kind === "single" ? 1 : 0);
  });
}

for (const kind of ["single", "series"] as const) {
  test("UC07.6 " + kind + " overlapping worker can claim an in-window move at the exact same tick only once", safe, async t => {
    const { hooks, sent, scan, change } = await fixture(t, kind);
    hooks.beforeSend = async () => {
      await change(new Date(+first - 5 * minute));
      assert.equal(await scan(first), 1);
    };
    assert.equal(await scan(first), 1);
    assert.equal(await scan(first), 0);
    assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:25 GMT+2 · New room", url: "/home" }]);
  });

  test("UC07.6 " + kind + " moved near the end of the current window still receives its only due reminder", safe, async t => {
    const { hooks, sent, scan, change } = await fixture(t, kind);
    // At 00:15 the start moves from 00:30 to 00:25. Five minutes later
    // the new start will already be outside the nine-minute lower bound.
    hooks.beforeSend = () => change(new Date(+first - 5 * minute));
    assert.equal(await scan(first), 1);
    assert.equal(await scan(new Date(+first + 5 * minute)), 0);
    assert.equal(await scan(first), 0);
    assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:25 GMT+2 · New room", url: "/home" }]);
  });

  test("UC07.6 a claimed " + kind + " reminder follows a repetition toggle exactly once", safe, async t => {
    const { hooks, sent, scan, change } = await fixture(t, kind);
    hooks.beforeSend = () => change(first, kind === "single" ? "WEEKLY" : "NONE", "all");
    assert.equal(await scan(first), 1);
    assert.equal(await scan(first), 0);
    assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:30 GMT+2 · New room", url: "/home" }]);
  });
}

test("UC07.6 a future split transfers a pending claim with its new title exactly once", safe, async t => {
  const { hooks, sent, scan, change } = await fixture(t, "series");
  const next = new Date("2027-11-07T01:30Z");
  hooks.beforeSend = () => change(next, "WEEKLY", "future", next);
  assert.equal(await scan(next), 1);
  assert.equal(await scan(next), 0);
  assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Nov 7, 02:30 GMT+1 · New room", url: "/home" }]);
});

test("UC07.6 no active browser skips the additional event read", safe, async t => {
  const { hooks, sent, reads, scan } = await fixture(t, "single");
  hooks.subscribed = false;
  assert.equal(await scan(first), 1);
  assert.equal(reads.calendar, 1);
  assert.deepEqual(sent, []);
});

test("UC07.6 a restricted shared plan uses the same masked title and location as Calendar", safe, async t => {
  const { db, userId, peerId, username, series, hooks, sent, scan, around } = await fixture(t, "single");
  await db.user.create({ data: { id: peerId, username: username + "_p", hashedPassword: "isolated" } });
  const connection = await db.connection.create({ data: { userAId: userId, userBId: peerId } });
  const plan = await db.$transaction(async tx => {
    const commitment = await tx.planCommitment.create({ data: {
      connectionId: connection.id, participantAId: userId, participantBId: peerId,
    } });
    const accepted = await tx.planRequest.create({ data: {
      connectionId: connection.id, commitmentId: commitment.id, revisionKind: "INITIAL",
      proposerUserId: userId, receiverUserId: peerId, planType: "STUDY", title: series.title, location: series.location,
      startTime: series.startAt, endTime: series.endAt, status: "ACCEPTED",
    } });
    await tx.planCommitment.update({ where: { id: commitment.id }, data: {
      status: "CONFIRMED", currentAcceptedRevisionId: accepted.id, confirmedAt: new Date(),
    } });
    const projection = { planRequestId: accepted.id, planCommitmentId: commitment.id, source: "plan_request", eventType: "STUDY" as const };
    await tx.calendarEntry.update({ where: { id: series.id }, data: projection });
    await tx.calendarEntry.create({ data: {
      ...projection, userId: peerId, title: series.title, location: series.location, startAt: series.startAt, endAt: series.endAt,
    } });
    return commitment;
  });
  hooks.beforeSend = async () => {
    await db.planCommitment.update({ where: { id: plan.id }, data: { safetyRestrictedAt: new Date() } });
  };
  assert.equal(await scan(first), 1);
  const [event] = await around(first);
  assert.deepEqual([event.title, event.location], ["Shared plan", null]);
  assert.deepEqual(sent, [{ title: "Soon: Shared plan", body: "Oct 31, 02:30 GMT+2 · starting soon", url: "/home" }]);
});

test("UC07.6 browser delivery is skipped if the subscription ends during the final event read", safe, async t => {
  const { hooks, sent, scan } = await fixture(t, "single");
  hooks.beforeSend = async () => { hooks.subscribed = false; };
  assert.equal(await scan(first), 1);
  assert.deepEqual(sent, []);
});

for (const kind of ["single", "series"] as const) {
  for (const action of ["cancel", "move", "rename"] as const) {
    test("UC07.6 " + kind + " " + action + " after claim is respected at browser dispatch", safe, async t => {
      const { hooks, sent, scan, change } = await fixture(t, kind);
      hooks.beforeSend = () => change(action === "cancel" ? null : action === "move" ? later : first);
      assert.equal(await scan(first), 1);
      assert.equal(hooks.beforeSend, undefined);
      assert.equal(await scan(first), 0);
      assert.deepEqual(sent, action === "rename"
        ? [{ title: "Soon: Workshop", body: "Oct 31, 02:30 GMT+2 · New room", url: "/home" }] : []);
      if (action === "move") {
        const claims = await Promise.all([scan(later), scan(later)]);
        assert.deepEqual(claims.sort(), [0, 1]);
        assert.equal(await scan(later), 0);
        assert.deepEqual(sent, [{ title: "Soon: Workshop", body: "Oct 31, 02:30 GMT+1 · New room", url: "/home" }]);
      }
    });
  }
}

test("UC07.6 a legacy weekly series with no end is still reminded after the autumn clock change", safe, async t => {
  const { scan, sent, around } = await fixture(t, "legacy");
  const due = new Date("2027-10-31T09:00:00Z");
  assert.equal((await around(due)).length, 1);
  assert.equal(await scan(due), 1);
  assert.equal(await scan(due), 0);
  assert.deepEqual(sent, [{ title: "Soon: Seminar", body: "Oct 31, 10:00 GMT+1 · Old room", url: "/home" }]);
});

test("UC07.6 a gap between stored legacy dates stays deleted in a narrow reminder window", safe, async t => {
  const { db, userId, series, scan, sent, around } = await fixture(t, "legacy");
  const due = new Date("2027-10-31T09:00:00Z");
  const repeatUntil = new Date("2027-11-15T20:00:00Z");
  await db.calendarEntry.update({ where: { id: series.id }, data: { repeatUntil } });
  await db.calendarEntry.create({ data: {
    userId, recurrenceGroupId: series.recurrenceGroupId, title: series.title, repeatRule: "WEEKLY", repeatUntil,
    startAt: new Date("2027-11-07T09:00:00Z"), endAt: new Date("2027-11-07T10:00:00Z"),
  } });
  const wide = await around(due, 20 * 24 * 60 * minute);
  assert.equal(wide.some(row => +row.startAt === +due), false);
  assert.deepEqual({ count: (await around(due)).length, claimed: await scan(due), sent: sent.length },
    { count: 0, claimed: 0, sent: 0 });
});
