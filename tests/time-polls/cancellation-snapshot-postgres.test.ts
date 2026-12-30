import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  if (request === "server-only") return fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url));
  if (request === "next/server") return fileURLToPath(new URL("../v2/next-server-after-test-stub.cjs", import.meta.url));
  return original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const local = !!url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
const origin = "http://localhost";

async function publishedPlan(t: TestContext) {
  const { publishPollPlan, cancelPollPlan } = await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const role of ["creator", "peer"]) {
    const user = await db.user.create({ data: {
      username: "test_cancel_" + role + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
    } });
    ids.push(user.id);
  }
  const [creator, peer] = ids;
  const chosenStart = new Date(Date.now() + 2 * 86_400_000);
  chosenStart.setUTCHours(9, 0, 0, 0);
  const { token } = await db.timePoll.create({ data: {
    creatorId: creator, token: randomUUID(), title: "Study", timeZone: "UTC", dates: [chosenStart.toISOString().slice(0, 10)],
    startMinute: 540, endMinute: 600, slots: [], phase: "INVITING", invitationVersion: 2,
    chosenStart, chosenEnd: new Date(+chosenStart + 3_600_000),
    invitations: { create: [
      { userId: creator, displayName: "Owner", selected: true, status: "ACCEPTED", version: 2 },
      { userId: peer, displayName: "Peer", selected: true, status: "ACCEPTED", version: 2 },
    ] },
  } });
  const snapshot = () => db.timePoll.findUniqueOrThrow({ where: { token }, select: {
    phase: true, canceledAt: true, calendarEntries: { orderBy: { id: "asc" },
      select: { id: true, userId: true, startAt: true, endAt: true } },
  } });
  const cancel = (version: number, phase?: "INVITING" | "CONFIRMED") => cancelPollPlan(token, creator, version, origin, phase);
  await publishPollPlan(token, creator, 2, origin);
  assert.deepEqual((await snapshot()).calendarEntries.map(row => row.userId).sort(), [creator, peer].sort());
  return { db, token, snapshot, cancel };
}

test("an old cancellation cannot remove a rescheduled or newly published plan from either calendar", { skip: !local }, async t => {
  const { snapshot, cancel } = await publishedPlan(t);
  const published = await snapshot();
  await assert.rejects(cancel(1), { status: 409 });
  // Another device published v2 while the v2 invitation cancellation prompt was open.
  const [late] = await Promise.allSettled([cancel(2, "INVITING")]);
  assert.deepEqual(await snapshot(), published);
  assert.equal(late.status, "rejected");
  assert.equal(late.reason.status, 409);

  await cancel(2, "CONFIRMED");
  const cancelled = await snapshot();
  assert.equal(cancelled.phase, "CANCELLED");
  assert.deepEqual(cancelled.calendarEntries, []);
  await cancel(2, "CONFIRMED");
  assert.deepEqual(await snapshot(), cancelled);
});

test("a cancellation arriving after the start preserves both calendar entries", { skip: !local }, async t => {
  const { db, token, snapshot, cancel } = await publishedPlan(t);
  // Advance the published fixture to an in-progress event without sleeping or mocking database time.
  const startAt = new Date(Date.now() - 15 * 60_000);
  const endAt = new Date(+startAt + 3_600_000);
  await db.timePoll.update({ where: { token }, data: {
    chosenStart: startAt, chosenEnd: endAt, calendarEntries: { updateMany: { where: {}, data: { startAt, endAt } } },
  } });
  const inProgress = await snapshot();
  const [late] = await Promise.allSettled([cancel(2, "CONFIRMED")]);
  assert.deepEqual(await snapshot(), inProgress);
  assert.equal(late.status, "rejected");
  assert.equal(late.reason.status, 409);
  await assert.rejects(cancel(2), { status: 409 });
  assert.deepEqual(await snapshot(), inProgress);
});
