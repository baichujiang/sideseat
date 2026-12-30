import { hasPlusAccess, membershipSelect } from "@/lib/membership/projection";
import "server-only";

import {
  ConnectionStatus,
  MessageType,
  MutualOpportunityDecisionValue,
  MutualOpportunityStatus,
  Prisma,
  type SportTag,
  type SocialIntentTopic,
  type TogetherMode,
} from "@prisma/client";

import {
  CanonicalConnectionIntegrityError,
  withCanonicalConnectionScope,
} from "@/lib/connections/canonical-connection";
import { normalizeSchoolCode } from "@/lib/constants/schools";
import { prisma } from "@/lib/db/prisma";
import { repeatEligibility } from "@/lib/plans/repeat-eligibility";
import { isV2FeatureEnabled } from "@/lib/v2/feature-flags";
import { activityFit, activityFitProjection } from "@/lib/v2/activity-fit";
import { discoveryFit } from "@/lib/v2/discovery-fit";
import { canBrowseExplore, exploreAudienceSelect, realExploreIntentWhere, sharesExploreAudience } from "@/lib/v2/explore-intent-access";
import { compatibleIntentTiming, type OpportunityTimeContext } from "@/lib/v2/intent-timing";
import {
  classifyActivityMatch,
  type ActivityMatchClassification,
} from "@/lib/v2/mutual-opportunity-activity-compatibility";

export const MUTUAL_OPPORTUNITY_POLICY = "MUTUAL_OPPORTUNITY_V1";
const MAX_MATCH_CANDIDATES_PER_REFRESH = 240;
const PAIR_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1_000;
const MIN_OVERLAP_MS = 30 * 60 * 1_000;

type TimeWindow = Readonly<{ startAt: Date; endAt: Date }>;

export type CreatedMutualOpportunityMatch = Readonly<{
  opportunityId: string;
  userAId: string;
  userBId: string;
}>;

type LimitedUser = Readonly<{
  id: string;
  username: string;
  nickname: string | null;
  avatarUrl: string | null;
  major: string | null;
  semester: number | null;
  verifiedStudent: boolean;
  school: string | null;
  userLanguages: Array<{ tag: string }>;
}>;

const intentionCardSelect = {
  status: true, expiresAt: true,
  topic: true, activityText: true, studyGoal: true, sportTag: true,
  sportOtherNote: true, timePreference: true, timeWindows: true,
  note: true, exploreVisible: true, exploreResponseToId: true, course: { select: { code: true, name: true } },
} satisfies Prisma.WeeklyIntentSelect;

const opportunityInclude = {
  intentA: { select: intentionCardSelect },
  intentB: { select: intentionCardSelect },
  userA: {
    select: {
      id: true,
      ...exploreAudienceSelect,
      nickname: true,
      avatarUrl: true,
      major: true,
      semester: true,
      membership: { select: membershipSelect },
      userLanguages: { select: { tag: true } },
    },
  },
  userB: {
    select: {
      id: true,
      ...exploreAudienceSelect,
      nickname: true,
      avatarUrl: true,
      major: true,
      semester: true,
      membership: { select: membershipSelect },
      userLanguages: { select: { tag: true } },
    },
  },
  course: { select: { id: true, code: true, name: true } },
  decisions: { select: { userId: true, value: true } },
  bookmarks: { select: { userId: true } },
  messageRequest: true,
} satisfies Prisma.MutualOpportunityInclude;

type OpportunityRow = Prisma.MutualOpportunityGetPayload<{
  include: typeof opportunityInclude;
}>;

export class MutualOpportunityError extends Error {
  constructor(
    readonly code:
      | "NOT_FOUND"
      | "NO_LONGER_AVAILABLE"
      | "DECISION_FINAL"
      | "CONVERSATION_UNAVAILABLE",
  ) {
    super(code);
    this.name = "MutualOpportunityError";
  }
}

function parseWindows(value: Prisma.JsonValue): TimeWindow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const startAt = new Date(typeof item.startAt === "string" ? item.startAt : NaN);
    const endAt = new Date(typeof item.endAt === "string" ? item.endAt : NaN);
    return Number.isFinite(startAt.getTime()) &&
      Number.isFinite(endAt.getTime()) &&
      endAt > startAt
      ? [{ startAt, endAt }]
      : [];
  });
}

export function earliestActionableOverlap(
  first: Prisma.JsonValue,
  second: Prisma.JsonValue,
  now: Date,
): TimeWindow | null {
  let best: TimeWindow | null = null;
  for (const left of parseWindows(first)) {
    for (const right of parseWindows(second)) {
      const startAt = new Date(Math.max(left.startAt.getTime(), right.startAt.getTime()));
      const endAt = new Date(Math.min(left.endAt.getTime(), right.endAt.getTime()));
      if (
        startAt.getTime() < now.getTime() + MIN_OVERLAP_MS ||
        endAt.getTime() - startAt.getTime() < MIN_OVERLAP_MS
      ) continue;
      if (!best || startAt < best.startAt) best = { startAt, endAt };
    }
  }
  return best;
}

function displayName(user: Pick<LimitedUser, "nickname" | "username">): string {
  return user.nickname?.trim() || user.username;
}

const sportTitles: Record<Exclude<SportTag, "OTHER">, string> = {
  BASKETBALL: "Play basketball together",
  BADMINTON: "Play badminton together",
  TABLE_TENNIS: "Play table tennis together",
  FOOTBALL: "Play football together",
  VOLLEYBALL: "Play volleyball together",
  TENNIS: "Play tennis together",
  GYM: "Work out together",
  RUNNING: "Go running together",
  HIKING: "Go hiking together",
  CYCLING: "Go cycling together",
  SWIMMING: "Go swimming together",
  SKIING: "Go skiing together",
  CLIMBING: "Go climbing together",
  YOGA: "Do yoga together",
};

function topicTitle(options: {
  topic: SocialIntentTopic;
  activityText: string | null;
  sportTag: SportTag | null;
  sportOtherNote: string | null;
  matchKind: ActivityMatchClassification["matchKind"];
}): string {
  const { topic, activityText, sportTag, sportOtherNote, matchKind } = options;
  if (topic === "STUDY" && matchKind === "SHARED_CONTEXT") {
    return "Study side by side";
  }
  if (topic === "SPORTS" && sportTag) {
    if (sportTag === "OTHER") {
      const other = sportOtherNote?.trim();
      return other ? `${other} together` : "Do sports together";
    }
    return sportTitles[sportTag];
  }
  const concreteActivity = activityText?.trim();
  if (concreteActivity) return concreteActivity;
  switch (topic) {
    case "COFFEE": return "Coffee together";
    case "STUDY": return "Study together";
    case "SPORTS": return "Do sports together";
    case "EXPLORE": return "Explore together";
    case "FOOD": return "Eat together";
    case "EVENTS": return "Go to an event together";
  }
}

function planType(topic: SocialIntentTopic): "STUDY" | "MEAL" | "SPORTS" | "CUSTOM" {
  switch (topic) {
    case "STUDY": return "STUDY";
    case "FOOD": return "MEAL";
    case "SPORTS": return "SPORTS";
    default: return "CUSTOM";
  }
}

function sharedLanguages(first: LimitedUser, second: LimitedUser): string[] {
  const secondTags = new Set(second.userLanguages.map((row) => row.tag));
  return first.userLanguages.map((row) => row.tag).filter((tag) => secondTags.has(tag));
}

function canViewExploreContent(row: OpportunityRow, viewerId: string) {
  const viewerIsA = row.userAId === viewerId;
  const peerIntent = viewerIsA ? row.intentB : row.intentA;
  return peerIntent.exploreVisible && !peerIntent.exploreResponseToId && sharesExploreAudience(
    viewerIsA ? row.userA : row.userB, viewerIsA ? row.userB : row.userA,
  );
}

function canReadSavedOpportunity(row: OpportunityRow, viewerId: string) {
  // A prepared Explore card is not a conversation. Retain the bookmark
  // itself, but stop serving the card when its audience changes.
  const preparedBy = (row.contextSnapshot as Prisma.JsonObject)?.explorePreparedBy;
  return preparedBy !== viewerId || !!row.messageRequest || canViewExploreContent(row, viewerId);
}

function unblockedOpportunityAccess(userId: string): Prisma.MutualOpportunityWhereInput {
  const peer = {
    blocksInitiated: { none: { blockedId: userId } }, blocksReceived: { none: { blockerId: userId } },
  };
  return { OR: [{ userAId: userId, userB: peer }, { userBId: userId, userA: peer }] };
}

/** Keep the receipt of the original action, never a superseded grant to read notes. */
export async function replayOpportunity(userId: string, cached: Prisma.JsonValue): Promise<Prisma.JsonValue> {
  if (!cached || typeof cached !== "object" || Array.isArray(cached) || typeof cached.id !== "string") {
    throw new MutualOpportunityError("NOT_FOUND");
  }
  const row = await prisma.mutualOpportunity.findFirst({
    where: { ...unblockedOpportunityAccess(userId), id: cached.id },
    include: opportunityInclude,
  });
  if (!row || !canReadSavedOpportunity(row, userId)) throw new MutualOpportunityError("NOT_FOUND");
  const original = cached.peerIntention;
  if (!original || typeof original !== "object" || Array.isArray(original)) return cached;
  const current = viewerProjection(row, userId).peerIntention;
  if (!current) return { ...cached, peerIntention: null };
  if (original.descriptionPreview === current.descriptionPreview) return cached;
  return { ...cached, peerIntention: { ...original, descriptionPreview: null } };
}

function viewerProjection(row: OpportunityRow, viewerId: string) {
  const viewerIsA = row.userAId === viewerId;
  const peer = viewerIsA ? row.userB : row.userA;
  const viewer = viewerIsA ? row.userA : row.userB;
  const peerIntention = viewerIsA ? row.intentB : row.intentA;
  const isExpired = peerIntention.status === "EXPIRED" ||
    (peerIntention.expiresAt !== null && peerIntention.expiresAt <= new Date());
  const ownDecision = row.decisions.find((decision) => decision.userId === viewerId)?.value ?? null;
  const state = row.status === MutualOpportunityStatus.MUTUAL && row.connectionId
    ? "READY_TO_COORDINATE"
    : isExpired || (row.status !== MutualOpportunityStatus.PENDING && row.status !== MutualOpportunityStatus.DRAFT)
      ? "UNAVAILABLE"
      : ownDecision === null
        ? "NEEDS_DECISION"
        : ownDecision === MutualOpportunityDecisionValue.YES
          ? "DECIDED"
          : "CLOSED";
  const mayReadNote = !isExpired && peerIntention.status === "ACTIVE" && canViewExploreContent(row, viewerId);
  const hideExploreIdentity = state !== "READY_TO_COORDINATE" && !row.messageRequest &&
    typeof (row.contextSnapshot as Prisma.JsonObject)?.exploreIntentId === "string";

  return {
    id: row.id,
    viewerIntentId: viewerIsA ? row.intentAId : row.intentBId,
    policyVersion: row.policyVersion,
    isRepeat: Boolean(row.repeatOfPlanId),
    isExpired,
    state,
    topic: row.topic,
    matchKind: row.matchKind,
    matchFit: activityFitProjection(row.contextSnapshot, viewerIsA),
    sharedContext: row.sharedContext,
    viewerStudyGoal: viewerIsA ? row.intentAStudyGoal : row.intentBStudyGoal,
    peerStudyGoal: viewerIsA ? row.intentBStudyGoal : row.intentAStudyGoal,
    viewerTogetherMode: viewerIsA
      ? row.intentATogetherMode
      : row.intentBTogetherMode,
    peerTogetherMode: viewerIsA
      ? row.intentBTogetherMode
      : row.intentATogetherMode,
    activityText: row.activityText,
    sportTag: row.sportTag,
    sportOtherNote: row.sportOtherNote,
    course: row.course,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    timeContext: (row.contextSnapshot as Prisma.JsonObject)?.timeContext ?? null,
    expiresAt: row.expiresAt.toISOString(),
    peer: {
      userId: hideExploreIdentity ? null : peer.id,
      displayName: hideExploreIdentity ? "Student" : displayName(peer),
      avatarUrl: hideExploreIdentity ? null : peer.avatarUrl,
      verifiedStudent: peer.verifiedStudent,
      isPlus: hasPlusAccess(peer.membership),
      major: hideExploreIdentity ? null : peer.major,
      semester: hideExploreIdentity ? null : peer.semester,
      sharedLanguages: sharedLanguages(viewer, peer),
      campus: peer.school,
      languages: peer.userLanguages.slice(0, 1).map(language => language.tag),
    },
    peerIntention: state === "CLOSED" || peerIntention.status === "ENDED" || (state === "UNAVAILABLE" && !isExpired) ||
      !canReadSavedOpportunity(row, viewerId) ? null : {
      activity: {
        topic: peerIntention.topic,
        activityText: peerIntention.activityText,
        studyGoal: peerIntention.studyGoal,
        sportTag: peerIntention.sportTag,
        sportOtherNote: peerIntention.sportOtherNote,
      },
      timePreference: peerIntention.timePreference ?? { kind: "EXACT" },
      timeWindows: peerIntention.timeWindows,
      course: peerIntention.course,
      descriptionPreview: mayReadNote ? peerIntention.note?.trim().slice(0, 96) || null : null,
    },
    isBookmarked: row.bookmarks.some(bookmark => bookmark.userId === viewerId),
    messageRequest: row.messageRequest ? {
      body: row.messageRequest.body,
      intention: (row.contextSnapshot as Prisma.JsonObject)?.messageRequestIntention ?? null,
      direction: row.messageRequest.senderId === viewerId ? "OUTGOING" : "INCOMING",
      // Ignoring a request is private; its sender still sees a sent message.
      status: row.messageRequest.status === "IGNORED" && row.messageRequest.senderId === viewerId
        ? "PENDING" : row.messageRequest.status,
      createdAt: row.messageRequest.createdAt.toISOString(),
    } : null,
    viewerDecision: ownDecision,
    coordination:
      state === "READY_TO_COORDINATE" && row.connectionId
        ? { connectionId: row.connectionId }
        : null,
    version: row.version,
  };
}

function contextSnapshot(options: {
  id: string;
  isRepeat?: boolean;
  topic: SocialIntentTopic;
  matchKind: ActivityMatchClassification["matchKind"];
  sharedContext: ActivityMatchClassification["sharedContext"];
  intentAStudyGoal: string | null;
  intentBStudyGoal: string | null;
  intentATogetherMode: TogetherMode;
  intentBTogetherMode: TogetherMode;
  activityText: string | null;
  sportTag: SportTag | null;
  sportOtherNote: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timeContext: OpportunityTimeContext;
  userA: LimitedUser;
  userB: LimitedUser;
  course: { id: string; code: string | null; name: string } | null;
  activityFit: (ReturnType<typeof activityFit> & {
    intentAActivityText: string | null;
    intentBActivityText: string | null;
  }) | ReturnType<typeof discoveryFit>["snapshot"] | null;
}): Prisma.InputJsonObject {
  return {
    version: 1,
    sourceKind: "MUTUAL_OPPORTUNITY",
    sourceId: options.id,
    isRepeat: options.isRepeat ?? false,
    title: options.activityFit?.basis === "DIFFERENT_ACTIVITY" ? "Do something together" : topicTitle(options),
    startsAt: options.startsAt?.toISOString() ?? null,
    endsAt: options.endsAt?.toISOString() ?? null,
    timeContext: options.timeContext,
    location: null,
    planType: options.activityFit?.basis === "DIFFERENT_ACTIVITY" ? "CUSTOM" : planType(options.topic),
    participantIds: [options.userA.id, options.userB.id],
    author: { id: options.userA.id, displayName: displayName(options.userA) },
    course: options.course
      ? { id: options.course.id, code: options.course.code, name: options.course.name }
      : null,
    matchKind: options.matchKind,
    sharedContext: options.sharedContext,
    intentAStudyGoal: options.intentAStudyGoal,
    intentBStudyGoal: options.intentBStudyGoal,
    intentATogetherMode: options.intentATogetherMode,
    intentBTogetherMode: options.intentBTogetherMode,
    activityText: options.activityText,
    sportTag: options.sportTag,
    sportOtherNote: options.sportOtherNote,
    activityFit: options.activityFit,
  };
}

async function expireStaleForUser(userId: string, now: Date) {
  const stale = await prisma.mutualOpportunity.findMany({
    where: {
      status: { in: ["PENDING", "DRAFT"] },
      AND: [
        { OR: [{ userAId: userId }, { userBId: userId }] },
        { OR: [
          { expiresAt: { lte: now } },
          { startsAt: { lte: now } },
          { intentA: { status: { not: "ACTIVE" } } },
          { intentB: { status: { not: "ACTIVE" } } },
        ] },
      ],
    },
    select: { id: true },
  });
  if (stale.length === 0) return;
  await prisma.mutualOpportunity.updateMany({
    where: { id: { in: stale.map((row) => row.id) }, status: { in: ["PENDING", "DRAFT"] } },
    data: { status: "EXPIRED", terminalAt: now, version: { increment: 1 } },
  });
}

async function lockIntentRows(
  tx: Prisma.TransactionClient,
  intentIds: string[],
) {
  const orderedIds = [...intentIds].sort();
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "WeeklyIntent"
    WHERE "id" IN (${Prisma.join(orderedIds)})
    ORDER BY "id"
    FOR UPDATE
  `);
  return orderedIds;
}

async function lockActiveMatchingSessions(
  tx: Prisma.TransactionClient,
  userIds: string[],
) {
  const orderedUserIds = [...new Set(userIds)].sort();
  if (orderedUserIds.length === 0) return true;
  await tx.$queryRaw(Prisma.sql`
    SELECT "userId"
    FROM "TogetherMatchingSession"
    WHERE "userId" IN (${Prisma.join(orderedUserIds)})
    ORDER BY "userId"
    FOR UPDATE
  `);
  // Read the clock only after every session row is locked. If this transaction
  // waited behind Stop, or the 48-hour window elapsed while waiting, the final
  // insert must observe that authoritative state rather than the earlier
  // candidate-query timestamp.
  const recheckNow = new Date();
  const activeSessions = await tx.togetherMatchingSession.findMany({
    where: {
      userId: { in: orderedUserIds },
      stoppedAt: null,
      matchingUntil: { gt: recheckNow },
    },
    select: { userId: true },
  });
  return activeSessions.length === orderedUserIds.length;
}

async function createCandidateOpportunity(options: {
  ownerIntent: {
    id: string;
    createdAt: Date;
    userId: string;
    topic: SocialIntentTopic;
    courseId: string | null;
    togetherMode: TogetherMode;
    studyGoal: string | null;
    activityText: string | null;
    sportTag: SportTag | null;
    sportOtherNote: string | null;
    timeWindows: Prisma.JsonValue;
    timePreference: Prisma.JsonValue;
    automaticMatching: boolean;
    timeZone: string;
    expiresAt: Date | null;
    version: number;
    user: LimitedUser;
  };
  candidateIntent: {
    id: string;
    createdAt: Date;
    userId: string;
    topic: SocialIntentTopic;
    courseId: string | null;
    togetherMode: TogetherMode;
    studyGoal: string | null;
    activityText: string | null;
    sportTag: SportTag | null;
    sportOtherNote: string | null;
    timeWindows: Prisma.JsonValue;
    timePreference: Prisma.JsonValue;
    automaticMatching: boolean;
    timeZone: string;
    expiresAt: Date | null;
    version: number;
    user: LimitedUser;
    course: { id: string; code: string | null; name: string } | null;
  };
  now: Date;
}): Promise<CreatedMutualOpportunityMatch | null> {
  const { ownerIntent, candidateIntent, now } = options;
  const discovery = isV2FeatureEnabled("v2DiscoveryMatching")
    ? discoveryFit(ownerIntent, candidateIntent, now) : null;
  if (!discovery && ownerIntent.topic !== candidateIntent.topic) return null;
  const activityMatch = discovery?.classification ?? classifyActivityMatch(
    ownerIntent, candidateIntent, isV2FeatureEnabled("v2ActivityFit"),
  );
  if (!activityMatch) return null;
  if (
    !discovery && (ownerIntent.courseId || candidateIntent.courseId) &&
    ownerIntent.courseId !== candidateIntent.courseId
  ) return null;
  if (!discovery && sharedLanguages(ownerIntent.user, candidateIntent.user).length === 0) return null;
  const overlap = discovery?.timing ?? compatibleIntentTiming(ownerIntent, candidateIntent, now);
  if (!overlap) return null;
  if (!discovery && !overlap.startsAt && !isV2FeatureEnabled("v2FlexibleTiming")) return null;
  const expiresAt = overlap.expiresAt;
  if (expiresAt <= now) return null;

  const ownerFirst = ownerIntent.userId.localeCompare(candidateIntent.userId) < 0;
  const userA = ownerFirst ? ownerIntent.user : candidateIntent.user;
  const userB = ownerFirst ? candidateIntent.user : ownerIntent.user;
  const intentAId = ownerFirst ? ownerIntent.id : candidateIntent.id;
  const intentBId = ownerFirst ? candidateIntent.id : ownerIntent.id;
  const intentAActivity = ownerFirst ? activityMatch.first : activityMatch.second;
  const intentBActivity = ownerFirst ? activityMatch.second : activityMatch.first;
  const fit = discovery ? {
    ...discovery.snapshot,
    intentAActivityText: ownerFirst ? ownerIntent.activityText : candidateIntent.activityText,
    intentBActivityText: ownerFirst ? candidateIntent.activityText : ownerIntent.activityText,
    intentAActivity: ownerFirst ? discovery.snapshot.intentAActivity : discovery.snapshot.intentBActivity,
    intentBActivity: ownerFirst ? discovery.snapshot.intentBActivity : discovery.snapshot.intentAActivity,
  } : {
    ...activityFit(activityMatch, overlap.overlapMinutes, Boolean(ownerIntent.timePreference || candidateIntent.timePreference)),
    intentAActivityText: ownerFirst ? ownerIntent.activityText : candidateIntent.activityText,
    intentBActivityText: ownerFirst ? candidateIntent.activityText : ownerIntent.activityText,
  };
  // A related activity has no agreed concrete title yet; the Plan editor uses
  // the shared topic, and the new card shows both original descriptions.
  const sharedActivityText = fit.basis === "RELATED_ACTIVITY" || fit.basis === "DIFFERENT_ACTIVITY" ? null : ownerIntent.activityText;
  const sharedSportTag = fit.basis === "DIFFERENT_ACTIVITY" ? null : ownerIntent.sportTag;
  const sharedSportNote = fit.basis === "DIFFERENT_ACTIVITY" ? null : ownerIntent.sportOtherNote;
  const sharedCourse = ownerIntent.courseId === candidateIntent.courseId ? candidateIntent.course : null;
  // Pre-concrete legacy intents remain eligible under their old rules, but
  // without a declared activity there is no basis for public activity points.
  const fitSnapshot = discovery || ownerIntent.activityText || ownerIntent.studyGoal || ownerIntent.sportTag
    ? fit : null;

  return prisma.$transaction(async (tx) =>
    withCanonicalConnectionScope(tx, userA.id, userB.id, async (scope) => {
      if (scope.existing && scope.existing.status !== ConnectionStatus.ACTIVE) return null;

      const intentIds = await lockIntentRows(
        tx,
        [ownerIntent.id, candidateIntent.id],
      );
      // Published intentions use their locked lifecycle. Only legacy intents
      // require the separate session consent, rechecked after acquiring locks.
      if (!await lockActiveMatchingSessions(
        tx,
        [ownerIntent, candidateIntent].filter(intent => !intent.automaticMatching).map(intent => intent.userId),
      )) return null;
      const lockedIntents = await tx.weeklyIntent.findMany({
        where: { id: { in: intentIds } },
        select: {
          id: true,
          userId: true,
          topic: true,
          courseId: true,
          togetherMode: true,
          studyGoal: true,
          activityText: true,
          sportTag: true,
          sportOtherNote: true,
          timeWindows: true,
          timePreference: true,
          automaticMatching: true,
          timeZone: true,
          expiresAt: true,
          status: true,
          version: true,
        },
      });
      const expected = new Map([
        [ownerIntent.id, ownerIntent],
        [candidateIntent.id, candidateIntent],
      ]);
      const recheckNow = new Date();
      const intentsAreCurrent = lockedIntents.length === 2 &&
        lockedIntents.every((intent) => {
          const snapshot = expected.get(intent.id);
          return snapshot !== undefined &&
            intent.userId === snapshot.userId &&
            intent.status === "ACTIVE" &&
            (intent.expiresAt === null || intent.expiresAt > recheckNow) &&
            intent.automaticMatching === snapshot.automaticMatching &&
            (!intent.automaticMatching || isV2FeatureEnabled("v2AutomaticMatching")) &&
            intent.version === snapshot.version &&
            intent.topic === snapshot.topic &&
            intent.courseId === snapshot.courseId &&
            intent.togetherMode === snapshot.togetherMode &&
            intent.studyGoal === snapshot.studyGoal &&
            intent.activityText === snapshot.activityText &&
            intent.sportTag === snapshot.sportTag &&
            intent.sportOtherNote === snapshot.sportOtherNote &&
            intent.timeZone === snapshot.timeZone &&
            JSON.stringify(intent.timePreference) === JSON.stringify(snapshot.timePreference) &&
            JSON.stringify(intent.timeWindows) === JSON.stringify(snapshot.timeWindows);
        });
      if (!intentsAreCurrent) return null;

      const repeat = await repeatEligibility(tx, userA.id, userB.id, now);
      // Discovery may introduce a new activity without answered historical
      // feedback. It never treats that omission as consent or a repeat encounter.
      if (discovery && !repeat.discoveryAllowed) return null;
      if (!discovery && repeat.hasHistory && (!isV2FeatureEnabled("v2MeetAgain") || !repeat.source ||
        ownerIntent.createdAt <= repeat.source.endedAt ||
        candidateIntent.createdAt <= repeat.source.endedAt)) return null;
      const repeatSource = isV2FeatureEnabled("v2MeetAgain") && repeat.source &&
        ownerIntent.createdAt > repeat.source.endedAt && candidateIntent.createdAt > repeat.source.endedAt
        ? repeat.source : null;

      // A peer may not have refreshed Together since an older opportunity's
      // decision window elapsed. Retire those rows here so an expired PENDING
      // record cannot monopolize an otherwise active intent.
      await tx.mutualOpportunity.updateMany({
        where: {
          status: "PENDING",
          AND: [
            {
              OR: [
                { intentAId: { in: intentIds } },
                { intentBId: { in: intentIds } },
              ],
            },
            {
              OR: [
                { expiresAt: { lte: now } },
                { startsAt: { lte: now } },
                { intentA: { status: { not: "ACTIVE" } } },
                { intentB: { status: { not: "ACTIVE" } } },
              ],
            },
          ],
        },
        data: {
          status: "EXPIRED",
          terminalAt: now,
          version: { increment: 1 },
        },
      });

      const [blocked, moderated, recent, occupationRows] = await Promise.all([
        tx.block.findFirst({
          where: {
            OR: [
              { blockerId: userA.id, blockedId: userB.id },
              { blockerId: userB.id, blockedId: userA.id },
            ],
          },
          select: { id: true },
        }),
        tx.moderationBlock.findFirst({
          where: { userId: { in: [userA.id, userB.id] }, isActive: true },
          select: { id: true },
        }),
        tx.mutualOpportunity.findFirst({
          where: {
            userAId: userA.id,
            userBId: userB.id,
            createdAt: { gte: new Date(now.getTime() - PAIR_COOLDOWN_MS) },
            ...(discovery ? { decisions: { some: { value: { in: ["NO", "WITHDRAWN"] } } } } : {}),
          },
          orderBy: { createdAt: "desc" },
          select: { id: true, createdAt: true },
        }),
        tx.mutualOpportunity.findMany({
          where: {
            status: { in: ["PENDING", "MUTUAL"] },
            OR: [
              { intentAId: { in: intentIds } },
              { intentBId: { in: intentIds } },
              { userAId: userA.id, userBId: userB.id },
            ],
          },
          select: { id: true, status: true },
        }),
      ]);
      const completedCooldown = !discovery && repeatSource &&
        recent && recent.createdAt < repeatSource.endedAt;
      if (blocked || moderated || (recent && !completedCooldown)) return null;

      // Cooldown is historical and was checked above. Occupation is narrower:
      // an arranged MUTUAL row remains immutable history, but once its trusted
      // source Plan is ACCEPTED it is no longer an actionable pair slot.
      const mutualOccupationIds = occupationRows.flatMap((row) =>
        row.status === "MUTUAL" ? [row.id] : []
      );
      const acceptedOrigins = mutualOccupationIds.length > 0
        ? await tx.planRequest.findMany({
            where: {
              originKind: "MUTUAL_OPPORTUNITY",
              originId: { in: mutualOccupationIds },
              status: "ACCEPTED",
            },
            select: { originId: true },
          })
        : [];
      const arrangedOpportunityIds = new Set(
        acceptedOrigins.flatMap((row) => row.originId ? [row.originId] : []),
      );
      const hasOpenOccupation = occupationRows.some(
        (row) =>
          row.status === "PENDING" || !arrangedOpportunityIds.has(row.id),
      );
      if (hasOpenOccupation) return null;

      const placeholder = contextSnapshot({
        activityFit: fitSnapshot,
        id: "pending",
        isRepeat: Boolean(repeatSource),
        topic: ownerIntent.topic,
        matchKind: activityMatch.matchKind,
        sharedContext: activityMatch.sharedContext,
        intentAStudyGoal: intentAActivity.displayStudyGoal,
        intentBStudyGoal: intentBActivity.displayStudyGoal,
        intentATogetherMode: intentAActivity.togetherMode,
        intentBTogetherMode: intentBActivity.togetherMode,
        activityText: sharedActivityText,
        sportTag: sharedSportTag,
        sportOtherNote: sharedSportNote,
        startsAt: overlap.startsAt,
        endsAt: overlap.endsAt,
        timeContext: overlap.context,
        userA,
        userB,
        course: sharedCourse,
      });
      const inserted = await tx.mutualOpportunity.createMany({
        data: [{
          userAId: userA.id,
          userBId: userB.id,
          intentAId,
          intentBId,
          topic: ownerIntent.topic,
          matchKind: activityMatch.matchKind,
          sharedContext: activityMatch.sharedContext,
          intentAStudyGoal: intentAActivity.displayStudyGoal,
          intentBStudyGoal: intentBActivity.displayStudyGoal,
          intentATogetherMode: intentAActivity.togetherMode,
          intentBTogetherMode: intentBActivity.togetherMode,
          courseId: sharedCourse?.id ?? null,
          activityText: sharedActivityText,
          sportTag: sharedSportTag,
          sportOtherNote: sharedSportNote,
          startsAt: overlap.startsAt,
          endsAt: overlap.endsAt,
          expiresAt,
          contextSnapshot: placeholder,
          repeatOfPlanId: repeatSource?.planId ?? null,
        }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) return null;
      const created = await tx.mutualOpportunity.findUniqueOrThrow({
        where: { intentAId_intentBId: { intentAId, intentBId } },
        select: { id: true, userAId: true, userBId: true },
      });
      await tx.mutualOpportunity.update({
        where: { id: created.id },
        data: {
          contextSnapshot: contextSnapshot({
            activityFit: fitSnapshot,
            id: created.id,
            isRepeat: Boolean(repeatSource),
            topic: ownerIntent.topic,
            matchKind: activityMatch.matchKind,
            sharedContext: activityMatch.sharedContext,
            intentAStudyGoal: intentAActivity.displayStudyGoal,
            intentBStudyGoal: intentBActivity.displayStudyGoal,
            intentATogetherMode: intentAActivity.togetherMode,
            intentBTogetherMode: intentBActivity.togetherMode,
            activityText: sharedActivityText,
            sportTag: sharedSportTag,
            sportOtherNote: sharedSportNote,
            startsAt: overlap.startsAt,
            endsAt: overlap.endsAt,
            timeContext: overlap.context,
            userA,
            userB,
            course: sharedCourse,
          }),
        },
      });
      return {
        opportunityId: created.id,
        userAId: created.userAId,
        userBId: created.userBId,
      };
    }),
  );
}

function matchingEnrollmentWhere(now: Date): Prisma.WeeklyIntentWhereInput {
  return {
    exploreResponseToId: null,
    OR: [
      ...(isV2FeatureEnabled("v2AutomaticMatching") ? [{ automaticMatching: true }] : []),
      { automaticMatching: false, user: { togetherMatchingSession: { is: {
        stoppedAt: null, matchingUntil: { gt: now },
      } } } },
    ],
  };
}

export async function generateMutualOpportunitiesForUser(
  userId: string,
): Promise<CreatedMutualOpportunityMatch[]> {
  const now = new Date();
  await expireStaleForUser(userId, now);
  const discoveryEnabled = isV2FeatureEnabled("v2DiscoveryMatching");
  const ownerIntents = await prisma.weeklyIntent.findMany({
    where: {
      ...matchingEnrollmentWhere(now),
      userId,
      status: "ACTIVE",
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
      mutualOpportunitiesAsA: {
        none: { status: { in: ["PENDING", "MUTUAL"] } },
      },
      mutualOpportunitiesAsB: {
        none: { status: { in: ["PENDING", "MUTUAL"] } },
      },
      user: {
        onboardingComplete: true,
        isGuest: false,
        verifiedStudent: true,
        hideFromDiscovery: false,
        hideFromRecommendations: false,
        moderationBlocks: { none: { isActive: true } },
      },
    },
    // Every currently unoccupied intent gets one matching pass. Oldest first
    // prevents a newly-created intent from repeatedly starving earlier ones.
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      userId: true,
      topic: true,
      courseId: true,
      togetherMode: true,
      studyGoal: true,
      activityText: true,
      sportTag: true,
      sportOtherNote: true,
      timeWindows: true,
      timePreference: true,
      automaticMatching: true,
      timeZone: true,
      expiresAt: true,
      version: true,
      user: { select: opportunityInclude.userA.select },
      createdAt: true,
    },
  });
  if (ownerIntents.length === 0) return [];
  const owner = ownerIntents[0]!.user;
  if (
    !discoveryEnabled && (!owner.verifiedStudent ||
    normalizeSchoolCode(owner.school) === null ||
    owner.userLanguages.length === 0)
  ) return [];

  const candidates = await prisma.weeklyIntent.findMany({
    where: {
      ...matchingEnrollmentWhere(now),
      userId: { not: userId },
      status: "ACTIVE",
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
      ...(!discoveryEnabled ? { topic: { in: [...new Set(ownerIntents.map((intent) => intent.topic))] } } : {}),
      mutualOpportunitiesAsA: {
        none: {
          OR: [
            { status: "MUTUAL" },
            {
              status: "PENDING",
              expiresAt: { gt: now },
              OR: [{ startsAt: null }, { startsAt: { gt: now } }],
              intentA: { status: "ACTIVE" },
              intentB: { status: "ACTIVE" },
            },
          ],
        },
      },
      mutualOpportunitiesAsB: {
        none: {
          OR: [
            { status: "MUTUAL" },
            {
              status: "PENDING",
              expiresAt: { gt: now },
              OR: [{ startsAt: null }, { startsAt: { gt: now } }],
              intentA: { status: "ACTIVE" },
              intentB: { status: "ACTIVE" },
            },
          ],
        },
      },
      user: {
        onboardingComplete: true,
        isGuest: false,
        verifiedStudent: true,
        hideFromDiscovery: false,
        hideFromRecommendations: false,
        moderationBlocks: { none: { isActive: true } },
      },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    // Discovery must not report an empty pool just because its first 240 rows
    // belong to unavailable pairs. Rank the current participating supply.
    take: discoveryEnabled ? undefined : MAX_MATCH_CANDIDATES_PER_REFRESH,
    select: {
      id: true,
      userId: true,
      topic: true,
      courseId: true,
      togetherMode: true,
      studyGoal: true,
      activityText: true,
      sportTag: true,
      sportOtherNote: true,
      timeWindows: true,
      timePreference: true,
      automaticMatching: true,
      timeZone: true,
      expiresAt: true,
      version: true,
      user: { select: opportunityInclude.userB.select },
      createdAt: true,
      course: { select: { id: true, code: true, name: true } },
    },
  });

  const ownerSchool = normalizeSchoolCode(owner.school);
  const created: CreatedMutualOpportunityMatch[] = [];
  type RankedPair = { ownerIntent: typeof ownerIntents[number]; candidate: typeof candidates[number];
    fit: { score: number; activityPoints: number }; certainty: number };
  const rankedPairs = ownerIntents.flatMap(ownerIntent => {
    return candidates.flatMap<RankedPair>((candidate) => {
      if (discoveryEnabled) {
        const discovery = discoveryFit(ownerIntent, candidate, now);
        return [{ ownerIntent, candidate, fit: discovery.snapshot, certainty: discovery.timing.certainty }];
      }
      const match = classifyActivityMatch(ownerIntent, candidate, isV2FeatureEnabled("v2ActivityFit"));
      const overlap = compatibleIntentTiming(ownerIntent, candidate, now);
      if (!match || !overlap) return [];
      const fit = activityFit(match, overlap.overlapMinutes, Boolean(ownerIntent.timePreference || candidate.timePreference));
      return [{ ownerIntent, candidate, fit, certainty: overlap.certainty }];
    }).sort((left, right) => right.certainty - left.certainty || right.fit.score - left.fit.score ||
      right.fit.activityPoints - left.fit.activityPoints);
  });
  if (discoveryEnabled) rankedPairs.sort((a, b) => b.fit.score - a.fit.score || b.fit.activityPoints - a.fit.activityPoints);
  const filledIntents = new Set<string>();
  for (const { ownerIntent, candidate } of rankedPairs) {
      if (filledIntents.has(ownerIntent.id)) continue;
      const candidateSchool = normalizeSchoolCode(candidate.user.school);
      const sameSchool =
        ownerSchool !== null &&
        candidateSchool !== null &&
        ownerSchool === candidateSchool;
      if (!discoveryEnabled && !sameSchool) continue;
      const opportunity = await createCandidateOpportunity({
        ownerIntent,
        candidateIntent: candidate,
        now,
      });
      if (opportunity) {
        created.push(opportunity);
        filledIntents.add(ownerIntent.id);
      }
  }
  return created;
}

async function rowsForUser(userId: string) {
  const acceptedOrigins = await prisma.planRequest.findMany({
    where: {
      originKind: "MUTUAL_OPPORTUNITY",
      status: "ACCEPTED",
      originId: { not: null },
      OR: [{ proposerUserId: userId }, { receiverUserId: userId }],
    },
    select: { originId: true },
  });
  const acceptedOpportunityIds = acceptedOrigins.flatMap((row) =>
    row.originId ? [row.originId] : []
  );
  return prisma.mutualOpportunity.findMany({
    where: {
      ...(acceptedOpportunityIds.length > 0
        ? { id: { notIn: acceptedOpportunityIds } }
        : {}),
      OR: [{ userAId: userId }, { userBId: userId }],
      AND: [{ OR: [
        { status: { in: ["PENDING", "MUTUAL"] } },
        { status: "DRAFT", contextSnapshot: { path: ["explorePreparedBy"], equals: userId } },
      ] }],
    },
    include: opportunityInclude,
    orderBy: [{ updatedAt: "desc" }, { startsAt: "asc" }],
    take: 32,
  });
}

export async function listMutualOpportunities(userId: string, generate: boolean) {
  const now = new Date();
  await expireStaleForUser(userId, now);
  if (generate) await generateMutualOpportunitiesForUser(userId);
  const [current, saved, blocks] = await Promise.all([
    rowsForUser(userId),
    prisma.mutualOpportunity.findMany({
      where: { bookmarks: { some: { userId } } },
      include: opportunityInclude,
      orderBy: { updatedAt: "desc" },
    }),
    prisma.block.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      select: { blockerId: true, blockedId: true } }),
  ]);
  const blockedIds = new Set(blocks.map(block => block.blockerId === userId ? block.blockedId : block.blockerId));
  const rows = [...new Map([...current, ...saved].map(row => [row.id, row])).values()]
    .filter(row => !blockedIds.has(row.userAId) && !blockedIds.has(row.userBId))
    .filter(row => canReadSavedOpportunity(row, userId));
  const hasDiscovery = rows.some(row => activityFitProjection(row.contextSnapshot, true)?.policyVersion === "DISCOVERY_FIT_V1");
  return {
    opportunities: rows
      .map((row) => viewerProjection(row, userId))
      .filter((row) =>
        row.isBookmarked || row.state === "NEEDS_DECISION" ||
        row.state === "DECIDED" ||
        row.state === "READY_TO_COORDINATE"
      ).sort((a, b) => {
        if (!hasDiscovery) return 0;
        return (b.matchFit?.score ?? -1) - (a.matchFit?.score ?? -1);
      }),
  };
}

async function lockedOpportunity(
  tx: Prisma.TransactionClient,
  opportunityId: string,
) {
  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "MutualOpportunity" WHERE "id" = ${opportunityId} FOR UPDATE
  `);
  return tx.mutualOpportunity.findUnique({
    where: { id: opportunityId },
    include: opportunityInclude,
  });
}

/** Legacy interest route; new clients use a private contact draft and explicit first message. */
export async function expressExploreInterest(userId: string, intentId: string) {
  return resolveExploreOpportunity(userId, intentId, false);
}

export async function prepareExploreOpportunity(userId: string, intentId: string) {
  return (await resolveExploreOpportunity(userId, intentId, true)).opportunity;
}

async function resolveExploreOpportunity(userId: string, intentId: string, prepareOnly: boolean) {
  const seed = await prisma.weeklyIntent.findUnique({ where: { id: intentId }, select: { userId: true } });
  if (!seed || seed.userId === userId) throw new MutualOpportunityError("NOT_FOUND");
  await expireStaleForUser(userId, new Date());
  const result = await prisma.$transaction(async (tx) =>
    withCanonicalConnectionScope(tx, userId, seed.userId, async (scope) => {
      const now = new Date();
      await lockIntentRows(tx, [intentId]);
      const viewer = await tx.user.findFirst({
        where: { id: userId, onboardingComplete: true, verifiedStudent: true, isGuest: false,
          hideFromDiscovery: false, hideFromRecommendations: false,
          moderationBlocks: { none: { isActive: true } } },
        select: opportunityInclude.userA.select,
      });
      if (!viewer?.school) throw new MutualOpportunityError("NOT_FOUND");
      const target = await tx.weeklyIntent.findFirst({
        where: { ...realExploreIntentWhere(userId, { username: viewer.username, school: viewer.school }, now), id: intentId },
        include: { user: { select: opportunityInclude.userB.select } },
      });
      const blocked = await tx.block.findFirst({ where: { OR: [
        { blockerId: userId, blockedId: seed.userId }, { blockerId: seed.userId, blockedId: userId },
      ] }, select: { id: true } });
      if (!target || blocked || (scope.existing && scope.existing.status !== "ACTIVE")) {
        throw new MutualOpportunityError("NOT_FOUND");
      }
      const userAId = scope.pair.minUserId;
      const userBId = scope.pair.maxUserId;
      const existing = await tx.mutualOpportunity.findFirst({
        where: { userAId, userBId, OR: [{ intentAId: intentId }, { intentBId: intentId }],
          status: { in: prepareOnly ? ["DRAFT", "PENDING", "MUTUAL"] : ["PENDING", "MUTUAL"] } },
        include: opportunityInclude, orderBy: { createdAt: "desc" },
      });
      if (existing?.status === "MUTUAL") return { opportunity: viewerProjection(existing, userId), created: false };
      if (existing && existing.expiresAt > now && (!existing.startsAt || existing.startsAt > now)) {
        if (prepareOnly) return { opportunity: viewerProjection(existing, userId), created: false };
        return { existingId: existing.id, created: false };
      }
      const permission = await repeatEligibility(tx, userId, target.userId, now);
      if (!permission.discoveryAllowed) throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      const recentNo = await tx.mutualOpportunity.findFirst({ where: {
        userAId, userBId, createdAt: { gte: new Date(now.getTime() - PAIR_COOLDOWN_MS) },
        decisions: { some: { value: { in: ["NO", "WITHDRAWN"] } } },
      }, select: { id: true } });
      if (recentNo) throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      const occupied = await tx.mutualOpportunity.findMany({ where: {
        AND: [
          { OR: [{ intentAId: intentId }, { intentBId: intentId }, { userAId, userBId }] },
          { OR: [{ status: "MUTUAL" }, { status: "PENDING", expiresAt: { gt: now },
            OR: [{ startsAt: null }, { startsAt: { gt: now } }],
            intentA: { status: "ACTIVE" }, intentB: { status: "ACTIVE" } }] },
        ],
      }, select: { id: true, status: true } });
      const arranged = await tx.planRequest.findMany({ where: {
        originKind: "MUTUAL_OPPORTUNITY", originId: { in: occupied.map(row => row.id) }, status: "ACCEPTED",
      }, select: { originId: true } });
      if (!prepareOnly && occupied.some(row => row.status === "PENDING" || !arranged.some(plan => plan.originId === row.id))) {
        throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      // Private contact context, excluded from My Intentions and automatic matching.
      // DRAFT does not reserve the author's intention or notify either participant.
      // Clicking a broad activity card does not assert the author's exact availability.
      const response = await tx.weeklyIntent.create({ data: {
        userId, exploreResponseToId: target.id, topic: target.topic,
        togetherMode: target.togetherMode, studyGoal: target.studyGoal,
        activityText: target.activityText, sportTag: target.sportTag, sportOtherNote: target.sportOtherNote,
        timeWindows: [], timePreference: { kind: "UNDECIDED" }, timeZone: target.timeZone,
        automaticMatching: false, exploreVisible: false, expiresAt: null,
      } });
      const fit = discoveryFit({ ...response, user: viewer }, target, now);
      const viewerFirst = userId === userAId;
      const userA = viewerFirst ? viewer : target.user;
      const userB = viewerFirst ? target.user : viewer;
      const orientedFit = { ...fit.snapshot,
        intentAActivityText: viewerFirst ? response.activityText : target.activityText,
        intentBActivityText: viewerFirst ? target.activityText : response.activityText,
        intentAActivity: viewerFirst ? fit.snapshot.intentAActivity : fit.snapshot.intentBActivity,
        intentBActivity: viewerFirst ? fit.snapshot.intentBActivity : fit.snapshot.intentAActivity,
      };
      const context = { activityFit: orientedFit, topic: target.topic,
        matchKind: fit.classification.matchKind, sharedContext: fit.classification.sharedContext,
        intentAStudyGoal: target.studyGoal, intentBStudyGoal: target.studyGoal,
        intentATogetherMode: target.togetherMode, intentBTogetherMode: target.togetherMode,
        activityText: target.activityText, sportTag: target.sportTag, sportOtherNote: target.sportOtherNote,
        startsAt: fit.timing.startsAt, endsAt: fit.timing.endsAt,
        timeContext: fit.timing.context, userA, userB, course: null,
      };
      const row = await tx.mutualOpportunity.create({ data: {
        userAId, userBId, intentAId: viewerFirst ? response.id : target.id,
        intentBId: viewerFirst ? target.id : response.id,
        topic: context.topic, matchKind: context.matchKind, sharedContext: context.sharedContext,
        intentAStudyGoal: context.intentAStudyGoal, intentBStudyGoal: context.intentBStudyGoal,
        intentATogetherMode: context.intentATogetherMode, intentBTogetherMode: context.intentBTogetherMode,
        activityText: target.activityText, sportTag: target.sportTag, sportOtherNote: target.sportOtherNote,
        startsAt: context.startsAt, endsAt: context.endsAt, expiresAt: fit.timing.expiresAt,
        contextSnapshot: { ...contextSnapshot({ ...context, id: "pending" }), exploreIntentId: target.id, ...(prepareOnly ? { explorePreparedBy: userId } : {}) },
        status: prepareOnly ? "DRAFT" : "PENDING",
        ...(prepareOnly ? {} : { decisions: { create: { userId, value: "YES" as const } } }),
      }, include: opportunityInclude });
      const updated = await tx.mutualOpportunity.update({ where: { id: row.id }, data: {
        contextSnapshot: { ...contextSnapshot({ ...context, id: row.id }), exploreIntentId: target.id, ...(prepareOnly ? { explorePreparedBy: userId } : {}) },
      }, include: opportunityInclude });
      return { opportunity: viewerProjection(updated, userId), created: true };
    }),
  );
  if ("existingId" in result && result.existingId) {
    const saved = await decideMutualOpportunity({ userId, opportunityId: result.existingId, decision: "YES" });
    return { opportunity: saved.opportunity, activated: saved.opportunity.state === "READY_TO_COORDINATE" };
  }
  return { opportunity: result.opportunity!, activated: false };
}

/** Read the latest pair history under the canonical connection lock. A pending
 * greeting is not permission to start a conversation after that history changes. */
async function introductionStillAllowed(
  tx: Prisma.TransactionClient,
  row: Pick<OpportunityRow, "contextSnapshot" | "userAId" | "userBId" | "repeatOfPlanId">,
  now: Date,
) {
  const discovery = activityFitProjection(row.contextSnapshot, true)?.policyVersion === "DISCOVERY_FIT_V1";
  if (!discovery && !row.repeatOfPlanId) return true;
  if (row.repeatOfPlanId && !isV2FeatureEnabled("v2MeetAgain")) return false;
  const permission = await repeatEligibility(tx, row.userAId, row.userBId, now);
  return (!discovery || permission.discoveryAllowed) &&
    (!row.repeatOfPlanId || permission.source?.planId === row.repeatOfPlanId);
}

/** Recheck delayed notifications immediately before dispatch without holding
 * the pair lock across push delivery. */
export async function isPendingOpportunityDeliverable(opportunityId: string, userId: string, senderId?: string) {
  if (!isV2FeatureEnabled("v2WeeklyIntent") || !isV2FeatureEnabled("v2MutualOpportunity")) return false;
  const seed = await prisma.mutualOpportunity.findFirst({
    where: { id: opportunityId, OR: [{ userAId: userId }, { userBId: userId }] },
    select: { userAId: true, userBId: true },
  });
  if (!seed || (senderId !== undefined && senderId !== (seed.userAId === userId ? seed.userBId : seed.userAId))) return false;
  return prisma.$transaction(tx => withCanonicalConnectionScope(tx, seed.userAId, seed.userBId, async scope => {
    if (scope.existing && scope.existing.status !== "ACTIVE") return false;
    const now = new Date();
    const active: Prisma.WeeklyIntentWhereInput = {
      status: "ACTIVE", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    };
    const participant = { moderationBlocks: { none: { isActive: true } } };
    const row = await tx.mutualOpportunity.findFirst({
      where: {
        id: opportunityId, ...seed, status: "PENDING", expiresAt: { gt: now },
        AND: [unblockedOpportunityAccess(userId), { OR: [{ startsAt: null }, { startsAt: { gt: now } }] }],
        userA: participant, userB: participant, intentA: active, intentB: active,
        ...(senderId !== undefined ? { messageRequest: { is: { senderId, status: "PENDING" } } } : {}),
      },
      select: { userAId: true, userBId: true, repeatOfPlanId: true, contextSnapshot: true },
    });
    return !!row && await introductionStillAllowed(tx, row, now);
  }));
}

export async function decideMutualOpportunity(options: {
  userId: string;
  opportunityId: string;
  decision: "YES" | "NO";
}) {
  const seed = await prisma.mutualOpportunity.findFirst({
    where: {
      id: options.opportunityId,
      OR: [{ userAId: options.userId }, { userBId: options.userId }],
    },
    select: {
      userAId: true,
      userBId: true,
      intentAId: true,
      intentBId: true,
    },
  });
  if (!seed) throw new MutualOpportunityError("NOT_FOUND");

  return prisma.$transaction(async (tx) =>
    withCanonicalConnectionScope(tx, seed.userAId, seed.userBId, async (scope) => {
      await lockIntentRows(tx, [seed.intentAId, seed.intentBId]);
      let row = await lockedOpportunity(tx, options.opportunityId);
      if (!row || (row.userAId !== options.userId && row.userBId !== options.userId)) {
        throw new MutualOpportunityError("NOT_FOUND");
      }
      const now = new Date();
      const privateDraft = row.status === "DRAFT" && options.decision === "NO" &&
        (row.contextSnapshot as Prisma.JsonObject)?.explorePreparedBy === options.userId;
      if ((row.status !== "PENDING" && !privateDraft) || row.expiresAt <= now || (row.startsAt !== null && row.startsAt <= now)) {
        throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      if (options.decision === "YES" && !await introductionStillAllowed(tx, row, now)) {
        throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      if (row.messageRequest) throw new MutualOpportunityError("DECISION_FINAL");
      const existing = row.decisions.find((decision) => decision.userId === options.userId);
      if (existing && existing.value !== options.decision) {
        throw new MutualOpportunityError("DECISION_FINAL");
      }
      if (!existing) {
        await tx.mutualOpportunityDecision.create({
          data: {
            opportunityId: row.id,
            userId: options.userId,
            value: options.decision,
          },
        });
      }
      row = (await lockedOpportunity(tx, row.id))!;
      if (options.decision === "NO") {
        const unavailable = await tx.mutualOpportunity.update({
          where: { id: row.id },
          data: {
            status: "UNAVAILABLE",
            terminalAt: now,
            version: { increment: 1 },
          },
          include: opportunityInclude,
        });
        return {
          opportunity: viewerProjection(unavailable, options.userId),
          rematchUserIds: [row.userAId, row.userBId],
        };
      }
      const yesUsers = new Set(
        row.decisions
          .filter((decision) => decision.value === "YES")
          .map((decision) => decision.userId),
      );
      if (!(yesUsers.has(row.userAId) && yesUsers.has(row.userBId))) {
        return {
          opportunity: viewerProjection(row, options.userId),
          rematchUserIds: [],
        };
      }

      const [blocked, moderated, intents] = await Promise.all([
        tx.block.findFirst({
          where: {
            OR: [
              { blockerId: row.userAId, blockedId: row.userBId },
              { blockerId: row.userBId, blockedId: row.userAId },
            ],
          },
          select: { id: true },
        }),
        tx.moderationBlock.findFirst({
          where: { userId: { in: [row.userAId, row.userBId] }, isActive: true },
          select: { id: true },
        }),
        tx.weeklyIntent.count({
          where: {
            id: { in: [row.intentAId, row.intentBId] },
            status: "ACTIVE",
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        }),
      ]);
      if (
        blocked ||
        moderated ||
        intents !== 2 ||
        (scope.existing && scope.existing.status !== ConnectionStatus.ACTIVE)
      ) {
        const unavailable = await tx.mutualOpportunity.update({
          where: { id: row.id },
          data: {
            status: "UNAVAILABLE",
            terminalAt: now,
            version: { increment: 1 },
          },
          include: opportunityInclude,
        });
        return {
          opportunity: viewerProjection(unavailable, options.userId),
          rematchUserIds: [],
        };
      }

      const connection = scope.existing ?? await scope.createActive({
        originCourseId: row.courseId,
      });
      await tx.message.create({
        data: {
          connectionId: connection.id,
          senderId: options.userId,
          body: "",
          type: MessageType.MUTUAL_OPPORTUNITY_CARD,
          mutualOpportunityId: row.id,
        },
      });
      const mutual = await tx.mutualOpportunity.update({
        where: { id: row.id },
        data: {
          status: "MUTUAL",
          connectionId: connection.id,
          activatedAt: now,
          version: { increment: 1 },
        },
        include: opportunityInclude,
      });
      return {
        opportunity: viewerProjection(mutual, options.userId),
        rematchUserIds: [],
      };
    }),
  ).catch((cause) => {
    if (cause instanceof CanonicalConnectionIntegrityError) {
      throw new MutualOpportunityError("CONVERSATION_UNAVAILABLE");
    }
    throw cause;
  });
}

export async function withdrawMutualOpportunityDecision(options: {
  userId: string;
  opportunityId: string;
}) {
  const seed = await prisma.mutualOpportunity.findFirst({
    where: {
      id: options.opportunityId,
      OR: [{ userAId: options.userId }, { userBId: options.userId }],
    },
    select: {
      userAId: true,
      userBId: true,
      intentAId: true,
      intentBId: true,
    },
  });
  if (!seed) throw new MutualOpportunityError("NOT_FOUND");

  return prisma.$transaction(async (tx) =>
    withCanonicalConnectionScope(tx, seed.userAId, seed.userBId, async () => {
      await lockIntentRows(tx, [seed.intentAId, seed.intentBId]);
      const row = await lockedOpportunity(tx, options.opportunityId);
      if (
        !row ||
        row.status !== MutualOpportunityStatus.PENDING ||
        (row.userAId !== options.userId && row.userBId !== options.userId)
      ) {
        throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      const ownDecision = row.decisions.find(
        (decision) => decision.userId === options.userId,
      );
      if (ownDecision?.value !== MutualOpportunityDecisionValue.YES) {
        throw new MutualOpportunityError("DECISION_FINAL");
      }

      const now = new Date();
      await tx.mutualOpportunityDecision.update({
        where: {
          opportunityId_userId: {
            opportunityId: row.id,
            userId: options.userId,
          },
        },
        data: { value: "WITHDRAWN", version: { increment: 1 } },
      });
      const unavailable = await tx.mutualOpportunity.update({
        where: { id: row.id },
        data: {
          status: "UNAVAILABLE",
          terminalAt: now,
          version: { increment: 1 },
        },
        include: opportunityInclude,
      });
      return {
        opportunity: viewerProjection(unavailable, options.userId),
        rematchUserIds: [row.userAId, row.userBId],
      };
    }),
  );
}


/** The sender retains a readable conversation while waiting, even if the request expires. */
export async function listOpportunityMessageRequests(userId: string) {
  await expireStaleForUser(userId, new Date());
  const rows = await prisma.mutualOpportunity.findMany({
    where: {
      AND: [
        unblockedOpportunityAccess(userId),
        { OR: [
          { messageRequest: { is: { senderId: userId, status: { in: ["PENDING", "IGNORED"] } } } },
          { status: "PENDING", expiresAt: { gt: new Date() }, messageRequest: { is: { status: "PENDING" } } },
        ] },
      ],
    },
    include: opportunityInclude,
    orderBy: { updatedAt: "desc" },
  });
  return rows.map(row => viewerProjection(row, userId));
}

/** Resolve the same conversation before and after the written reply creates a Connection. */
export async function getOpportunityConversation(userId: string, opportunityId: string) {
  await expireStaleForUser(userId, new Date());
  const row = await prisma.mutualOpportunity.findFirst({
    where: { id: opportunityId, AND: [
      unblockedOpportunityAccess(userId),
      { OR: [{ messageRequest: { isNot: null } }, { status: "MUTUAL" }] },
    ] },
    include: opportunityInclude,
  });
  if (!row) throw new MutualOpportunityError("NOT_FOUND");
  return viewerProjection(row, userId);
}

/** First contact is readable immediately; a written reply creates the shared Connection. */
export async function interactWithOpportunity(options: {
  userId: string;
  opportunityId: string;
  action: "BOOKMARK" | "UNBOOKMARK" | "SEND" | "REPLY" | "IGNORE";
  body?: string;
}, write?: Prisma.TransactionClient) {
  const seed = await (write ?? prisma).mutualOpportunity.findFirst({
    where: { id: options.opportunityId, OR: [{ userAId: options.userId }, { userBId: options.userId }] },
    select: { userAId: true, userBId: true, intentAId: true, intentBId: true },
  });
  if (!seed) throw new MutualOpportunityError("NOT_FOUND");
  const execute = (tx: Prisma.TransactionClient) => withCanonicalConnectionScope(tx, seed.userAId, seed.userBId, async scope => {
    await lockIntentRows(tx, [seed.intentAId, seed.intentBId]);
    const row = await lockedOpportunity(tx, options.opportunityId);
    if (!row) throw new MutualOpportunityError("NOT_FOUND");
    const isDraft = row.status === "DRAFT";
    if (isDraft && (row.contextSnapshot as Prisma.JsonObject)?.explorePreparedBy !== options.userId) {
      throw new MutualOpportunityError("NOT_FOUND");
    }
    if (options.action === "UNBOOKMARK") {
      if (!await tx.mutualOpportunity.count({ where: { ...unblockedOpportunityAccess(options.userId), id: row.id } })) {
        throw new MutualOpportunityError("NOT_FOUND");
      }
      await tx.mutualOpportunityBookmark.deleteMany({ where: { opportunityId: row.id, userId: options.userId } });
    } else {
      const now = new Date();
      const [blocked, moderated, intents] = await Promise.all([
        tx.block.findFirst({ where: { OR: [
          { blockerId: row.userAId, blockedId: row.userBId },
          { blockerId: row.userBId, blockedId: row.userAId },
        ] } }),
        tx.moderationBlock.findFirst({ where: { userId: { in: [row.userAId, row.userBId] }, isActive: true } }),
        tx.weeklyIntent.count({ where: {
          id: { in: [row.intentAId, row.intentBId] }, status: "ACTIVE",
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        } }),
      ]);
      if (blocked || moderated || intents !== 2 || row.expiresAt <= now ||
        (row.startsAt && row.startsAt <= now) ||
        (scope.existing && scope.existing.status !== "ACTIVE") ||
        (row.status !== "PENDING" && !(isDraft && ["BOOKMARK", "SEND"].includes(options.action)) &&
          !(options.action === "BOOKMARK" && row.status === "MUTUAL"))) {
        throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      if (isDraft) {
        const viewer = row.userAId === options.userId ? row.userA : row.userB;
        const targetId = row.userAId === options.userId ? row.intentBId : row.intentAId;
        const stillPublic = canBrowseExplore(viewer) && viewer.school && await tx.weeklyIntent.count({ where: {
          ...realExploreIntentWhere(options.userId, { username: viewer.username, school: viewer.school }, now), id: targetId,
        } });
        if (!stillPublic) throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      if ((options.action === "SEND" || options.action === "REPLY") && !await introductionStillAllowed(tx, row, now)) {
        throw new MutualOpportunityError("NO_LONGER_AVAILABLE");
      }
      if (options.action === "BOOKMARK") {
        await tx.mutualOpportunityBookmark.upsert({
          where: { opportunityId_userId: { opportunityId: row.id, userId: options.userId } },
          create: { opportunityId: row.id, userId: options.userId }, update: {},
        });
      } else if (options.action === "SEND") {
        if (row.messageRequest) throw new MutualOpportunityError("DECISION_FINAL");
        if (!options.body?.trim() || options.body.trim().length > 500) throw new MutualOpportunityError("DECISION_FINAL");
        await tx.mutualOpportunityMessageRequest.create({ data: {
          opportunityId: row.id, senderId: options.userId, body: options.body.trim(),
        } });
        const target = row.userAId === options.userId ? row.intentB : row.intentA;
        await tx.mutualOpportunity.update({ where: { id: row.id }, data: { status: "PENDING", contextSnapshot: {
          ...(row.contextSnapshot as Prisma.JsonObject),
          messageRequestIntention: {
            activity: { topic: target.topic, activityText: target.activityText, studyGoal: target.studyGoal,
              sportTag: target.sportTag, sportOtherNote: target.sportOtherNote },
            timePreference: target.timePreference, timeWindows: target.timeWindows,
          },
        } } });
      } else {
        const request = row.messageRequest;
        if (!request || request.senderId === options.userId || request.status !== "PENDING") {
          throw new MutualOpportunityError("DECISION_FINAL");
        }
        if (options.action === "IGNORE") {
          await tx.mutualOpportunityMessageRequest.update({ where: { opportunityId: row.id }, data: { status: "IGNORED" } });
          await tx.mutualOpportunity.update({ where: { id: row.id }, data: {
            status: "UNAVAILABLE", terminalAt: now, version: { increment: 1 },
          } });
        } else {
          if (!options.body?.trim() || options.body.trim().length > 500) throw new MutualOpportunityError("DECISION_FINAL");
          const connection = scope.existing ?? await scope.createActive({ originCourseId: row.courseId });
          // Commit the context, original introduction and reply together, in display order.
          await tx.message.create({ data: {
            connectionId: connection.id, senderId: request.senderId, body: "",
            type: MessageType.MUTUAL_OPPORTUNITY_CARD, mutualOpportunityId: row.id,
            createdAt: now,
          } });
          await tx.message.create({ data: {
            connectionId: connection.id, senderId: request.senderId, body: request.body,
            type: MessageType.TEXT, createdAt: new Date(now.getTime() + 1),
          } });
          await tx.message.create({ data: {
            connectionId: connection.id, senderId: options.userId, body: options.body.trim(),
            type: MessageType.TEXT, createdAt: new Date(now.getTime() + 2),
          } });
          await tx.connection.update({ where: { id: connection.id }, data: { replyLimitUnlockedAt: now } });
          await tx.mutualOpportunityMessageRequest.update({ where: { opportunityId: row.id }, data: { status: "REPLIED" } });
          await tx.mutualOpportunity.update({ where: { id: row.id }, data: {
            status: "MUTUAL", connectionId: connection.id, activatedAt: now, version: { increment: 1 },
          } });
        }
      }
    }
    return viewerProjection((await lockedOpportunity(tx, row.id))!, options.userId);
  });
  return (write ? execute(write) : prisma.$transaction(execute)).catch(cause => {
    if (cause instanceof CanonicalConnectionIntegrityError) throw new MutualOpportunityError("CONVERSATION_UNAVAILABLE");
    throw cause;
  });
}


/** Safety actions resolve the author server-side; private Explore previews never reveal their identity. */
export async function performOpportunitySafetyAction(options: {
  userId: string; opportunityId: string; action: "BLOCK" | "REPORT";
  reason?: import("@prisma/client").ReportReason; details?: string;
}) {
  const row = await prisma.mutualOpportunity.findFirst({
    where: { id: options.opportunityId, OR: [{ userAId: options.userId }, { userBId: options.userId }] },
    include: { intentA: true, intentB: true, messageRequest: { select: { opportunityId: true } } },
  });
  const privateOwner = (row?.contextSnapshot as Prisma.JsonObject)?.explorePreparedBy;
  if (!row || (typeof privateOwner === "string" && privateOwner !== options.userId && !row.messageRequest)) {
    throw new MutualOpportunityError("NOT_FOUND");
  }
  const peerId = row.userAId === options.userId ? row.userBId : row.userAId;
  if (options.action === "BLOCK") {
    const { installPairPeerBlock } = await import("@/lib/api/v1/pair-block-transaction");
    await prisma.$transaction(async tx => {
      const result = await installPairPeerBlock(tx, { userId: options.userId, blockedId: peerId, endedAt: new Date() });
      if (result.kind !== "blocked") throw new MutualOpportunityError("NOT_FOUND");
      await tx.mutualOpportunity.updateMany({
        where: { OR: [{ userAId: options.userId, userBId: peerId }, { userAId: peerId, userBId: options.userId }],
          status: { in: ["PENDING", "DRAFT", "MUTUAL"] } },
        data: { status: "UNAVAILABLE", terminalAt: new Date(), version: { increment: 1 } },
      });
    });
    return { blocked: true };
  }
  const peerIntent = row.userAId === options.userId ? row.intentB : row.intentA;
  const report = await prisma.report.create({ data: { reporterId: options.userId, reportedUserId: peerId,
    reason: options.reason ?? "OTHER", details: `[Together opportunity: ${row.id}; intention: ${peerIntent.id}]\n${peerIntent.activityText ?? peerIntent.topic}\n${options.details ?? ""}` } });
  return { id: report.id };
}
