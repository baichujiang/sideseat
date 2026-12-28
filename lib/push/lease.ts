import "server-only";
import { Prisma } from "@prisma/client";

export function pushLeaseExpiry() {
  return new Date(Date.now() + 30 * 86_400_000);
}

// Every delivery path, including weekly snapshot and retry, uses this same
// ownership check. A legacy registration without a session stays suspended.
export function webLease(userId: string): Prisma.PushSubscriptionWhereInput {
  const now = new Date();
  return {
    userId, leaseExpiresAt: { gt: now },
    session: { is: { userId, clientKind: "WEB", revokedAt: null, expiresAt: { gt: now } } },
    user: { is: { isGuest: false, onboardingComplete: true } },
  };
}

// Select ownership, lease and the current (possibly rotated) refresh family
// in one statement. Null families support devices registered before upgrade.
export async function activeIosDevices(db: Prisma.TransactionClient, userId: string, ids?: string[]) {
  if (ids?.length === 0) return [];
  return db.$queryRaw<{ id: string; token: string; environment: string; updatedAt: Date; binding: string | null }[]>`
    SELECT d."id", d."token", d."environment", d."updatedAt",
      CASE WHEN d."installationHash" IS NOT NULL THEN d."revocationHash" END AS "binding"
    FROM "NativePushDevice" d
    WHERE d."userId" = ${userId} AND d."platform" = 'ios' AND d."leaseExpiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
    ${ids ? Prisma.sql`AND d."id" IN (${Prisma.join(ids)})` : Prisma.empty}
    AND (d."installationHash" IS NULL OR EXISTS (
      SELECT 1 FROM "NativePushRegistration" r WHERE r."id" = d."installationHash" AND r."revokedAt" IS NULL
    ))
    AND (d."sessionFamilyId" IS NULL OR EXISTS (
      SELECT 1 FROM "Session" s
      WHERE s."userId" = d."userId" AND s."clientKind" = 'IOS'
        AND s."familyId" = d."sessionFamilyId" AND s."revokedAt" IS NULL
        AND s."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC') AND s."familyExpiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
    ))`;
}
