import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const url = process.env.DATABASE_URL;
const base = process.env.MEMBERSHIP_TEST_API_URL;
const local = url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname);

test("Real HTTP: session requirements, stable account token, purchase validation, Apple callback and no unsigned upgrade", {
  skip: !local || !base,
}, async t => {
  assert(["localhost", "127.0.0.1"].includes(new URL(base!).hostname));
  const db = new PrismaClient();
  const password = randomUUID() + "Ab12";
  const user = await db.user.create({ data: {
    username: "test_plus_" + randomUUID().slice(0, 8), hashedPassword: await bcrypt.hash(password, 4), onboardingComplete: true,
  } });
  t.after(async () => {
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  });
  const account = base + "/api/v1/me/membership";
  const submit = account + "/transactions";
  const resubscribe = account + "/resubscription";
  const notification = base + "/api/v1/storekit/notifications";
  const send = (target: string, input: object, bearer = "") => fetch(target, {
    method: "POST", headers: { "Content-Type": "application/json", ...(bearer ? { Authorization: "Bearer " + bearer } : {}) },
    body: JSON.stringify(input),
  });
  assert.equal((await fetch(account)).status, 401);
  assert.equal((await send(submit, {})).status, 401);
  assert.equal((await send(resubscribe, {})).status, 401);
  const login = await send(base + "/api/v1/auth/login", { identifier: user.username, password,
    device: { id: randomUUID(), name: "Plus tests", appVersion: "1.0", platformVersion: "26.5" } });
  assert.equal(login.status, 200);
  const bearer = (await login.json()).data.tokens.accessToken;
  const read = async () => {
    const response = await fetch(account, { headers: { Authorization: "Bearer " + bearer } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const { data } = await response.json();
    assert.equal(data.tier, "FREE");
    assert.equal(data.storeKit.productId, "app.sideseat.plus.monthly");
    assert.equal(data.storeKit.subscriptionExpiresAt, null);
    assert.equal(data.storeKit.environment, null);
    assert.equal(typeof data.storeKit.purchasingEnabled, "boolean");
    assert.match(data.storeKit.appAccountToken, /^[\da-f-]{36}$/);
    return data.storeKit.appAccountToken;
  };
  const token = await read();
  for (const body of [
    { signedTransaction: "x", [token]: true }, { signedTransaction: "" }, { signedTransaction: "x".repeat(65_537) },
  ]) {
    const invalid = await send(resubscribe, body, bearer);
    assert.equal(invalid.status, 422);
    assert.match(invalid.headers.get("cache-control") ?? "", /no-store/);
    assert.equal((await invalid.text()).includes(token), false);
  }
  // Invalid requests count too. Allow one fixed-window rollover.
  for (let attempt = 0; attempt < 13; attempt++) {
    const result = await send(resubscribe, {}, bearer);
    if (result.status === 429) {
      assert.equal(result.headers.get("ratelimit-limit"), "6");
      assert(Number(result.headers.get("retry-after")) > 0);
      break;
    }
    assert.equal(result.status, 422);
    assert(attempt < 12, "resubscription checks must be rate limited");
  }
  for (const body of [
    { tier: "PLUS" }, { signedTransaction: "x", userId: user.id }, { signedTransaction: "x".repeat(65_537) },
    { signedTransaction: "not-an-apple-receipt" },
  ]) assert.equal((await send(submit, body, bearer)).status, 422);
  assert.equal((await send(notification, { signedPayload: "not-an-apple-callback" })).status, 422);
  assert.equal(await read(), token);
  assert.equal(await db.storeKitPlusSubscription.count({ where: { appAccountToken: token } }), 0);
});
