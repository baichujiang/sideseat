import "server-only";

import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

import { publicScheduleShareOrigin } from "@/lib/schedule-share/public-share-origin";
import {
  generateScheduleShareToken,
  hashScheduleShareToken,
} from "@/lib/schedule-share/token";

const MAX_ACTIVE_CALENDAR_SUBSCRIPTIONS = 5;
const ACCESS_TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export class CalendarSubscriptionLimitError extends Error {
  constructor() {
    super("Up to five Apple Calendar connections can be active at once.");
    this.name = "CalendarSubscriptionLimitError";
  }
}

export class CalendarSubscriptionNotFoundError extends Error {
  constructor() {
    super("The calendar connection was not found.");
    this.name = "CalendarSubscriptionNotFoundError";
  }
}

function ownerConnection(link: {
  id: string;
  label: string;
  createdAt: Date;
  lastAccessedAt: Date | null;
}) {
  return {
    id: link.id,
    label: link.label,
    createdAt: link.createdAt.toISOString(),
    lastAccessedAt: link.lastAccessedAt?.toISOString() ?? null,
  };
}

export async function listCalendarSubscriptions(db: PrismaClient, ownerUserId: string) {
  const links = await db.calendarSubscriptionLink.findMany({
    where: { ownerUserId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, label: true, createdAt: true, lastAccessedAt: true },
  });
  return { connections: links.map(ownerConnection) };
}

export async function createCalendarSubscription(
  db: Prisma.TransactionClient,
  args: {
    ownerUserId: string;
    label: string;
    requestOrigin: string;
  },
) {
  // The fifth slot can be requested by different devices with different
  // idempotency keys. Serialize the count and insertion for this owner only.
  await db.$queryRaw`SELECT id FROM "User" WHERE id = ${args.ownerUserId} FOR NO KEY UPDATE`;
  const activeCount = await db.calendarSubscriptionLink.count({
    where: { ownerUserId: args.ownerUserId, revokedAt: null },
  });
  if (activeCount >= MAX_ACTIVE_CALENDAR_SUBSCRIPTIONS) {
    throw new CalendarSubscriptionLimitError();
  }

  const token = generateScheduleShareToken();
  const link = await db.calendarSubscriptionLink.create({
    data: {
      ownerUserId: args.ownerUserId,
      tokenHash: hashScheduleShareToken(token),
      label: args.label,
    },
    select: { id: true, label: true, createdAt: true, lastAccessedAt: true },
  });
  const origin = publicScheduleShareOrigin({
    requestOrigin: args.requestOrigin,
    configuredOrigin: process.env.SIDESEAT_PUBLIC_SHARE_ORIGIN,
  });
  return {
    connection: ownerConnection(link),
    subscriptionUrl: `${origin.replace(/\/$/, "")}/api/public/calendar-subscriptions/${encodeURIComponent(token)}.ics`,
  };
}

const creationReceipt = z.object({
  connection: z.object({ id: z.string().min(1) }),
  subscriptionUrl: z.string().url(),
});

/** Reuse the originally issued address only while that same link is active.
 * The owner may have visited, revoked or replaced it since the first POST. */
export async function replayCalendarSubscription(db: PrismaClient, ownerUserId: string, body: Prisma.JsonValue) {
  const parsed = creationReceipt.safeParse(body);
  if (!parsed.success) throw new CalendarSubscriptionNotFoundError();
  const { connection, subscriptionUrl } = parsed.data;
  const token = new URL(subscriptionUrl).pathname.match(/^\/api\/public\/calendar-subscriptions\/([A-Za-z0-9_-]{40,96})\.ics$/)?.[1];
  if (!token) throw new CalendarSubscriptionNotFoundError();
  const active = await db.calendarSubscriptionLink.findFirst({
    where: { ownerUserId, id: connection.id, tokenHash: hashScheduleShareToken(token), revokedAt: null },
    select: { id: true, label: true, createdAt: true, lastAccessedAt: true },
  });
  if (!active) throw new CalendarSubscriptionNotFoundError();
  return { connection: ownerConnection(active), subscriptionUrl };
}

export async function revokeCalendarSubscription(
  db: Prisma.TransactionClient,
  args: { ownerUserId: string; linkId: string },
) {
  const existing = await db.calendarSubscriptionLink.findFirst({
    where: { id: args.linkId, ownerUserId: args.ownerUserId },
    select: { id: true, revokedAt: true },
  });
  if (!existing) throw new CalendarSubscriptionNotFoundError();
  if (!existing.revokedAt) {
    await db.calendarSubscriptionLink.updateMany({
      where: { id: existing.id, ownerUserId: args.ownerUserId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  return { id: existing.id, revoked: true };
}

export async function resolveCalendarSubscription(db: PrismaClient, rawToken: string) {
  const token = rawToken.endsWith(".ics") ? rawToken.slice(0, -4) : rawToken;
  if (!/^[A-Za-z0-9_-]{40,96}$/.test(token)) return null;
  return db.calendarSubscriptionLink.findFirst({
    where: { tokenHash: hashScheduleShareToken(token), revokedAt: null },
    select: {
      id: true,
      updatedAt: true,
      lastAccessedAt: true,
      owner: { select: { id: true, school: true } },
    },
  });
}

export async function touchCalendarSubscription(
  db: PrismaClient,
  link: { id: string; lastAccessedAt: Date | null },
) {
  // Compilation may take long enough for the owner to revoke the link. A
  // recent access suppresses the timestamp write, never the final check.
  const where = { id: link.id, revokedAt: null };
  if (
    link.lastAccessedAt &&
    Date.now() - link.lastAccessedAt.getTime() < ACCESS_TOUCH_INTERVAL_MS
  ) {
    return !!await db.calendarSubscriptionLink.findFirst({ where, select: { id: true } });
  }
  const result = await db.calendarSubscriptionLink.updateMany({
    where,
    data: { lastAccessedAt: new Date() },
  });
  return result.count === 1;
}
