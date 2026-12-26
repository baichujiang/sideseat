import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { plusAlertUrl } from "../../lib/membership/plus-alert-url.mjs";

const resolver = Module as typeof Module & { _resolveFilename: (request: string, ...args: unknown[]) => string };
const original = resolver._resolveFilename;
resolver._resolveFilename = function(request, ...args) {
  return request === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url)) : original.call(this, request, ...args);
};

test("Payment alerts accept only a configured public HTTPS hostname without credentials or redirects", () => {
  for (const endpoint of [undefined, "", "http://monitor.sideseat.de", "https://127.0.0.1", "https://[::1]",
    "https://localhost.", "https://internal", "https://host.local", "https://monitor.example", "https://user:pass@monitor.sideseat.de",
    "https://10.2.3.4", "https://monitor.sideseat.de:5000", "https://monitor.sideseat.de/#secret"]) {
    assert.equal(plusAlertUrl(endpoint), null);
  }
  assert.equal(plusAlertUrl("https://monitor.sideseat.de/signal"), "https://monitor.sideseat.de/signal");
});

test("Verification and delivery failures alert once per category, suppress shared duplicates and preserve the original error", async t => {
  const { purchaseFailure } = await import("../../lib/membership/plus-http");
  const { PlusPurchaseError } = await import("../../lib/membership/plus-config");
  const sensitive = randomUUID();
  const logs: unknown[] = [];
  const calls: RequestInit[] = [];
  const request = new Request("https://localhost/" + sensitive);
  const old = (globalThis as { prisma?: unknown }).prisma;
  const state = globalThis as { prisma?: unknown };
  let limitChecks = 0;
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  state.prisma = new Proxy({
    apiRateLimitCounter: {
      deleteMany: async () => ({ count: 0 }),
      upsert: async () => {
        limitChecks++;
        if (limitChecks === 1) return { count: 2 }; // another instance already sent
        if (limitChecks === 2) throw new Error("DB " + sensitive);
        return { count: 1 };
      },
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? {} });
  t.after(() => { state.prisma = old; });

  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  t.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    calls.push(init);
    if (calls.length === 1) throw new Error("URL " + sensitive);
    return new Response(null, { status: 503 });
  });
  const failure = new Error("Prisma " + sensitive);
  delete process.env.STOREKIT_PLUS_ALERT_URL;
  assert.equal((await purchaseFailure(request, failure, "deliver")).status, 500);
  process.env.STOREKIT_PLUS_ALERT_URL = "https://monitor.sideseat.de/" + sensitive;
  await purchaseFailure(request, failure, "request");
  await purchaseFailure(request, new PlusPurchaseError(409), "deliver");
  await purchaseFailure(request, new PlusPurchaseError(422), "verify");
  assert.equal(limitChecks, 0);
  assert.equal(calls.length, 0);

  await purchaseFailure(request, new PlusPurchaseError(503), "verify");
  assert.equal(limitChecks, 1);
  assert.equal(calls.length, 0);
  now += 15 * 60_000;
  const replies = await Promise.all(Array.from({ length: 10 }, () => purchaseFailure(request, new PlusPurchaseError(503), "verify")));
  assert(replies.every(reply => reply.status === 503));
  const failed = await purchaseFailure(request, failure, "deliver");
  assert.equal(failed.status, 500);
  assert.equal(calls.length, 2);
  assert.equal(limitChecks, 3);
  assert.deepEqual(calls.map(init => JSON.parse(String(init.body))), [
    { event: "plus.purchase.failure", category: "APPLE_VERIFICATION_UNAVAILABLE" },
    { event: "plus.purchase.failure", category: "ENTITLEMENT_DELIVERY_FAILED" },
  ]);
  assert(calls.every(init => init.redirect === "error" && init.cache === "no-store" && init.signal && init.method === "POST"));
  assert(!JSON.stringify([logs, calls, await failed.text()]).includes(sensitive));
});
