import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const value = process.env.DATABASE_URL;
const url = value && URL.canParse(value) ? new URL(value) : null;
const isolated = url && ["postgres:", "postgresql:"].includes(url.protocol)
  && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.port && /^\/sideseat_[a-z0-9_]+_test$/.test(url.pathname)
  && [...url.searchParams.keys()].every(key => ["schema", "connection_limit"].includes(key));
const safe = { skip: !isolated && "requires disposable localhost PostgreSQL" };

async function setup(t: TestContext) {
  const resolver = Module as typeof Module & { _resolveFilename: (id: string, ...args: unknown[]) => string };
  const resolve = resolver._resolveFilename;
  t.mock.method(resolver, "_resolveFilename", function (this: typeof resolver, id: string, ...args: unknown[]) {
    return id === "server-only" ? fileURLToPath(new URL("../v2/server-only-test-stub.cjs", import.meta.url))
      : resolve.call(this, id, ...args);
  });
  const headers = new Headers();
  const next = createRequire(import.meta.url)("next/headers") as typeof import("next/headers");
  t.mock.method(next, "headers", async () => headers);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Subscription tests only invoke local handlers."); });
  const slot = globalThis as { prisma?: unknown };
  const previous = slot.prisma, env = { ...process.env };
  const db = new PrismaClient();
  const userId = randomUUID(), familyId = randomUUID();
  const username = "qa_sub_" + userId.slice(0, 10);
  const fault: { receipt: boolean; pauseCreate: boolean; duringExport?: () => Promise<void> } = {
    receipt: false, pauseCreate: false,
  };
  t.after(async () => {
    slot.prisma = previous;
    process.env = env;
    try { await db.user.deleteMany({ where: { id: userId, username } }); }
    finally { await db.$disconnect(); }
  });
  process.env = { ...env, NODE_ENV: "test", ACCESS_TOKEN_SECRET: randomUUID(),
    NEXT_PUBLIC_APP_URL: "http://localhost", SIDESEAT_PUBLIC_SHARE_ORIGIN: "http://localhost" };
  slot.prisma = db.$extends({ query: {
    apiIdempotencyRecord: {
      async deleteMany() { return { count: 0 }; },
      async update({ args, query }) {
        const saved = await query(args);
        if (fault.receipt) throw new Error("Synthetic receipt failure");
        return saved;
      },
    },
    calendarSubscriptionLink: { async create({ args, query }) {
      if (fault.pauseCreate) await delay(80);
      return query(args);
    } },
    calendarEntry: { async findMany({ args, query }) {
      const entries = await query(args);
      if (fault.duringExport && args.where?.userId === userId) {
        const revoke = fault.duringExport;
        fault.duringExport = undefined;
        await revoke();
      }
      return entries;
    } },
  } });
  const expiresAt = new Date(Date.now() + 600_000);
  await db.user.create({ data: {
    id: userId, username, school: "TUM", hashedPassword: "unused", onboardingComplete: true,
    sessions: { create: { tokenHash: randomUUID(), clientKind: "IOS", deviceId: familyId, familyId, expiresAt, familyExpiresAt: expiresAt } },
  } });
  const { signAccessToken } = await import("../../lib/auth/access-token");
  const { POST, GET } = await import("../../app/api/v1/calendar/subscriptions/route");
  const { DELETE } = await import("../../app/api/v1/calendar/subscriptions/[linkId]/route");
  const { GET: feed } = await import("../../app/api/public/calendar-subscriptions/[token]/route");
  headers.set("authorization", "Bearer " + (await signAccessToken(userId, { kind: "IOS", familyId })).token);
  const api = "http://localhost/api/v1/calendar/subscriptions";
  function writeHeaders(key: string, check?: string) {
    const h = new Headers(headers);
    h.set("Content-Type", "application/json");
    h.set("Idempotency-Key", key);
    if (check !== undefined) h.set("Idempotency-Replay-Only", check);
    return h;
  }
  const create = (key: string = randomUUID(), check?: string, label = "Calendar") =>
    POST(new Request(api, { method: "POST", headers: writeHeaders(key, check), body: JSON.stringify({ label }) }));
  const revoke = (linkId: string, key: string = randomUUID(), check?: string) =>
    DELETE(new Request(api + "/" + linkId, { method: "DELETE", headers: writeHeaders(key, check) }), {
      params: Promise.resolve({ linkId }),
    });
  const list = async () => (await (await GET(new Request(api, { headers }))).json()).data.connections as { id: string }[];
  const read = (address: string, tag?: string) => {
    const url = new URL(address);
    assert.equal(url.origin, "http://localhost");
    return feed(new Request(url, { headers: tag ? { "If-None-Match": tag } : {} }), {
      params: Promise.resolve({ token: url.pathname.split("/").at(-1)! }),
    });
  };
  const rows = () => db.calendarSubscriptionLink.findMany({ where: { ownerUserId: userId } });
  const receipts = () => db.apiIdempotencyRecord.findMany({ where: { owner: { userId } } });
  return { db, userId, fault, create, revoke, list, read, rows, receipts };
}

async function problem(response: Response, status: number, field?: string) {
  assert.equal(response.status, status);
  const { error } = await response.json();
  if (field) assert.equal(error.field, field);
  assert.equal(error.retryable, false);
}

test("UC07.2 failing the creation receipt never consumes a link slot, and a retry creates exactly one", safe, async t => {
  const { create, fault, rows, receipts } = await setup(t);
  const key = randomUUID();
  fault.receipt = true;
  assert.equal((await create(key)).status, 500);
  assert.equal((await rows()).length, 0);
  assert.equal((await receipts()).length, 0);
  fault.receipt = false;
  assert.equal((await create(key)).status, 201);
  assert.equal((await rows()).length, 1);
});

test("UC07.2 a failed revoke receipt leaves the existing link readable until a successful retry", safe, async t => {
  const { create, revoke, fault, read, list } = await setup(t);
  const { data } = await (await create()).json();
  const id = data.connection.id, key = randomUUID();
  fault.receipt = true;
  assert.equal((await revoke(id, key)).status, 500);
  assert.equal((await list()).length, 1);
  assert.equal((await read(data.subscriptionUrl)).status, 200);
  fault.receipt = false;
  assert.equal((await revoke(id, key)).status, 200);
  assert.equal((await read(data.subscriptionUrl)).status, 404);
});

test("UC07.2 lost responses can be verified without creating or revoking a calendar", safe, async t => {
  const { create, revoke, rows, list, read, receipts } = await setup(t);
  const key = randomUUID(), remove = randomUUID();
  await problem(await create(key, "true"), 404, "Idempotency-Key");
  await problem(await create(key, "yes"), 422, "Idempotency-Replay-Only");
  assert.equal((await rows()).length, 0);
  assert.equal((await receipts()).length, 0);
  const original = await create(key);
  assert.equal(original.status, 201);
  const { data } = await original.json();
  const id = data.connection.id;
  await problem(await revoke(id, remove, "true"), 404, "Idempotency-Key");
  await problem(await revoke(id, remove, "false"), 422, "Idempotency-Replay-Only");
  assert.equal((await read(data.subscriptionUrl)).status, 200);
  const [active] = await list();
  assert.ok(active && !("subscriptionUrl" in active));
  const recovered = await create(key, "true");
  assert.equal(recovered.status, 201);
  assert.equal(recovered.headers.get("Idempotency-Replayed"), "true");
  const current = (await recovered.json()).data;
  assert.ok(current.subscriptionUrl === data.subscriptionUrl);
  assert.deepEqual(current.connection, active);
  await problem(await create(key, "true", "Another calendar"), 409);
  assert.equal((await rows()).length, 1);
  assert.equal((await revoke(id, remove)).status, 200);
  const checked = await revoke(id, remove, "true");
  assert.equal(checked.headers.get("Idempotency-Replayed"), "true");
  assert.deepEqual((await checked.json()).data, { id, revoked: true });
  assert.equal((await revoke(id)).status, 200);
  assert.equal((await list()).length, 0);
});

test("UC07.2 a revoked creation receipt never returns an obsolete link or replaces a newer calendar", safe, async t => {
  const { create, revoke, read, list } = await setup(t);
  const key = randomUUID();
  const { data: old } = await (await create(key)).json();
  assert.equal((await revoke(old.connection.id)).status, 200);
  const { data: current } = await (await create()).json();
  for (const check of ["true", undefined]) await problem(await create(key, check), 404, "linkId");
  assert.deepEqual((await list()).map(link => link.id), [current.connection.id]);
  assert.equal((await read(old.subscriptionUrl)).status, 404);
  assert.equal((await read(current.subscriptionUrl)).status, 200);
});

test("UC07.2 concurrent retries of one intent return one creation and the same working link", safe, async t => {
  const { create, fault, rows, read } = await setup(t);
  fault.pauseCreate = true;
  const key = randomUUID();
  const responses = await Promise.all([create(key), create(key)]);
  assert.deepEqual(responses.map(r => r.status), [201, 201]);
  assert.equal(responses.filter(r => r.headers.get("Idempotency-Replayed") === "true").length, 1);
  const [a, b] = await Promise.all(responses.map(async r => (await r.json()).data));
  assert.equal(a.connection.id, b.connection.id);
  assert.ok(a.subscriptionUrl === b.subscriptionUrl);
  assert.equal((await rows()).length, 1);
  assert.equal((await read(a.subscriptionUrl)).status, 200);
});

test("UC07.2 two devices requesting the last connection slot cannot exceed five", safe, async t => {
  const { create, revoke, fault, list } = await setup(t);
  for (let i = 0; i < 4; i++) assert.equal((await create()).status, 201);
  fault.pauseCreate = true;
  const keys = [randomUUID(), randomUUID()];
  const responses = await Promise.all(keys.map(key => create(key)));
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const losing = responses.findIndex(r => r.status === 409);
  assert.equal((await responses[losing].json()).error.code, "INVALID_REQUEST");
  const active = await list();
  assert.equal(active.length, 5);
  assert.equal((await revoke(active[0].id)).status, 200);
  assert.equal((await create(keys[losing])).status, 201);
  assert.equal((await list()).length, 5);
});

for (const cached of [false, true]) {
  test("UC07.2 revocation during generation prevents an in-flight " + (cached ? "304" : "200"), safe, async t => {
    const { create, revoke, read, fault } = await setup(t);
    const { data } = await (await create()).json();
    const tag = cached ? (await read(data.subscriptionUrl)).headers.get("ETag")! : undefined;
    fault.duringExport = async () => { assert.equal((await revoke(data.connection.id)).status, 200); };
    const response = await read(data.subscriptionUrl, tag);
    assert.equal(fault.duringExport, undefined);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("ETag"), null);
    assert.equal((await read(data.subscriptionUrl)).status, 404);
  });
}

test("UC07.2 an expired receipt check stays read-only and does not invalidate the original calendar", safe, async t => {
  const { db, create, revoke, rows, read, receipts } = await setup(t);
  const key = randomUUID();
  const { data } = await (await create(key)).json();
  const [receipt] = await receipts();
  const expiresAt = new Date(Date.now() - 10_000);
  await db.apiIdempotencyRecord.update({ where: { id: receipt.id }, data: { expiresAt } });
  await problem(await create(key, "true"), 404, "Idempotency-Key");
  assert.equal((await rows()).length, 1);
  assert.deepEqual((await receipts()).map(item => item.expiresAt), [expiresAt]);
  assert.equal((await read(data.subscriptionUrl)).status, 200);
  assert.equal((await revoke(data.connection.id)).status, 200);
});

test("UC07.2 a prior complete response remains replayable with fresh access metadata", safe, async t => {
  const { db, create, receipts, read, list } = await setup(t);
  const key = randomUUID();
  const { data } = await (await create(key)).json();
  const [receipt] = await receipts();
  await db.apiIdempotencyRecord.update({ where: { id: receipt.id }, data: { responseBody: data } });
  assert.equal((await read(data.subscriptionUrl)).status, 200);
  const retried = await create(key);
  const current = (await retried.json()).data;
  assert.ok(current.subscriptionUrl === data.subscriptionUrl);
  assert.deepEqual(current.connection, (await list())[0]);
  assert.ok(current.connection.lastAccessedAt);
});

test("UC07.2 Berlin New Year rolls the feed while edits keep one UID and unchanged refreshes return 304", safe, async t => {
  const { db, userId, create } = await setup(t);
  const { serveCalendarSubscriptionFeed } = await import("../../lib/calendar/calendar-subscription-feed");
  const { resolveCalendarSubscription, touchCalendarSubscription } = await import("../../lib/calendar/calendar-subscription-service");
  const { loadCalendarIcsExport } = await import("../../lib/calendar/load-calendar-ics-export");
  const { data } = await (await create()).json();
  const token = new URL(data.subscriptionUrl).pathname.split("/").at(-1)!;
  const feed = (now: string, etag?: string) => serveCalendarSubscriptionFeed(
    new Request(data.subscriptionUrl, { headers: etag ? { "If-None-Match": etag } : {} }), token, {
      resolve: token => resolveCalendarSubscription(db, token),
      loadIcs: owner => loadCalendarIcsExport(owner, { mode: "subscription", now: new Date(now) }),
      touch: link => touchCalendarSubscription(db, link),
      reportError: () => assert.fail("Local calendar export must succeed"),
    },
  );
  const save = (title: string, start: string) => db.calendarEntry.create({ data: {
    userId, title, startAt: new Date(start), endAt: new Date(Date.parse(start) + 60 * 60_000),
  } });
  await save("Leaving", "2025-02-01T10:00:00Z");
  const retained = await save("Exam", "2026-12-31T23:15:00Z");
  await save("Arriving", "2027-12-31T23:15:00Z");
  const before = "2026-12-31T22:59:59.999Z", after = "2026-12-31T23:00:00.000Z";
  const first = await feed(before);
  const initialTag = first.headers.get("ETag")!;
  const text = await first.text();
  assert.match(text, /SUMMARY:Leaving/);
  assert.match(text, /SUMMARY:Exam/);
  assert.doesNotMatch(text, /SUMMARY:Arriving/);
  const updated = await feed(after, initialTag);
  assert.equal(updated.status, 200);
  const updatedTag = updated.headers.get("ETag")!;
  assert.notEqual(updatedTag, initialTag);
  const current = await updated.text();
  assert.doesNotMatch(current, /SUMMARY:Leaving/);
  assert.match(current, /SUMMARY:Arriving/);
  assert.equal((await feed(after, updatedTag)).status, 304);
  assert.equal((await feed(after, initialTag + ", W/" + updatedTag)).status, 304);
  const ids = (ics: string) => [...ics.replace(/\r\n /g, "").matchAll(/^UID:(.+)$/gm)].map(match => match[1]);
  assert.equal(ids(current).length, 2);
  assert.equal(ids(current).filter(id => ids(text).includes(id)).length, 1);
  await db.calendarEntry.update({ where: { id: retained.id }, data: { title: "Final exam" } });
  const renamed = await feed(after, updatedTag);
  assert.equal(renamed.status, 200);
  const changed = await renamed.text();
  assert.match(changed, /SUMMARY:Final exam/);
  assert.deepEqual(ids(changed), ids(current));
  await db.calendarEntry.delete({ where: { id: retained.id } });
  const removed = await feed(after, renamed.headers.get("ETag")!);
  assert.equal(removed.status, 200);
  assert.deepEqual(ids(await removed.text()), ids(current).slice(1));
});
