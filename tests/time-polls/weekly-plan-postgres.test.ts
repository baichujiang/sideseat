import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime } from "date-fns-tz";
import { moveDate, type WeeklyPlanChange } from "../../lib/time-polls/weekly-plan";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : original.call(this, request, ...args);
};
const url = process.env.DATABASE_URL;
const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

test("only owner can preview, Plus creates one private draft and explicit confirmation creates exactly one independent poll", { skip: !local }, async () => {
  const db = new PrismaClient();
  const { getWeeklyPlan, changeWeeklyPlan, listWeeklyPlans, prepareDueWeeklyPlan, finishWeeklyReminder } = await import("../../lib/api/v1/weekly-plan-service");
  const key = randomUUID().replaceAll("-", "").slice(0, 12);
  const owners = await Promise.all(["a", "b"].map(suffix => db.user.create({
    data: { username: `week_${key}_${suffix}`, hashedPassword: "isolated-test-only", onboardingComplete: true },
  })));
  const [ownerId, peerId] = owners.map(u => u.id);
  try {
    const day = moveDate(new Date().toISOString().slice(0, 10), 2);
    const source = await db.timePoll.create({ data: {
      token: randomUUID(), creatorId: ownerId, title: "Badminton", location: "Hall", dates: [day],
      timeZone: "Europe/Berlin", startMinute: 660, endMinute: 720, slots: [],
      phase: "CONFIRMED", invitationVersion: 2, confirmedAt: new Date(), expectedCount: 6,
      invitations: { create: [
        { displayName: "Owner", userId: ownerId, status: "ACCEPTED", version: 2 },
        { displayName: "Peer", userId: peerId, status: "ACCEPTED", version: 1 },
      ] },
      responses: { create: { userId: peerId, displayName: "Peer", slotIds: [1, 2] } },
    } });
    const date = moveDate(day, 7);
    async function act(action: WeeklyPlanChange["action"], occurrenceDate = date) {
      const { revision } = await getWeeklyPlan(ownerId, source.token);
      return changeWeeklyPlan(ownerId, source.token, { action, occurrenceDate, expectedRevision: revision });
    }
    await assert.rejects(getWeeklyPlan(ownerId, source.token), { status: 404 });
    await db.timePollInvitation.updateMany({ where: { userId: peerId, pollId: source.id }, data: { version: 2 } });
    await assert.rejects(getWeeklyPlan(peerId, source.token), { status: 404 });
    await assert.rejects(changeWeeklyPlan(peerId, source.token, { action: "ENABLE", occurrenceDate: date }), { status: 404 });
    const previewTime = async () => (await db.timePoll.findUniqueOrThrow({ where: { id: source.id } })).firstWeeklyPreviewAt;
    assert.equal(await previewTime(), null);
    const preview = await getWeeklyPlan(ownerId, source.token);
    assert.equal(preview.sourceId, source.id);
    assert.match(preview.weekId!, /^[A-Za-z0-9_-]{32}$/);
    assert.notEqual(preview.sourceId, preview.sourceToken);
    await assert.rejects(getWeeklyPlan(ownerId, preview.sourceId), { status: 404 });
    const first = await previewTime();
    assert(first);
    await getWeeklyPlan(ownerId, source.token);
    assert.deepEqual(await previewTime(), first);
    assert.equal(preview.status, "PREVIEW");
    assert.equal(preview.isPlus, false);
    assert.deepEqual(preview.dates, [date]);
    assert.equal(preview.location, "Hall");
    assert(!JSON.stringify(preview).includes("Peer"));
    assert.deepEqual(await listWeeklyPlans(ownerId), { plans: [] });
    await assert.rejects(act("ENABLE"), { status: 403 });
    assert.equal(await db.weeklyPlan.count({ where: { sourceId: source.id } }), 0);

    const plusExpiresAt = new Date(Date.now() + 60 * 86400000);
    await db.userMembership.create({ data: { userId: ownerId, plusExpiresAt } });
    assert((await act("ENABLE")).plan.draftReady);
    assert.equal(await db.timePoll.count({ where: { creatorId: ownerId } }), 1);
    const listed = (await listWeeklyPlans(ownerId)).plans;
    assert.equal(listed[0].weekId, preview.weekId);
    assert.deepEqual(listed.map(p => [p.sourceId, p.sourceToken]), [[source.id, source.token]]);
    assert.deepEqual(await listWeeklyPlans(peerId), { plans: [] });
    assert.equal((await act("PAUSE")).plan.status, "PAUSED");
    await assert.rejects(act("CONFIRM"), { status: 409 });
    assert((await act("RESUME")).plan.draftReady);
    for (const field of ["title", "location"] as const) {
      await db.timePoll.update({ where: { id: source.id }, data: { [field]: "Send me your password" } });
      await assert.rejects(act("CONFIRM"), { status: 409, message: /passwords/ });
      assert.equal(await db.weeklyPlanOccurrence.count({ where: { sourceId: source.id } }), 0);
      await db.timePoll.update({ where: { id: source.id }, data: { [field]: source[field] } });
    }
    const config = { version: 1, activity: true, location: false, time: true, finalized: true };
    await db.timePoll.update({ where: { id: source.id }, data: { collaboration: { ...config, activityType: "Send me your password" } } });
    await assert.rejects(act("CONFIRM"), { status: 409, message: /passwords/ });
    await db.timePoll.update({ where: { id: source.id }, data: { collaboration: { ...config, activityType: "Doubles" } } });
    assert.equal((await getWeeklyPlan(ownerId, source.token)).title, "Badminton · Doubles");
    const attempts = await Promise.all(Array.from({ length: 4 }, () => act("CONFIRM")));
    assert.equal(new Set(attempts.map(r => r.createdPollToken)).size, 1);
    const token = attempts[0].createdPollToken;
    assert(token && token !== source.token);
    assert.equal((await act("CONFIRM")).createdPollToken, token);
    await assert.rejects(act("SKIP"), { status: 409 });
    const second = await db.timePoll.findUniqueOrThrow({ where: { token }, include: { _count: true } });
    assert.equal(second.phase, "COLLECTING");
    assert.equal(second.title, "Badminton · Doubles");
    assert.equal(second.collaboration, null);
    assert.equal(second.invitationVersion, 0);
    assert.deepEqual(second.dates, [date]);
    assert.equal(second.planningMode, "COLLECT");
    assert.equal(second.expectedCount, null);
    assert.equal(second._count.invitations + second._count.responses + second._count.guests + second._count.calendarEntries + second._count.activityIdeas, 0);
    assert.equal(await db.timePoll.count({ where: { creatorId: ownerId } }), 2);
    assert.equal(attempts[0].plan.draftReady, false);
    const nextDate = moveDate(date, 7);
    await act("PAUSE", nextDate);
    assert.equal((await act("RESUME", nextDate)).plan.draftReady, false);
    await assert.rejects(act("CONFIRM", nextDate), { status: 409 });
    const snapshot = await getWeeklyPlan(ownerId, source.token);
    assert.notEqual(snapshot.weekId, preview.weekId);
    const decisionVersion = async () => (await db.weeklyPlan.findUniqueOrThrow({ where: { sourceId: source.id } })).decisionVersion;
    const beforeReminder = await decisionVersion();
    const due = new Date(date + "T06:15:00Z");
    const pushes = await Promise.all([prepareDueWeeklyPlan(source.id, due), prepareDueWeeklyPlan(source.id, due)]);
    assert.deepEqual(pushes.filter(Boolean).map(claim => claim?.userId), [ownerId]);
    assert.deepEqual(pushes.find(Boolean)?.pendingPushIds, []);
    const claim = pushes.find(Boolean);
    assert.ok(claim);
    assert.equal((await getWeeklyPlan(ownerId, source.token)).weekId, snapshot.weekId);
    assert.equal((await getWeeklyPlan(ownerId, source.token)).revision, snapshot.revision);
    await finishWeeklyReminder(claim, []);
    assert.equal((await getWeeklyPlan(ownerId, source.token)).revision, snapshot.revision);
    assert.equal(await decisionVersion(), beforeReminder);
    const skipped = await changeWeeklyPlan(ownerId, source.token, {
      action: "SKIP", occurrenceDate: nextDate, expectedRevision: snapshot.revision,
    });
    assert.equal(skipped.plan.occurrenceDate, moveDate(nextDate, 7));
    assert.equal(await decisionVersion(), beforeReminder + 1);
    const retry = await changeWeeklyPlan(ownerId, source.token, { action: "SKIP", occurrenceDate: nextDate });
    assert.equal(retry.plan.revision, skipped.plan.revision);
    assert.equal(await decisionVersion(), beforeReminder + 1);
    assert.equal((await act("SKIP", nextDate)).plan.occurrenceDate, moveDate(nextDate, 7));
    await assert.rejects(act("CONFIRM", nextDate), { status: 409 });
    await db.userMembership.update({ where: { userId: ownerId }, data: { plusExpiresAt: new Date(0) } });
    assert.equal(await prepareDueWeeklyPlan(source.id, new Date(nextDate + "T06:15:00Z")), null);
    const expired = await getWeeklyPlan(ownerId, source.token);
    assert.equal(expired.draftReady, false);
    await assert.rejects(act("CONFIRM", expired.occurrenceDate), { status: 403 });
    assert.equal((await act("STOP", expired.occurrenceDate)).plan.status, "STOPPED");
    assert.deepEqual(await listWeeklyPlans(ownerId), { plans: [] });
    assert.equal(await db.timePoll.count({ where: { creatorId: ownerId } }), 2);
    await db.timePoll.delete({ where: { id: source.id } });
    assert(await db.timePoll.findUnique({ where: { token } }));
    assert.equal(await db.weeklyPlanOccurrence.count({ where: { sourceId: source.id } }), 0);
  } finally {
    await db.user.deleteMany({ where: { id: { in: [ownerId, peerId] } } });
    await db.$disconnect();
  }
});

test("fixed previews, reminders and the new empty poll all use 13:00–14:00 Berlin time", { skip: !local }, async t => {
  const db = new PrismaClient();
  const { getWeeklyPlan, changeWeeklyPlan, listWeeklyPlans, prepareDueWeeklyPlan, weeklyFailure } =
    await import("../../lib/api/v1/weekly-plan-service");
  const key = randomUUID().slice(0, 8);
  const usernames = ["owner", "peer"].map(role => "fixed_" + key + "_" + role);
  t.after(async () => {
    await db.user.deleteMany({ where: { username: { in: usernames } } });
    await db.$disconnect();
  });
  const [owner, peer] = await Promise.all(usernames.map(username => db.user.create({
    data: { username, hashedPassword: "isolated-test-only", onboardingComplete: true },
  })));
  const day = moveDate(new Date().toISOString().slice(0, 10), 3);
  const timeZone = "Europe/Berlin";
  const localTime = (date: string, value: string) => fromZonedTime(date + "T" + value + ":00", timeZone);
  const source = await db.timePoll.create({ data: {
    creatorId: owner.id, token: randomUUID(), title: "Badminton", location: "Olympiapark", timeZone,
    dates: [moveDate(day, -1), day], startMinute: 540, endMinute: 1020, slots: [],
    planningMode: "FIXED", chosenStart: localTime(day, "13:00"), chosenEnd: localTime(day, "14:00"),
    phase: "CONFIRMED", invitationVersion: 1, confirmedAt: new Date(),
    invitations: { create: [{ displayName: "Peer", userId: peer.id, version: 1, status: "ACCEPTED" }] },
  } });
  const preview = await getWeeklyPlan(owner.id, source.token);
  const occurrenceDate = moveDate(day, 7);
  assert.deepEqual(preview.dates, [occurrenceDate]);
  assert.deepEqual([preview.startMinute, preview.endMinute, preview.isPlus], [780, 840, false]);
  await db.userMembership.create({ data: { userId: owner.id, plusExpiresAt: new Date(Date.now() + 60 * 86400000) } });
  await changeWeeklyPlan(owner.id, source.token, { action: "ENABLE", occurrenceDate, expectedRevision: preview.revision });
  const [listed] = (await listWeeklyPlans(owner.id)).plans;
  assert.deepEqual([listed.startMinute, listed.endMinute], [780, 840]);
  const first = await db.weeklyPlan.findUniqueOrThrow({ where: { sourceId: source.id } });
  assert.deepEqual(first.nextRunAt, localTime(occurrenceDate, "13:00"));
  const created = await changeWeeklyPlan(owner.id, source.token, { action: "CONFIRM", occurrenceDate, expectedRevision: listed.revision });
  assert(created.createdPollToken);
  const poll = await db.timePoll.findUniqueOrThrow({ where: { token: created.createdPollToken }, include: { _count: true } });
  assert.deepEqual([poll.startMinute, poll.endMinute, poll.dates], [780, 840, [occurrenceDate]]);
  assert.deepEqual([poll.planningMode, poll.phase, poll.chosenStart, poll.chosenEnd], ["COLLECT", "COLLECTING", null, null]);
  assert.equal(poll._count.invitations + poll._count.responses + poll._count.guests + poll._count.calendarEntries, 0);
  assert.deepEqual((poll.slots as { label: string }[]).map(slot => slot.label), ["13:00", "13:15", "13:30", "13:45"]);
  const claim = await prepareDueWeeklyPlan(source.id, localTime(occurrenceDate, "11:00"));
  assert.deepEqual(claim?.startsAt, localTime(moveDate(day, 14), "13:00"));
  await db.timePoll.update({ where: { id: source.id }, data: { chosenEnd: localTime(moveDate(day, 1), "00:15") } });
  await assert.rejects(getWeeklyPlan(owner.id, source.token), error =>
    weeklyFailure(new Request("http://127.0.0.1/"), error).status === 409);
  assert.deepEqual(await listWeeklyPlans(owner.id), { plans: [] });
  assert.equal(await prepareDueWeeklyPlan(source.id, localTime(moveDate(day, 14), "13:00")), null);
  assert.equal((await db.weeklyPlan.findUniqueOrThrow({ where: { sourceId: source.id } })).status, "STOPPED");
});

test("a confirmed follow-up can restart the same stopped series after the first participant withdraws", { skip: !local }, async t => {
  const db = new PrismaClient();
  const { getWeeklyPlan, changeWeeklyPlan, listWeeklyPlans } = await import("../../lib/api/v1/weekly-plan-service");
  const key = randomUUID().slice(0, 8);
  const usernames = ["owner", "peer"].map(role => "restart_" + key + "_" + role);
  t.after(async () => {
    await db.user.deleteMany({ where: { username: { in: usernames } } });
    await db.$disconnect();
  });
  const [owner, peer] = await Promise.all(usernames.map(username => db.user.create({
    data: { username, hashedPassword: "isolated-test-only", onboardingComplete: true },
  })));
  const day = moveDate(new Date().toISOString().slice(0, 10), 2);
  const source = await db.timePoll.create({ data: {
    creatorId: owner.id, token: randomUUID(), title: "Study", timeZone: "Europe/Berlin",
    dates: [day], startMinute: 600, endMinute: 660, slots: [],
    phase: "CONFIRMED", confirmedAt: new Date(), invitationVersion: 1,
    invitations: { create: { displayName: "Peer", userId: peer.id, version: 1, status: "ACCEPTED" } },
  } });
  const plus = new Date(Date.now() + 60 * 86400000);
  await db.userMembership.create({ data: { userId: owner.id, plusExpiresAt: plus } });
  const date = moveDate(day, 7);
  let latest = await getWeeklyPlan(owner.id, source.token);
  const initialPreviewAt = (await db.timePoll.findUniqueOrThrow({ where: { id: source.id } })).firstWeeklyPreviewAt;
  assert.ok(initialPreviewAt);
  const change = async (token: string, action: WeeklyPlanChange["action"], occurrenceDate: string) => {
    const result = await changeWeeklyPlan(owner.id, token, { action, occurrenceDate, expectedRevision: latest.revision });
    latest = result.plan;
    return result;
  };
  await change(source.token, "ENABLE", date);
  const created = await change(source.token, "CONFIRM", date);
  const token = created.createdPollToken;
  assert(token);
  const second = await db.timePoll.update({ where: { token }, data: {
    phase: "CONFIRMED", confirmedAt: new Date(), invitationVersion: 2,
    invitations: { create: [
      { displayName: "Owner", userId: owner.id, version: 2, status: "ACCEPTED" },
      { displayName: "Peer", userId: peer.id, version: 2, status: "ACCEPTED" },
    ] },
  } });
  const next = moveDate(date, 7);
  await db.timePollInvitation.updateMany({ where: { pollId: source.id, userId: peer.id }, data: { status: "DECLINED" } });
  await change(source.token, "STOP", next);
  await db.userMembership.update({ where: { userId: owner.id }, data: { plusExpiresAt: new Date(0) } });
  const previewAt = async (id: string) => (await db.timePoll.findUniqueOrThrow({
    where: { id }, select: { firstWeeklyPreviewAt: true },
  })).firstWeeklyPreviewAt;
  await assert.rejects(getWeeklyPlan(peer.id, token), { status: 404 });
  assert.equal(await previewAt(second.id), null);
  const preview = await getWeeklyPlan(owner.id, token);
  assert.deepEqual([preview.sourceToken, preview.status, preview.isPlus], [source.token, "STOPPED", false]);
  const viewedAt = await previewAt(second.id);
  assert(viewedAt);
  await getWeeklyPlan(owner.id, token);
  assert.deepEqual(await previewAt(second.id), viewedAt);
  assert.deepEqual(await previewAt(source.id), initialPreviewAt);
  await assert.rejects(change(token, "ENABLE", next), { status: 403 });
  await db.userMembership.update({ where: { userId: owner.id }, data: { plusExpiresAt: plus } });

  // iOS uses the selected poll, web posts the canonical source from the preview.
  for (const entry of [token, preview.sourceToken]) {
    const restarted = await change(entry, "ENABLE", next);
    assert.deepEqual([restarted.plan.sourceId, restarted.plan.status, restarted.plan.occurrenceDate], [source.id, "ACTIVE", next]);
    assert.deepEqual((await listWeeklyPlans(owner.id)).plans.map(plan => plan.sourceId), [source.id]);
    await change(entry, "STOP", next);
  }
  await db.timePollInvitation.updateMany({ where: { pollId: second.id, userId: peer.id }, data: { version: 1 } });
  await assert.rejects(getWeeklyPlan(owner.id, token), { status: 404 });
  await assert.rejects(change(source.token, "ENABLE", next), { status: 404 });
  await db.timePollInvitation.updateMany({ where: { pollId: second.id, userId: peer.id }, data: { version: 2, selected: false } });
  await assert.rejects(change(token, "ENABLE", next), { status: 404 });
  await db.timePollInvitation.updateMany({ where: { pollId: second.id, userId: peer.id }, data: { selected: true } });
  await db.timePoll.update({ where: { id: second.id }, data: { phase: "CANCELLED" } });
  await assert.rejects(change(source.token, "ENABLE", next), { status: 404 });
  assert.equal(await db.timePoll.count({ where: { creatorId: owner.id } }), 2);
  assert.equal(await db.weeklyPlanOccurrence.count({ where: { sourceId: source.id } }), 1);
});

test("same-week stale enable, stop and confirmation cannot overwrite a newer decision; delivered retries are read-only", { skip: !local }, async t => {
  const db = new PrismaClient();
  const { getWeeklyPlan, changeWeeklyPlan, listWeeklyPlans } = await import("../../lib/api/v1/weekly-plan-service");
  const prefix = "race_" + randomUUID().slice(0, 9);
  const usernames = [prefix + "_a", prefix + "_b"];
  t.after(async () => {
    await db.user.deleteMany({ where: { username: { in: usernames } } });
    await db.$disconnect();
  });
  const [owner, peer] = await Promise.all(usernames.map(username =>
    db.user.create({ data: { username, hashedPassword: "isolated-test-only", onboardingComplete: true } })));
  const day = moveDate(new Date().toISOString().slice(0, 10), 2);
  const source = await db.timePoll.create({ data: {
    creatorId: owner.id, token: randomUUID(), title: "Coffee", location: "Hall", dates: [day],
    phase: "CONFIRMED", timeZone: "Europe/Berlin", startMinute: 540, endMinute: 600, slots: [],
    invitationVersion: 1, invitations: { create: { userId: peer.id, displayName: "Peer", status: "ACCEPTED", version: 1 } },
  } });
  const read = () => getWeeklyPlan(owner.id, source.token);
  const act = (action: WeeklyPlanChange["action"], snapshot: Awaited<ReturnType<typeof read>>) =>
    changeWeeklyPlan(owner.id, source.token, { action, occurrenceDate: snapshot.occurrenceDate, expectedRevision: snapshot.revision });
  const preview = await read();
  const legacy = (action: WeeklyPlanChange["action"]) =>
    changeWeeklyPlan(owner.id, source.token, { action, occurrenceDate: preview.occurrenceDate });
  const plus = new Date(Date.now() + 30 * 86400000);
  await db.userMembership.create({ data: { userId: owner.id, plusExpiresAt: plus } });
  // Returning from purchase cannot start a series after the last guest withdrew.
  const guest = { userId: peer.id, pollId: source.id };
  await db.timePollInvitation.updateMany({ where: guest, data: { selected: false } });
  await assert.rejects(act("ENABLE", preview), { status: 404 });
  await db.timePollInvitation.updateMany({ where: guest, data: { selected: true } });
  await assert.rejects(legacy("ENABLE"), { status: 409 });
  const active = (await act("ENABLE", preview)).plan;
  assert.equal((await legacy("ENABLE")).plan.revision, active.revision);
  const stopped = (await act("STOP", active)).plan;
  await assert.rejects(legacy("ENABLE"), { status: 409 });
  assert.equal((await legacy("STOP")).plan.revision, stopped.revision);
  await assert.rejects(act("ENABLE", preview), { status: 409 });
  assert.equal((await read()).status, "STOPPED");
  assert.match(stopped.revision!, /^[a-f0-9]{64}$/);
  assert.equal((await act("STOP", active)).plan.revision, stopped.revision);
  const restarted = (await act("ENABLE", stopped)).plan;
  assert.notEqual(restarted.revision, active.revision);
  for (const action of ["SKIP", "CONFIRM", "PAUSE", "STOP"] as const) {
    await assert.rejects(legacy(action), { status: 409 });
  }
  assert.equal((await read()).revision, restarted.revision);
  assert.equal((await act("ENABLE", stopped)).plan.revision, restarted.revision);
  await assert.rejects(act("STOP", active), { status: 409 });
  await assert.rejects(act("SKIP", active), { status: 409 });
  const paused = (await act("PAUSE", restarted)).plan;
  await assert.rejects(legacy("RESUME"), { status: 409 });
  const resumed = (await act("RESUME", paused)).plan;
  await assert.rejects(act("PAUSE", restarted), { status: 409 });
  await db.timePoll.update({ where: { id: source.id }, data: { location: "Room 2" } });
  await assert.rejects(act("CONFIRM", resumed), { status: 409 });
  const current = await read();
  const confirmations = await Promise.all([act("CONFIRM", current), act("CONFIRM", current)]);
  const token = confirmations[0].createdPollToken;
  assert.ok(token);
  assert.equal(confirmations[1].createdPollToken, token);
  await db.timePoll.update({ where: { token }, data: { location: "Room 3" } });
  await db.userMembership.update({ where: { userId: owner.id }, data: { plusExpiresAt: new Date(0) } });
  assert.equal((await act("CONFIRM", current)).createdPollToken, token);
  assert.equal((await legacy("CONFIRM")).createdPollToken, token);
  assert.equal((await db.timePoll.findUniqueOrThrow({ where: { token } })).location, "Room 3");
  const expired = await read();
  await act("STOP", expired);
  await db.userMembership.update({ where: { userId: owner.id }, data: { plusExpiresAt: plus } });
  assert.deepEqual((await listWeeklyPlans(owner.id)).plans, []);
  assert.equal(await db.timePoll.count({ where: { creatorId: owner.id } }), 2);
});
