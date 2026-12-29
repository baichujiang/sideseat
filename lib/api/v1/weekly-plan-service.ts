import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { activeIosDevices, webLease } from "@/lib/push/lease";
import { weeklyPlanWeekId } from "@/lib/push/weekly-plan";
import { getMembership } from "@/lib/membership/service";
import { hasPlusAccess, membershipSelect } from "@/lib/membership/projection";
import { buildPollSlots } from "@/lib/time-polls/domain";
import { readPollCollaboration } from "@/lib/time-polls/collaboration";
import { publishedTextIssue } from "@/lib/validators/published-text";
import { moveDate, UnsupportedWeeklyTime, weeklySchedule, weeklyWindow, type WeeklyPlan, type WeeklyPlanChange, type WeeklyPlanResult } from "@/lib/time-polls/weekly-plan";
import { v1Error } from "./http";

const sourceFields = {
  id: true, token: true, title: true, location: true, creatorId: true, phase: true,
  timeZone: true, dates: true, startMinute: true, endMinute: true,
  invitationVersion: true, planningMode: true, chosenStart: true, chosenEnd: true, weeklyPlan: true, collaboration: true,
  invitations: { where: { selected: true, status: "ACCEPTED" }, select: { version: true, userId: true, guestId: true } },
} satisfies Prisma.TimePollSelect;
type Source = Prisma.TimePollGetPayload<{ select: typeof sourceFields }>;
type DB = Prisma.TransactionClient;

export class WeeklyPlanError extends Error {
  constructor(readonly status: 403 | 404 | 409, message: string) { super(message); }
}
const unavailable = () => new WeeklyPlanError(404, "This weekly plan is unavailable.");
const conflict = () => new WeeklyPlanError(409, "The weekly plan changed. Refresh and check its details before continuing.");

export function weeklyFailure(request: Request, cause: unknown) {
  if (cause instanceof UnsupportedWeeklyTime) {
    return v1Error(request, { status: 409, code: "STATE_CONFLICT", message: cause.message });
  }
  if (cause instanceof WeeklyPlanError) {
    return v1Error(request, { status: cause.status, code: cause.status === 403 ? "PLUS_REQUIRED"
      : cause.status === 404 ? "NOT_FOUND" : "STATE_CONFLICT", message: cause.message });
  }
  console.error("Weekly draft operation failed");
  return v1Error(request, { status: 500, code: "INTERNAL_ERROR", message: "Weekly plans are temporarily unavailable.", retryable: true });
}

function qualified(source: Source) {
  return source.phase === "CONFIRMED" && source.invitations.some(person =>
    person.version === source.invitationVersion &&
    (person.guestId !== null || (person.userId !== null && person.userId !== source.creatorId)));
}

// The last attendee of the first poll can withdraw after a later week has
// already succeeded. Check the same series without loading anyone's replies.
async function hasConfirmedFollowUp(db: DB, source: Source) {
  const match = await db.$queryRaw<{ found: number }[]>`
    SELECT 1 AS found FROM "WeeklyPlanOccurrence" o
    JOIN "TimePoll" p ON p.id = o."createdPollId"
    JOIN "TimePollInvitation" i ON i."pollId" = p.id AND i.version = p."invitationVersion"
    WHERE o."sourceId" = ${source.id} AND o.action = 'CONFIRM'
      AND p."creatorId" = ${source.creatorId} AND p.phase = 'CONFIRMED'
      AND i.selected AND i.status = 'ACCEPTED'
      AND (i."guestId" IS NOT NULL OR i."userId" <> p."creatorId")
    LIMIT 1`;
  return match.length > 0;
}

// Resolve a published follow-up back to the original schedule to prevent
// accidental nesting of two automations for the same weekly activity.
async function resolveSource(db: DB, userId: string, token: string, action?: WeeklyPlanChange["action"]) {
  const poll = await db.timePoll.findFirst({ where: { token, creatorId: userId, phase: "CONFIRMED" },
    select: { id: true, weeklyOrigin: { select: { series: { select: { source: { select: { id: true, phase: true } } } } } } } });
  if (!poll) throw unavailable();
  const original = poll.weeklyOrigin?.series.source;
  const id = original?.phase === "CONFIRMED" ? original.id : poll.id;
  if (action) await db.$queryRaw`SELECT "id" FROM "TimePoll" WHERE "id" = ${id} AND "creatorId" = ${userId} FOR UPDATE`;
  const source = await db.timePoll.findFirst({ where: { id, creatorId: userId, phase: "CONFIRMED" }, select: sourceFields });
  if (!source || (!source.weeklyPlan && !qualified(source))) throw unavailable();
  // Apply the same rule to the preview and purchase return. Existing series
  // controls and retries of prior confirmations must remain available.
  if ((!action || action === "ENABLE") && source.weeklyPlan?.status === "STOPPED" &&
      !qualified(source) && !await hasConfirmedFollowUp(db, source)) throw unavailable();
  return source;
}

function present(source: Source, isPlus: boolean, now: Date): WeeklyPlan {
  const row = source.weeklyPlan;
  // The standalone poll works on iOS and web. Keep the chosen activity in
  // its title without copying the collaborative poll or any preferences.
  const activity = readPollCollaboration(source.collaboration)?.activityType.trim();
  const combined = activity && !source.title.toLowerCase().includes(activity.toLowerCase())
    ? source.title + " · " + activity : source.title;
  const title = combined.length > 120 && activity ? activity : combined;
  const window = weeklyWindow(source, row?.occurrenceDate ?? null, now);
  const ready = (row?.occurrenceDate === window.occurrenceDate && row.readyAt !== null) || window.prepareAt <= now;
  // The decision counter distinguishes two starts in the same week. Reminder
  // preparation, delivery and retries also touch updatedAt without changing
  // the organizer's choice. Keep those lease writes out of this snapshot.
  const revision = createHash("sha256").update(JSON.stringify([
    source.id, row?.status, row?.decisionVersion, title, source.location, source.timeZone,
    window.dates, window.startMinute, window.endMinute,
  ])).digest("hex");
  return {
    weekId: weeklyPlanWeekId(source.creatorId, source.id, window.occurrenceDate),
    revision, sourceId: source.id, sourceToken: source.token, title, location: source.location, timeZone: source.timeZone,
    ...(window.skippedLocalDate ? { skippedLocalDate: window.skippedLocalDate } : {}),
    dates: window.dates, startMinute: window.startMinute, endMinute: window.endMinute,
    occurrenceDate: window.occurrenceDate, status: (row?.status ?? "PREVIEW") as WeeklyPlan["status"],
    isPlus, draftReady: isPlus && row?.status === "ACTIVE" && ready,
  };
}

export async function getWeeklyPlan(userId: string, token: string) {
  const source = await resolveSource(prisma, userId, token);
  const result = present(source, (await getMembership(userId)).tier === "PLUS", new Date());
  // A follow-up controls the original series but its preview belongs to the
  // published poll the organizer opened. List refreshes never reach here.
  await prisma.$executeRaw`UPDATE "TimePoll" SET "firstWeeklyPreviewAt" = CURRENT_TIMESTAMP
    WHERE token = ${token} AND "creatorId" = ${userId} AND phase = 'CONFIRMED' AND "firstWeeklyPreviewAt" IS NULL`;
  return result;
}

export async function listWeeklyPlans(userId: string) {
  const sources = await prisma.timePoll.findMany({
    where: { creatorId: userId, phase: "CONFIRMED", weeklyPlan: { status: { in: ["ACTIVE", "PAUSED"] } } },
    orderBy: { weeklyPlan: { occurrenceDate: "asc" } }, select: sourceFields,
  });
  const isPlus = sources.length > 0 && (await getMembership(userId)).tier === "PLUS";
  const now = new Date();
  return { plans: sources.filter(weeklySchedule).map(source => present(source, isPlus, now)) };
}

async function saveSeries(tx: DB, source: Source, status: "ACTIVE" | "PAUSED" | "STOPPED", occurrenceDate: string, now: Date, immediate: boolean) {
  const window = weeklyWindow(source, occurrenceDate, now);
  const readyAt = status === "ACTIVE" && (immediate || window.prepareAt <= now) ? now : null;
  const nextRunAt = status !== "ACTIVE" ? null : readyAt ? window.startsAt : window.prepareAt;
  const values = { status, occurrenceDate: window.occurrenceDate, readyAt, nextRunAt, pendingPushIds: [] };
  return tx.weeklyPlan.upsert({
    where: { sourceId: source.id },
    create: { sourceId: source.id, ...values, decisionVersion: 1 },
    update: { ...values, decisionVersion: { increment: 1 } },
  });
}

/** Only an explicit confirmation mints a fresh share token. This allowlist
 * deliberately omits guests, prior answers, invitations and calendar links. */
async function confirmDraft(tx: DB, userId: string, plan: WeeklyPlan, source: Source) {
  const { title, location, dates, timeZone, startMinute, endMinute } = plan;
  const issue = publishedTextIssue(source.title) ?? publishedTextIssue(location ?? "")
    ?? publishedTextIssue(readPollCollaboration(source.collaboration)?.activityType ?? "");
  if (issue) throw new WeeklyPlanError(409, issue);
  const slots = buildPollSlots({ dates, timeZone, startMinute, endMinute });
  if (!slots.length) throw conflict();
  return tx.timePoll.create({ data: {
    creatorId: userId, token: randomBytes(24).toString("base64url"), title, location,
    dates, timeZone, startMinute, endMinute, slots, planningMode: "COLLECT", phase: "COLLECTING",
  }, select: { id: true, token: true } });
}

export async function changeWeeklyPlan(userId: string, token: string, input: WeeklyPlanChange): Promise<WeeklyPlanResult> {
  return prisma.$transaction(async tx => {
    const source = await resolveSource(tx, userId, token, input.action);
    const isPlus = (await getMembership(userId, tx)).tier === "PLUS";
    const now = new Date();
    const current = present(source, isPlus, now);
    const { action, occurrenceDate } = input;
    if (action === "CONFIRM" || action === "SKIP") {
      const prior = await tx.weeklyPlanOccurrence.findUnique({
        where: { sourceId_occurrenceDate: { sourceId: source.id, occurrenceDate } },
        select: { action: true, createdPoll: { select: { token: true } } },
      });
      if (prior) {
        if (prior.action !== action || (action === "CONFIRM" && !prior.createdPoll)) throw conflict();
        return { plan: current, createdPollToken: prior.createdPoll?.token ?? null };
      }
    }
    if (occurrenceDate !== current.occurrenceDate) throw conflict();
    if (!isPlus && action !== "PAUSE" && action !== "STOP") throw new WeeklyPlanError(403, "Plus is required for weekly drafts.");
    // Already-delivered requests are read-only, even if the response was lost.
    // Once the series has moved on, a stale action cannot change it back.
    if ((action === "PAUSE" && current.status === "PAUSED") ||
        (action === "STOP" && current.status === "STOPPED") ||
        ((action === "ENABLE" || action === "RESUME") && current.status === "ACTIVE")) {
      return { plan: current, createdPollToken: null };
    }
    // Older clients may read an existing receipt or observe the requested
    // state above. A date alone cannot authorize a new same-week decision.
    if (!input.expectedRevision) {
      throw new WeeklyPlanError(409, "This version can only view weekly plans. Update SideSeat or reload the website to make changes.");
    }
    if (input.expectedRevision !== current.revision) throw conflict();
    let createdPollToken: string | null = null;
    switch (action) {
      case "ENABLE":
      case "RESUME": {
        if ((action === "RESUME") !== (current.status === "PAUSED")) throw conflict();
        // A pause/resume must not bypass a skip by preparing a future week early.
        const firstWeek = weeklyWindow(source, null, now).occurrenceDate;
        source.weeklyPlan = await saveSeries(tx, source, "ACTIVE", occurrenceDate, now, occurrenceDate === firstWeek);
        break;
      }
      case "PAUSE":
      case "STOP": {
        if (current.status === "PREVIEW" || (current.status === "STOPPED" && action === "PAUSE")) throw conflict();
        source.weeklyPlan = await saveSeries(tx, source, action === "PAUSE" ? "PAUSED" : "STOPPED", occurrenceDate, now, false);
        break;
      }
      case "SKIP":
      case "CONFIRM": {
        if (!current.draftReady) throw conflict();
        const poll = action === "CONFIRM" ? await confirmDraft(tx, userId, current, source) : null;
        createdPollToken = poll?.token ?? null;
        await tx.weeklyPlanOccurrence.create({ data: { sourceId: source.id, occurrenceDate, action, createdPollId: poll?.id } });
        source.weeklyPlan = await saveSeries(tx, source, "ACTIVE", moveDate(occurrenceDate, 7), now, false);
        break;
      }
    }
    return { plan: present(source, isPlus, now), createdPollToken };
  });
}

// Claim under the same lock as interactive changes. Keep the pending device
// references with the occurrence so an interrupted job is recoverable.
export async function prepareDueWeeklyPlan(sourceId: string, now: Date) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "TimePoll" WHERE "id" = ${sourceId} FOR UPDATE`;
    const source = await tx.timePoll.findUnique({ where: { id: sourceId }, select: sourceFields });
    const row = source?.weeklyPlan;
    if (!source || row?.status !== "ACTIVE" || !row.nextRunAt || row.nextRunAt > now) return null;
    if (source.phase !== "CONFIRMED" || !weeklySchedule(source)) {
      await tx.weeklyPlan.update({ where: { sourceId }, data: { status: "STOPPED", readyAt: null, nextRunAt: null, pendingPushIds: [] } });
      return null;
    }
    if ((await getMembership(source.creatorId, tx)).tier !== "PLUS") {
      await tx.weeklyPlan.update({ where: { sourceId }, data: { readyAt: null, nextRunAt: new Date(now.getTime() + 86_400_000), pendingPushIds: [] } });
      return null;
    }
    const { occurrenceDate, startsAt, prepareAt } = weeklyWindow(source, row.occurrenceDate, now);
    if (prepareAt > now) {
      await tx.weeklyPlan.update({
        where: { sourceId }, data: { occurrenceDate, readyAt: null, nextRunAt: prepareAt, pendingPushIds: [] },
      });
      return null;
    }
    const userId = source.creatorId;
    const retry = row.readyAt !== null && row.occurrenceDate === occurrenceDate;
    let pendingPushIds = row.pendingPushIds;
    if (!retry) {
      const native = await activeIosDevices(tx, userId);
      const web = await tx.pushSubscription.findMany({ where: webLease(userId), select: { id: true } });
      pendingPushIds = [...native.map(d => "ios:" + d.id), ...web.map(d => "web:" + d.id)];
    }
    // Longer than the route's 300s time limit. Do not retry an old week after it passes.
    const nextRunAt = pendingPushIds.length ? new Date(Math.min(now.getTime() + 360_000, startsAt.getTime())) : startsAt;
    const { updatedAt } = await tx.weeklyPlan.update({
      where: { sourceId },
      data: { occurrenceDate, readyAt: retry ? row.readyAt : now, nextRunAt, pendingPushIds },
    });
    return { userId, sourceId, occurrenceDate, pendingPushIds, startsAt, nextRunAt, updatedAt, decisionVersion: row.decisionVersion, retry };
  });
}

type WeeklyClaim = NonNullable<Awaited<ReturnType<typeof prepareDueWeeklyPlan>>>;

// A batch can cross a local start time or be superseded after the claim.
// Check the organizer, entitlement and live schedule before handing off each alert.
export async function weeklyReminderCurrent(claim: WeeklyClaim, at?: Date) {
  const { userId, sourceId, occurrenceDate, decisionVersion, updatedAt, nextRunAt } = claim;
  const source = await prisma.timePoll.findFirst({
    where: { id: sourceId, creatorId: userId, creator: { isGuest: false, onboardingComplete: true }, phase: "CONFIRMED", weeklyPlan: {
      status: "ACTIVE", occurrenceDate, readyAt: { not: null }, decisionVersion, updatedAt, nextRunAt,
    } },
    select: { creator: { select: { membership: { select: membershipSelect } } },
      timeZone: true, dates: true, startMinute: true, endMinute: true,
      planningMode: true, chosenStart: true, chosenEnd: true },
  });
  const now = at ?? new Date();
  if (!source || !weeklySchedule(source) || !hasPlusAccess(source.creator.membership, now)) return false;
  const current = weeklyWindow(source, occurrenceDate, now);
  return current.occurrenceDate === occurrenceDate && current.prepareAt <= now && current.startsAt > now;
}

export async function finishWeeklyReminder(
  claim: WeeklyClaim,
  failed: string[],
) {
  const { sourceId, occurrenceDate, updatedAt, decisionVersion, nextRunAt, startsAt } = claim;
  // A pause, skip, confirmation or newer lease supersedes this attempt.
  await prisma.weeklyPlan.updateMany({
    where: { sourceId, status: "ACTIVE", occurrenceDate, decisionVersion, updatedAt, nextRunAt },
    data: { pendingPushIds: failed, nextRunAt: failed.length ? new Date() : startsAt },
  });
}
