import "server-only";

import { prisma } from "@/lib/db/prisma";
import { giftExpiry, membershipStatus, projectExpiry } from "./service";
import { PLUS_PRODUCT_ID, isPlusSandboxAccount, plusSalesEnabled, PlusPurchaseError } from "./plus-config";
import { hiddenSandbox, visiblePlusExpiry } from "./projection";
import type { PlusCharge } from "./plus-storekit";

export async function accountToken(userId: string) {
  const account = await prisma.storeKitPlusAccount.findUnique({ where: { userId } });
  if (account) return account.appAccountToken;
  // Two devices may open the paywall for the first time together.
  await prisma.storeKitPlusAccount.createMany({ data: [{ userId }], skipDuplicates: true });
  return (await prisma.storeKitPlusAccount.findUniqueOrThrow({ where: { userId } })).appAccountToken;
}

export async function purchaseMembership(userId: string) {
  const [row, appAccountToken] = await Promise.all([
    prisma.userMembership.findUnique({ where: { userId } }),
    accountToken(userId),
  ]);
  const subscription = hiddenSandbox(row) ? null : row;
  return {
    ...membershipStatus(visiblePlusExpiry(row)),
    storeKit: {
      productId: PLUS_PRODUCT_ID,
      appAccountToken,
      purchasingEnabled: plusSalesEnabled(),
      purchaseEnvironment: isPlusSandboxAccount(userId) ? "Sandbox" : "Production",
      subscriptionExpiresAt: subscription?.subscriptionExpiresAt?.toISOString() ?? null,
      environment: subscription?.subscriptionEnvironment ?? null,
    },
  };
}

/**
 * Only call after verifying Apple's signature and receipt fields. The token exists
 * before purchase, so notifications can arrive before iOS confirms the transaction.
 * Updates to the charge and the existing Plus projection commit atomically.
 */
export async function applyVerifiedCharge(charge: PlusCharge, expectedUserId?: string) {
  const { environment, transactionId, originalTransactionId, appAccountToken } = charge;
  return prisma.$transaction(async tx => {
    const owner = await tx.storeKitPlusAccount.findUnique({ where: { appAccountToken } });
    if (!owner || (expectedUserId !== undefined && owner.userId !== expectedUserId)) {
      throw new PlusPurchaseError(409);
    }
    const { userId } = owner;
    const reviewer = isPlusSandboxAccount(userId);
    if (environment === "Sandbox" && !reviewer) throw new PlusPurchaseError(422);
    // Same lock as gift redemption. Keep the two expiration sources independent.
    const users = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    if (!users.length) throw new PlusPurchaseError(409);
    if (reviewer) {
      // An accidental allowlist edit cannot overwrite a real customer's
      // projection or prevent Apple from refunding their original purchase.
      const paidAccount = await tx.storeKitPlusSubscription.findFirst({
        where: { appAccountToken, environment: "Production" }, select: { originalTransactionId: true },
      });
      if ((environment === "Production") !== Boolean(paidAccount)) throw new PlusPurchaseError(422);
    }

    // Database ownership is unique across every renewal of the same original charge.
    await tx.storeKitPlusSubscription.createMany({
      data: [{ environment, originalTransactionId, appAccountToken }], skipDuplicates: true,
    });
    const chain = await tx.storeKitPlusSubscription.findUniqueOrThrow({
      where: { environment_originalTransactionId: { environment, originalTransactionId } },
    });
    if (chain.appAccountToken !== appAccountToken) throw new PlusPurchaseError(409);

    const where = { environment_transactionId: { environment, transactionId } };
    const prior = await tx.storeKitPlusTransaction.findUnique({ where });
    if (prior && prior.originalTransactionId !== originalTransactionId) throw new PlusPurchaseError(409);
    // A refund wins ties. A later ordinary notification (e.g. auto-renew
    // disabled) is not evidence that Apple reversed an earlier refund.
    if (prior) {
      const priorSigned = prior.signedAt.getTime();
      if (priorSigned > charge.signedDate) return;
      if (prior.revokedAt && !charge.revocationDate &&
        (priorSigned === charge.signedDate || !charge.canReinstate)) return;
      if (priorSigned === charge.signedDate && !charge.canReinstate &&
        (prior.revokedAt || !charge.revocationDate)) return;
    }
    const detail = {
      productId: charge.productId,
      purchaseDate: new Date(charge.purchaseDate),
      expiresAt: new Date(charge.expiresDate),
      signedAt: new Date(charge.signedDate),
      revokedAt: charge.revocationDate ? new Date(charge.revocationDate) : null,
      transactionReason: charge.transactionReason,
      priceMilliunits: charge.price,
      currency: charge.currency,
      storefront: charge.storefront,
    };
    if (prior) {
      await tx.storeKitPlusTransaction.update({ where, data: detail });
    } else {
      await tx.storeKitPlusTransaction.create({ data: { environment, transactionId, originalTransactionId, ...detail } });
    }

    // Recompute from all unrevoked periods. A delayed refund on an earlier
    // period cannot cancel a later renewal; canceling renewal preserves time.
    const latest = await tx.storeKitPlusTransaction.findFirst({
      where: { environment, subscription: { appAccountToken }, revokedAt: null },
      orderBy: { expiresAt: "desc" }, select: { expiresAt: true },
    });
    const priorStatus = await tx.userMembership.findUnique({ where: { userId } });
    const giftExpiresAt = giftExpiry(priorStatus);
    const subscriptionExpiresAt = latest?.expiresAt ?? null;
    const plusExpiresAt = projectExpiry(giftExpiresAt, subscriptionExpiresAt);
    if (!plusExpiresAt) {
      await tx.userMembership.deleteMany({ where: { userId } });
      return;
    }
    const data = {
      giftExpiresAt, subscriptionExpiresAt, plusExpiresAt,
      subscriptionEnvironment: subscriptionExpiresAt ? environment : null,
    };
    await tx.userMembership.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  });
}
