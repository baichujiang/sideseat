import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { Socket } from "node:net";
import { mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { SignedDataVerifier, Type } from "@apple/app-store-server-library";
import pg from "pg";

const source = process.env.DATABASE_URL ?? "";
const url = URL.canParse(source) ? new URL(source) : null;
const local = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["127.0.0.1", "localhost"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+$/.test(url.pathname) &&
  !url.hash && [...url.searchParams.keys()].every(key => key === "schema");
const alertTarget = "https://renewal-alert.home.arpa/only-local";

function envelope(event: object) {
  return "eyJhbGciOiJFUzI1NiJ9." + Buffer.from(JSON.stringify(event)).toString("base64url") + ".mock";
}

// Each delivery uses a cold process so a process-local alert cooldown cannot
// mask a broken PostgreSQL limiter. Only Apple's SDK and the receiver are fakes.
async function deliver() {
  const { event, charge, now, id } = JSON.parse(readFileSync(0, "utf8"));
  const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
  const original = resolver._resolveFilename;
  resolver._resolveFilename = function (request, ...args) {
    return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : original.call(this, request, ...args);
  };
  mock.method(Date, "now", () => now); // Both processes must use the same 15-minute window.
  const signedPayload = envelope(event);
  let envelopes = 0, transactions = 0;
  mock.method(SignedDataVerifier.prototype, "verifyAndDecodeNotification", async (input: string) => {
    if (input !== signedPayload) throw new Error("unexpected notification input");
    envelopes++;
    return event;
  });
  mock.method(SignedDataVerifier.prototype, "verifyAndDecodeTransaction", async (input: string) => {
    if (input !== event.data.signedTransactionInfo) throw new Error("unexpected transaction input");
    transactions++;
    return charge;
  });
  let alerts = 0, unexpected = false;
  // Prisma's native engine talks to the guarded loopback database. No Node
  // socket (including a future SDK transport) should be opened by this worker.
  mock.method(Socket.prototype, "connect", () => {
    unexpected = true;
    throw new Error("Unexpected network access");
  });
  mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    alerts++;
    if (input !== alertTarget || init?.method !== "POST" ||
        init.body !== JSON.stringify({ event: "plus.purchase.failure", category: "ENTITLEMENT_DELIVERY_FAILED" })) {
      unexpected = true;
    }
    return new Response(null, { status: 204 });
  });
  const { POST } = await import("../../app/api/v1/storekit/notifications/route");
  const { prisma } = await import("../../lib/db/prisma");
  try {
    const response = await POST(new Request("http://127.0.0.1/api/v1/storekit/notifications", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ signedPayload }),
    }));
    assert.equal(envelopes, 1);
    assert.equal(transactions, 1);
    const body = await response.json();
    const valid = response.status === 200 ? body.data?.received === true :
      body.error?.code === "INTERNAL_ERROR" && body.error?.retryable === true;
    const privateData = [id, signedPayload, event.notificationUUID, event.data.signedTransactionInfo,
      charge.appAccountToken, charge.originalTransactionId, "fail_projection", "Failing row"]
      .some(value => JSON.stringify(body).includes(value));
    process.stdout.write(JSON.stringify({ status: response.status, valid, alerts, unexpected, privateData }) + "\n");
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[2] === "--deliver") {
  assert(local && /^\?schema=renewal_[a-f0-9]{32}$/.test(url.search));
  assert(process.env.STOREKIT_PLUS_ALERT_URL === alertTarget);
  void deliver().catch(() => { process.exitCode = 1; });
} else test("Stopped sales: failed renewal rolls back, alerts once across processes and redelivers exactly once", {
  skip: (!local || !["", "?schema=public"].includes(url.search)) && "requires a migrated isolated local SideSeat database",
}, async () => {
  assert(url);
  const admin = new pg.Client({ connectionString: source });
  const schema = "renewal_" + randomUUID().replaceAll("-", "");
  url.searchParams.set("schema", schema);
  const isolatedUrl = url.href;
  const id = randomUUID(), token = randomUUID();
  const now = Date.now(), month = 30 * 86_400_000;
  const originalTransactionId = String(randomInt(100_000_000_000, 1_000_000_000_000));
  const charge = {
    environment: "Production", bundleId: "app.sideseat.mobile", productId: "app.sideseat.plus.monthly",
    type: Type.AUTO_RENEWABLE_SUBSCRIPTION, transactionId: originalTransactionId, originalTransactionId,
    appAccountToken: token, inAppOwnershipType: "PURCHASED", signedDate: now - month,
    purchaseDate: now - month, expiresDate: now, transactionReason: "PURCHASE",
  };
  const renewal = { ...charge, transactionId: originalTransactionId + "1", signedDate: now,
    purchaseDate: now, expiresDate: now + month, transactionReason: "RENEWAL" };
  const data = { environment: charge.environment, bundleId: charge.bundleId, signedTransactionInfo: randomUUID() };
  const event = { notificationType: "DID_RENEW", notificationUUID: randomUUID(), data };
  const first = { ...event, notificationType: "SUBSCRIBED", notificationUUID: randomUUID(),
    data: { ...data, signedTransactionInfo: randomUUID() } };

  let privateLog = false;
  function send(notification: typeof event, transaction: typeof charge, status: number, alerts: number) {
    const child = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--deliver"], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
        NODE_ENV: "production", DATABASE_URL: isolatedUrl, DATABASE_URL_UNPOOLED: isolatedUrl,
        STOREKIT_PLUS_SALES_ENABLED: "0", STOREKIT_APPLE_APP_ID: "123456789",
        STOREKIT_PLUS_ALERT_URL: alertTarget },
      input: JSON.stringify({ event: notification, charge: transaction, now, id }), encoding: "utf8", timeout: 30_000,
    });
    // Never print child logs, signed data, database errors or account identifiers.
    assert.equal(child.status, 0, "notification worker failed");
    const output = child.stdout + child.stderr;
    privateLog ||= [id, token, originalTransactionId, "prisma:error", "fail_projection",
      "Failing row", envelope(notification), notification.notificationUUID,
      notification.data.signedTransactionInfo].some(value => output.includes(value));
    const expected = JSON.stringify({ status, valid: true, alerts, unexpected: false, privateData: false });
    assert(child.stdout.includes(expected), "unexpected delivery result or alert");
    const diagnostic = child.stderr.split(/\r?\n/).includes("database.operation.failed");
    assert.equal(diagnostic, status === 500, "expected only a fixed database diagnostic on failure");
  }

  let created = false;
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await admin.query(`SET search_path TO "${schema}"`);
    const isolation = await admin.query("SELECT current_schemas(false) = ARRAY[$1]::name[] AS isolated", [schema]);
    assert(isolation.rows[0].isolated);
    await admin.query(`CREATE TABLE "${schema}"."User" (LIKE public."User" INCLUDING ALL)`);
    for (const migration of ["20260716194000_api_rate_limit_counters", "20260926160000_membership_invite_codes",
      "20261226011000_storekit_plus", "20261226013000_storekit_transaction_reason"]) {
      await admin.query(readFileSync(new URL(`../../prisma/migrations/${migration}/migration.sql`, import.meta.url), "utf8"));
    }
    await admin.query('INSERT INTO "User" ("id", "username", "hashedPassword", "updatedAt") VALUES ($1, $2, $3, NOW())',
      [id, "local_renewal", "unused"]);
    await admin.query('INSERT INTO "StoreKitPlusAccount" ("userId", "appAccountToken") VALUES ($1, $2)', [id, token]);
    async function checkLedger(renewed: boolean) {
      const { rows } = await admin.query(`SELECT (SELECT count(*)::int FROM "StoreKitPlusTransaction") AS charges,
        EXISTS(SELECT 1 FROM "StoreKitPlusTransaction"
          WHERE "transactionId" = $3 AND "originalTransactionId" = $4 AND "transactionReason" = 'RENEWAL') AS renewed,
        (SELECT count(*)::int FROM "StoreKitPlusSubscription") AS chains,
        ("subscriptionExpiresAt" = "plusExpiresAt" AND "plusExpiresAt" = to_timestamp($1 / 1000.0) AT TIME ZONE 'UTC') AS correct
        FROM "UserMembership" WHERE "userId" = $2`,
        [renewed ? renewal.expiresDate : charge.expiresDate, id, renewal.transactionId, originalTransactionId]);
      assert.deepEqual(rows, [{ charges: renewed ? 2 : 1, chains: 1, correct: true, renewed }]);
    }
    send(first, charge, 200, 0);
    await checkLedger(false);
    // Reject only future writes in the disposable schema, after the charge insert.
    await admin.query(`ALTER TABLE "${schema}"."UserMembership"
      ADD CONSTRAINT fail_projection CHECK ("subscriptionExpiresAt" IS NULL) NOT VALID`);
    send(event, renewal, 500, 1);
    await checkLedger(false);
    send(event, renewal, 500, 0);
    await checkLedger(false);
    const counters = await admin.query('SELECT scope, count FROM "ApiRateLimitCounter"');
    assert.deepEqual(counters.rows, [{ scope: "plus-alert", count: 2 }]);
    await admin.query(`ALTER TABLE "${schema}"."UserMembership" DROP CONSTRAINT fail_projection`);
    send(event, renewal, 200, 0);
    await checkLedger(true);
    send(event, renewal, 200, 0);
    await checkLedger(true);
    assert(!privateLog, "notification exposed a private identifier in production logs");
  } finally {
    try { if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`); }
    finally { await admin.end(); }
  }
});
