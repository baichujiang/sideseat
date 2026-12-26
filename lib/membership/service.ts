import "server-only";
import type { Prisma, UserMembership } from "@prisma/client";
import { hiddenSandbox, visiblePlusExpiry } from "./projection";
import { isPlusMember } from "./status";
import { prisma } from "@/lib/db/prisma";
import { hashMembershipCode, redeemMembershipSchema } from "./invite-code";

export function membershipStatus(expiresAt: Date | null, now = new Date()) {
  return {
    tier: isPlusMember(expiresAt, now) ? "PLUS" as const : "FREE" as const,
    plusExpiresAt: expiresAt?.toISOString() ?? null,
  };
}

export async function getMembership(userId: string, client: Prisma.TransactionClient = prisma) {
  const row = await client.userMembership.findUnique({ where: { userId } });
  return membershipStatus(visiblePlusExpiry(row));
}

// Prior to subscriptions the entire expiry was a gift. Keep that value separate
// when projecting a purchase so a refund can never remove an existing grant.
export function giftExpiry(row: UserMembership | null) {
  return row?.subscriptionExpiresAt ? row.giftExpiresAt : row?.plusExpiresAt ?? null;
}

export function projectExpiry(gift: Date | null, subscription: Date | null) {
  if (!subscription) return gift;
  return gift && gift > subscription ? gift : subscription;
}

export class MembershipCodeError extends Error {
  constructor() { super("This invitation code is invalid, expired, or fully redeemed."); }
}

export async function redeemMembershipCode(userId: string, rawCode: string) {
  const parsed = redeemMembershipSchema.safeParse({ code: rawCode });
  if (!parsed.success) throw new MembershipCodeError();
  const codeHash = hashMembershipCode(parsed.data.code);
  return prisma.$transaction(async tx => {
    // Serialize redemptions for the same account, including different codes.
    const users = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    if (!users.length) throw new MembershipCodeError();
    const now = new Date();
    const code = await tx.membershipInviteCode.findUnique({ where: { codeHash } });
    if (!code) throw new MembershipCodeError();
    const membership = await tx.userMembership.findUnique({ where: { userId } });
    const previous = await tx.membershipRedemption.findUnique({ where: { codeId_userId: { codeId: code.id, userId } } });
    // Lost-response retries remain successful even after the code expires or fills.
    if (previous) return { ...membershipStatus(visiblePlusExpiry(membership), now), alreadyRedeemed: true };

    const claimed = await tx.membershipInviteCode.updateMany({
      where: { id: code.id, disabledAt: null, expiresAt: { gt: now }, redeemedCount: { lt: code.maxRedemptions } },
      data: { redeemedCount: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new MembershipCodeError();
    const base = Math.max(now.getTime(), giftExpiry(membership)?.getTime() ?? 0);
    const giftExpiresAt = new Date(base + code.durationDays * 86_400_000);
    const plusExpiresAt = projectExpiry(giftExpiresAt, membership?.subscriptionExpiresAt ?? null)!;
    await tx.userMembership.upsert({ where: { userId }, create: { userId, plusExpiresAt, giftExpiresAt }, update: { plusExpiresAt, giftExpiresAt } });
    await tx.membershipRedemption.create({ data: { codeId: code.id, userId, plusExpiresAt: giftExpiresAt } });
    return { ...membershipStatus(hiddenSandbox(membership) ? giftExpiresAt : plusExpiresAt, now), alreadyRedeemed: false };
  });
}
