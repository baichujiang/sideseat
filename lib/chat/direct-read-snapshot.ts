import "server-only";

import { verifyAccessToken } from "@/lib/auth/access-token";
import { getWebSessionId } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";

// Called only after requireV1User has validated the active login. Older
// native builds disable cookies and POST {}. A normal native token refresh
// replaces the session row, but keeps this login's family identifier.
async function loginIdFor(request: Request, userId: string) {
  const bearer = request.headers.get("authorization");
  if (!bearer) return getWebSessionId(userId);
  const identity = await verifyAccessToken(bearer.slice(6).trim());
  if (!identity || identity.userId !== userId) return null;
  const { binding } = identity;
  return binding.kind === "WEB" ? binding.sessionId : binding.familyId;
}

export async function offerLegacyReadSnapshot(
  request: Request, userId: string, chatId: string, messageId: string,
) {
  const loginId = await loginIdFor(request, userId);
  if (!loginId) return;
  const now = new Date();
  // Reap expired reservations, including those from abandoned logins. A
  // repeated GET cannot overwrite this chat's earliest page or its tombstone.
  await prisma.$transaction([
    prisma.legacyReadSnapshot.deleteMany({ where: { expiresAt: { lte: now } } }),
    prisma.legacyReadSnapshot.createMany({
      data: [{ userId, loginId, connectionId: chatId, messageId, expiresAt: new Date(now.getTime() + 60_000) }],
      skipDuplicates: true,
    }),
  ]);
}

export async function consumeLegacyReadSnapshot(request: Request, userId: string, chatId: string) {
  const loginId = await loginIdFor(request, userId);
  if (!loginId) return undefined;
  const key = { userId, loginId, connectionId: chatId };
  const page = await prisma.legacyReadSnapshot.findFirst({
    where: { ...key, expiresAt: { gt: new Date() } }, select: { messageId: true, expiresAt: true },
  });
  if (!page?.messageId) return undefined;
  // A duplicate, unversioned POST must not borrow a newer page. Retain the
  // short reservation for this chat only, clearing the message on consumption.
  const { count } = await prisma.legacyReadSnapshot.updateMany({
    where: { ...key, messageId: page.messageId, expiresAt: { equals: page.expiresAt, gt: new Date() } },
    data: { messageId: null },
  });
  return count === 1 ? page.messageId : undefined;
}
