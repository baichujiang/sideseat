import { ephemeralAppleCredentials } from "./apple-key-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AppStoreServerAPIClient } from "@apple/app-store-server-library";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : original.call(this, request, ...args);
};

test("Cron requires its bearer secret, caps Apple requests and concurrency, and sanitizes failures before monitoring", async t => {
  const { GET } = await import("../../app/api/cron/plus-reconcile/route");
  const secret = randomUUID();
  const marker = "sensitive-" + randomUUID();
  const logs: unknown[] = [];
  const reports: string[] = [];
  const route = (auth = "") => GET(new Request("http://localhost/api/cron/plus-reconcile", {
    headers: auth ? { Authorization: "Bearer " + auth } : {},
  }));

  let reads = 0, pending = 0, peak = 0, failRead = false;
  const rows = Array.from({ length: 60 }, (_, i) => ({
    environment: "Production", transactionId: "900000000" + i, originalTransactionId: "900000000" + i,
    appAccountToken: randomUUID(), updatedAt: new Date(0),
  }));
  const db = new Proxy({
    $queryRaw: async () => {
      reads++;
      if (failRead) throw new Error("database failure " + marker);
      return rows;
    },
    storeKitPlusTransaction: { updateMany: async () => ({ count: 1 }) },
  }, { get: (target, key) => Reflect.get(target, key) ?? {} });
  const globalDb = globalThis as { prisma?: unknown };
  const old = globalDb.prisma;
  globalDb.prisma = db;
  t.after(() => { globalDb.prisma = old; });

  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    reports.push(String(init.body));
    return new Response(null, { status: 204 });
  });
  const lookup = t.mock.method(AppStoreServerAPIClient.prototype, "getAllSubscriptionStatuses", async () => {
    pending++;
    peak = Math.max(peak, pending);
    await new Promise(resolve => setImmediate(resolve));
    pending--;
    throw new Error("apple failure " + marker);
  });

  delete process.env.CRON_SECRET;
  assert.equal((await route()).status, 401);
  process.env.CRON_SECRET = secret;
  assert.equal((await route("invalid")).status, 401);
  assert.equal(reads, 0);
  assert.equal(reports.length, 0);
  process.env.CRON_MONITOR_URLS = JSON.stringify({ "plus-reconcile": {
    successUrl: "https://monitor.example/success", failureUrl: "https://monitor.example/failure",
  } });
  process.env.STOREKIT_APPLE_APP_ID = "123456789";
  Object.assign(process.env, ephemeralAppleCredentials());
  const result = await route(secret);
  assert.equal(result.status, 500);
  assert.equal(lookup.mock.calls.length, 24);
  assert.equal(peak, 3);

  failRead = true;
  const dbError = await route(secret);
  assert.equal(dbError.status, 500);
  assert.equal(reports.length, 2);
  for (const raw of reports) {
    const report = JSON.parse(raw);
    assert.equal(report.status, "failed");
    assert.equal(report.job, "plus-reconcile");
    assert.equal(report.error, "CRON_FAILED");
  }
  const output = JSON.stringify([logs, reports, await result.text(), await dbError.text()]);
  for (const sensitive of [secret, marker, rows[0].appAccountToken, rows[0].transactionId]) assert(!output.includes(sensitive));

  failRead = false;
  rows.length = 0;
  const success = await route(secret);
  assert.equal(success.status, 200);
  assert.deepEqual((await success.json()).data, { attempted: 0 });
  assert.equal(JSON.parse(reports[2]).status, "succeeded");
});
