import "server-only";

import { prisma } from "@/lib/db/prisma";

const BATCH_SIZE = 500;
const MAX_BATCHES = 10;
const TIME_BUDGET_MS = 8_000;

type Counts = { expiredNativeDevices: number; expiredPushSubscriptions: number };

// Each statement commits a bounded batch. Skip rows being renewed or
// revoked and let the next run pick them up. The device DELETE trigger
// compacts the generation atomically, including for account cascades.
export async function cleanupExpiredPushAddresses(asOf = new Date()) {
  const deadline = Date.now() + TIME_BUDGET_MS;
  const total = { expiredNativeDevices: 0, expiredPushSubscriptions: 0, pushCleanupHasMore: false };
  for (let batch = 0; batch < MAX_BATCHES && Date.now() < deadline; batch++) {
    const [counts] = await prisma.$queryRaw<Counts[]>`
      WITH native AS MATERIALIZED (
        SELECT "id" FROM "NativePushDevice"
        WHERE "leaseExpiresAt" <= LEAST(${asOf}::timestamp, statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY "leaseExpiresAt", "id" LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
      ), web AS MATERIALIZED (
        SELECT "id" FROM "PushSubscription"
        WHERE "leaseExpiresAt" <= LEAST(${asOf}::timestamp, statement_timestamp() AT TIME ZONE 'UTC')
        ORDER BY "leaseExpiresAt", "id" LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED
      ), deleted_native AS (
        DELETE FROM "NativePushDevice" AS d USING native WHERE d."id" = native."id" RETURNING 1
      ), deleted_web AS (
        DELETE FROM "PushSubscription" AS s USING web WHERE s."id" = web."id" RETURNING 1
      )
      SELECT (SELECT COUNT(*)::int FROM deleted_native) AS "expiredNativeDevices",
             (SELECT COUNT(*)::int FROM deleted_web) AS "expiredPushSubscriptions"`;
    if (!counts) break;
    total.expiredNativeDevices += counts.expiredNativeDevices;
    total.expiredPushSubscriptions += counts.expiredPushSubscriptions;
    total.pushCleanupHasMore = counts.expiredNativeDevices === BATCH_SIZE || counts.expiredPushSubscriptions === BATCH_SIZE;
    if (!total.pushCleanupHasMore) break;
  }
  return total;
}
