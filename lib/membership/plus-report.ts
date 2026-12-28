import "server-only";

import { Prisma, type User } from "@prisma/client";
import { INTERNAL_ACCOUNT_PREFIXES, INTERNAL_ACCOUNT_USERNAMES } from "@/lib/analytics/layer2-outcome-pilot";
import { isConfiguredAdmin } from "@/lib/constants/app";
import { prisma } from "@/lib/db/prisma";
import { isPlusSandboxAccount, plusSalesEnabled } from "./plus-config";

type Viewer = Pick<User, "id" | "email" | "username" | "onboardingComplete" | "isGuest">;

export function canViewSubscriptions(user: Viewer | null) {
  return !!user && !user.isGuest && user.onboardingComplete && isConfiguredAdmin(user);
}

// DateTime columns store UTC wall time. Prisma binds Date parameters as
// timestamptz, so normalize explicitly even on a non-UTC PostgreSQL server.
const utc = (date: Date) => Prisma.sql`(${date}::timestamptz AT TIME ZONE 'UTC')`;

type Cohort = {
  shared: number; confirmed: number; previewed: number; paid: number;
  repeated: number; renewed: number; free: number; freeRepeated: number;
  eligible14: number; repeated14: number; eligible30: number; paid30: number;
};

type Ledger = {
  charged: number; revoked: number; euroMilliunits: number; otherCurrency: number;
  unknownPrice: number; sandbox: number; mismatches: number;
};

export async function subscriptionReport(viewer: Viewer, days: 30 | 90, now = new Date()) {
  if (!canViewSubscriptions(viewer)) throw new Error("Administrator required");
  const since = new Date(now.getTime() - days * 86_400_000);
  // Count shares whose full observation window ends within the selected period.
  const maturity = { from: new Date(+since - 30 * 86_400_000), to: new Date(+now - 30 * 86_400_000) };
  const sandboxIds = (process.env.STOREKIT_PLUS_SANDBOX_USER_IDS ?? "").split(",").map(id => id.trim()).filter(Boolean);

  // The cohort follows each organizer's first observable share, even if the
  // invitation was accepted after publication. Canceled and superseded responses
  // do not qualify. Old polls can first be observed when reopened long after
  // booking, so enforce the share boundary on each poll, not just the cohort.
  const [cohortRows, ledgerRows, gifted] = await prisma.$transaction([
    prisma.$queryRaw<Cohort[]>`
      WITH eligible_users AS (
        SELECT u.id FROM "User" u
        WHERE NOT u."isGuest" AND NOT (u.id = ANY(${sandboxIds}::text[]))
          AND NOT EXISTS (SELECT 1 FROM "StoreKitPlusAccount" a JOIN "StoreKitPlusSubscription" s USING ("appAccountToken")
                          WHERE a."userId" = u.id AND s.environment = 'Sandbox')
          AND NOT (LOWER(u.username) = ANY(${Array.from(INTERNAL_ACCOUNT_USERNAMES)}::text[]))
          AND NOT EXISTS (SELECT 1 FROM unnest(${[...INTERNAL_ACCOUNT_PREFIXES]}::text[]) prefix
                          WHERE starts_with(LOWER(u.username), prefix))
      ), first_shares AS (
        SELECT p."creatorId" AS uid, MIN(p."firstSharedAt") AS shared
        FROM "TimePoll" p JOIN eligible_users u ON u.id = p."creatorId"
        WHERE p."firstSharedAt" IS NOT NULL AND p."firstSharedAt" <= ${utc(now)}
        GROUP BY p."creatorId" HAVING MIN(p."firstSharedAt") >= ${utc(maturity.from)}
      ), cohort AS (
        SELECT * FROM first_shares WHERE shared >= ${utc(since)}
      ), mature AS (
        SELECT * FROM first_shares WHERE shared BETWEEN ${utc(maturity.from)} AND ${utc(maturity.to)}
      ), qualified AS (
        SELECT c.uid, p.id, p."firstWeeklyPreviewAt" AS preview,
          GREATEST(p."confirmedAt", MIN(i."updatedAt")) AS booked
        FROM cohort c JOIN "TimePoll" p ON p."creatorId" = c.uid
        JOIN "TimePollInvitation" i ON i."pollId" = p.id AND i.version = p."invitationVersion"
        WHERE p.phase = 'CONFIRMED' AND p."canceledAt" IS NULL AND p."confirmedAt" IS NOT NULL
          AND p."firstSharedAt" <= ${utc(now)} AND i.selected AND i.status = 'ACCEPTED'
          AND (i."guestId" IS NOT NULL OR (i."userId" <> c.uid AND i."userId" IN (SELECT id FROM eligible_users)))
        GROUP BY c.uid, p.id
        HAVING GREATEST(p."confirmedAt", MIN(i."updatedAt")) >= p."firstSharedAt"
      ), paid AS (
        SELECT a."userId" AS uid, t."purchaseDate" AS purchased, t."transactionReason" AS reason
        FROM "StoreKitPlusTransaction" t
        JOIN "StoreKitPlusSubscription" s USING (environment, "originalTransactionId")
        JOIN "StoreKitPlusAccount" a USING ("appAccountToken")
        WHERE t.environment = 'Production' AND t."revokedAt" IS NULL
          AND t."priceMilliunits" > 0 AND t."purchaseDate" <= ${utc(now)}
      ), people AS (
        SELECT c.uid, c.shared, COUNT(q.id) AS plans,
          COUNT(q.id) FILTER (WHERE q.booked <= c.shared + INTERVAL '14 days') AS early_plans,
          MIN(q.preview) FILTER (WHERE q.preview >= q.booked AND q.preview <= ${utc(now)}) AS preview,
          NOT EXISTS (SELECT 1 FROM "StoreKitPlusAccount" a JOIN "StoreKitPlusSubscription" s USING ("appAccountToken")
                      WHERE a."userId" = c.uid)
          AND NOT EXISTS (SELECT 1 FROM "UserMembership" m WHERE m."userId" = c.uid AND m."plusExpiresAt" >= c.shared)
          AS free
        FROM cohort c LEFT JOIN qualified q ON c.uid = q.uid AND q.booked <= ${utc(now)}
        GROUP BY c.uid, c.shared
      ), buyers AS (
        SELECT people.*, (SELECT MIN(purchased) FROM paid
          WHERE uid = people.uid AND reason = 'PURCHASE' AND purchased >= people.preview) AS bought
        FROM people
      ), repeats AS (
        SELECT buyers.*, (SELECT MIN(booked) FROM qualified
          WHERE uid = buyers.uid AND booked > buyers.bought AND booked <= ${utc(now)}) AS repeated
        FROM buyers
      )
      SELECT COUNT(*)::int AS shared, COUNT(*) FILTER (WHERE plans >= 1)::int AS confirmed,
        COUNT(preview)::int AS previewed, COUNT(bought)::int AS paid, COUNT(repeated)::int AS repeated,
        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM paid
          WHERE uid = repeats.uid AND reason = 'RENEWAL' AND purchased > repeats.repeated))::int AS renewed,
        COUNT(*) FILTER (WHERE free AND plans >= 1)::int AS free,
        COUNT(*) FILTER (WHERE free AND plans >= 2)::int AS "freeRepeated",
        COUNT(*) FILTER (WHERE shared + INTERVAL '14 days' <= ${utc(now)})::int AS "eligible14",
        COUNT(*) FILTER (WHERE shared + INTERVAL '14 days' <= ${utc(now)} AND early_plans >= 2)::int AS "repeated14",
        (SELECT COUNT(*)::int FROM mature) AS "eligible30",
        (SELECT COUNT(*)::int FROM mature WHERE EXISTS (SELECT 1 FROM paid
          WHERE uid = mature.uid AND reason = 'PURCHASE'
            AND purchased BETWEEN mature.shared AND mature.shared + INTERVAL '30 days')) AS "paid30"
      FROM repeats`,
    prisma.$queryRaw<Ledger[]>`
      SELECT COUNT(*) FILTER (WHERE t.environment = 'Production' AND t."priceMilliunits" > 0)::int AS charged,
        COUNT(*) FILTER (WHERE t.environment = 'Production' AND t."priceMilliunits" > 0 AND t."revokedAt" IS NOT NULL)::int AS revoked,
        COALESCE(SUM(t."priceMilliunits") FILTER (WHERE t.environment = 'Production' AND t.currency = 'EUR'
          AND t."revokedAt" IS NULL), 0)::float8 AS "euroMilliunits",
        COUNT(*) FILTER (WHERE t.environment = 'Production' AND t.currency <> 'EUR' AND t."priceMilliunits" > 0
          AND t."revokedAt" IS NULL)::int AS "otherCurrency",
        COUNT(*) FILTER (WHERE t.environment = 'Production' AND (t.currency IS NULL OR t."priceMilliunits" IS NULL))::int AS "unknownPrice",
        COUNT(*) FILTER (WHERE t.environment = 'Sandbox')::int AS sandbox,
        COUNT(*) FILTER (WHERE t.environment = 'Production' AND t."revokedAt" IS NULL AND t."expiresAt" > ${utc(now)}
          AND (m."subscriptionEnvironment" IS DISTINCT FROM 'Production' OR m."subscriptionExpiresAt" IS NULL
            OR m."subscriptionExpiresAt" < t."expiresAt" OR m."plusExpiresAt" < t."expiresAt"))::int AS mismatches
      FROM "StoreKitPlusTransaction" t
      JOIN "StoreKitPlusSubscription" s USING (environment, "originalTransactionId")
      JOIN "StoreKitPlusAccount" a USING ("appAccountToken")
      LEFT JOIN "UserMembership" m ON m."userId" = a."userId"
      WHERE t."purchaseDate" BETWEEN ${utc(since)} AND ${utc(now)}`,
    prisma.membershipRedemption.count({ where: { createdAt: { gte: since, lte: now } } }),
  ]);
  return { maturity, cohort: cohortRows[0], ledger: ledgerRows[0], gifted, selling: plusSalesEnabled() };
}

export async function lookupSubscription(viewer: Viewer, environment: string, transactionId: string, now = new Date()) {
  if (!canViewSubscriptions(viewer)) throw new Error("Administrator required");
  if (!(environment === "Production" || environment === "Sandbox") || !/^\d{1,40}$/.test(transactionId)) {
    return { error: "请选择环境并输入完整的数字交易编号。" } as const;
  }
  const row = await prisma.storeKitPlusTransaction.findUnique({
    where: { environment_transactionId: { environment, transactionId } },
    select: {
      purchaseDate: true, expiresAt: true, revokedAt: true, transactionReason: true,
      subscription: { select: { account: { select: { user: { select: { id: true, membership: { select: {
        subscriptionEnvironment: true, subscriptionExpiresAt: true, plusExpiresAt: true,
      } } } } } } } },
    },
  });
  if (!row) return { error: "该环境没有已验证的交易记录。请核对编号或让用户恢复购买。" } as const;
  const membership = row.subscription.account.user.membership;
  const removed = environment === "Sandbox" && !isPlusSandboxAccount(row.subscription.account.user.id);
  const delivered = membership?.subscriptionEnvironment === environment &&
    membership.subscriptionExpiresAt && membership.subscriptionExpiresAt >= row.expiresAt &&
    membership.plusExpiresAt >= row.expiresAt;
  return {
    environment, suffix: transactionId.slice(-4), purchased: row.purchaseDate.toISOString(),
    expires: row.expiresAt.toISOString(), reason: row.transactionReason,
    status: row.revokedAt ? "已撤销" : row.expiresAt <= now ? "本期已结束" : removed ? "沙盒授权已移除" : delivered ? "已开通" : "权益异常",
  } as const;
}
