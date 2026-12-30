import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { invitationEditorDefaults } from "../../lib/time-polls/browser-types";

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

test("the last 45 minutes before Cairo skips midnight can be invited, confirmed and published", { skip: !local }, async t => {
  const { createTimePoll, saveTimePollResponse, sendPollInvitations, respondPollInvitation, publishPollPlan } =
    await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const users: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  });
  for (const role of ["host", "friend"]) {
    const user = await db.user.create({ data: {
      username: "test_gap_" + role + "_" + randomUUID().slice(0, 7), hashedPassword: "unused", onboardingComplete: true,
    } });
    users.push(user.id);
  }
  const [host, friend] = users;
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-04-20T12:00Z") });
  const input = {
    title: "Late dinner", timeZone: "Africa/Cairo", dates: ["2027-04-29"],
    startMinute: 1380, endMinute: 1425, expectedCount: 2, durationMinutes: 45,
  };
  // The missing midnight is still invalid as a manually selected endpoint.
  await assert.rejects(createTimePoll(host, { ...input, endMinute: 1440 }, origin), { status: 422 });
  const { token, supportReference: timePollId } = await createTimePoll(host, input, origin);
  const answered = await saveTimePollResponse(token, friend, { displayName: "Jo", slotIds: [0, 1, 2] }, origin);
  const peer = answered.participants.find(p => p.isMe);
  assert.ok(peer);
  const start = "2027-04-29T21:00:00.000Z", end = "2027-04-29T21:45:00.000Z";
  const sent = await sendPollInvitations(token, host, { version: 0, start, end, attendeeIds: [peer.id], linkJoinOpen: false }, origin);
  const version = sent.invitationVersion;
  await respondPollInvitation(token, friend, { version, status: "ACCEPTED" }, origin);
  await publishPollPlan(token, host, version, origin);
  const entries = await db.calendarEntry.findMany({ where: { timePollId } });
  assert.deepEqual(entries.map(row => row.userId).sort(), [...users].sort());
  for (const row of entries) {
    assert.equal(row.startAt.toISOString(), start);
    assert.equal(row.endAt.toISOString(), end);
  }
});

test("saving or clearing one choice group leaves the other group intact", { skip: !local }, async t => {
  const { createTimePoll, savePollPreferences, renameTimePollParticipant } = await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const owner = await db.user.create({ data: { username: "test_choices_" + randomUUID().slice(0, 8), hashedPassword: "unused" } });
  t.after(async () => {
    await db.user.delete({ where: { id: owner.id } });
    await db.$disconnect();
  });
  const { token, collaboration } = await createTimePoll(owner.id, {
    title: "Meet up", timeZone: "UTC", dates: [new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)],
    startMinute: 540, endMinute: 720,
    collaboration: { time: true, location: true, activity: true, activityOptions: ["Study"], locationOptions: ["Library"] },
  }, origin);
  const activity = collaboration!.options.find(x => x.kind === "ACTIVITY")!.id;
  const place = collaboration!.options.find(x => x.kind === "LOCATION")!.id;
  const save = (optionIds: string[], optionKinds?: ("ACTIVITY" | "LOCATION")[]) =>
    savePollPreferences(token, owner.id, { optionIds, optionKinds }, origin);
  const selected = async () => (await db.timePollActivityInterest.findMany({ where: { userId: owner.id } })).map(item => item.ideaId).sort();
  await Promise.all([save([place], ["LOCATION"]), save([activity], ["ACTIVITY"])]);
  await renameTimePollParticipant(token, owner.id, "Renamed", origin);
  const timed = await savePollPreferences(token, owner.id, { optionIds: [], optionKinds: [], slotIds: [1] }, origin);
  assert.equal(timed.myDisplayName, "Renamed");
  await assert.rejects(save([activity], ["LOCATION"]), { status: 422 });
  await assert.rejects(save([place], []), { status: 422 });
  await save([], []);
  assert.deepEqual(await selected(), [activity, place].sort());
  await save([], ["ACTIVITY"]);
  assert.deepEqual(await selected(), [place]);
  await save([activity]);
  assert.deepEqual(await selected(), [activity]);
  await save([]);
  assert.deepEqual(await selected(), []);
});

test("editing one plan field or saving availability preserves changes from another device", { skip: !local }, async t => {
  const { createTimePoll, updateTimePollDetails, saveTimePollResponse, renameTimePollParticipant } = await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const { id } = await db.user.create({ data: {
    username: "test_edit_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
  } });
  t.after(async () => {
    await db.user.delete({ where: { id } });
    await db.$disconnect();
  });
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const { token } = await createTimePoll(id, {
    title: "Study", location: "Library", timeZone: "UTC", dates: [day], startMinute: 540, endMinute: 720,
    chooseActivityTogether: true,
  }, origin);
  await updateTimePollDetails(token, id, { location: "West Hall" }, origin);
  const renamed = await updateTimePollDetails(token, id, { title: "Chess" }, origin);
  assert.equal(renamed.location, "West Hall");
  const edited = await updateTimePollDetails(token, id, { location: "" }, origin);
  assert.equal(edited.title, "Chess");
  assert.equal(edited.location, null);
  const poll = await db.timePoll.findUniqueOrThrow({ where: { token } });
  assert.equal(poll.activityTopic, "Chess");
  const guestId = (await db.timePollGuest.create({ data: { pollId: poll.id, credentialHash: randomUUID(), displayName: "Guest" } })).id;
  for (const actor of [id, { guestId }]) {
    await saveTimePollResponse(token, actor, { slotIds: [1], displayName: "Old" }, origin);
    await renameTimePollParticipant(token, actor, "New", origin);
    const saved = await saveTimePollResponse(token, actor, {
      displayName: "Old", slotIds: [2], ...(typeof actor === "string" ? { preserveDisplayName: true } : {}),
    }, origin);
    assert.deepEqual(saved.mySlotIds, [2]);
    assert.equal(saved.myDisplayName, "New");
  }
  const legacy = await saveTimePollResponse(token, id, { slotIds: [], displayName: "Legacy" }, origin);
  assert.equal(legacy.myDisplayName, "Legacy");
});

test("closing link admission and moving a poll preserve the roster and its original survey window", { skip: !local }, async t => {
  const { createTimePoll, getTimePoll, renameTimePollParticipant, sendPollInvitations, respondPollInvitation, publishPollPlan } = await import("../../lib/api/v1/time-poll-service");
  const { getWeeklyPlan } = await import("../../lib/api/v1/weekly-plan-service");
  const db = new PrismaClient();
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const role of ["creator", "peer", "other"]) {
    const row = await db.user.create({ data: {
      username: "test_roster_" + role + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
    } });
    ids.push(row.id);
  }
  const [creatorId, peerId, otherId] = ids;
  const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const input = { title: "Study", timeZone: "UTC", dates: [day], startMinute: 540, endMinute: 720 };
  await assert.rejects(createTimePoll(creatorId, { ...input, dates: ["2020-01-01"] }, origin), { status: 422 });
  assert.equal(await db.timePoll.count({ where: { creatorId } }), 0);
  const later = new Date(Date.parse(day) + 2 * 86_400_000).toISOString().slice(0, 10);
  const collecting = await createTimePoll(creatorId, { ...input, dates: [later, day, day], expectedCount: 3 }, origin);
  assert.deepEqual(collecting.dates, [day, later]);
  assert.deepEqual([...new Set(collecting.slots.map(slot => slot.date))], [day, later]);
  assert.equal(collecting.slots.length, 24);
  const { token } = collecting;
  const editor = invitationEditorDefaults(collecting);
  assert.deepEqual(editor, { open: true, limit: 3 });
  const { id: pollId } = await db.timePoll.findUniqueOrThrow({ where: { token } });
  const guestId = (await db.timePollGuest.create({ data: { pollId, credentialHash: randomUUID(), displayName: "Guest" } })).id;
  const attendeeIds = [];
  for (const userId of [peerId, otherId]) {
    const { id } = await db.timePollResponse.create({ data: { pollId, userId, slotIds: [0], displayName: "Peer" } });
    attendeeIds.push(id);
  }
  const schedule = { start: day + "T10:00:00Z", end: day + "T11:00:00Z" };
  const invited = await sendPollInvitations(token, creatorId, {
    ...schedule, version: 0, attendeeIds, linkJoinOpen: editor.open, linkParticipantCount: editor.limit ?? 20,
  }, origin);
  assert.equal(invited.linkJoinOpen, true);
  assert.equal(invited.expectedCount, 3);
  await assert.rejects(respondPollInvitation(token, { guestId }, { status: "ACCEPTED", version: 1 }, origin), { status: 409 });
  assert.equal(invited.planningMode, "COLLECT");
  const one = [attendeeIds[0]];
  const revision = { ...schedule, version: 1, attendeeIds: one, linkJoinOpen: false };
  await assert.rejects(sendPollInvitations(token, creatorId, { ...revision, previousAttendeeIds: one }, origin), { status: 409 });
  await sendPollInvitations(token, creatorId, { ...revision, previousAttendeeIds: attendeeIds }, origin);
  const snapshot = await getTimePoll(token, creatorId, origin);
  assert.equal(snapshot.linkJoinOpen, false);
  assert.deepEqual(invitationEditorDefaults(snapshot), { open: false, limit: 3 });
  assert.deepEqual(snapshot.invitees?.filter(p => !p.isMe && p.selected).map(p => p.id), one);
  const accept = (actor: string | { guestId: string }, version: number) =>
    respondPollInvitation(token, actor, { status: "ACCEPTED", version }, origin);
  await assert.rejects(accept(otherId, 1), { status: 409 });
  await assert.rejects(accept(otherId, 2), { status: 403 });
  await assert.rejects(accept({ guestId }, 2), { status: 403 });
  await accept(peerId, 2);
  await assert.rejects(sendPollInvitations(token, creatorId, { ...schedule, version: 2, attendeeIds: one, linkParticipantCount: 6 }, origin), { status: 409 });
  const moved = await sendPollInvitations(token, creatorId, { ...revision, start: day + "T10:30:00Z", version: 2, previousAttendeeIds: one }, origin);
  assert.equal(moved.invitations.find(p => !p.isMe)?.status, "INVITED");
  assert.deepEqual(moved.invitees?.filter(p => !p.isMe && p.selected).map(p => p.id), one);
  await assert.rejects(accept(otherId, 3), { status: 403 });
  await accept(peerId, 3);
  // Returning to the original clock time must not revive the old RSVP or
  // substitute an excluded namesake when that person changes their name.
  await renameTimePollParticipant(token, otherId, "A Peer", origin);
  const back = await sendPollInvitations(token, creatorId, { ...revision, version: 3, previousAttendeeIds: one }, origin);
  assert.equal(back.chosenStart, new Date(schedule.start).toISOString());
  assert.equal(back.invitations.find(p => !p.isMe)?.status, "INVITED");
  assert.deepEqual(back.invitees?.filter(p => !p.isMe && p.selected).map(p => p.id), one);
  await assert.rejects(accept(peerId, 2), { status: 409 });
  await assert.rejects(accept(otherId, 4), { status: 403 });
  await accept(peerId, 4);
  await publishPollPlan(token, creatorId, 4, origin);
  const weekly = await getWeeklyPlan(creatorId, token);
  assert.deepEqual([weekly.startMinute, weekly.endMinute], [540, 720]);
  await assert.rejects(accept({ guestId }, 4), { status: 403 });
  assert.deepEqual((await db.calendarEntry.findMany({ where: { timePollId: pollId } })).map(row => row.userId).sort(), [creatorId, peerId].sort());
});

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
    startMinute: 600, endMinute: 720, slots: [], phase: "INVITING", planningMode: "FIXED", linkJoinOpen: true, expectedCount: 2,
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

  const leave = () => respondPollInvitation(token, peerId, { status: "DECLINED", version: 2 }, origin);
  await leave();
  assert.deepEqual(await calendars(), [creatorId]);
  await accept(peerId);
  assert.deepEqual(await calendars(), [creatorId, peerId].sort());
  await leave();
  const contenders = await Promise.allSettled([accept(peerId), accept({ guestId })]);
  assert.equal(contenders.filter(r => r.status === "fulfilled").length, 1);
  const rejected = contenders.find(r => r.status === "rejected");
  assert.equal(rejected?.reason.status, 409);
  assert.deepEqual(await calendars(), contenders[0].status === "fulfilled" ? [creatorId, peerId].sort() : [creatorId]);
  assert.equal(await db.timePollInvitation.count({
    where: { pollId: poll.id, selected: true, version: 2, status: "ACCEPTED" },
  }), 2);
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

test("publishing, two-device retries and a late acceptance racing cancellation keep exactly one calendar per attendee", { skip: !local }, async t => {
  const { createTimePoll, publishPollPlan, cancelPollPlan, respondPollInvitation } = await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const role of ["creator", "peer", "other"]) {
    ids.push((await db.user.create({ data: {
      username: "test_race_" + role + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
    } })).id);
  }
  const [creatorId, peer, other] = ids;
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const { token } = await createTimePoll(creatorId, {
    title: "Court", timeZone: "UTC", dates: [day], startMinute: 540, endMinute: 600, durationMinutes: 60,
    planningMode: "FIXED", fixedStart: day + "T09:00:00.000Z", expectedCount: 2,
  }, origin);
  const { id: timePollId } = await db.timePoll.findUniqueOrThrow({ where: { token } });
  const reply = (actor: string, status: "ACCEPTED" | "DECLINED") =>
    respondPollInvitation(token, actor, { status, version: 1 }, origin);
  const calendars = async () => (await db.calendarEntry.findMany({ where: { timePollId } })).map(row => row.userId).sort();
  const publish = () => publishPollPlan(token, creatorId, 1, origin);
  const cancel = () => cancelPollPlan(token, creatorId, 1, origin);

  await Promise.all([publish(), reply(peer, "ACCEPTED"), reply(peer, "ACCEPTED"), publish()]);
  assert.deepEqual(await calendars(), [creatorId, peer].sort());
  await assert.rejects(reply(other, "ACCEPTED"), { status: 409 });

  await Promise.all([reply(peer, "DECLINED"), reply(peer, "DECLINED")]);
  assert.deepEqual(await calendars(), [creatorId]);
  await reply(other, "ACCEPTED");
  // A lost withdrawal receipt must not reopen or evict the replacement.
  await reply(peer, "DECLINED");
  await assert.rejects(reply(peer, "ACCEPTED"), { status: 409 });
  assert.deepEqual(await calendars(), [creatorId, other].sort());

  await reply(other, "DECLINED");
  const [racingReply, cancellation] = await Promise.allSettled([reply(peer, "ACCEPTED"), cancel()]);
  assert.equal(cancellation.status, "fulfilled");
  if (racingReply.status === "rejected") assert.equal(racingReply.reason.status, 409);
  await cancel();
  await assert.rejects(reply(other, "ACCEPTED"), { status: 409 });
  await assert.rejects(publish(), { status: 409 });
  assert.equal((await db.timePoll.findUniqueOrThrow({ where: { token } })).phase, "CANCELLED");
  assert.deepEqual(await calendars(), []);
});

test("stale replies in the same invitation version cannot restore or remove a calendar seat", { skip: !local }, async t => {
  const { createTimePoll, getTimePoll, publishPollPlan, respondPollInvitation } = await import("../../lib/api/v1/time-poll-service");
  const db = new PrismaClient();
  const ids: string[] = [];
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const role of ["creator", "peer", "other"]) {
    ids.push((await db.user.create({ data: {
      username: "test_reply_" + role + "_" + randomUUID().slice(0, 8), hashedPassword: "unused", onboardingComplete: true,
    } })).id);
  }
  const [creator, peer, other] = ids;
  const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const { token } = await createTimePoll(creator, {
    title: "Court", timeZone: "UTC", dates: [day], startMinute: 540, endMinute: 600, durationMinutes: 60,
    planningMode: "FIXED", fixedStart: day + "T09:00:00.000Z", expectedCount: 3,
  }, origin);
  await publishPollPlan(token, creator, 1, origin);
  const { id: timePollId } = await db.timePoll.findUniqueOrThrow({ where: { token } });
  const calendars = async (...attendees: string[]) => {
    const rows = await db.calendarEntry.findMany({ where: { timePollId },
      select: { userId: true, companions: { select: { userId: true } } } });
    attendees.sort();
    assert.deepEqual(rows.map(row => row.userId).sort(), attendees);
    for (const row of rows) {
      assert.deepEqual(row.companions.map(person => person.userId).sort(), attendees.filter(id => id !== row.userId));
    }
  };
  const revision = async (actor: string) => (await getTimePoll(token, actor, origin)).myReplyRevision;
  const reply = (actor: string, status: "ACCEPTED" | "DECLINED", expectedReplyRevision: string) =>
    respondPollInvitation(token, actor, { version: 1, status, expectedReplyRevision }, origin);

  // Both devices see an empty seat. One request arrives after a newer withdrawal.
  const otherStart = await revision(other);
  const join = () => reply(peer, "ACCEPTED", "none");
  const accepted = await join();
  const acceptedRevision = accepted.myReplyRevision;
  assert.ok(acceptedRevision);
  const leave = () => reply(peer, "DECLINED", acceptedRevision);
  const withdrawn = await leave();
  await calendars(creator);
  const [lateJoin] = await Promise.allSettled([join()]);
  await calendars(creator);
  assert.equal(lateJoin.status, "rejected");
  assert.equal(lateJoin.reason.status, 409);

  // A repeated withdrawal is a lost receipt. Other participants can still use their own snapshots.
  assert.equal(otherStart, "none");
  assert.notEqual(accepted.myReplyRevision, withdrawn.myReplyRevision);
  assert.equal((await leave()).myReplyRevision, withdrawn.myReplyRevision);
  await reply(other, "ACCEPTED", otherStart);
  const refreshed = await revision(peer);
  assert.ok(refreshed);
  assert.equal(refreshed, withdrawn.myReplyRevision);
  const rejoined = await reply(peer, "ACCEPTED", refreshed);
  await calendars(creator, peer, other);
  const [lateLeave] = await Promise.allSettled([leave()]);
  await calendars(creator, peer, other);
  assert.equal(lateLeave.status, "rejected");
  assert.equal(lateLeave.reason.status, 409);
  assert.notEqual(rejoined.myReplyRevision, accepted.myReplyRevision);
  assert.equal(await revision(peer), rejoined.myReplyRevision);

  // Older clients omit the revision and keep their original response contract.
  await respondPollInvitation(token, other, { version: 1, status: "DECLINED" }, origin);
  await calendars(creator, peer);
});
