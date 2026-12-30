import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { after } from "next/server";
import { WebPushError } from "web-push";

import { isRetiredSystemUser } from "@/lib/auth/retired-system-users";
import { prisma } from "@/lib/db/prisma";
import { activeCourseMembershipWhere } from "@/lib/courses/active-membership";
import {
  type ApnsEnvironment,
  isApnsConfigured,
  normalizeApnsEnvironment,
} from "@/lib/push/apns-env";
import {
  type PushNotificationKind,
  type UserPushPayload,
} from "@/lib/push/apns-payload";
import { sendApnsNotification } from "@/lib/push/apns-send";
import { activeIosDevices, webLease } from "@/lib/push/lease";
import { isWebPushConfigured } from "@/lib/push/vapid-env";
import { sendWebPushNotification } from "@/lib/push/web-push-server";
import { getInboxUnreadTotal } from "@/lib/queries/inbox-merge";
import { timePollPhase } from "@/lib/time-polls/lifecycle";
import { isSupportedWebPushDestination } from "@/lib/validators/push-subscription";

function truncate(s: string, max: number) {
  const t = s.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1)}…`;
}

async function sendNativePushWithRetry(
  token: string,
  payload: UserPushPayload,
  environment: ApnsEnvironment,
  stillActive: () => Promise<boolean>,
) {
  let result = await sendApnsNotification(token, payload, environment, stillActive);
  if (
    !result.ok &&
    !result.invalidateToken &&
    (result.status === 0 || result.status === 429 || result.status >= 500)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (!await stillActive()) return null;
    result = await sendApnsNotification(token, payload, environment, stillActive);
  }
  return result;
}

async function notifyNativeDevices(
  userId: string,
  payload: UserPushPayload,
  ids?: string[],
  stillRelevant?: () => Promise<boolean>,
): Promise<string[]> {
  if (!ids && !isApnsConfigured()) return [];

  const devices = await activeIosDevices(prisma, userId, ids);

  const results = await Promise.allSettled(
    devices.map(async (device) => {
      const environment = normalizeApnsEnvironment(device.environment);
      if (!isApnsConfigured(environment)) return false;
      if (stillRelevant && !await stillRelevant()) return true;
      const result = await sendNativePushWithRetry(
        device.token,
        device.binding ? {
          ...payload, data: { ...payload.data, pushBinding: createHash("sha256").update("notice:" + device.binding).digest("hex").slice(0, 32) },
        } : payload,
        environment,
        async () => {
          const [current] = await activeIosDevices(prisma, userId, [device.id]);
          return current?.token === device.token && current.environment === device.environment &&
            (!stillRelevant || await stillRelevant());
        },
      );
      if (!result || result.ok) return true;
      if (result.invalidateToken) {
        await prisma.nativePushDevice
          .deleteMany({ where: { id: device.id, userId, token: device.token, updatedAt: device.updatedAt } })
          .catch(() => {});
        return true;
      }
      return false;
    }),
  );
  // Ordinary notifications still reject on transport exceptions. A tracked
  // reminder records just the affected device for its next attempt.
  if (!ids && results.some(result => result.status === "rejected")) throw new Error("APNs delivery failed.");
  const failed = results.flatMap((result, i) => result.status === "fulfilled" && result.value ? [] : [devices[i].id]);
  if (failed.length) console.error("APNs push failed", failed.length);
  return failed;
}

async function notifyWebDevices(
  userId: string,
  payload: UserPushPayload,
  ids?: string[],
  stillRelevant?: () => Promise<boolean>,
): Promise<string[]> {
  if (!ids && !isWebPushConfigured()) return [];

  const subs = await prisma.pushSubscription.findMany({ where: { ...webLease(userId), ...(ids && { id: { in: ids } }) } });
  if (!isWebPushConfigured()) return subs.filter(isSupportedWebPushDestination).map(sub => sub.id);

  const failed = await Promise.all(
    subs.map(async (sub) => {
      try {
        if (stillRelevant && !await stillRelevant()) return null;
        await sendWebPushNotification(
          { endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth },
          payload,
        );
      } catch (err: unknown) {
        if (
          err instanceof WebPushError &&
          (err.statusCode === 410 || err.statusCode === 404)
        ) {
          await prisma.pushSubscription
            .deleteMany({ where: {
              id: sub.id, userId, sessionId: sub.sessionId, endpoint: sub.endpoint, updatedAt: sub.updatedAt,
            } })
            .catch(() => {});
        } else {
          return sub.id;
        }
      }
      return null;
    }),
  );
  const pending = failed.filter(id => id !== null);
  if (pending.length) console.error("Web push failed", pending.length);
  return pending;
}

/** Recheck device ownership on each attempt. Return only references still
 * needing delivery, never endpoints, tokens or provider error messages. */
export async function notifyPendingUserPush(
  userId: string, payload: UserPushPayload, pending: string[], stillRelevant?: () => Promise<boolean>,
) {
  async function deliver(prefix: string, send: typeof notifyNativeDevices) {
    const ids = pending.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length));
    if (!ids.length) return [];
    const failed = await send(userId, payload, ids, stillRelevant).catch(() => ids);
    return failed.map(id => prefix + id);
  }
  return (await Promise.all([deliver("ios:", notifyNativeDevices), deliver("web:", notifyWebDevices)])).flat();
}

/** Sends a notification only to browser subscriptions. */
export async function notifyUserWebPush(
  userId: string,
  payload: UserPushPayload | (() => Promise<UserPushPayload | null>),
): Promise<void> {
  if (typeof payload === "function") {
    // Skip mutable reminder content for users without an eligible browser.
    // Resolve the current subscriptions only after the calendar read, in case
    // this browser signed out or opted out in the meantime.
    if (!isWebPushConfigured()) return;
    const [eligible] = await prisma.pushSubscription.findMany({
      where: webLease(userId), select: { id: true }, take: 1,
    });
    if (!eligible) return;
    const current = await payload();
    if (current) await notifyWebDevices(userId, current);
    return;
  }
  await notifyWebDevices(userId, payload);
}

/**
 * Sends the same payload to every stored Web Push subscription and native APNs
 * device for the user. Removes subscriptions/tokens the push service reports as gone.
 */
export async function notifyUserPush(
  userId: string,
  payload: UserPushPayload,
  stillRelevant?: () => Promise<boolean>,
): Promise<void> {
  await Promise.all([
    notifyWebDevices(userId, payload, undefined, stillRelevant),
    notifyNativeDevices(userId, payload, undefined, stillRelevant),
  ]);
}

export type DiscoverDiscussionNotificationParams = {
  recipientUserId: string;
  actorId: string;
  resource: "post" | "activity";
  resourceId: string;
  resourceTitle: string;
  bodyPreview: string;
  isReply: boolean;
};

export function scheduleDiscoverDiscussionNotification(
  params: DiscoverDiscussionNotificationParams,
): void {
  if (params.recipientUserId === params.actorId) return;
  after(async () => {
    await notifyDiscoverDiscussion(params).catch((cause) => {
      console.error("Discover discussion push failed", cause);
    });
  });
}

export async function notifyDiscoverDiscussion(
  params: DiscoverDiscussionNotificationParams,
): Promise<void> {
  const [actor, blocked] = await Promise.all([
    prisma.user.findUnique({
      where: { id: params.actorId },
      select: { nickname: true, username: true },
    }),
    prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: params.recipientUserId, blockedId: params.actorId },
          { blockerId: params.actorId, blockedId: params.recipientUserId },
        ],
      },
      select: { id: true },
    }),
  ]);
  if (!actor || blocked) return;

  const actorName = actor.nickname?.trim() || actor.username;
  const kind: Extract<
    PushNotificationKind,
    "discover_comment" | "discover_reply"
  > = params.isReply ? "discover_reply" : "discover_comment";
  const resourcePath = params.resource === "post" ? "posts" : "activities";
  const url = `/discover/${resourcePath}/${params.resourceId}`;

  await notifyUserPush(params.recipientUserId, {
    title: params.isReply
      ? `${actorName} replied to you`
      : `New comment on ${truncate(params.resourceTitle, 60)}`,
    body: truncate(params.bodyPreview, 140),
    url,
    threadId: `discover:${params.resource}:${params.resourceId}`,
    category: "DISCOVER_COMMENT",
    data: {
      kind,
      resource: params.resource,
      resourceId: params.resourceId,
    },
  });
}

export type DirectChatNotificationParams = {
  connectionId: string;
  senderId: string;
  bodyPreview: string;
  kind?: Extract<
    PushNotificationKind,
    | "direct_message"
    | "plan_invite"
    | "plan_counter"
    | "plan_accepted"
    | "plan_declined"
  >;
  planId?: string;
  planTitle?: string;
  pollCard?: { pollId: string; version: number; messageId: string };
};

export function scheduleNewDirectChatMessageNotification(
  params: DirectChatNotificationParams,
): void {
  after(async () => {
    await notifyNewDirectChatMessage(params).catch((cause) => {
      console.error("Direct chat push failed", cause);
    });
  });
}

type DeliverableDirectNotificationConnection = Readonly<{
  userAId: string;
  userBId: string;
}>;

type DirectDelivery = Pick<DirectChatNotificationParams, "connectionId" | "senderId" | "planId" | "kind" | "planTitle" | "pollCard">;

// Cards are ordinary chat messages, not PlanRequests. Never use a queued
// title after the invitation changed, expired or was withdrawn.
async function currentPollCard(params: DirectDelivery, peerId: string) {
  const card = params.pollCard;
  if (!card || !params.planTitle || params.kind !== "plan_invite") return false;
  const poll = await prisma.timePoll.findFirst({
    where: {
      id: card.pollId, creatorId: params.senderId, invitationVersion: card.version,
      title: params.planTitle, canceledAt: null,
      invitations: { some: { userId: peerId, version: card.version, status: { in: ["SHARED", "INVITED"] } } },
    },
    select: { phase: true, chosenStart: true, dates: true, timeZone: true, endMinute: true },
  });
  if (!poll || !["COLLECTING", "INVITING", "CONFIRMED"].includes(timePollPhase(poll))
      || (poll.chosenStart && poll.chosenStart <= new Date())) return false;
  return Boolean(await prisma.message.findFirst({
    where: {
      id: card.messageId, connectionId: params.connectionId, senderId: params.senderId, deletedAt: null,
      connection: { friendLink: { is: { status: "ACCEPTED" } } },
    },
    select: { id: true },
  }));
}

// A queued invite can outlive the proposal. Stable accepted revisions also
// retain ACCEPTED after cancellation or replacement by another revision.
function currentPlanNotice({ kind, planId }: DirectDelivery): Prisma.PlanRequestWhereInput {
  if (kind === "plan_invite" || kind === "plan_counter") {
    return {
      status: "PENDING", startTime: { gt: new Date() }, cancellationNotice: null,
      OR: [{ commitmentId: null }, { commitment: { currentPendingRevisionId: planId } }],
    };
  }
  if (kind === "plan_accepted") {
    return {
      status: "ACCEPTED", cancellationNotice: null,
      OR: [{ commitmentId: null }, { commitment: { status: "CONFIRMED", currentAcceptedRevisionId: planId } }],
    };
  }
  if (kind === "plan_declined") return { status: "DECLINED" };
  return {};
}

async function deliverableDirectNotificationConnection(
  params: DirectDelivery,
): Promise<DeliverableDirectNotificationConnection | null> {
  const connection = await prisma.connection.findFirst({
    where: {
      id: params.connectionId,
      status: "ACTIVE",
      userA: { moderationBlocks: { none: { isActive: true } } },
      userB: { moderationBlocks: { none: { isActive: true } } },
    },
    select: { userAId: true, userBId: true },
  });
  if (
    !connection ||
    connection.userAId === connection.userBId ||
    (params.senderId !== connection.userAId &&
      params.senderId !== connection.userBId)
  ) {
    return null;
  }

  const peerId =
    connection.userAId === params.senderId
      ? connection.userBId
      : connection.userAId;
  const [pairBlock, visiblePlan] = await Promise.all([
    prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: params.senderId, blockedId: peerId },
          { blockerId: peerId, blockedId: params.senderId },
        ],
      },
      select: { id: true },
    }),
    params.planId
      ? prisma.planRequest.findFirst({
          where: {
            id: params.planId,
            connectionId: params.connectionId,
            AND: [currentPlanNotice(params)],
            OR: [
              { commitmentId: null },
              { commitment: { is: { safetyRestrictedAt: null } } },
            ],
          },
          select: { id: true },
        })
      : Promise.resolve({ id: "direct-message" }),
  ]);
  if (pairBlock || !visiblePlan) return null;
  if (params.pollCard && !await currentPollCard(params, peerId)) return null;
  return connection;
}

/** Participant message/Plan pushes never bypass a current pair safety barrier. */
export async function isDirectChatNotificationDeliverable(
  params: DirectDelivery,
): Promise<boolean> {
  return Boolean(await deliverableDirectNotificationConnection(params));
}

export async function notifyNewDirectChatMessage(
  params: DirectChatNotificationParams,
): Promise<void> {
  const connection = await deliverableDirectNotificationConnection(params);
  if (!connection) return;

  const peerId =
    connection.userAId === params.senderId
      ? connection.userBId
      : connection.userAId;

  const peer = await prisma.user.findUnique({
    where: { id: peerId },
    select: { username: true },
  });
  if (peer && isRetiredSystemUser(peer)) return;

  const sender = await prisma.user.findUnique({
    where: { id: params.senderId },
    select: { nickname: true, username: true },
  });
  const name = sender?.nickname?.trim() || sender?.username || "New message";
  const kind = params.kind ?? "direct_message";
  const planTitle = params.planTitle?.trim();
  const content = directNotificationContent({
    kind,
    senderName: name,
    bodyPreview: params.bodyPreview,
    planTitle,
  });
  const badge = await getInboxUnreadTotal(peerId).catch(() => undefined);

  // The callback may have been queued before a Block transaction committed.
  // Recheck immediately before delivery so stale message/Plan work is dropped.
  // The neutral PLAN_SAFETY_ENDED outbox uses a separate delivery path.
  if (!(await isDirectChatNotificationDeliverable(params))) return;

  await notifyUserPush(peerId, {
    ...content,
    url: `/connections/${params.connectionId}`,
    badge,
    threadId: `connection:${params.connectionId}`,
    category: kind === "direct_message" ? "DIRECT_MESSAGE" : "PLAN_UPDATE",
    data: {
      kind,
      connectionId: params.connectionId,
      ...(params.planId ? { planId: params.planId } : {}),
    },
  }, params.pollCard ? () => isDirectChatNotificationDeliverable(params) : undefined);
}

function directNotificationContent(options: {
  kind: Extract<
    PushNotificationKind,
    | "direct_message"
    | "plan_invite"
    | "plan_counter"
    | "plan_accepted"
    | "plan_declined"
  >;
  senderName: string;
  bodyPreview: string;
  planTitle?: string;
}): { title: string; body: string } {
  const planTitle = options.planTitle || "your plan";
  switch (options.kind) {
    case "plan_invite":
      return {
        title: "New plan invitation",
        body: truncate(`${options.senderName}: ${planTitle}`, 140),
      };
    case "plan_counter":
      return {
        title: "New plan time",
        body: truncate(`${options.senderName}: ${planTitle}`, 140),
      };
    case "plan_accepted":
      return {
        title: "Plan accepted",
        body: truncate(`${options.senderName} accepted ${planTitle}`, 140),
      };
    case "plan_declined":
      return {
        title: "Plan declined",
        body: truncate(`${options.senderName} declined ${planTitle}`, 140),
      };
    case "direct_message":
      return {
        title: options.senderName,
        body: truncate(options.bodyPreview, 140),
      };
  }
}

export type CourseRoomNotificationParams = {
  courseId: string;
  courseName: string;
  senderId: string;
  bodyPreview: string;
};

export function scheduleNewCourseRoomMessageNotification(
  params: CourseRoomNotificationParams,
): void {
  after(async () => {
    await notifyNewCourseRoomMessage(params).catch((cause) => {
      console.error("Course chat push failed", cause);
    });
  });
}

export async function notifyNewCourseRoomMessage(
  params: CourseRoomNotificationParams,
): Promise<void> {
  const members = await prisma.userCourse.findMany({
    where: {
      courseId: params.courseId,
      userId: { not: params.senderId },
      ...activeCourseMembershipWhere(),
    },
    select: { userId: true },
  });
  if (members.length === 0) return;

  const sender = await prisma.user.findUnique({
    where: { id: params.senderId },
    select: { nickname: true, username: true },
  });
  const name = sender?.nickname?.trim() || sender?.username || "Someone";
  const body = `${name}: ${truncate(params.bodyPreview, 100)}`;

  await Promise.all(
    members.map(async (m) => {
      const badge = await getInboxUnreadTotal(m.userId).catch(() => undefined);
      return notifyUserPush(m.userId, {
        title: params.courseName,
        body,
        url: `/courses/${params.courseId}/chat`,
        badge,
        threadId: `course:${params.courseId}`,
        category: "COURSE_MESSAGE",
        data: { kind: "course_message", courseId: params.courseId },
      });
    }),
  );
}

export type GroupChatNotificationParams = {
  groupChatId: string;
  title: string | null;
  senderId: string;
  bodyPreview: string;
};

export function scheduleNewGroupChatMessageNotification(
  params: GroupChatNotificationParams,
): void {
  after(async () => {
    await notifyNewGroupChatMessage(params).catch((cause) => {
      console.error("Group chat push failed", cause);
    });
  });
}

export async function notifyNewGroupChatMessage(
  params: GroupChatNotificationParams,
): Promise<void> {
  const members = await prisma.groupChatParticipant.findMany({
    where: {
      groupChatId: params.groupChatId,
      userId: { not: params.senderId },
    },
    select: { userId: true },
  });
  if (members.length === 0) return;

  const sender = await prisma.user.findUnique({
    where: { id: params.senderId },
    select: { nickname: true, username: true },
  });
  const senderName = sender?.nickname?.trim() || sender?.username || "Someone";
  const body = `${senderName}: ${truncate(params.bodyPreview, 100)}`;

  await Promise.all(
    members.map(async (member) => {
      const badge = await getInboxUnreadTotal(member.userId).catch(
        () => undefined,
      );
      return notifyUserPush(member.userId, {
        title: params.title?.trim() || "Group chat",
        body,
        url: `/groups/${params.groupChatId}`,
        badge,
        threadId: `group:${params.groupChatId}`,
        category: "GROUP_MESSAGE",
        data: { kind: "group_message", groupChatId: params.groupChatId },
      });
    }),
  );
}
