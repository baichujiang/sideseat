import { ephemeralAppleCredentials } from "./apple-key-fixture";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AppStoreServerAPIClient, SignedDataVerifier, Type } from "@apple/app-store-server-library";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : originalResolve.call(this, request, ...args);
};

const token = randomUUID();
const now = Date.now();
const purchase = {
  environment: "Production", bundleId: "app.sideseat.mobile", productId: "app.sideseat.plus.monthly",
  type: Type.AUTO_RENEWABLE_SUBSCRIPTION, transactionId: "101", originalTransactionId: "100",
  appAccountToken: token, inAppOwnershipType: "PURCHASED", signedDate: now, purchaseDate: now - 60_000,
  expiresDate: now + 86_400_000, price: 2990, currency: "EUR", storefront: "DEU",
};

function unsigned(value: object) {
  return "eyJhbGciOiJFUzI1NiJ9." + Buffer.from(JSON.stringify(value)).toString("base64url") + ".invalid";
}

test("Only a complete monthly Plus transaction for the correct app and customer can enter the ledger", async () => {
  const { validateVerifiedCharge } = await import("../../lib/membership/plus-storekit");
  assert.deepEqual(validateVerifiedCharge({ ...purchase, appAccountToken: token.toUpperCase() }), purchase);
  for (const fields of [
    { environment: "Xcode" }, { environment: "LocalTesting" }, { type: "Consumable" },
    { productId: "app.sideseat.support.tier1" }, { bundleId: "app.sideseat.preview" },
    { appAccountToken: undefined }, { originalTransactionId: "" }, { inAppOwnershipType: "FAMILY_SHARED" },
    { expiresDate: now - 86_400_000 }, { purchaseDate: now + 10 * 60_000 }, { isUpgraded: true },
  ]) assert.throws(() => validateVerifiedCharge({ ...purchase, ...fields }), { status: 422 });
});

test("No development fallback grants access from a fabricated JWS, including a forged sandbox event", async () => {
  const { verifyDevicePurchase, verifyStoreNotification } = await import("../../lib/membership/plus-storekit");
  const { plusSalesEnabled } = await import("../../lib/membership/plus-config");
  delete process.env.STOREKIT_APPLE_APP_ID;
  assert.equal(plusSalesEnabled(), false);
  await assert.rejects(verifyDevicePurchase(unsigned(purchase), token), { status: 503 });
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  for (const environment of ["Production", "Sandbox", "Xcode", "LocalTesting"]) {
    const data = { ...purchase, environment };
    await assert.rejects(verifyDevicePurchase(unsigned(data), token), { status: 422 });
    await assert.rejects(verifyStoreNotification(unsigned({ notificationType: "TEST", data })), { status: 422 });
  }
});

test("Only a verified V2 TEST for this app can log a digest, never an ID, token or payment", async t => {
  const { verifyStoreNotification } = await import("../../lib/membership/plus-storekit");
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  const uuid = randomUUID().toUpperCase();
  const verified = {
    notificationType: "TEST", notificationUUID: uuid, signedDate: now, version: "2.0",
    data: { environment: "Production", bundleId: purchase.bundleId, appAppleId: 123456789 },
  };
  const event = unsigned(verified);
  const lines: unknown[][] = [];
  t.mock.method(console, "info", (...args: unknown[]) => { lines.push(args); });
  await assert.rejects(verifyStoreNotification(event), { status: 422 });
  let decoded: object = verified;
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeNotification", async () => decoded);
  for (const patch of [
    { version: "1.0" }, { notificationUUID: undefined }, { notificationUUID: "malformed" }, { signedDate: -1 },
    { data: undefined }, { data: { ...verified.data, environment: "Sandbox" } },
    { data: { ...verified.data, bundleId: "another.app" } },
    { data: { ...verified.data, appAppleId: undefined } }, { data: { ...verified.data, appAppleId: 1 } },
    { data: { ...verified.data, signedTransactionInfo: event } },
    { data: { ...verified.data, signedRenewalInfo: event } },
  ]) {
    decoded = { ...verified, ...patch };
    await assert.rejects(verifyStoreNotification(event), { status: 422 });
  }
  decoded = { ...verified, notificationType: "DID_RENEW", data: { ...verified.data, signedTransactionInfo: "private" } };
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async () => purchase);
  assert.deepEqual(await verifyStoreNotification(event), purchase);
  assert.deepEqual(lines, []);
  for (const environment of ["Production", "Sandbox"]) {
    const data = { ...verified.data, environment, appAppleId: environment === "Sandbox" ? undefined : 123456789 };
    decoded = { ...verified, data };
    assert.equal(await verifyStoreNotification(unsigned(decoded)), null);
    assert.deepEqual(lines.splice(0), [[JSON.stringify({
      event: "plus.notification.test", environment,
      notificationSha256: createHash("sha256").update(uuid).digest("hex"),
    })]]);
  }
});

test("Mock Apple boundary verifies both payloads, rechecks a refund while sales are off, and rejects account swaps", async t => {
  const { verifyDevicePurchase, verifyStoreNotification } = await import("../../lib/membership/plus-storekit");
  const { plusSalesEnabled } = await import("../../lib/membership/plus-config");
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  process.env.STOREKIT_PLUS_SALES_ENABLED = "0";
  Object.assign(process.env, ephemeralAppleCredentials());
  assert.equal(plusSalesEnabled(), false);
  const local = unsigned(purchase);
  const remote = { ...purchase, revocationDate: now, signedDate: now + 1 };
  const lookup = t.mock.method(AppStoreServerAPIClient.prototype, "getTransactionInfo", async (id: string) => {
    assert.equal(id, purchase.transactionId);
    return { signedTransactionInfo: "verified-remote" };
  });
  const verifier = t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async (jws: string) => {
    if (jws === local) return purchase;
    assert.equal(jws, "verified-remote");
    return remote;
  });
  await assert.rejects(verifyDevicePurchase(local, randomUUID()), { status: 409 });
  assert.equal(lookup.mock.calls.length, 0);
  assert.deepEqual(await verifyDevicePurchase(local, token), { ...remote, canReinstate: true });
  assert.equal(lookup.mock.calls.length, 1);
  assert.equal(verifier.mock.calls.length, 3);

  const data = { environment: "Production", signedTransactionInfo: "verified-remote" };
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeNotification", async () => ({ notificationType: "REFUND", data }));
  assert.deepEqual(await verifyStoreNotification(unsigned({ data })), remote);
  assert.equal(verifier.mock.calls.length, 4);
});

test("Only a verified refund reversal can clear a refund notification, and Family Sharing events confer no access", async t => {
  const { verifyStoreNotification } = await import("../../lib/membership/plus-storekit");
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  let notificationType = "REFUND";
  const data = { environment: "Production", signedTransactionInfo: "verified" };
  let transaction = { ...purchase };
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeNotification", async () => ({ notificationType, data }));
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async () => transaction);
  const event = unsigned({ data });
  await assert.rejects(verifyStoreNotification(event), { status: 422 });
  notificationType = "DID_CHANGE_RENEWAL_STATUS";
  assert.equal((await verifyStoreNotification(event))?.canReinstate, undefined);
  notificationType = "REFUND_REVERSED";
  assert.equal((await verifyStoreNotification(event))?.canReinstate, true);
  transaction = { ...purchase, inAppOwnershipType: "FAMILY_SHARED" };
  assert.equal(await verifyStoreNotification(event), null);
});

test("Reconciliation rejects a different environment, account or chain, malformed revoked status and unsigned data", async t => {
  const { verifyLatestSubscription } = await import("../../lib/membership/plus-storekit");
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  Object.assign(process.env, ephemeralAppleCredentials());
  const input = { environment: "Production" as const, originalTransactionId: purchase.originalTransactionId, appAccountToken: token };
  const result = { ...purchase };
  const last = { originalTransactionId: input.originalTransactionId, signedTransactionInfo: unsigned(result), status: 1 };
  t.mock.method(AppStoreServerAPIClient.prototype, "getAllSubscriptionStatuses", async () => ({
    bundleId: purchase.bundleId, environment: "Production", appAppleId: 123456789, data: [{ lastTransactions: [last] }],
  }));
  await assert.rejects(verifyLatestSubscription(input), { status: 422 });
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async () => result);
  await assert.rejects(verifyLatestSubscription({ ...input, environment: "Sandbox" }), { status: 422 });
  await assert.rejects(verifyLatestSubscription({ ...input, appAccountToken: randomUUID() }), { status: 409 });
  last.status = 5;
  await assert.rejects(verifyLatestSubscription(input), { status: 422 });
  last.status = 1;
  result.originalTransactionId = "102";
  await assert.rejects(verifyLatestSubscription(input), { status: 422 });
});

test("New sales require a usable local ES256 key and decimal app id", async () => {
  const { plusSalesEnabled } = await import("../../lib/membership/plus-config");
  const config = { ...ephemeralAppleCredentials(), STOREKIT_PLUS_SALES_ENABLED: "1", STOREKIT_APPLE_APP_ID: "234567890" };
  const old = Object.fromEntries(Object.keys(config).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, config);
    assert.equal(plusSalesEnabled(), true);
    for (const key of [config.STOREKIT_APPLE_PRIVATE_KEY.replaceAll("\n", "\\n"),
      config.STOREKIT_APPLE_PRIVATE_KEY.split("\n").slice(1,-2).join("")]) {
      process.env.STOREKIT_APPLE_PRIVATE_KEY = key;
      assert.equal(plusSalesEnabled(), true);
    }
    for (const invalid of [{ STOREKIT_APPLE_PRIVATE_KEY: "test-only" }, { STOREKIT_APPLE_KEY_ID: "unknown" },
      { STOREKIT_APPLE_ISSUER_ID: "unknown" }, { STOREKIT_APPLE_APP_ID: "1e9" }, { STOREKIT_PLUS_SALES_ENABLED: "0" }]) {
      Object.assign(process.env, config, invalid);
      assert.equal(plusSalesEnabled(), false);
    }
  } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
