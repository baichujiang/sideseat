import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaClient } from "@prisma/client";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const local = !!url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
const origin = "http://localhost";

test("Organizer safety takes no target identity and rejects unknown fields, invalid reasons and excessive details", async () => {
  const { pollSafetySchema } = await import("../../lib/api/v1/time-poll-safety");
  for (const body of [
    { action: "BLOCK", blockedId: "other" },
    { action: "REPORT", reason: "OTHER", reportedUserId: "other" },
    { action: "REPORT", reason: "UNKNOWN" },
    { action: "REPORT", reason: "SPAM", details: "x".repeat(501) },
  ]) assert.equal(pollSafetySchema.safeParse(body).success, false);
  assert(pollSafetySchema.safeParse({ action: "BLOCK" }).success);
  assert(pollSafetySchema.safeParse({ action: "REPORT", reason: "HARASSMENT", details: "I will kill you" }).success);
});

test("Report and block resolve the organizer privately, replay atomically, isolate other plans and clear the affected calendars", { skip: !local }, async t => {
  const { performPollSafetyAction } = await import("../../lib/api/v1/time-poll-safety");
  const { getTimePoll, listTimePolls, publishPollPlan } = await import("../../lib/api/v1/time-poll-service");
  const { unblockUserForActor } = await import("../../lib/api/v1/blocks-service");
  const db = new PrismaClient();
  const ids: string[] = [], claims: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.apiIdempotencyRecord.deleteMany({ where: { id: { in: claims } } });
    await db.$disconnect();
  });
  for (const role of ["creator", "peer", "other"]) {
    const row = await db.user.create({ data: {
      username: "test_safety_" + role + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
    } });
    ids.push(row.id);
  }
  const [creatorId, peerId, otherId] = ids;
  async function plan(guestId: string) {
    const chosenStart = new Date(Date.now() + 2 * 86_400_000);
    const poll = await db.timePoll.create({ data: {
      creatorId, token: randomBytes(24).toString("base64url"), title: "sensitive-title", timeZone: "Europe/Berlin",
      dates: [chosenStart.toISOString().slice(0, 10)], startMinute: 600, endMinute: 720, slots: [],
      phase: "CONFIRMED", planningMode: "FIXED", expectedCount: 2, confirmedAt: new Date(),
      chosenStart, chosenEnd: new Date(+chosenStart + 3_600_000), invitationVersion: 2,
      invitations: { create: [
        { displayName: "Owner", userId: creatorId, selected: true, status: "ACCEPTED", version: 2 },
        { displayName: "Peer", userId: guestId, selected: true, status: "ACCEPTED", version: 2 },
      ] },
    } });
    await db.calendarEntry.createMany({ data: [creatorId, guestId].map(userId => ({
      userId, timePollId: poll.id, title: poll.title, source: "time_poll_plan", eventType: "CUSTOM" as const,
      startAt: chosenStart, endAt: new Date(+chosenStart + 3_600_000),
    })) });
    return poll;
  }
  const poll = await plan(peerId);
  const unrelated = await plan(otherId);
  const { token } = poll;
  const peer = await getTimePoll(token, peerId, origin);
  assert.equal(peer.supportReference, poll.id);
  assert.equal(peer.canReportOrganizer, true);
  assert.equal(JSON.stringify(peer).includes(creatorId), false);
  assert.equal((await getTimePoll(token, creatorId, origin)).canReportOrganizer, false);
  assert.equal("canReportOrganizer" in await getTimePoll(token, null, origin), false);
  const key = () => {
    const value = randomUUID();
    claims.push(createHash("sha256").update(["time-poll-safety", peerId, value].join("\0")).digest("hex"));
    return value;
  };
  const block = { action: "BLOCK" } as const;
  const report = { action: "REPORT", reason: "SPAM", details: `Unwanted https://example.com/time-polls/${token}#recover=secret` } as const;
  assert.equal((await performPollSafetyAction(creatorId, token, block, key())).kind, "not_found");
  assert.equal((await performPollSafetyAction(peerId, poll.id, report, key())).kind, "not_found");
  const reportKey = key();
  const results = await Promise.all([1, 2].map(() => performPollSafetyAction(peerId, token, report, reportKey)));
  assert.deepEqual(results.map(item => item.kind).sort(), ["completed", "replay"]);
  assert.equal((await performPollSafetyAction(peerId, token, block, reportKey)).kind, "conflict");
  const reports = await db.report.findMany({ where: { reporterId: peerId } });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reportedUserId, creatorId);
  assert.equal(reports[0].status, "OPEN");
  assert.equal(reports[0].reason, "SPAM");
  assert(reports[0].details?.includes(poll.id));
  for (const sensitive of [token, "secret", "sensitive-title"]) assert(!reports[0].details?.includes(sensitive));
  assert.equal(await db.calendarEntry.count({ where: { timePollId: poll.id } }), 2);

  const blockKey = key();
  const blocked = await performPollSafetyAction(peerId, token, block, blockKey);
  assert.deepEqual(blocked, { kind: "completed", status: 201, body: block });
  assert.deepEqual(await performPollSafetyAction(peerId, token, block, blockKey), { kind: "replay", status: 201, body: block });
  assert.equal((await performPollSafetyAction(peerId, token, report, key())).kind, "not_found");
  assert.equal(await db.block.count({ where: { blockerId: peerId, blockedId: creatorId } }), 1);
  await assert.rejects(getTimePoll(token, peerId, origin), { status: 404 });
  assert.equal((await listTimePolls(peerId, origin)).polls.length, 0);
  assert.equal((await getTimePoll(token, creatorId, origin)).invitations.length, 1);
  assert.equal((await db.timePoll.findUniqueOrThrow({ where: { id: poll.id } })).phase, "CANCELLED");
  assert.equal(await db.calendarEntry.count({ where: { timePollId: poll.id } }), 0);
  assert.equal((await db.timePoll.findUniqueOrThrow({ where: { id: unrelated.id } })).phase, "CONFIRMED");
  assert.equal(await db.calendarEntry.count({ where: { timePollId: unrelated.id } }), 2);
  const stored = JSON.stringify(await db.apiIdempotencyRecord.findMany({ where: { id: { in: claims } } }));
  for (const sensitive of [token, "Unwanted", "sensitive-title", peerId, creatorId]) assert(!stored.includes(sensitive));

  await unblockUserForActor({ db, blockerId: peerId, blockedId: creatorId });
  assert.equal((await getTimePoll(token, peerId, origin)).phase, "CANCELLED");
  await assert.rejects(publishPollPlan(token, creatorId, 2, origin), { status: 409 });
  assert.equal(await db.calendarEntry.count({ where: { timePollId: poll.id } }), 0);
});
