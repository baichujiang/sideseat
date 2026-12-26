import "server-only";

import { createHash } from "node:crypto";
import {
  AppStoreServerAPIClient, AutoRenewStatus, Environment, NotificationTypeV2, SignedDataVerifier, Status, Type,
  VerificationException, VerificationStatus, type JWSTransactionDecodedPayload,
} from "@apple/app-store-server-library";
import { decodeJwt } from "jose";
import { z } from "zod";
import { STOREKIT_BUNDLE_ID } from "@/lib/api/v1/storekit-catalog";
import { storeKitKey } from "./apple-credentials.mjs";
import { PLUS_PRODUCT_ID, plusAppId, PlusPurchaseError } from "./plus-config";
import roots from "./apple-roots.json";

// Bundled DER roots from https://www.apple.com/certificateauthority/ (G2/G3).
// Never trust a root supplied by a device or by a notification.
const trustRoots = Object.values(roots).map(value => Buffer.from(value, "base64"));
const verifiers = new Map<string, SignedDataVerifier>();
const stores = z.enum(["Production", "Sandbox"]);
type Store = z.infer<typeof stores>;
const millis = z.number().int().positive().max(8_640_000_000_000_000);
const charge = z.object({
  environment: stores,
  bundleId: z.literal(STOREKIT_BUNDLE_ID),
  productId: z.literal(PLUS_PRODUCT_ID),
  type: z.literal(Type.AUTO_RENEWABLE_SUBSCRIPTION),
  inAppOwnershipType: z.literal("PURCHASED"),
  appAccountToken: z.string().uuid().transform(value => value.toLowerCase()),
  transactionId: z.string().regex(/^\d{1,40}$/),
  originalTransactionId: z.string().regex(/^\d{1,40}$/),
  purchaseDate: millis,
  expiresDate: millis,
  signedDate: millis,
  revocationDate: millis.optional(),
  isUpgraded: z.literal(false).optional(),
  transactionReason: z.string().max(64).optional(),
  price: z.number().int().nonnegative().max(2_147_483_647).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  storefront: z.string().regex(/^[A-Z]{3}$/).optional(),
}).refine(value => value.expiresDate > value.purchaseDate && value.purchaseDate <= Date.now() + 60_000);

// This flag is set only by a fresh Apple lookup or authenticated reversal.
// The schema strips any extra values from an incoming payload.
export type PlusCharge = z.infer<typeof charge> & { canReinstate?: true };

export function validateVerifiedCharge(value: JWSTransactionDecodedPayload) {
  const parsed = charge.safeParse(value);
  if (!parsed.success) throw new PlusPurchaseError(422);
  return parsed.data;
}

// The untrusted environment is only a selector for two strict verifiers.
// In particular, never instantiate Apple's unsigned Xcode/LocalTesting verifier.
function verificationContext(jws: string, kind: "transaction" | "notification") {
  let store: Store;
  try {
    const payload = decodeJwt(jws);
    store = stores.parse(kind === "transaction"
      ? payload.environment : z.object({ environment: stores }).parse(payload.data).environment);
  } catch {
    throw new PlusPurchaseError(422);
  }
  const id = plusAppId();
  if (!id) throw new PlusPurchaseError(503);
  const environment = store === "Production" ? Environment.PRODUCTION : Environment.SANDBOX;
  const key = environment + id;
  let verifier = verifiers.get(key);
  if (!verifier) {
    verifier = new SignedDataVerifier(trustRoots, true, environment, STOREKIT_BUNDLE_ID, id);
    verifiers.set(key, verifier);
  }
  return { environment, verifier, appId: id };
}

async function verify<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof VerificationException && error.status !== VerificationStatus.RETRYABLE_VERIFICATION_FAILURE) {
      throw new PlusPurchaseError(422);
    }
    throw new PlusPurchaseError(503);
  }
}

function appleClient(environment: Environment) {
  const key = storeKitKey();
  if (!key) throw new PlusPurchaseError(503);
  return new AppStoreServerAPIClient(key.pem, key.id, key.issuer, STOREKIT_BUNDLE_ID, environment);
}

export async function verifyDevicePurchase(signedTransaction: string, token: string): Promise<PlusCharge> {
  const { verifier, environment } = verificationContext(signedTransaction, "transaction");
  const local = validateVerifiedCharge(await verify(() => verifier.verifyAndDecodeTransaction(signedTransaction)));
  if (local.appAccountToken !== token) throw new PlusPurchaseError(409);

  // A device can replay an older signed purchase after a refund. Fetch the
  // current signed state in the original environment even when sales are off.
  const response = await verify(() => appleClient(environment).getTransactionInfo(local.transactionId));
  const signed = response.signedTransactionInfo;
  if (!signed) throw new PlusPurchaseError(503);
  const current = validateVerifiedCharge(await verify(() => verifier.verifyAndDecodeTransaction(signed)));
  if (current.transactionId !== local.transactionId || current.originalTransactionId !== local.originalTransactionId) {
    throw new PlusPurchaseError(422);
  }
  if (current.appAccountToken !== token) throw new PlusPurchaseError(409);
  return { ...current, canReinstate: true };
}

type SubscriptionIdentity = {
  environment: Store; originalTransactionId: string; appAccountToken: string;
};

// The status endpoint returns all chains belonging to the Apple customer.
// Only the exact chain, store, product and SideSeat account being checked may update.
async function latestSubscription(input: SubscriptionIdentity, expiredOnly = false) {
  const { originalTransactionId, appAccountToken } = input;
  const store = stores.safeParse(input.environment);
  if (!store.success || !/^\d{1,40}$/.test(originalTransactionId)) throw new PlusPurchaseError(422);
  const environment = store.data === "Production" ? Environment.PRODUCTION : Environment.SANDBOX;
  const id = plusAppId();
  if (!id) throw new PlusPurchaseError(503);
  const response = await verify(() => appleClient(environment).getAllSubscriptionStatuses(originalTransactionId));
  if (response.environment !== environment || response.bundleId !== STOREKIT_BUNDLE_ID ||
    (environment === Environment.PRODUCTION && response.appAppleId !== id)) throw new PlusPurchaseError(422);
  // SideSeat has one monthly product. Never infer absence of active rights
  // from a single expired match among other groups, products or unknown states.
  if (expiredOnly && ((response.appAppleId !== undefined && response.appAppleId !== id) ||
    response.data?.length !== 1 || response.data[0].lastTransactions?.length !== 1 ||
    response.data[0].lastTransactions[0].status !== Status.EXPIRED ||
    response.data[0].lastTransactions[0].originalTransactionId !== originalTransactionId)) {
    throw new PlusPurchaseError(422);
  }
  const last = response.data?.flatMap(group => group.lastTransactions ?? [])
    .find(item => item.originalTransactionId === originalTransactionId);
  const signed = last?.signedTransactionInfo;
  if (!signed) throw new PlusPurchaseError(503);
  const context = verificationContext(signed, "transaction");
  if (context.environment !== environment) throw new PlusPurchaseError(422);
  const current = validateVerifiedCharge(await verify(() => context.verifier.verifyAndDecodeTransaction(signed)));
  if (current.environment !== environment || current.originalTransactionId !== originalTransactionId ||
    (last?.status === Status.REVOKED && !current.revocationDate)) throw new PlusPurchaseError(422);
  if (current.appAccountToken !== appAccountToken) throw new PlusPurchaseError(409);
  if (expiredOnly && last?.signedRenewalInfo !== undefined) {
    const renewal = await verify(() => context.verifier.verifyAndDecodeRenewalInfo(last.signedRenewalInfo!));
    if (renewal.originalTransactionId !== originalTransactionId || renewal.environment !== environment ||
      renewal.productId !== PLUS_PRODUCT_ID || renewal.isInBillingRetryPeriod ||
      (renewal.gracePeriodExpiresDate ?? 0) > Date.now() ||
      (renewal.autoRenewProductId !== undefined && renewal.autoRenewProductId !== PLUS_PRODUCT_ID) ||
      (renewal.autoRenewStatus !== undefined && renewal.autoRenewStatus !== AutoRenewStatus.OFF) ||
      (renewal.appAccountToken !== undefined && renewal.appAccountToken.toLowerCase() !== appAccountToken)) {
      throw new PlusPurchaseError(422);
    }
  }
  return current;
}

export async function verifyLatestSubscription(input: SubscriptionIdentity): Promise<PlusCharge> {
  return { ...await latestSubscription(input), canReinstate: true };
}

export async function verifyExpiredHistory(signedTransaction: string, expectedEnvironment: Store) {
  const { verifier, environment } = verificationContext(signedTransaction, "transaction");
  if (environment !== expectedEnvironment) throw new PlusPurchaseError(422);
  const history = validateVerifiedCharge(await verify(() => verifier.verifyAndDecodeTransaction(signedTransaction)));
  if (history.environment !== expectedEnvironment || history.revocationDate || history.expiresDate > Date.now()) {
    throw new PlusPurchaseError(422);
  }
  return history;
}

export async function confirmExpiredSubscription(history: PlusCharge) {
  const current = await latestSubscription(history, true);
  if (current.transactionId !== history.transactionId || current.purchaseDate !== history.purchaseDate ||
    current.expiresDate !== history.expiresDate || current.expiresDate > Date.now() || current.revocationDate) {
    throw new PlusPurchaseError(422);
  }
}

export async function verifyStoreNotification(signedPayload: string): Promise<PlusCharge | null> {
  const { verifier, environment, appId } = verificationContext(signedPayload, "notification");
  const notification = await verify(() => verifier.verifyAndDecodeNotification(signedPayload));
  if (notification.notificationType === NotificationTypeV2.TEST) {
    const { data, notificationUUID } = notification;
    if (notification.version !== "2.0" || data?.environment !== environment ||
      data.bundleId !== STOREKIT_BUNDLE_ID || !millis.safeParse(notification.signedDate).success ||
      ((environment === Environment.PRODUCTION || data.appAppleId !== undefined) && data.appAppleId !== appId) ||
      data.signedTransactionInfo !== undefined || data.signedRenewalInfo !== undefined ||
      !notificationUUID || !z.string().uuid().safeParse(notificationUUID).success) throw new PlusPurchaseError(422);
    // Match the operator's signed TEST receipt without logging JWS, account or transaction details.
    console.info(JSON.stringify({
      event: "plus.notification.test", environment,
      notificationSha256: createHash("sha256").update(notificationUUID).digest("hex"),
    }));
    return null;
  }
  const signed = notification.data?.signedTransactionInfo;
  if (!signed) {
    // A verified payment event without the inner transaction cannot be
    // acknowledged as delivered. Ask Apple to retry and page the operator.
    if (["SUBSCRIBED", "DID_RENEW", "REFUND", "REFUND_REVERSED", "REVOKE"].includes(notification.notificationType ?? "")) {
      throw new PlusPurchaseError(503);
    }
    return null;
  }
  const transaction = await verify(() => verifier.verifyAndDecodeTransaction(signed));
  if (transaction.productId !== PLUS_PRODUCT_ID || transaction.inAppOwnershipType === "FAMILY_SHARED") return null;
  const purchase = validateVerifiedCharge(transaction);
  if ((notification.notificationType === NotificationTypeV2.REFUND ||
    notification.notificationType === NotificationTypeV2.REVOKE) && !purchase.revocationDate) {
    throw new PlusPurchaseError(422);
  }
  if (notification.notificationType === NotificationTypeV2.REFUND_REVERSED) {
    if (purchase.revocationDate) throw new PlusPurchaseError(422);
    return { ...purchase, canReinstate: true };
  }
  return purchase;
}
