import "server-only";

import { prisma } from "@/lib/db/prisma";
import { isPlusSandboxAccount, plusSalesEnabled, PlusPurchaseError } from "./plus-config";
import { confirmExpiredSubscription, verifyExpiredHistory, type PlusCharge } from "./plus-storekit";
import { hasPlusAccess, membershipSelect } from "./projection";

async function checkAccount(userId: string, environment: PlusCharge["environment"]) {
  if (!plusSalesEnabled()) throw new PlusPurchaseError(503);
  if (isPlusSandboxAccount(userId) !== (environment === "Sandbox")) throw new PlusPurchaseError(422);
  // GET membership has already issued the caller's token. Do not mint one,
  // claim an old chain, or change any entitlement during this check.
  const account = await prisma.storeKitPlusAccount.findUnique({
    where: { userId },
    select: {
      appAccountToken: true,
      user: { select: { membership: { select: membershipSelect } } },
      subscriptions: { where: { environment: "Production" }, select: { originalTransactionId: true }, take: 1 },
    },
  });
  if (!account || hasPlusAccess(account.user.membership) ||
    (environment === "Sandbox" && account.subscriptions.length)) throw new PlusPurchaseError(422);
  return account.appAccountToken;
}

async function checkUnbound({ appAccountToken, environment, originalTransactionId }: PlusCharge) {
  const [owner, chain] = await Promise.all([
    prisma.storeKitPlusAccount.findUnique({ where: { appAccountToken }, select: { userId: true } }),
    prisma.storeKitPlusSubscription.findUnique({
      where: { environment_originalTransactionId: { environment, originalTransactionId } },
      select: { originalTransactionId: true },
    }),
  ]);
  if (owner || chain) throw new PlusPurchaseError(409);
}

// Only permits presenting a fresh StoreKit purchase. A new signed transaction
// must still pass the normal account-token and chain checks on delivery.
export async function checkResubscription(userId: string, signedTransaction: string) {
  const environment = isPlusSandboxAccount(userId) ? "Sandbox" : "Production";
  const token = await checkAccount(userId, environment);
  const history = await verifyExpiredHistory(signedTransaction, environment);
  if (history.appAccountToken === token) throw new PlusPurchaseError(409);
  await checkUnbound(history);
  await confirmExpiredSubscription(history);
  // Notifications, account deletion and the sales switch can race Apple's response.
  const [currentToken] = await Promise.all([checkAccount(userId, environment), checkUnbound(history)]);
  if (currentToken !== token) throw new PlusPurchaseError(409);
}
