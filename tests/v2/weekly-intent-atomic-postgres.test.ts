import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol) &&
  ["localhost", "127.0.0.1"].includes(url.hostname) && url.pathname.endsWith("_test") &&
  [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));

for (const action of ["POST", "EDIT", "PAUSE", "RESUME", "DELETE"] as const) {
  const method = action === "POST" || action === "DELETE" ? action : "PATCH";
  test(`UC11.3 weekly intent ${action} rolls back with its receipt and replays exactly once`, {
    skip: !isolated && "requires disposable local PostgreSQL",
  }, async t => {
    const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
    const resolve = resolver._resolveFilename;
    const slot = globalThis as { prisma?: unknown };
    const previous = slot.prisma, env = { ...process.env };
    const db = new PrismaClient();
    const userId = randomUUID();
    t.after(async () => {
      resolver._resolveFilename = resolve;
      slot.prisma = previous;
      process.env = env;
      try { await db.user.deleteMany({ where: { id: userId } }); }
      finally { await db.$disconnect(); }
    });
    resolver._resolveFilename = function (id, ...args) {
      return id === "server-only" ? fileURLToPath(new URL("./server-only-test-stub.cjs", import.meta.url))
        : resolve.call(this, id, ...args);
    };
    // Enable only private, flexible intentions. Do not enroll a synthetic
    // account in matching, publish it in Explore or use delivery credentials.
    Object.assign(process.env, {
      ACCESS_TOKEN_SECRET: randomUUID(), V2_GLOBAL_KILL_SWITCH: "0",
      V2_WEEKLY_INTENT_ENABLED: "1", V2_FLEXIBLE_TIMING_ENABLED: "1",
      V2_AUTOMATIC_MATCHING_ENABLED: "0", V2_MUTUAL_OPPORTUNITY_ENABLED: "0", V2_EXPLORE_INTENTS_ENABLED: "0",
    });
    for (const key of Object.keys(process.env)) {
      if (/^(APNS|VAPID|RESEND)_/.test(key)) delete process.env[key];
    }
    const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected external request"); });
    t.mock.method(console, "error", () => {});
    const cookies = new Map<string, string>();
    const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
    t.mock.method(next, "headers", async () => new Headers());
    t.mock.method(next, "cookies", async () => ({
      get: (name: string) => cookies.has(name) ? { value: cookies.get(name) } : undefined,
      set: (name: string, value: string) => cookies.set(name, value),
      delete: (name: string) => cookies.delete(name),
    }));

    // The failpoint is local to this Prisma instance, without triggers or
    // cleanup of expired receipts belonging to other tests.
    let failReceipt = true;
    let attempts = 0;
    slot.prisma = db.$extends({ query: {
      apiIdempotencyRecord: {
        async deleteMany() { return { count: 0 }; },
        async update({ args, query }) {
          attempts++;
          if (failReceipt) throw new Error("Injected weekly intent receipt failure");
          return query(args);
        },
      },
    } });
    const { createSession } = await import("../../lib/auth/session");
    const { POST } = await import("../../app/api/v1/me/weekly-intents/route");
    const { PATCH, DELETE } = await import("../../app/api/v1/me/weekly-intents/[intentId]/route");
    await db.user.create({ data: {
      id: userId, username: "qa_" + userId.slice(0, 10), hashedPassword: "unused", onboardingComplete: true,
    } });
    await createSession(userId);

    const intent = {
      topic: "STUDY" as const, studyGoal: "Linear algebra", note: "Library",
      timeWindows: [], timePreference: { kind: "UNDECIDED" }, timeZone: "Europe/Berlin",
    };
    const existing = method === "POST" ? null : await db.weeklyIntent.create({ data: {
      userId, ...intent, ...(action === "RESUME" ? { status: "PAUSED", pausedAt: new Date() } : {}),
    } });
    const key = randomUUID();
    const version = existing?.version ?? 0;
    const payload = method === "POST" ? intent : method === "DELETE" ? { expectedVersion: version }
      : { action, expectedVersion: version, ...(action === "EDIT" ? { note: "Study hall" } : {}) };
    const submit = (body: object = payload) => {
      const path = "/api/v1/me/weekly-intents" + (existing ? "/" + existing.id : "");
      const request = new Request("http://localhost" + path, { method, headers: {
        "Content-Type": "application/json", "Idempotency-Key": key, "X-SideSeat-Platform": "ios",
        "X-SideSeat-Persistent-Intent": "1", "X-SideSeat-Flexible-Timing": "1",
      }, body: JSON.stringify(body) });
      if (!existing) return POST(request);
      const context = { params: Promise.resolve({ intentId: existing.id }) };
      return method === "DELETE" ? DELETE(request, context) : PATCH(request, context);
    };
    const rows = () => db.weeklyIntent.findMany({ where: { userId } });
    const receipts = () => db.apiIdempotencyRecord.findMany({ where: { owner: { userId } } });
    const original = await rows();
    assert.equal((await submit()).status, 500);
    assert.equal(attempts, 1, "the route reached receipt completion");
    assert.deepEqual(await rows(), original);
    assert.deepEqual(await receipts(), []);

    failReceipt = false;
    const saved = await submit();
    const success = existing ? 200 : 201;
    assert.equal(saved.status, success);
    assert.equal(saved.headers.get("Idempotency-Replayed"), null);
    const data = (await saved.json()).data;
    const committed = await rows();
    assert.equal(committed.length, 1);
    const row = committed[0]!;
    assert.equal(row.id, existing?.id ?? data.intent.id);
    assert.equal(row.version, version + 1);
    assert.equal(row.status, action === "PAUSE" ? "PAUSED" : action === "DELETE" ? "ENDED" : "ACTIVE");
    assert.equal(Boolean(row.pausedAt), action === "PAUSE");
    assert.equal(Boolean(row.endedAt), action === "DELETE");
    assert.equal(row.note, action === "EDIT" ? "Study hall" : intent.note);
    assert.equal(data.intent.id, row.id);
    assert.equal(data.intent.version, row.version);
    assert.equal(data.intent.status, row.status);
    const written = await receipts();
    assert.equal(written.length, 1);
    assert.equal(written[0]!.responseStatus, success);
    assert.deepEqual(written[0]!.responseBody, data);

    // The original version is stale after a successful change. A replay must
    // recover its original receipt without running the version check again.
    const replay = await submit();
    assert.equal(replay.status, success);
    assert.equal(replay.headers.get("Idempotency-Replayed"), "true");
    assert.deepEqual((await replay.json()).data, data);
    const conflict = await submit(method === "POST" || action === "EDIT"
      ? { ...payload, note: "New location" } : { ...payload, expectedVersion: row.version });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error.code, "IDEMPOTENCY_CONFLICT");
    assert.equal(attempts, 2);
    assert.deepEqual(await rows(), committed);
    assert.deepEqual(await receipts(), written);
    assert.equal(network.mock.callCount(), 0);
  });
}
