import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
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

test("Current invitations alone reserve seats, join Calendar and qualify a repeat, even after stale acceptance and retries", { skip: !local }, async t => {
  const { getTimePoll, listTimePolls, publishPollPlan, cancelPollPlan, renameTimePollParticipant, respondPollInvitation } = await import("../../lib/api/v1/time-poll-service");
  const { getWeeklyPlan } = await import("../../lib/api/v1/weekly-plan-service");
  const db = new PrismaClient();
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const role of ["creator", "peer"]) {
    const row = await db.user.create({ data: {
      username: "test_version_" + role + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
    } });
    ids.push(row.id);
  }
  const [creatorId, peerId] = ids;
  const token = randomUUID();
  // Use a single-day, quarter-hour aligned slot. The wall clock may include
  // milliseconds or cross midnight, which cannot be repeated as a poll.
  const chosenStart = new Date(Date.now() + 2 * 86_400_000);
  chosenStart.setUTCHours(9, 0, 0, 0);
  const poll = await db.timePoll.create({ data: {
    creatorId, token, title: "Coffee", timeZone: "Europe/Berlin", dates: [chosenStart.toISOString().slice(0, 10)],
    startMinute: 600, endMinute: 720, slots: [], phase: "INVITING", planningMode: "FIXED", expectedCount: 2,
    chosenStart, chosenEnd: new Date(+chosenStart + 3_600_000), invitationVersion: 2,
    invitations: { create: [
      { displayName: "Owner", userId: creatorId, selected: true, status: "ACCEPTED", version: 2 },
      { displayName: "Peer", userId: peerId, selected: true, status: "ACCEPTED", version: 1 },
    ] },
  } });
  const guestId = (await db.timePollGuest.create({ data: { pollId: poll.id, credentialHash: randomUUID(), displayName: "Guest" } })).id;
  await db.timePollInvitation.create({ data: {
    pollId: poll.id, guestId, displayName: "Guest", selected: false, status: "ACCEPTED", version: 1,
  } });
  const accept = (actor: string | { guestId: string }, version = 2) =>
    respondPollInvitation(token, actor, { status: "ACCEPTED", version }, origin);
  const calendars = async () => (await db.calendarEntry.findMany({ where: { timePollId: poll.id } })).map(row => row.userId).sort();
  const ownerView = await getTimePoll(token, creatorId, origin);
  assert.equal(ownerView.invitations.length, 1);
  assert.deepEqual(ownerView.invitees?.filter(person => !person.isMe).map(person => person.selected), [false, false]);
  const list = (await listTimePolls(peerId, origin)).polls[0];
  assert.equal(list.acceptedCount, 1);
  assert.equal(list.myInvitationStatus, null);
  assert.equal(list.isIncluded, false);
  await assert.rejects(accept(peerId, 1), { status: 409 });
  await publishPollPlan(token, creatorId, 2, origin);
  assert.deepEqual(await calendars(), [creatorId]);
  await assert.rejects(getWeeklyPlan(creatorId, token), { status: 404 });
  await accept({ guestId });
  const currentGuest = await db.timePollInvitation.findFirstOrThrow({ where: { pollId: poll.id, guestId } });
  assert.equal(currentGuest.version, 2);
  assert.equal(currentGuest.selected, true);
  await renameTimePollParticipant(token, { guestId }, "Renamed", origin);
  assert.deepEqual((await db.timePollInvitation.findUniqueOrThrow({ where: { id: currentGuest.id } })).updatedAt, currentGuest.updatedAt);
  await assert.rejects(accept(peerId), { status: 409 });
  const preview = await getWeeklyPlan(creatorId, token);
  assert.equal(preview.status, "PREVIEW");
  assert.equal(preview.endMinute - preview.startMinute, 60);
  await respondPollInvitation(token, { guestId }, { status: "DECLINED", version: 2 }, origin);
  await Promise.all([accept(peerId), accept(peerId)]);
  assert.deepEqual(await calendars(), [creatorId, peerId].sort());
  assert.equal((await db.timePollInvitation.findFirstOrThrow({ where: { pollId: poll.id, userId: peerId } })).version, 2);
  await assert.rejects(accept({ guestId }), { status: 409 });
  await cancelPollPlan(token, creatorId, 2, origin);
  assert.deepEqual(await calendars(), []);
  await assert.rejects(accept(peerId), { status: 409 });
});

test("An old selected row does not grant entry to a closed roster", { skip: !local }, async t => {
  const { respondPollInvitation } = await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const owner = await db.user.create({ data: { username: "test_closed_" + randomUUID().slice(0, 8), hashedPassword: "unused" } });
  t.after(async () => {
    await db.user.delete({ where: { id: owner.id } });
    await db.$disconnect();
  });
  const chosenStart = new Date(Date.now() + 2 * 86_400_000);
  const poll = await db.timePoll.create({ data: {
    creatorId: owner.id, token: randomUUID(), title: "Study", timeZone: "Europe/Berlin", dates: [chosenStart.toISOString().slice(0, 10)],
    startMinute: 600, endMinute: 720, slots: [], phase: "INVITING", planningMode: "COLLECT",
    chosenStart, chosenEnd: new Date(+chosenStart + 3_600_000), invitationVersion: 2,
  } });
  const guestId = (await db.timePollGuest.create({ data: { pollId: poll.id, credentialHash: randomUUID(), displayName: "Guest" } })).id;
  const invitation = await db.timePollInvitation.create({ data: {
    pollId: poll.id, guestId, displayName: "Guest", selected: true, status: "ACCEPTED", version: 1,
  } });
  await assert.rejects(respondPollInvitation(poll.token, { guestId }, { version: 2, status: "ACCEPTED" }, origin), { status: 403 });
  assert.deepEqual(await db.timePollInvitation.findUnique({ where: { id: invitation.id } }), invitation);
});
