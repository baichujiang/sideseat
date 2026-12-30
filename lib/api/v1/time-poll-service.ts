import "server-only";

import type { Prisma, TimePoll } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { v1Error } from "@/lib/api/v1/http";
import { collectionTimeError, buildPollSlots, isPollInvitationWindow, createTimePollSchema, saveTimePollResponseSchema, summarizePoll, sendPollInvitationsSchema, respondPollInvitationSchema, suggestPollActivitySchema, updateTimePollDetailsSchema, pollActivityInterestSchema, suggestPollOptionSchema, pollOptionInterestSchema, pollPreferencesSchema, type PollSlot } from "@/lib/time-polls/domain";
import { readPollCollaboration, pollOptionIsOpen, type PollOptionKind } from "@/lib/time-polls/collaboration";
import { hasPlanningBlock, lockPollPlan } from "@/lib/time-polls/planning";
import { timePollExpiresAt, timePollPhase } from "@/lib/time-polls/lifecycle";
import { schedulePollInvitationNotification, schedulePublishedPollNotification, scheduleCancelledPollNotification } from "@/lib/time-polls/notifications";

export class TimePollError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function blockedUserIds(userId: string, db: Prisma.TransactionClient = prisma) {
  const blocks = await db.block.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] }, select: { blockerId: true, blockedId: true } });
  return blocks.map((block) => block.blockerId === userId ? block.blockedId : block.blockerId);
}

export type TimePollActor = string | { guestId: string };

function accountId(actor: TimePollActor | null) { return typeof actor === "string" ? actor : null; }
function isActor(person: { userId: string | null; guestId: string | null }, actor: TimePollActor | null) {
  return typeof actor === "string" ? person.userId === actor : actor !== null && person.guestId === actor.guestId;
}
function identity(person: { userId: string | null; guestId: string | null }) { return person.userId ? `user:${person.userId}` : `guest:${person.guestId}`; }
function legacyActivity(idea: { kind?: string }) { return idea.kind !== "LOCATION"; }

function activitySummary(poll: { activityTopic: string | null; activityChosenAt: Date | null; activitySelectedId: string | null;
  activityIdeas: { kind?: string; userId: string | null; guestId: string | null; interests: { userId: string | null; guestId: string | null }[] }[] }, actor: TimePollActor | null) {
  const ideas = poll.activityIdeas.filter(legacyActivity);
  return poll.activityTopic ? { topic: poll.activityTopic, isOpen: !poll.activityChosenAt, selectedIdeaId: poll.activitySelectedId,
    ideaCount: ideas.length, hasParticipated: ideas.some(idea => isActor(idea, actor) || idea.interests.some(person => isActor(person, actor))) } : null;
}

async function accessiblePoll(token: string, actor: TimePollActor | null, db: Prisma.TransactionClient = prisma) {
  const userId = accountId(actor);
  const hidden = userId ? await blockedUserIds(userId, db) : [];
  const visible = { OR: [{ userId: null }, { userId: { notIn: hidden } }] };
  const poll = await db.timePoll.findFirst({
    where: { token, creatorId: { notIn: hidden } },
    include: { responses: { where: visible, orderBy: { id: "asc" } }, invitations: { where: visible, orderBy: { id: "asc" } },
      activityIdeas: { where: visible, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { interests: { where: visible, orderBy: { id: "asc" } } } } },
  });
  if (!poll) throw new TimePollError(404, "Plan unavailable.");
  if (actor && typeof actor !== "string" && !await db.timePollGuest.findFirst({ where: { id: actor.guestId, pollId: poll.id } })) {
    throw new TimePollError(403, "This participant session is unavailable. Reopen the shared link.");
  }
  return poll;
}

function replyRevision(row?: { updatedAt: Date }) {
  return row?.updatedAt?.toISOString() ?? "none";
}

// Invitation versions advance on reschedules, but not on edits or publication.
// Ignore updatedAt: replies and other deliveries must not invalidate a review.
export function pollShareRevision(poll: Pick<TimePoll, "id" | "invitationVersion" | "phase" | "title" |
  "location" | "chosenStart" | "chosenEnd" | "timeZone" | "dates" | "startMinute" | "endMinute">) {
  return createHash("sha256").update(JSON.stringify([
    poll.id, poll.invitationVersion, poll.phase, poll.title, poll.location, poll.chosenStart,
    poll.chosenEnd, poll.timeZone, poll.dates, poll.startMinute, poll.endMinute,
  ])).digest("hex");
}

export async function getTimePoll(token: string, actor: TimePollActor | null, appOrigin: string,
  db: Prisma.TransactionClient = prisma) {
  const poll = await accessiblePoll(token, actor, db);
  const userId = accountId(actor);
  const viewer = userId ? await db.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true, nickname: true } }) : null;
  const guest = actor && typeof actor !== "string" ? await db.timePollGuest.findUniqueOrThrow({ where: { id: actor.guestId } }) : null;
  // Anonymous link probes, copy actions and the organizer's own views are
  // not proof of sharing. Avoid reordering the plan or storing viewer details.
  if (!poll.firstSharedAt && actor && poll.creatorId !== userId) {
    await db.$executeRaw`UPDATE "TimePoll" SET "firstSharedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${poll.id} AND "firstSharedAt" IS NULL`;
  }
  const slots = poll.slots as unknown as PollSlot[];
  const legacyGuestIds = poll.creatorId === userId ? new Set((await db.timePollGuest.findMany({
    where: { pollId: poll.id, NOT: { credentialHash: { startsWith: "v2:" } } }, select: { id: true },
  })).map(guest => guest.id)) : null;
  const recoveryStatus = (guestId: string | null) => legacyGuestIds && guestId ? { needsGuestRecovery: legacyGuestIds.has(guestId) } : {};
  const participants = poll.responses.map((response) => ({ id: response.id, displayName: response.displayName, slotIds: response.slotIds, isMe: isActor(response, actor), isGuest: response.guestId !== null, didRespond: true, ...recoveryStatus(response.guestId) }));
  const responders = new Set(poll.responses.map(identity));
  // Delivery survives rescheduling. Consent applies only to the current invitation.
  const currentInvitations = poll.invitations.filter(i => i.version === poll.invitationVersion);
  const invitationSelection = new Map(currentInvitations.map(person => [identity(person), person.selected]));
  const invitees = [...participants.map((person, index) => ({ ...person, selected: invitationSelection.get(identity(poll.responses[index])) ?? false })),
    ...poll.invitations.filter(person => !responders.has(identity(person)))
      .map(person => ({ id: person.id, displayName: person.displayName, slotIds: [] as number[], isMe: isActor(person, actor), isGuest: person.guestId !== null, didRespond: false, selected: person.version === poll.invitationVersion && person.selected, ...recoveryStatus(person.guestId) }))];
  const mine = participants.find((person) => person.isMe);
  const invitation = poll.invitations.find((person) => isActor(person, actor));
  const collaboration = readPollCollaboration(poll.collaboration);
  const preferenceSubmitted = Boolean(collaboration && actor && (mine || invitation?.status === "SHARED"
    || poll.activityIdeas.some(idea => idea.interests.some(person => isActor(person, actor)))));
  return {
    token: poll.token, title: poll.title, timeZone: poll.timeZone, dates: poll.dates,
    // Support can find a plan by this id, which never grants link access.
    supportReference: poll.id,
    ...(userId ? { canReportOrganizer: poll.creatorId !== userId } : {}),
    startMinute: poll.startMinute, endMinute: poll.endMinute, slots, participants,
    ...(poll.creatorId === userId ? {
      invitees, shareRevision: pollShareRevision(poll),
      sharedWithUserIds: poll.invitations.flatMap(person => person.userId && person.userId !== userId ? [person.userId] : []),
    } : {}),
    mySlotIds: mine?.slotIds ?? [], myDisplayName: mine?.displayName ?? invitation?.displayName ?? guest?.displayName ?? (viewer ? viewer.nickname?.trim() || viewer.username : ""),
    didRespond: Boolean(mine), preferenceSubmitted, isOwner: poll.creatorId === userId,
    updatedAt: poll.updatedAt.toISOString(), shareUrl: `${appOrigin}/time-polls/${poll.token}`,
    summary: summarizePoll(slots, participants, poll.durationMinutes, poll.expectedCount),
    location: poll.location, durationMinutes: poll.durationMinutes, expectedCount: poll.expectedCount,
    linkJoinOpen: poll.linkJoinOpen === true,
    ...(poll.creatorId === userId && poll.linkJoinOpen === null ? { needsLinkReview: true } : {}),
    planningMode: poll.planningMode, phase: timePollPhase(poll), expiresAt: timePollExpiresAt(poll)?.toISOString() ?? null, invitationVersion: poll.invitationVersion,
    ...(actor ? { myReplyRevision: replyRevision(invitation?.version === poll.invitationVersion ? invitation : undefined) } : {}),
    chosenStart: poll.chosenStart?.toISOString() ?? null, chosenEnd: poll.chosenEnd?.toISOString() ?? null,
    invitations: currentInvitations.filter(i => i.status !== "SHARED").map((i) => ({ id: i.id, displayName: i.displayName, status: i.status, selected: i.selected, isMe: isActor(i, actor), isGuest: i.guestId !== null, ...recoveryStatus(i.guestId) })),
    activitySelection: poll.activityTopic ? { ...activitySummary(poll, actor), ideas: poll.activityIdeas.filter(legacyActivity).map(idea => ({
      id: idea.id, title: idea.title, location: idea.location, authorName: idea.displayName, isMine: isActor(idea, actor),
      interestedBy: idea.interests.map(person => ({ displayName: person.displayName, isMe: isActor(person, actor) })),
    })) } : null,
    collaboration: collaboration ? { ...collaboration, options: poll.activityIdeas.map(idea => ({
      id: idea.id, kind: idea.kind as PollOptionKind, value: idea.title, authorName: idea.displayName, isMine: isActor(idea, actor),
      interestedBy: idea.interests.map(person => ({ displayName: person.displayName, isMe: isActor(person, actor) })),
    })) } : null,
  };
}

export async function listTimePolls(userId: string, appOrigin: string) {
  const hidden = await blockedUserIds(userId);
  const polls = await prisma.timePoll.findMany({
    where: { creatorId: { notIn: hidden }, OR: [{ creatorId: userId }, { responses: { some: { userId } } }, { invitations: { some: { userId } } },
      { activityIdeas: { some: { OR: [{ userId }, { interests: { some: { userId } } }] } } }] },
    orderBy: { updatedAt: "desc" }, take: 50,
    select: { creatorId: true, invitationVersion: true, token: true, title: true, timeZone: true, dates: true, endMinute: true, updatedAt: true, phase: true, planningMode: true, linkJoinOpen: true, chosenStart: true, chosenEnd: true, expectedCount: true,
      creator: { select: { nickname: true, username: true, avatarUrl: true } },
      responses: { where: { OR: [{ userId: null }, { userId: { notIn: hidden } }] }, orderBy: { id: "asc" },
        select: { userId: true, guestId: true, displayName: true, user: { select: { avatarUrl: true } } } },
      activityTopic: true, activityChosenAt: true, activitySelectedId: true,
      activityIdeas: { where: { OR: [{ userId: null }, { userId: { notIn: hidden } }] }, select: { kind: true, userId: true, guestId: true, interests: { where: { OR: [{ userId: null }, { userId: { notIn: hidden } }] }, select: { userId: true, guestId: true } } } },
      invitations: { where: { OR: [{ userId: null }, { userId: { notIn: hidden } }] },
        select: { userId: true, guestId: true, version: true, selected: true, status: true,
        displayName: true, user: { select: { avatarUrl: true } } } } },
  });
  return { polls: polls.map(({ invitations: deliveries, invitationVersion, responses, creator, creatorId, endMinute, activityIdeas, activityTopic, activityChosenAt, activitySelectedId, ...poll }) => {
    const invitations = deliveries.filter(i => i.version === invitationVersion);
    return { ...poll, linkJoinOpen: poll.linkJoinOpen === true, updatedAt: poll.updatedAt.toISOString(),
    organizer: { displayName: responses.find(person => person.userId === creatorId)?.displayName
      ?? invitations.find(person => person.userId === creatorId)?.displayName ?? (creator.nickname?.trim() || creator.username), avatarUrl: creator.avatarUrl },
    peoplePreview: (["INVITING", "CONFIRMED"].includes(poll.phase) ? invitations.filter(person => person.selected && (poll.phase !== "CONFIRMED" || person.status === "ACCEPTED")) : responses)
      .filter(person => person.userId !== userId && person.userId !== creatorId && (!person.userId || !hidden.includes(person.userId)))
      .slice(0, 3).map(person => ({ displayName: person.displayName, avatarUrl: person.user?.avatarUrl ?? null })),
    activitySelection: activitySummary({ activityIdeas, activityTopic, activityChosenAt, activitySelectedId }, userId),
    isOwner: creatorId === userId, didRespond: responses.some(person => person.userId === userId),
    phase: timePollPhase({ ...poll, endMinute }), expiresAt: timePollExpiresAt({ ...poll, endMinute })?.toISOString() ?? null,
    chosenStart: poll.chosenStart?.toISOString() ?? null, chosenEnd: poll.chosenEnd?.toISOString() ?? null,
    respondedCount: responses.length, acceptedCount: invitations.filter((i) => i.selected && i.status === "ACCEPTED").length,
    invitedCount: invitations.filter((i) => i.selected).length,
    isIncluded: creatorId === userId || invitations.some((i) => i.userId === userId && i.selected),
    myInvitationStatus: invitations.find((i) => i.userId === userId && i.status !== "SHARED")?.status ?? null,
    shareUrl: `${appOrigin}/time-polls/${poll.token}` };
  }) };
}

export async function createTimePoll(userId: string, input: z.infer<typeof createTimePollSchema>, appOrigin: string,
  db: Prisma.TransactionClient = prisma) {
  const { fixedStart, chooseActivityTogether, collaboration, ...values } = input;
  const fixed = collaboration ? !collaboration.time : input.planningMode === "FIXED";
  const start = fixed && fixedStart ? new Date(fixedStart) : null;
  const instants = start && input.durationMinutes ? { start, end: new Date(+start + input.durationMinutes * 60_000) } : undefined;
  const invalidWindow = collectionTimeError(input, new Date(), instants);
  if (invalidWindow === "AMBIGUOUS_LOCAL_TIME") throw new TimePollError(422, "This local time occurs twice. Choose another start or end time.");
  if (invalidWindow === "EXPIRED") throw new TimePollError(422, "Choose a future end time for at least one candidate date.");
  if (invalidWindow) throw new TimePollError(422, "The selected time does not exist in this time zone. Choose another time.");
  const slots = buildPollSlots(input, instants);
  if (!slots.length) throw new TimePollError(422, "Choose a time range with available time slots.");
  const expectedCount = input.expectedCount ?? (collaboration && fixed ? 20 : undefined);
  if (fixed && (!start || start <= new Date() || !input.durationMinutes || !expectedCount)) throw new TimePollError(422, "Choose a future time, duration and participant count.");
  if (collaboration && !collaboration.activity && !collaboration.activityType?.trim()) throw new TimePollError(422, "Enter the activity type or let friends suggest one.");
  const inviting = fixed && (collaboration ? !collaboration.activity && !collaboration.location : !chooseActivityTogether);
  const viewer = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { username: true, nickname: true } });
  const poll = await db.timePoll.create({ data: {
    ...values, ...(expectedCount === undefined ? {} : { expectedCount }), planningMode: collaboration ? fixed ? "FIXED" : "COLLECT" : input.planningMode ?? "COLLECT",
    dates: [...new Set(input.dates)].sort(), slots, token: randomBytes(24).toString("base64url"), creatorId: userId,
    linkJoinOpen: inviting, phase: inviting ? "INVITING" : "COLLECTING", invitationVersion: inviting ? 1 : 0,
    activityTopic: (collaboration ? collaboration.activity : chooseActivityTogether) ? input.title : null,
    ...(collaboration ? { collaboration: { version: 1, activity: collaboration.activity, location: collaboration.location, time: collaboration.time,
      activityType: collaboration.activityType ?? "", finalized: inviting }, activityIdeas: { create: [
      ...(collaboration.activity ? [...new Set(collaboration.activityOptions)].map(title => ({ title, kind: "ACTIVITY" })) : []),
      ...(collaboration.location ? [...new Set(collaboration.locationOptions)].map(title => ({ title, kind: "LOCATION" })) : []),
    ].map(idea => ({ ...idea, userId, displayName: (viewer.nickname?.trim() || viewer.username).slice(0, 60) })) } } : {}),
    chosenStart: instants?.start ?? null, chosenEnd: instants?.end ?? null,
    ...(inviting ? { invitations: { create: { userId, displayName: viewer.nickname?.trim() || viewer.username, status: "ACCEPTED", version: 1 } } } : {}),
  } });
  return getTimePoll(poll.token, userId, appOrigin, db);
}

const createdPollReceipt = z.union([
  z.object({ pollId: z.string().min(1) }).strict(),
  // Previously completed requests stored a full detail response.
  z.object({ token: z.string().min(1), supportReference: z.string().min(1).optional() }),
]);

export async function replayCreatedTimePoll(userId: string, body: Prisma.JsonValue, appOrigin: string) {
  const saved = createdPollReceipt.safeParse(body);
  if (!saved.success) throw new TimePollError(404, "Plan unavailable.");
  const ref = saved.data;
  const identity = "pollId" in ref ? { id: ref.pollId } : { token: ref.token, id: ref.supportReference };
  // Resolve the receipt and read today's owner view from one snapshot. A
  // deletion must neither revive the old link nor run creation a second time.
  return prisma.$transaction(async tx => {
    const poll = await tx.timePoll.findFirst({
      where: { ...identity, creatorId: userId }, select: { token: true },
    });
    if (!poll) throw new TimePollError(404, "Plan unavailable.");
    return getTimePoll(poll.token, userId, appOrigin, tx);
  }, { isolationLevel: "RepeatableRead" });
}

export async function saveTimePollResponse(token: string, actor: TimePollActor, input: z.infer<typeof saveTimePollResponseSchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    if (!poll) throw new TimePollError(404, "Plan unavailable.");
    if (timePollPhase(poll) === "EXPIRED") throw new TimePollError(409, "This plan expired before it was confirmed. Create a new plan to arrange another time.");
    if (poll.phase !== "COLLECTING") throw new TimePollError(409, "An invitation has been sent. Respond to the proposed time.");
    if (poll.planningMode === "FIXED") throw new TimePollError(409, "The time is already set. Suggest an activity, then respond when the organizer sends an invitation.");
    if (await hasPlanningBlock(tx, [accountId(actor), poll.creatorId].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    if (accountId(actor) !== poll.creatorId && !poll.responses.some((r) => isActor(r, actor))
      && poll.responses.filter((r) => r.userId !== poll.creatorId).length >= (poll.expectedCount ?? 20) - 1) throw new TimePollError(409, "This plan's participant list is full.");
    const slotIds = [...new Set(input.slotIds)].sort((a, b) => a - b);
    const validIds = new Set((poll.slots as unknown as PollSlot[]).map((slot) => slot.id));
    if (slotIds.some((id) => !validIds.has(id))) throw new TimePollError(422, "Choose time slots from this poll.");
    const previous = poll.responses.find((response) => isActor(response, actor));
    // A time-only edit can arrive after a rename on another device. Read the
    // latest name under the same plan lock as renameTimePollParticipant.
    const displayName = typeof actor !== "string"
      ? (await tx.timePollGuest.findFirstOrThrow({ where: { id: actor.guestId, pollId: poll.id } })).displayName
      : input.preserveDisplayName
        ? previous?.displayName ?? poll.invitations.find(item => isActor(item, actor))?.displayName ?? input.displayName
        : input.displayName;
    // A repeated snapshot is already durable; keep reads/validation but avoid writes.
    if (previous?.displayName === displayName && previous.slotIds.length === slotIds.length
      && previous.slotIds.every((id, index) => id === slotIds[index])) return;
    await tx.timePollResponse.upsert({ where: typeof actor === "string" ? { pollId_userId: { pollId: poll.id, userId: actor } } : { pollId_guestId: { pollId: poll.id, guestId: actor.guestId } },
      create: { pollId: poll.id, ...(typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId }), displayName, slotIds }, update: { displayName, slotIds } });
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
  });
  return getTimePoll(token, actor, appOrigin);
}

export async function sendPollInvitations(token: string, userId: string, input: z.infer<typeof sendPollInvitationsSchema>, appOrigin: string) {
  await accessiblePoll(token, userId);
  let recipients: string[] = [];
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, userId);
    if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");
    const collaboration = readPollCollaboration(poll.collaboration);
    if (input.arrangement && !collaboration) throw new TimePollError(422, "This plan does not use collaborative activity options.");
    if (collaboration && !collaboration.finalized && !input.arrangement) throw new TimePollError(409, "Confirm the activity and location in the web editor before sending invitations.");
    if (poll.activityTopic && !poll.activityChosenAt && !input.arrangement) throw new TimePollError(409, "Choose the activity before sending invitations.");
    if (!["COLLECTING", "INVITING"].includes(timePollPhase(poll)) || poll.invitationVersion !== input.version) throw new TimePollError(409, "This plan changed or expired. Reopen it before sending an invitation.");
    const start = new Date(input.start), end = input.end ? new Date(input.end) : new Date(start.getTime() + (poll.durationMinutes ?? 60) * 60_000);
    if (start <= new Date()) throw new TimePollError(422, "Choose a future start time.");
    if (poll.planningMode === "FIXED" && !collaboration) {
      if (start.getTime() !== poll.chosenStart?.getTime() || end.getTime() !== poll.chosenEnd?.getTime()) throw new TimePollError(422, "Keep the time already set for this plan.");
    } else {
      if (!isPollInvitationWindow(poll.dates, poll.timeZone, start, end)) throw new TimePollError(422, "Choose one continuous time within this plan's dates.");
    }
    const ids = new Set(input.attendeeIds);
    const responders = new Set(poll.responses.map(identity));
    const candidates = [...poll.responses, ...poll.invitations.filter(person => !responders.has(identity(person)))];
    const selected = candidates.filter((r) => ids.has(r.id));
    if (input.previousAttendeeIds) {
      // Responses and invitations use different IDs for the same person.
      const current = new Set(poll.invitations.filter(i => i.version === input.version && i.selected && i.userId !== userId).map(identity));
      const prior = new Set(input.previousAttendeeIds);
      const effective = candidates.filter(person => current.has(identity(person)));
      if (effective.length !== prior.size || effective.some(person => !prior.has(person.id))) {
        throw new TimePollError(409, "The invitation list changed. Reopen it before sending.");
      }
    }
    const linkJoinOpen = input.linkJoinOpen ?? input.linkParticipantCount !== undefined;
    if (input.version > 0 && linkJoinOpen && input.linkJoinOpen === undefined && poll.linkJoinOpen !== true) {
      throw new TimePollError(409, "Confirm link access in the latest invitation editor before reopening this plan.");
    }
    if (selected.length !== ids.size) throw new TimePollError(422, "Choose participants from this plan.");
    const roster = new Map(selected.map((person) => [identity(person), { userId: person.userId, guestId: person.guestId, displayName: person.displayName }]));
    const owner = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { nickname: true, username: true } });
    roster.set(`user:${userId}`, { userId, guestId: null, displayName: poll.responses.find((r) => r.userId === userId)?.displayName ?? owner.nickname ?? owner.username });
    if (roster.size > 20) throw new TimePollError(422, "Invite at most twenty people.");
    if (input.linkParticipantCount !== undefined) {
      if (input.linkParticipantCount < roster.size) throw new TimePollError(422, "The participant count must include everyone you selected.");
    } else if (roster.size < 2) throw new TimePollError(422, "Invite at least one other person.");
    const userIds = [...roster.values()].flatMap((person) => person.userId ? [person.userId] : []);
    if (await hasPlanningBlock(tx, userIds)) throw new TimePollError(409, "This participant list is unavailable.");
    const version = poll.invitationVersion + 1;
    recipients = userIds.filter(id => id !== userId);
    // Keep delivery membership for people not selected in this version. Sharing is
    // neither an availability response nor consent to the final invitation.
    await tx.timePollInvitation.updateMany({ where: { pollId: poll.id }, data: { selected: false, status: "SHARED", version } });
    for (const person of roster.values()) {
      const where = person.userId ? { pollId_userId: { pollId: poll.id, userId: person.userId } }
        : { pollId_guestId: { pollId: poll.id, guestId: person.guestId! } };
      await tx.timePollInvitation.upsert({ where,
        create: { pollId: poll.id, ...person, status: person.userId === userId ? "ACCEPTED" : "INVITED", version, selected: true },
        update: { displayName: person.displayName, status: person.userId === userId ? "ACCEPTED" : "INVITED", version, selected: true } });
    }
    await tx.timePoll.update({ where: { id: poll.id }, data: { phase: "INVITING", chosenStart: start, chosenEnd: end, invitationVersion: version,
      ...(roster.size > 1 && !poll.firstSharedAt ? { firstSharedAt: new Date() } : {}),
      ...(input.arrangement && collaboration ? { title: input.arrangement.title, location: input.arrangement.location || null,
        collaboration: { ...collaboration, activityType: input.arrangement.activityType, finalized: true }, activityChosenAt: new Date(), activitySelectedId: null } : {}),
      linkJoinOpen, ...(input.linkParticipantCount !== undefined ? { expectedCount: input.linkParticipantCount } : {}) } });
  });
  if (recipients.length) schedulePollInvitationNotification(token, input.version + 1, recipients);
  return getTimePoll(token, userId, appOrigin);
}

export async function respondPollInvitation(token: string, actor: TimePollActor, input: z.infer<typeof respondPollInvitationSchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  let notifyUserId: string | null = null;
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    if (!poll) throw new TimePollError(404, "Plan unavailable.");
    const mine = poll.invitations.find((i) => i.version === poll.invitationVersion && isActor(i, actor));
    if (poll.invitationVersion !== input.version) throw new TimePollError(409, "The invitation time changed. Reopen the plan.");
    if (!["INVITING", "CONFIRMED"].includes(poll.phase) || !poll.chosenStart || !poll.chosenEnd || poll.chosenStart <= new Date()) throw new TimePollError(409, "This invitation is no longer awaiting confirmation.");
    if (accountId(actor) === poll.creatorId) throw new TimePollError(409, "The organizer participates in this plan. Cancel the plan if you cannot attend.");
    const open = poll.linkJoinOpen === true;
    const selected = poll.invitations.filter((i) => i.version === poll.invitationVersion && i.selected);
    if ((!mine || !mine.selected) && !open) throw new TimePollError(403, "You are not included in this invitation.");
    const wantsSeat = input.status === "ACCEPTED";
    if (mine?.status === input.status && mine.selected === (!open || wantsSeat)) return;
    if (input.expectedReplyRevision !== undefined && input.expectedReplyRevision !== replyRevision(mine)) {
      throw new TimePollError(409, "Your response or invitation changed. Review the current plan before replying.");
    }
    if (open && wantsSeat && !mine?.selected && selected.length >= (poll.expectedCount ?? 20)) throw new TimePollError(409, "This plan's participant list is full.");
    const userIds = [accountId(actor), ...selected.map((i) => i.userId)].filter((id): id is string => id !== null);
    if (await hasPlanningBlock(tx, userIds)) throw new TimePollError(404, "Plan unavailable.");
    const viewer = typeof actor === "string" ? await tx.user.findUniqueOrThrow({ where: { id: actor }, select: { nickname: true, username: true } }) : null;
    const guest = typeof actor !== "string" ? await tx.timePollGuest.findUniqueOrThrow({ where: { id: actor.guestId } }) : null;
    await tx.timePollInvitation.upsert({
      where: typeof actor === "string" ? { pollId_userId: { pollId: poll.id, userId: actor } } : { pollId_guestId: { pollId: poll.id, guestId: actor.guestId } },
      create: { pollId: poll.id, ...(typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId }), displayName: guest?.displayName ?? (viewer ? viewer.nickname?.trim() || viewer.username : ""), status: input.status, version: input.version, selected: open ? wantsSeat : true },
      // The lock serializes changes, but two writes can still share a millisecond.
      update: { status: input.status, version: input.version, selected: open ? wantsSeat : true,
        updatedAt: new Date(Math.max(Date.now(), (mine?.updatedAt?.getTime() ?? 0) + 1)) } });
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
    if (poll.phase === "CONFIRMED") {
      await syncPublishedPollCalendars(tx, { ...poll, chosenStart: poll.chosenStart, chosenEnd: poll.chosenEnd });
      if (wantsSeat) notifyUserId = accountId(actor);
    }
  });
  if (notifyUserId) schedulePublishedPollNotification(token, [notifyUserId]);
  return getTimePoll(token, actor, appOrigin);
}

/** A reply is consent; only the organizer's explicit publish makes the plan final. */
export async function publishPollPlan(token: string, userId: string, version: number, appOrigin: string) {
  await accessiblePoll(token, userId);
  let recipients: string[] = [];
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, userId);
    if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");
    if (poll.invitationVersion !== version) throw new TimePollError(409, "This plan changed. Reopen it.");
    if (poll.phase === "CONFIRMED") return;
    if (timePollPhase(poll) !== "INVITING" || !poll.chosenStart || !poll.chosenEnd) throw new TimePollError(409, "Choose a future final time and send invitations before publishing.");
    const accepted = poll.invitations.filter(i => i.version === version && i.selected && i.status === "ACCEPTED");
    if (await hasPlanningBlock(tx, accepted.flatMap(i => i.userId ? [i.userId] : []))) throw new TimePollError(409, "This participant list is unavailable.");
    await tx.timePoll.update({ where: { id: poll.id }, data: { phase: "CONFIRMED", confirmedAt: new Date() } });
    await syncPublishedPollCalendars(tx, { ...poll, chosenStart: poll.chosenStart, chosenEnd: poll.chosenEnd });
    recipients = accepted.flatMap(i => i.userId && i.userId !== userId ? [i.userId] : []);
  });
  if (recipients.length) schedulePublishedPollNotification(token, recipients);
  return getTimePoll(token, userId, appOrigin);
}

async function syncPublishedPollCalendars(tx: Prisma.TransactionClient, poll: { id: string; invitationVersion: number; title: string; location: string | null; chosenStart: Date; chosenEnd: Date }) {
  const accepted = await tx.timePollInvitation.findMany({ where: { pollId: poll.id, version: poll.invitationVersion, selected: true, status: "ACCEPTED" } });
  const accountIds = accepted.flatMap(person => person.userId ? [person.userId] : []);
  await tx.calendarEntry.deleteMany({ where: { timePollId: poll.id, userId: { notIn: accountIds } } });
  for (const person of accepted) {
    if (!person.userId) continue; // Guests use the shared page; accounts own Calendar rows.
    const companions = accepted.filter(other => other.id !== person.id).map(other => ({ userId: other.userId, displayName: other.displayName }));
    await tx.calendarEntry.upsert({ where: { userId_timePollId: { userId: person.userId, timePollId: poll.id } },
      create: { userId: person.userId, timePollId: poll.id, title: poll.title, location: poll.location, source: "time_poll_plan", eventType: "CUSTOM", startAt: poll.chosenStart, endAt: poll.chosenEnd, companions: { create: companions } },
      update: { companions: { deleteMany: {}, create: companions } } });
  }
}

export async function updateTimePollDetails(token: string, userId: string, input: z.infer<typeof updateTimePollDetailsSchema>, appOrigin: string) {
  await accessiblePoll(token, userId);
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, userId);
    if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");
    if (timePollPhase(poll) !== "COLLECTING" || poll.activitySelectedId) {
      throw new TimePollError(409, "Plan details can only be edited before an activity or invitation is confirmed.");
    }
    await tx.timePoll.update({ where: { id: poll.id }, data: {
      ...(input.title !== undefined ? { title: input.title, ...(poll.activityTopic ? { activityTopic: input.title } : {}) } : {}),
      ...(input.location !== undefined ? { location: input.location || null } : {}),
    } });
  });
  return getTimePoll(token, userId, appOrigin);
}

export async function renameTimePollParticipant(token: string, actor: TimePollActor, displayName: string, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    if (!poll) throw new TimePollError(404, "Plan unavailable.");
    if (!["COLLECTING", "INVITING"].includes(timePollPhase(poll)) && !(poll.phase === "CONFIRMED" && poll.chosenStart && poll.chosenStart > new Date())) throw new TimePollError(409, "This plan is closed for nickname changes.");
    const own = typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId };
    await tx.timePollResponse.updateMany({ where: { pollId: poll.id, ...own }, data: { displayName } });
    // A name change must not move the time of a participant's last reply.
    const invitation = poll.invitations.find(person => isActor(person, actor));
    if (invitation) await tx.timePollInvitation.update({ where: { id: invitation.id },
      data: { displayName, updatedAt: invitation.updatedAt } });
    await tx.timePollActivityIdea.updateMany({ where: { pollId: poll.id, ...own }, data: { displayName } });
    await tx.timePollActivityInterest.updateMany({ where: { idea: { pollId: poll.id }, ...own }, data: { displayName } });
    if (typeof actor !== "string") await tx.timePollGuest.update({ where: { id: actor.guestId }, data: { displayName } });
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
    if (poll.phase === "CONFIRMED" && poll.chosenStart && poll.chosenEnd) {
      await syncPublishedPollCalendars(tx, { ...poll, chosenStart: poll.chosenStart, chosenEnd: poll.chosenEnd });
    }
  });
  return getTimePoll(token, actor, appOrigin);
}

export async function cancelPollPlan(token: string, userId: string, version: number, appOrigin: string, expectedPhase?: "INVITING" | "CONFIRMED") {
  await accessiblePoll(token, userId);
  let recipients: string[] = [];
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, userId);
    if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");
    if (poll.invitationVersion !== version) throw new TimePollError(409, "This plan changed. Reopen it.");
    if (poll.phase === "CANCELLED") return;
    // Publishing does not increment the invitation version. Never convert an
    // old invitation withdrawal into removing a published plan from Calendar.
    if ((expectedPhase !== undefined && poll.phase !== expectedPhase) || (poll.chosenStart && poll.chosenStart <= new Date())) {
      throw new TimePollError(409, "This plan changed or started. Review it before cancelling.");
    }
    if (["INVITING", "CONFIRMED"].includes(poll.phase)) {
      recipients = poll.invitations.flatMap(person => person.selected && person.version === version
        && ["INVITED", "ACCEPTED"].includes(person.status) && person.userId && person.userId !== userId ? [person.userId] : []);
    }
    await tx.timePoll.update({ where: { id: poll.id }, data: { phase: "CANCELLED", canceledAt: new Date() } });
    await tx.calendarEntry.deleteMany({ where: { timePollId: poll.id } });
  });
  if (recipients.length) scheduleCancelledPollNotification(token, version, recipients);
  return getTimePoll(token, userId, appOrigin);
}

export async function deleteTimePoll(token: string, userId: string) {
  await accessiblePoll(token, userId);
  await prisma.$transaction(async (tx) => {
    const poll = await lockPollPlan(tx, token, userId);
    if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");
    if (["INVITING", "CONFIRMED"].includes(timePollPhase(poll))) throw new TimePollError(409, "Cancel the plan before deleting it.");
    await tx.timePoll.delete({ where: { id: poll.id } });
  });
  return { deleted: true };
}

async function activityActorName(tx: Prisma.TransactionClient, poll: NonNullable<Awaited<ReturnType<typeof lockPollPlan>>>, actor: TimePollActor) {
  const existing = poll.responses.find(item => isActor(item, actor)) ?? poll.invitations.find(item => isActor(item, actor));
  if (existing) return existing.displayName;
  if (typeof actor !== "string") return (await tx.timePollGuest.findFirstOrThrow({ where: { id: actor.guestId, pollId: poll.id } })).displayName;
  const user = await tx.user.findUniqueOrThrow({ where: { id: actor }, select: { nickname: true, username: true } });
  return (user.nickname?.trim() || user.username).slice(0, 60);
}

export async function suggestPollActivity(token: string, actor: TimePollActor, input: z.infer<typeof suggestPollActivitySchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    if (!poll?.activityTopic || timePollPhase(poll) !== "COLLECTING" || poll.activityChosenAt) throw new TimePollError(409, "Activity suggestions are closed. Reopen the plan to see the chosen activity.");
    if (await hasPlanningBlock(tx, [poll.creatorId, accountId(actor)].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    const count = await tx.timePollActivityIdea.count({ where: { pollId: poll.id, kind: "ACTIVITY" } });
    if (count >= 20) throw new TimePollError(422, "Choose from the existing twenty suggestions.");
    if (await tx.timePollActivityIdea.findFirst({ where: { pollId: poll.id, kind: "ACTIVITY", title: { equals: input.title, mode: "insensitive" } } })) throw new TimePollError(409, "This activity is already suggested. Mark your interest on that option.");
    await tx.timePollActivityIdea.create({ data: { pollId: poll.id, ...(typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId }),
      displayName: await activityActorName(tx, poll, actor), title: input.title, location: input.location || null } });
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
  });
  return getTimePoll(token, actor, appOrigin);
}

export async function setPollActivityInterest(token: string, actor: TimePollActor, input: z.infer<typeof pollActivityInterestSchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    if (!poll?.activityTopic || timePollPhase(poll) !== "COLLECTING" || poll.activityChosenAt) throw new TimePollError(409, "Activity suggestions are closed. Reopen the plan to see the chosen activity.");
    const idea = await tx.timePollActivityIdea.findFirst({ where: { id: input.ideaId, pollId: poll.id, kind: "ACTIVITY" } });
    if (!idea) throw new TimePollError(404, "Activity suggestion unavailable.");
    if (await hasPlanningBlock(tx, [poll.creatorId, idea.userId, accountId(actor)].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    const own = typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId };
    if (input.interested) {
      await tx.timePollActivityInterest.upsert({
        where: typeof actor === "string" ? { ideaId_userId: { ideaId: idea.id, userId: actor } } : { ideaId_guestId: { ideaId: idea.id, guestId: actor.guestId } },
        create: { ideaId: idea.id, ...own, displayName: await activityActorName(tx, poll, actor) }, update: {},
      });
    } else await tx.timePollActivityInterest.deleteMany({ where: { ideaId: idea.id, ...own } });
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
  });
  return getTimePoll(token, actor, appOrigin);
}

export async function choosePollActivity(token: string, userId: string, ideaId: string, appOrigin: string) {
  await accessiblePoll(token, userId);
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, userId);
    if (!poll || poll.creatorId !== userId) throw new TimePollError(404, "Plan unavailable.");
    if (!poll.activityTopic || timePollPhase(poll) !== "COLLECTING") throw new TimePollError(409, "The activity cannot be changed after invitations are sent.");
    const idea = await tx.timePollActivityIdea.findFirst({ where: { id: ideaId, pollId: poll.id, kind: "ACTIVITY" } });
    if (!idea) throw new TimePollError(404, "Activity suggestion unavailable.");
    if (await hasPlanningBlock(tx, [userId, idea.userId].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    await tx.timePoll.update({ where: { id: poll.id }, data: { title: idea.title, location: idea.location ?? poll.location, activitySelectedId: idea.id, activityChosenAt: new Date() } });
    // Availability, participant identities and invitation version are deliberately retained.
  });
  return getTimePoll(token, userId, appOrigin);
}

async function rememberCollaborationParticipant(tx: Prisma.TransactionClient, poll: { id: string; invitationVersion: number }, actor: TimePollActor, displayName: string) {
  const own = typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId };
  await tx.timePollInvitation.upsert({
    where: typeof actor === "string" ? { pollId_userId: { pollId: poll.id, userId: actor } } : { pollId_guestId: { pollId: poll.id, guestId: actor.guestId } },
    create: { pollId: poll.id, ...own, displayName, status: "SHARED", selected: false, version: poll.invitationVersion },
    update: {},
  });
}

export async function suggestPollOption(token: string, actor: TimePollActor, input: z.infer<typeof suggestPollOptionSchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    const config = readPollCollaboration(poll?.collaboration);
    if (!poll || !config || timePollPhase(poll) !== "COLLECTING" || config.finalized) throw new TimePollError(409, "Suggestions are closed for this plan.");
    if (!pollOptionIsOpen(config, input.kind) && accountId(actor) !== poll.creatorId) throw new TimePollError(409, "The organizer has already set this part of the plan.");
    if (await hasPlanningBlock(tx, [poll.creatorId, accountId(actor)].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    if (await tx.timePollActivityIdea.count({ where: { pollId: poll.id, kind: input.kind } }) >= 20) throw new TimePollError(422, "Choose from the existing twenty suggestions.");
    if (await tx.timePollActivityIdea.findFirst({ where: { pollId: poll.id, kind: input.kind, title: { equals: input.value, mode: "insensitive" } } })) throw new TimePollError(409, "This option is already suggested. Select it to express your preference.");
    const displayName = await activityActorName(tx, poll, actor);
    const own = typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId };
    const option = await tx.timePollActivityIdea.create({ data: { pollId: poll.id, ...own,
      kind: input.kind, title: input.value, displayName } });
    await tx.timePollActivityInterest.upsert({
      where: typeof actor === "string" ? { ideaId_userId: { ideaId: option.id, userId: actor } } : { ideaId_guestId: { ideaId: option.id, guestId: actor.guestId } },
      create: { ideaId: option.id, ...own, displayName }, update: {},
    });
    await rememberCollaborationParticipant(tx, poll, actor, displayName);
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
  });
  return getTimePoll(token, actor, appOrigin);
}

export async function setPollOptionInterest(token: string, actor: TimePollActor, input: z.infer<typeof pollOptionInterestSchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    const config = readPollCollaboration(poll?.collaboration);
    if (!poll || !config || timePollPhase(poll) !== "COLLECTING" || config.finalized) throw new TimePollError(409, "Preferences are closed for this plan.");
    const option = await tx.timePollActivityIdea.findFirst({ where: { id: input.optionId, pollId: poll.id } });
    if (!option) throw new TimePollError(404, "Suggestion unavailable.");
    if (!pollOptionIsOpen(config, option.kind as PollOptionKind)) throw new TimePollError(409, "The organizer has already set this part of the plan.");
    if (await hasPlanningBlock(tx, [poll.creatorId, option.userId, accountId(actor)].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    const own = typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId };
    const displayName = await activityActorName(tx, poll, actor);
    if (input.interested) await tx.timePollActivityInterest.upsert({
      where: typeof actor === "string" ? { ideaId_userId: { ideaId: option.id, userId: actor } } : { ideaId_guestId: { ideaId: option.id, guestId: actor.guestId } },
      create: { ideaId: option.id, ...own, displayName }, update: {},
    });
    else await tx.timePollActivityInterest.deleteMany({ where: { ideaId: option.id, ...own } });
    await rememberCollaborationParticipant(tx, poll, actor, displayName);
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
  });
  return getTimePoll(token, actor, appOrigin);
}

/** The guest's explicit submit is one atomic preference/availability snapshot. */
export async function savePollPreferences(token: string, actor: TimePollActor, input: z.infer<typeof pollPreferencesSchema>, appOrigin: string) {
  await accessiblePoll(token, actor);
  await prisma.$transaction(async tx => {
    const poll = await lockPollPlan(tx, token, accountId(actor));
    const config = readPollCollaboration(poll?.collaboration);
    if (!poll || !config || timePollPhase(poll) !== "COLLECTING" || config.finalized) throw new TimePollError(409, "Preferences are closed for this plan.");
    if (input.slotIds !== undefined && (!config.time || poll.planningMode === "FIXED")) throw new TimePollError(409, "The time is already set for this plan.");
    // Legacy clients replace both open groups. New clients declare which
    // groups they edited, including an explicit clear of a single group.
    const kinds = input.optionKinds ?? (["ACTIVITY", "LOCATION"] as PollOptionKind[]).filter(kind => pollOptionIsOpen(config, kind));
    if (kinds.some(kind => !pollOptionIsOpen(config, kind))) throw new TimePollError(422, "Choose open options from this plan.");
    const optionIds = [...new Set(input.optionIds)];
    const options = await tx.timePollActivityIdea.findMany({ where: { pollId: poll.id, id: { in: optionIds } }, select: { id: true, kind: true, userId: true } });
    if (options.length !== optionIds.length || options.some(option => !kinds.includes(option.kind as PollOptionKind))) throw new TimePollError(422, "Choose open options from this plan.");
    if (await hasPlanningBlock(tx, [poll.creatorId, accountId(actor), ...options.map(option => option.userId)].filter((id): id is string => id !== null))) throw new TimePollError(404, "Plan unavailable.");
    const slotIds = input.slotIds === undefined ? undefined : [...new Set(input.slotIds)].sort((a, b) => a - b);
    if (slotIds !== undefined) {
      const validIds = new Set((poll.slots as unknown as PollSlot[]).map(slot => slot.id));
      if (slotIds.some(id => !validIds.has(id))) throw new TimePollError(422, "Choose time slots from this poll.");
      if (accountId(actor) !== poll.creatorId && !poll.responses.some(r => isActor(r, actor))
        && poll.responses.filter(r => r.userId !== poll.creatorId).length >= (poll.expectedCount ?? 20) - 1) throw new TimePollError(409, "This plan's participant list is full.");
    }
    const displayName = await activityActorName(tx, poll, actor);
    const own = typeof actor === "string" ? { userId: actor } : { guestId: actor.guestId };
    if (kinds.length) await tx.timePollActivityInterest.deleteMany({ where: { ...own, idea: { pollId: poll.id, kind: { in: kinds } } } });
    for (const ideaId of optionIds) await tx.timePollActivityInterest.create({ data: { ideaId, ...own, displayName } });
    if (slotIds !== undefined) await tx.timePollResponse.upsert({
      where: typeof actor === "string" ? { pollId_userId: { pollId: poll.id, userId: actor } } : { pollId_guestId: { pollId: poll.id, guestId: actor.guestId } },
      create: { pollId: poll.id, ...own, displayName, slotIds }, update: { displayName, slotIds },
    });
    await rememberCollaborationParticipant(tx, poll, actor, displayName);
    await tx.timePoll.update({ where: { id: poll.id }, data: { updatedAt: new Date() } });
  });
  return getTimePoll(token, actor, appOrigin);
}

export function timePollFailure(request: Request, cause: unknown) {
  if (cause instanceof TimePollError) return v1Error(request, { code: cause.status === 401 ? "AUTHENTICATION_REQUIRED" : cause.status === 429 ? "RATE_LIMITED" : cause.status === 404 ? "NOT_FOUND" : cause.status === 403 ? "CONTENT_RESTRICTED" : cause.status === 409 ? "STATE_CONFLICT" : "INVALID_REQUEST", message: cause.message, status: cause.status });
  console.error("Time poll request failed");
  return v1Error(request, { code: "INTERNAL_ERROR", message: "The plan could not be saved or loaded.", status: 500, retryable: true });
}
