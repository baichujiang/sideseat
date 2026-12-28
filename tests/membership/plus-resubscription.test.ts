import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  AppStoreServerAPIClient, SignedDataVerifier, Status, Type, VerificationException, VerificationStatus,
  type JWSRenewalInfoDecodedPayload, type JWSTransactionDecodedPayload,
} from "@apple/app-store-server-library";
import { ephemeralAppleCredentials } from "./apple-key-fixture";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const originalResolve = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : originalResolve.call(this, request, ...args);
};

const url = process.env.DATABASE_URL;
const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
const day = 86_400_000;

function unsigned(environment: string, source: string) {
  return "eyJhbGciOiJFUzI1NiJ9." + Buffer.from(JSON.stringify({ environment, source })).toString("base64url") + ".invalid";
}

async function fixture(t: test.TestContext, environment: "Production" | "Sandbox" = "Production") {
  assert(local);
  const { prisma: db } = await import("../../lib/db/prisma");
  const { accountToken, applyVerifiedCharge } = await import("../../lib/membership/plus-ledger");
  const { verifyDevicePurchase, validateVerifiedCharge } = await import("../../lib/membership/plus-storekit");
  const { checkResubscription } = await import("../../lib/membership/plus-resubscription");
  const [a, b, c] = await Promise.all(["a", "b", "c"].map(suffix =>
    db.user.create({ data: {
      username: "plus_" + randomUUID().slice(0, 12) + suffix, hashedPassword: "unused", onboardingComplete: true,
    }, select: { id: true } }).then(user => user.id)));
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: [a, b, c] } } });
    await db.$disconnect();
  });
  const appAppleId = 123456789;
  Object.assign(process.env, ephemeralAppleCredentials(), {
    STOREKIT_APPLE_APP_ID: String(appAppleId), STOREKIT_PLUS_SALES_ENABLED: "1",
    STOREKIT_PLUS_SANDBOX_USER_IDS: environment === "Sandbox" ? [a, b].join(",") : "",
  });
  delete process.env.STOREKIT_PLUS_ALERT_URL;
  const now = Date.now();
  const id = String(randomInt(1_000_000_000_000));
  const history = validateVerifiedCharge({
    environment, bundleId: "app.sideseat.mobile", productId: "app.sideseat.plus.monthly",
    type: Type.AUTO_RENEWABLE_SUBSCRIPTION, transactionId: id + "1", originalTransactionId: id,
    appAccountToken: await accountToken(a), inAppOwnershipType: "PURCHASED", signedDate: now - day,
    purchaseDate: now - 31 * day, expiresDate: now - day, storefront: "DEU",
  });
  const localJws = unsigned(environment, "device");
  const remoteJws = unsigned(environment, "apple");
  const last = {
    originalTransactionId: id, signedTransactionInfo: remoteJws, status: Status.EXPIRED as number | undefined,
    signedRenewalInfo: "verified-renewal" as string | undefined,
  };
  const state = {
    device: { ...history } as JWSTransactionDecodedPayload,
    remote: { ...history, signedDate: now } as JWSTransactionDecodedPayload,
    renewal: {
      environment, originalTransactionId: id, productId: history.productId,
      appAccountToken: history.appAccountToken, autoRenewStatus: 0,
    } as JWSRenewalInfoDecodedPayload,
    response: {
      environment: String(environment), bundleId: String(history.bundleId), appAppleId,
      data: [{ lastTransactions: [last] }],
    },
    duringLookup: async () => {},
  };
  const lookup = t.mock.method(AppStoreServerAPIClient.prototype, "getAllSubscriptionStatuses", async (requested: string) => {
    assert.equal(requested, id);
    await state.duringLookup();
    return state.response;
  });
  const verifier = t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async (jws: string) => {
    if (jws === localJws) return state.device;
    if (jws === remoteJws) return state.remote;
    throw new VerificationException(VerificationStatus.VERIFICATION_FAILURE);
  });
  t.mock.method(SignedDataVerifier.prototype, "verifyAndDecodeRenewalInfo", async (jws: string) => {
    if (jws !== "verified-renewal") throw new VerificationException(VerificationStatus.VERIFICATION_FAILURE);
    return state.renewal;
  });
  const check = () => checkResubscription(b, localJws);
  return { db, a, b, c, check, accountToken, applyVerifiedCharge, checkResubscription, verifyDevicePurchase,
    history, localJws, last, state, lookup, verifier };
}

test("A deleted account permits a new purchase, never delivery of its expired order or a transfer", { skip: !local }, async t => {
  const { db, a, b, check, accountToken, applyVerifiedCharge, verifyDevicePurchase, history, localJws, lookup } = await fixture(t);
  await assert.rejects(check(), { status: 422 });
  assert.equal(await db.storeKitPlusAccount.count({ where: { userId: b } }), 0);
  const token = await accountToken(b);
  await assert.rejects(check(), { status: 409 }); // token survives even without a chain
  await applyVerifiedCharge(history, a);
  await assert.rejects(check(), { status: 409 });
  assert.equal(lookup.mock.calls.length, 0);
  await db.user.delete({ where: { id: a } });
  await check();
  await check();
  assert.equal(lookup.mock.calls.length, 2);
  assert.equal(await db.storeKitPlusSubscription.count({ where: { originalTransactionId: history.originalTransactionId } }), 0);
  assert.equal(await db.userMembership.count({ where: { userId: b } }), 0);
  assert.equal(await accountToken(b), token);
  await assert.rejects(verifyDevicePurchase(localJws, token), { status: 409 });
  await assert.rejects(applyVerifiedCharge(history, b), { status: 409 });
  const now = Date.now();
  const fresh = { ...history, transactionId: history.transactionId + "2", appAccountToken: token,
    purchaseDate: now, expiresDate: now + 30 * day, signedDate: now };
  await applyVerifiedCharge(fresh, b);
  await assert.rejects(check(), { status: 422 });
  assert.equal(lookup.mock.calls.length, 2);
  const chain = await db.storeKitPlusSubscription.findUniqueOrThrow({
    where: { environment_originalTransactionId: {
      environment: history.environment, originalTransactionId: history.originalTransactionId,
    } }, include: { transactions: true },
  });
  assert.equal(chain.appAccountToken, token);
  assert.deepEqual(chain.transactions.map(entry => entry.transactionId), [fresh.transactionId]);
});

test("Disabled sales, unsupported environments, revoked, current or malformed history never reach the status API", { skip: !local }, async t => {
  const { db, a, b, check, accountToken, checkResubscription, history, state, lookup, verifier } = await fixture(t);
  await db.user.delete({ where: { id: a } });
  const token = await accountToken(b);
  process.env.STOREKIT_PLUS_SALES_ENABLED = "0";
  await assert.rejects(check(), { status: 503 });
  process.env.STOREKIT_PLUS_SALES_ENABLED = "1";
  for (const environment of ["Xcode", "Sandbox", "LocalTesting"]) {
    await assert.rejects(checkResubscription(b, unsigned(environment, "device")), { status: 422 });
  }
  assert.equal(verifier.mock.calls.length, 0);
  await assert.rejects(checkResubscription(b, unsigned("Production", "forged")), { status: 422 });
  state.device = { ...history, appAccountToken: token };
  await assert.rejects(check(), { status: 409 });
  for (const fields of [
    { environment: "Sandbox" }, { productId: "another" }, { revocationDate: Date.now() },
    { expiresDate: Date.now() + day }, { appAccountToken: undefined }, { inAppOwnershipType: "FAMILY_SHARED" },
  ]) {
    state.device = { ...history, ...fields };
    await assert.rejects(check(), { status: 422 });
  }
  assert.equal(lookup.mock.calls.length, 0);
});

test("Apple must confirm a single expired chain, the same signed latest transaction and no conflicting renewal state", { skip: !local }, async t => {
  const { db, a, b, accountToken, check, history, last, state } = await fixture(t);
  await accountToken(b);
  await db.user.delete({ where: { id: a } });
  for (const status of [Status.ACTIVE, Status.BILLING_RETRY, Status.BILLING_GRACE_PERIOD, Status.REVOKED, 99, undefined]) {
    last.status = status;
    await assert.rejects(check(), { status: 422 });
  }
  last.status = Status.EXPIRED;
  const response = state.response;
  for (const fields of [
    { appAppleId: 1 }, { environment: "Sandbox" }, { bundleId: "another" }, { data: [] },
    { data: [{ lastTransactions: [last, { ...last, status: Status.ACTIVE }] }] },
    { data: [...response.data, { lastTransactions: [] }] },
    { data: [{ lastTransactions: [{ ...last, originalTransactionId: "0" }] }] },
    { data: [{ lastTransactions: [{ ...last, signedTransactionInfo: unsigned("Production", "forged") }] }] },
    { data: [{ lastTransactions: [{ ...last, signedRenewalInfo: "forged" }] }] },
  ]) {
    state.response = { ...response, ...fields };
    await assert.rejects(check(), { status: 422 });
  }
  state.response = response;
  state.remote = { ...history, appAccountToken: randomUUID() };
  await assert.rejects(check(), { status: 409 });
  for (const fields of [
    { originalTransactionId: "0" }, { transactionId: "0" }, { expiresDate: Date.now() + day },
    { expiresDate: history.expiresDate - 1 }, { revocationDate: Date.now() }, { productId: "another" },
  ]) {
    state.remote = { ...history, ...fields };
    await assert.rejects(check(), { status: 422 });
  }
  state.remote = history;
  const renewal = state.renewal;
  for (const fields of [
    { isInBillingRetryPeriod: true }, { gracePeriodExpiresDate: Date.now() + day }, { autoRenewStatus: 1 },
    { autoRenewProductId: "another" }, { originalTransactionId: "0" }, { appAccountToken: randomUUID() },
  ]) {
    state.renewal = { ...renewal, ...fields };
    await assert.rejects(check(), { status: 422 });
  }
  state.renewal = renewal;
  state.duringLookup = async () => { throw new Error("offline"); };
  await assert.rejects(check(), { status: 503 });
});

test("A competing chain claimed during lookup blocks this and future checks without a second lookup", { skip: !local }, async t => {
  const { db, a, b, c, accountToken, check, history, state, lookup, applyVerifiedCharge } = await fixture(t);
  await accountToken(b);
  await db.user.delete({ where: { id: a } });
  state.duringLookup = async () => {
    await applyVerifiedCharge({ ...history, appAccountToken: await accountToken(c) }, c);
  };
  await assert.rejects(check(), { status: 409 });
  await assert.rejects(check(), { status: 409 });
  assert.equal(lookup.mock.calls.length, 1);
});

test("Only allowlisted sandbox accounts without a production chain can preflight sandbox purchases", { skip: !local }, async t => {
  const { db, a, b, accountToken, check, history, lookup, applyVerifiedCharge } = await fixture(t, "Sandbox");
  const token = await accountToken(b);
  await db.user.delete({ where: { id: a } });
  await check();
  process.env.STOREKIT_PLUS_SANDBOX_USER_IDS = "";
  await assert.rejects(check(), { status: 422 });
  await applyVerifiedCharge({ ...history, environment: "Production", appAccountToken: token }, b);
  process.env.STOREKIT_PLUS_SANDBOX_USER_IDS = b;
  await assert.rejects(check(), { status: 422 });
  assert.equal(lookup.mock.calls.length, 1);
});

test("Authenticated POST returns only the decision and never returns signed data, tokens, or account details", { skip: !local }, async t => {
  const { db, a, b, accountToken, history, localJws, lookup } = await fixture(t);
  const token = await accountToken(b);
  const headers = new Headers({ "content-type": "application/json", authorization: "Bearer invalid" });
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => headers);
  process.env.ACCESS_TOKEN_SECRET = randomUUID();
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { POST } = await import("../../app/api/v1/me/membership/resubscription/route");
  const request = (body: object) => POST(new Request("http://localhost/api/v1/me/membership/resubscription", {
    method: "POST", headers, body: JSON.stringify(body),
  }));
  const payload = { signedTransaction: localJws };
  assert.equal((await request(payload)).status, 401);
  const session = await db.session.create({ data: {
    userId: b, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 600_000),
  } });
  headers.set("authorization", "Bearer " + (await signAccessToken(b, { kind: "WEB", sessionId: session.id })).token);
  for (const [body, status] of [[{ ...payload, [token]: true }, 422], [payload, 409]] as const) {
    const response = await request(body);
    assert.equal(response.status, status);
    const text = await response.text();
    for (const value of [history.appAccountToken, token, a, b, localJws]) assert.equal(text.includes(value), false);
  }
  assert.equal(lookup.mock.calls.length, 0);
  await db.user.delete({ where: { id: a } });
  const allowed = await request(payload);
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await allowed.json(), { data: { canResubscribe: true } });
  assert.equal(lookup.mock.calls.length, 1);
});
