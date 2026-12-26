import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { ephemeralAppleCredentials } from "../membership/apple-key-fixture";

const script = new URL("../../scripts/qa/check-apple-notification.mjs", import.meta.url);
const check = async (args: string[], dependencies: object) =>
  (await import(script.href)).checkNotification(args, dependencies);

const sandbox = ["--environment", "Sandbox", "--send-test", "--on-duty"];
const production = ["--environment", "Production", "--send-test", "--on-duty"];
const secret = "local-secret-never-print";
const appId = 987654321;
const uuid = randomUUID();

function fixture(environment = "Sandbox") {
  const calls = { connect: 0, send: 0, read: 0, verify: 0, wait: 0 };
  const env = { ...ephemeralAppleCredentials(), STOREKIT_APPLE_APP_ID: String(appId) };
  const notification = {
    notificationUUID: uuid, notificationType: "TEST", version: "2.0", signedDate: Date.now(),
    data: { appAppleId: appId as number | undefined, bundleId: "app.sideseat.mobile", environment },
  };
  const reply = {
    signedPayload: secret,
    sendAttempts: [{ sendAttemptResult: "SUCCESS", attemptDate: Date.now() }],
  };
  const mock = {
    api: {
      async requestTestNotification() { calls.send++; return { testNotificationToken: secret }; },
      async getTestNotificationStatus(token: string) {
        calls.read++;
        assert.equal(token, secret);
        return reply;
      },
    },
    verifier: {
      async verifyAndDecodeNotification(payload: string) {
        calls.verify++;
        assert.equal(payload, secret);
        return notification;
      },
    },
  };
  const deps = {
    env,
    async wait() { calls.wait++; },
    connect(_key: unknown, store: string, id: number) {
      calls.connect++;
      assert.equal(store, environment);
      assert.equal(id, appId);
      return mock;
    },
  };
  return { deps, calls, reply, notification, mock };
}

test("missing, ambiguous or non-Apple execution arguments never build a client", async () => {
  const { deps, calls } = fixture();
  for (const args of [[], sandbox.slice(0, 3), production.slice(0, 2), [...sandbox, "--extra"],
    ["--environment", "Xcode", "--send-test", "--on-duty"], [...production, ...sandbox]]) {
    assert.equal((await check(args, deps)).result, "NOT_SENT");
  }
  for (const invalid of [{}, { ...deps.env, STOREKIT_APPLE_APP_ID: "2.3" },
    { ...deps.env, STOREKIT_APPLE_PRIVATE_KEY: "not-valid" }]) {
    assert.equal((await check(sandbox, { ...deps, env: invalid })).result, "INVALID_CONFIGURATION");
  }
  assert.equal(calls.connect, 0);
});

test("one request, bounded status reads and exact signed TEST in each environment", async () => {
  for (const args of [sandbox, production]) {
    const { deps, calls, reply, notification, mock } = fixture(args[1]);
    if (args === sandbox) notification.data.appAppleId = undefined;
    const read = mock.api.getTestNotificationStatus;
    mock.api.getTestNotificationStatus = async token => {
      const status = await read(token);
      return calls.read === 1 ? { ...status, sendAttempts: [] } : status;
    };
    reply.sendAttempts.push({ attemptDate: Date.now() - 5000, sendAttemptResult: "NO_RESPONSE" });
    const report = await check(args, deps);
    assert.deepEqual(calls, { connect: 1, send: 1, read: 2, verify: 1, wait: 1 });
    assert.equal(report.result, "APPLE_ACKNOWLEDGED");
    assert.equal(report.environment, args[1]);
    assert.equal(report.appleResult, "SUCCESS");
    assert.equal(report.attempts, 2);
    assert.equal(report.serverCorrelationRequired, true);
    assert.equal(report.notificationSha256, createHash("sha256").update(uuid).digest("hex"));
    for (const field of [uuid, secret, ...Object.values(deps.env)]) {
      assert(!JSON.stringify(report).includes(field));
    }
  }
});

test("wrong V2 identity or event and stale metadata cannot pass on transport success", async () => {
  for (const patch of [
    { notificationType: "DID_RENEW" }, { version: "1.0" }, { notificationUUID: "" }, { signedDate: 1 },
    { data: { environment: "Sandbox" } }, { data: { bundleId: "other.app" } },
    { data: { appAppleId: 123 } }, { data: { appAppleId: undefined } },
    { notificationUUID: "not-an-identifier" }, { data: { signedTransactionInfo: secret } },
    { data: { signedRenewalInfo: secret } },
  ]) {
    const { deps, notification } = fixture("Production");
    if (patch.data) Object.assign(notification.data, patch.data);
    else Object.assign(notification, patch);
    assert.equal((await check(production, deps)).result, "UNEXPECTED_NOTIFICATION");
  }
  const { deps, reply } = fixture();
  reply.sendAttempts[0].attemptDate = 1;
  assert.equal((await check(sandbox, deps)).result, "INVALID_ATTEMPTS");
});

test("delivery failures, untrusted payloads and private error details fail closed", async () => {
  const { deps, reply, mock } = fixture();
  reply.sendAttempts[0].sendAttemptResult = secret;
  const report = await check(sandbox, deps);
  assert.equal(report.result, "DELIVERY_FAILED");
  assert.equal(report.appleResult, "UNKNOWN");
  assert(!JSON.stringify(report).includes(secret));
  reply.sendAttempts[0].sendAttemptResult = "SUCCESS";
  mock.verifier.verifyAndDecodeNotification = async () => { throw new Error(secret); };
  assert.deepEqual(await check(sandbox, deps), { result: "CHECK_FAILED", stage: "VERIFY", environment: "Sandbox" });
  reply.signedPayload = "";
  assert.equal((await check(sandbox, deps)).result, "NO_SIGNED_PAYLOAD");
  mock.api.getTestNotificationStatus = async () => { throw new Error(secret); };
  assert.deepEqual(await check(sandbox, deps), { result: "CHECK_FAILED", stage: "STATUS", environment: "Sandbox" });
});

test("stop if the request outcome is unknown or no attempts appear, never repeat the POST", async () => {
  const { deps, reply, calls } = fixture();
  reply.sendAttempts = [];
  assert.equal((await check(sandbox, deps)).result, "NO_ATTEMPT_OBSERVED");
  assert.deepEqual(calls, { connect: 1, send: 1, read: 10, verify: 0, wait: 9 });
  const uncertain = fixture();
  uncertain.mock.api.requestTestNotification = async () => { uncertain.calls.send++; throw new Error(secret); };
  assert.deepEqual(await check(sandbox, uncertain.deps), {
    result: "CHECK_FAILED", stage: "REQUEST", environment: "Sandbox",
  });
  assert.equal(uncertain.calls.send, 1);
  assert.equal(uncertain.calls.read, 0);
});
